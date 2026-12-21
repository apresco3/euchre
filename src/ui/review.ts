import * as THREE from "three";
import "./review.css";
import { type DecisionReview, GRADE_LABELS, type GameReview, type Grade, type HandReview, THRESHOLDS, latestReview, nextReview } from "../analysis/analyze";
import { insightFor, reasonsFor } from "../analysis/reasons";
import { observe } from "../engine/view";
import { type Card, cardEquals, cardKey } from "../engine/cards";
import { type Action, type HandState, type Seat, actionEquals, teamOf } from "../engine/hand";
import { type Placement, layoutTable, seatDir } from "../table/layout";
import type { ActionValue, Outcomes } from "../ai/search";
import type { Table3D } from "../table/scene";
import { bidLabel } from "../game/controller";
import { type Hud, SEAT_NAMES, SUIT_NAMES, TEAM_NAMES, playerIsYou, playerPossessive, suitSpan, verb } from "./hud";

/**
 * The post-game review: a summary of the game (accuracy, key moments, hand by
 * hand), then every decision with the table as the player saw it, what each
 * option was worth and why.
 */

export const GRADE_COLORS: Record<Grade, string> = {
  great: "#4fa6e3",
  best: "#6dbb4f",
  good: "#98b97f",
  inaccuracy: "#e3bd3d",
  mistake: "#e8893a",
  blunder: "#dc4148",
  forced: "#8b8b8b",
};

const GRADE_GLYPHS: Record<Grade, string> = {
  great: "!",
  best: "★",
  good: "✓",
  inaccuracy: "?!",
  mistake: "?",
  blunder: "??",
  forced: "→",
};

const GRADE_ORDER: Grade[] = ["great", "best", "good", "inaccuracy", "mistake", "blunder"];
const PROBLEMS = new Set<Grade>(["inaccuracy", "mistake", "blunder"]);

/** A decision's place in the match: the hand (numbered from 1) and the index of the action in that hand's log. */
export interface ReviewSpot {
  readonly handNumber: number;
  readonly step: number;
}

export interface ReviewOptions {
  /** Open on this decision instead of the summary. */
  readonly startAt?: ReviewSpot | null;
  /**
   * Adds a "Watch from here" button. Called with the decision on screen just
   * before the review closes itself, so the caller can open the replay there.
   */
  readonly onWatch?: (spot: ReviewSpot) => void;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function button(className: string, content: string | (string | Node)[], onClick: () => void): HTMLButtonElement {
  const b = el("button", className);
  b.type = "button";
  b.append(...(typeof content === "string" ? [content] : content));
  b.addEventListener("click", onClick);
  return b;
}

/** A round grade mark. Its name is always there for screen readers, and shown when `withLabel`. */
export function gradeBadge(grade: Grade, withLabel = false): HTMLSpanElement {
  const badge = el("span", `grade grade-${grade}`);
  badge.style.setProperty("--grade", GRADE_COLORS[grade]);
  const glyph = el("span", "grade-glyph", GRADE_GLYPHS[grade]);
  glyph.setAttribute("aria-hidden", "true");
  badge.append(glyph, el("span", withLabel ? "grade-label" : "sr-only", GRADE_LABELS[grade]));
  if (!withLabel) badge.title = GRADE_LABELS[grade];
  return badge;
}

/** A card as text, e.g. "A♣", with the suit in color. */
export function cardLabel(card: Card): (string | Node)[] {
  return [card.rank, suitSpan(card.suit)];
}

export function actionLabel(action: Action, before: HandState): (string | Node)[] {
  const alone = "alone" in action && action.alone ? " alone" : "";
  switch (action.type) {
    case "pass":
      return ["Pass"];
    case "orderUp":
      return [(before.turn === before.dealer ? "Pick up " : "Order up "), ...cardLabel(before.upcard), alone];
    case "callTrump":
      return ["Call ", suitSpan(action.suit), ` ${SUIT_NAMES[action.suit]}${alone}`];
    case "discard":
      return ["Discard ", ...cardLabel(action.card)];
    case "play":
      return ["Play ", ...cardLabel(action.card)];
  }
}

/** The label as plain text, for aria-labels. */
function plain(parts: (string | Node)[]): string {
  return parts.map((p) => (typeof p === "string" ? p : (p.textContent ?? "").replace("\uFE0E", ""))).join("");
}

const you = () => (playerIsYou() ? "you" : SEAT_NAMES[0]!);
const You = () => (playerIsYou() ? "You" : SEAT_NAMES[0]!);

function situation(d: DecisionReview): string {
  const s = d.before;
  switch (s.phase) {
    case "bid1":
      return "Bidding, round 1";
    case "bid2":
      return "Bidding, round 2";
    case "discard":
      return "Discard";
    default: {
      const trick = s.tricks.length + 1;
      return s.trick!.plays.length === 0 ? `Trick ${trick}, ${you()} ${verb(0, "lead", "leads")}` : `Trick ${trick}`;
    }
  }
}

function handSummary(hand: HandReview): string {
  const r = hand.end.result;
  if (!r) return "Not finished";
  if (r.kind === "thrownIn") return "Thrown in";
  const makers = TEAM_NAMES[r.makers];
  const outcome = r.scoringTeam !== r.makers ? `euchred, ${TEAM_NAMES[r.scoringTeam]} +2` : `${TEAM_NAMES[r.scoringTeam]} +${r.points}`;
  return `${makers} called ${SUIT_NAMES[hand.end.trump!]}${r.alone ? " alone" : ""}: ${outcome}`;
}

const signed = (v: number) => (v >= 0 ? "+" : "−") + Math.abs(v).toFixed(2);
const points = (v: number) => (Math.abs(v) < 0.005 ? "0" : v.toFixed(2));
const isBidding = (d: DecisionReview) => d.before.phase !== "play";

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

type Tone = "bad" | "ok" | "good";

/** How a hand can end after an option, from the deciding team's side, in the order they are listed. */
const OUTCOME_LABELS: readonly { key: keyof Outcomes; label: string; tone: Tone }[] = [
  { key: "euchred", label: "Euchred", tone: "bad" },
  { key: "makerOne", label: "1 pt", tone: "ok" },
  { key: "march", label: "March", tone: "good" },
  { key: "loner", label: "Loner 4", tone: "good" },
  { key: "oppEuchred", label: "Euchre them", tone: "good" },
  { key: "oppOne", label: "They make 1", tone: "ok" },
  { key: "oppMarch", label: "They march", tone: "bad" },
  { key: "oppLoner", label: "They loner 4", tone: "bad" },
];

/** Outcome odds for one option, e.g. "Euchred 34%"; empty when the analysis gave none. */
function outcomeParts(value: ActionValue): { label: string; share: number; tone: Tone }[] {
  const o = value.outcomes;
  if (!o) return [];
  const parts: { label: string; share: number; tone: Tone }[] = [];
  let rest = 1;
  for (const { key, label, tone } of OUTCOME_LABELS) {
    const share = num(o[key]);
    if (share === null) continue;
    rest -= share;
    if (share >= 0.005) parts.push({ label, share, tone });
  }
  if (rest >= 0.005) parts.push({ label: "Thrown in", share: rest, tone: "ok" });
  return parts;
}

interface Extras {
  readonly total: number;
  readonly bidding: number;
  readonly play: number;
  readonly perHand: readonly number[];
  /** The other seats, where the analysis reviewed them. */
  readonly others: readonly OtherSeat[];
}

interface OtherSeat {
  readonly name: string;
  readonly accuracy: number;
  readonly lost: number | null;
}

/** The other seats' accuracy, partner first, for those the analysis reviewed. */
function otherSeats(review: GameReview): OtherSeat[] {
  const { players }: OptionalSummary = review;
  const others: OtherSeat[] = [];
  for (const seat of [2, 1, 3] as const) {
    const p = players?.[seat];
    const accuracy = num(p?.accuracy);
    if (seat !== review.seat && p && accuracy !== null && p.decisions > 0) others.push({ name: SEAT_NAMES[seat]!, accuracy, lost: num(p.pointsLost) });
  }
  return others;
}

/** The summary figures the analysis may or may not have worked out (older reviews lack them). */
type OptionalSummary = Partial<Pick<GameReview, "pointsLost" | "players">>;

/** Points given up and the other seats' accuracy: from the analysis when it reports them, else summed from the decisions. */
function extras(review: GameReview): Extras {
  const own = { total: 0, bidding: 0, play: 0 };
  const perHandOwn = review.hands.map((hand) => {
    let sum = 0;
    for (const d of hand.decisions) {
      if (d.grade === "forced") continue;
      sum += d.loss;
      own.total += d.loss;
      if (isBidding(d)) own.bidding += d.loss;
      else own.play += d.loss;
    }
    return sum;
  });
  const { pointsLost: given }: OptionalSummary = review;
  const perHand = review.hands.map((hand, i) => num(hand.pointsLost) ?? num(given?.perHand?.[i]) ?? perHandOwn[i]!);
  const others = otherSeats(review);
  return {
    total: num(given?.total) ?? own.total,
    bidding: num(given?.bidding) ?? own.bidding,
    play: num(given?.play) ?? own.play,
    perHand,
    others,
  };
}

type Filter = "all" | "bidding" | "play" | "mistakes";
const FILTERS: { id: Filter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "bidding", label: "Bidding" },
  { id: "play", label: "Play" },
  { id: "mistakes", label: "Mistakes" },
];

interface Item {
  readonly decision: DecisionReview;
  readonly hand: HandReview;
  readonly row: HTMLButtonElement;
  readonly group: HTMLElement;
}

const SEAT_YAW = [0, -Math.PI / 2, Math.PI, Math.PI / 2];

/**
 * With hands face up the table is fuller than in play: the dealer's fan is
 * spread wide and the next player's won tricks lie just past its end, right
 * where the kitty and a turned-down upcard would go. This moves those (the
 * cards in no hand and no trick) to a clear spot in front of the dealer's
 * fan, the upcard face up and a little smaller than a hand card.
 */
export function clearKitty(layout: Map<string, Placement>, s: HandState, upcardFaceUp: boolean): Map<string, Placement> {
  const held = (card: Card) => s.hands.some((h) => h.some((c) => cardEquals(c, card)));
  const played = (card: Card) => [...s.tricks, ...(s.trick ? [s.trick] : [])].some((t) => t.plays.some((p) => cardEquals(p.card, card)));
  const dir = seatDir(s.dealer);
  const right = dir.clone().negate().cross(new THREE.Vector3(0, 1, 0));
  // In front of the fan and inside its end: short of the next player's tricks, the trick in the middle and,
  // on a phone, the dealer's name tag beside their cards.
  const spot = dir.clone().multiplyScalar(2.1).add(right.multiplyScalar(-1.15));
  const stack = [...s.kitty, ...(s.discarded ? [s.discarded] : [])].filter((c) => !cardEquals(c, s.upcard));
  stack.forEach((card, i) => {
    const at = layout.get(cardKey(card));
    // Put away once play starts (unless every hand is shown): leave it there.
    if (!at || (at.scale ?? 1) < 0.1) return;
    layout.set(cardKey(card), { ...at, position: spot.clone().setY(0.01 + i * 0.006) });
  });
  const loose = !held(s.upcard) && !played(s.upcard) && s.phase !== "bid1" && !(s.discarded && cardEquals(s.discarded, s.upcard) && !upcardFaceUp);
  const at = layout.get(cardKey(s.upcard));
  if (loose && at && upcardFaceUp) {
    const quaternion = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2);
    layout.set(cardKey(s.upcard), { position: spot.clone().setY(0.01 + stack.length * 0.006 + 0.004), quaternion, scale: 0.8 });
  }
  return layout;
}

export class ReviewView {
  private readonly panel = el("aside", "review-panel");
  private readonly summaryView = el("section", "review-summary-view");
  private readonly movesView = el("section", "review-moves-view");
  private readonly detail = el("section", "review-detail");
  private readonly list = el("section", "review-list");
  private readonly live = el("div", "sr-only");
  private readonly tabs: Record<"summary" | "moves", HTMLButtonElement>;
  private readonly filterButtons = new Map<Filter, HTMLButtonElement>();
  private readonly handsToggle: HTMLButtonElement;
  private readonly emptyNote = el("p", "review-empty", "No moves match this filter.");
  private readonly othersBox = el("div", "summary-others");
  /** Set when the analysis was dropped before the other seats were done. */
  private othersFailed = false;
  private readonly items: Item[] = [];
  /** The review on screen: the fullest version to have arrived (see `follow`). */
  private review: GameReview;
  private extras: Extras;
  private index = 0;
  private tab: "summary" | "moves" = "summary";
  private filter: Filter = "all";
  private showAll = false;
  private closed = false;
  private readonly keyHandler = (e: KeyboardEvent) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const target = e.target;
    if (target instanceof HTMLInputElement || target instanceof HTMLSelectElement || target instanceof HTMLTextAreaElement) return;
    const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (key === "ArrowRight") this.step(1);
    else if (key === "ArrowLeft") this.step(-1);
    else if (key === "ArrowDown") this.stepHand(1);
    else if (key === "ArrowUp") this.stepHand(-1);
    else if (key === "m") this.nextProblem();
    else if (key === "h") this.toggleHands();
    else if (key === "Home") this.show(this.visible()[0] ?? 0);
    else if (key === "End") this.show(this.visible().at(-1) ?? this.items.length - 1);
    else if (key === "Escape") this.close();
    else return;
    e.preventDefault();
  };

  constructor(
    review: GameReview,
    private readonly table: Table3D,
    private readonly hud: Hud,
    private readonly human: Seat,
    private readonly onClose: () => void,
    private readonly options: ReviewOptions = {},
  ) {
    // A review opened early is followed by fuller versions; start from the latest to have come in.
    this.review = latestReview(review);
    this.extras = extras(this.review);
    this.tabs = {
      summary: button("review-tab", "Summary", () => this.setTab("summary")),
      moves: button("review-tab", "Moves", () => this.setTab("moves")),
    };
    this.handsToggle = button("btn secondary review-hands", "", () => this.toggleHands());
    this.build();
    this.setFilter("all");
    document.body.classList.add("reviewing");
    document.body.append(this.panel);
    this.table.resize();
    window.addEventListener("keydown", this.keyHandler);

    const at = options.startAt;
    const start = at ? this.items.findIndex((i) => i.hand.handNumber === at.handNumber && i.decision.step === at.step) : -1;
    const firstProblem = this.items.findIndex((i) => PROBLEMS.has(i.decision.grade));
    this.setTab(start >= 0 ? "moves" : "summary");
    this.go(start >= 0 ? start : firstProblem >= 0 ? firstProblem : 0);
    // Focus moves into the review (for screen readers) without ringing any one control.
    this.panel.tabIndex = -1;
    this.panel.focus({ preventScroll: true });

    this.follow(this.review);
  }

  /**
   * A review opened early (`pending`) is followed by fuller versions: first
   * with the close decisions settled, then with the other seats' accuracy.
   * Each replaces what is on screen, keeping the reader's place.
   */
  private follow(review: GameReview): void {
    void nextReview(review)?.then(
      (next) => {
        if (this.closed) return;
        this.update(next);
        this.follow(next);
      },
      () => {
        // The analysis was dropped: what is shown stays, without the promise of more.
        if (!this.closed) this.update({ ...this.review, pending: false }, true);
      },
    );
  }

  /** Swaps in a fuller version of the same game's review. */
  private update(review: GameReview, failed = false): void {
    const current = this.items[this.index];
    const spot = current ? { handNumber: current.hand.handNumber, step: current.decision.step } : null;
    const scroll = { list: this.list.scrollTop, summary: this.summaryView.scrollTop, moves: this.movesView.scrollTop, detail: this.detail.scrollTop };
    const focused = document.activeElement instanceof HTMLElement && this.panel.contains(document.activeElement) ? document.activeElement : null;
    const onRow = focused?.classList.contains("move-row") ?? false;

    this.review = review;
    this.extras = extras(review);
    this.othersFailed = failed;
    this.items.length = 0;
    this.filterButtons.clear();
    for (const part of [this.panel, this.summaryView, this.movesView, this.list]) part.replaceChildren();
    this.build();

    const at = spot ? this.items.findIndex((i) => i.hand.handNumber === spot.handNumber && i.decision.step === spot.step) : -1;
    this.index = Math.max(0, at);
    this.setFilter(this.filter);
    this.setTab(this.tab);
    const now = this.items[this.index];
    if (now) {
      this.mark(now.row);
      // Only a move whose review changed is drawn again; the table is as it was.
      if (now.decision !== current?.decision) this.renderDetail(now.decision, now.hand);
      else this.detail.querySelector(".detail-count")?.replaceChildren(`${this.index + 1} / ${this.items.length}`);
    }
    this.list.scrollTop = scroll.list;
    this.summaryView.scrollTop = scroll.summary;
    this.movesView.scrollTop = scroll.moves;
    this.detail.scrollTop = scroll.detail;
    if (focused && !this.panel.contains(document.activeElement)) (onRow && now ? now.row : this.panel).focus({ preventScroll: true });
  }

  // Building

  private build(): void {
    this.panel.setAttribute("aria-label", "Game review");
    this.live.setAttribute("aria-live", "polite");

    const header = el("header", "review-header");
    const title = el("h2", "", "Game review");
    const tabs = el("div", "review-tabs");
    tabs.setAttribute("role", "tablist");
    tabs.setAttribute("aria-label", "Review sections");
    for (const id of ["summary", "moves"] as const) {
      const tab = this.tabs[id];
      tab.setAttribute("role", "tab");
      tab.id = `review-tab-${id}`;
      tab.setAttribute("aria-controls", `review-view-${id}`);
      tabs.append(tab);
    }
    const close = button("btn secondary review-close", "Done", () => this.close());
    close.setAttribute("aria-label", "Close the review");
    close.title = "Close the review (Esc)";
    header.append(title, tabs, close);

    this.summaryView.id = "review-view-summary";
    this.summaryView.setAttribute("role", "tabpanel");
    this.summaryView.setAttribute("aria-labelledby", "review-tab-summary");
    this.movesView.id = "review-view-moves";
    this.movesView.setAttribute("role", "tabpanel");
    this.movesView.setAttribute("aria-labelledby", "review-tab-moves");

    this.buildList();
    this.buildSummary();

    const filters = el("div", "review-filters");
    filters.setAttribute("role", "group");
    filters.setAttribute("aria-label", "Show moves");
    for (const f of FILTERS) {
      const count = this.items.filter((i) => this.matches(i.decision, f.id)).length;
      const b = button("review-filter", [f.label, el("span", "filter-count", String(count))], () => this.setFilter(f.id));
      b.setAttribute("aria-label", `${f.label}: ${count} ${count === 1 ? "move" : "moves"}`);
      this.filterButtons.set(f.id, b);
      filters.append(b);
    }
    this.detail.setAttribute("aria-label", "The selected move");
    this.list.setAttribute("aria-label", "Moves");
    this.emptyNote.hidden = true;
    this.list.append(this.emptyNote);
    this.movesView.append(this.detail, filters, this.list);

    const nav = el("nav", "review-nav");
    nav.setAttribute("aria-label", "Move through the review");
    const tools = el("div", "review-tools");
    this.updateHandsToggle();
    tools.append(this.handsToggle);
    if (this.options.onWatch) {
      const watch = button("btn secondary review-watch", [el("span", "", "▶ "), el("span", "long", "Watch from here"), el("span", "short", "Watch")], () => this.watch());
      watch.setAttribute("aria-label", "Watch the replay from this move");
      watch.title = "Watch the replay from this move";
      tools.append(watch);
    }
    const steps = el("div", "review-steps");
    const prev = button("btn secondary", [el("span", "", "◀"), el("span", "long", " Prev")], () => this.step(-1));
    prev.setAttribute("aria-label", "Previous move");
    prev.title = "Previous move (←)";
    const next = button("btn secondary", [el("span", "long", "Next "), el("span", "", "▶")], () => this.step(1));
    next.setAttribute("aria-label", "Next move");
    next.title = "Next move (→)";
    const nextProblem = button("btn primary review-next-mistake", "Next mistake", () => this.nextProblem());
    nextProblem.title = "Next inaccuracy, mistake or blunder (M)";
    nextProblem.setAttribute("aria-label", "Next mistake");
    if (!this.items.some((i) => PROBLEMS.has(i.decision.grade))) nextProblem.disabled = true;
    steps.append(prev, next, nextProblem);
    nav.append(tools, steps);

    this.panel.append(header, this.summaryView, this.movesView, nav, this.live);
  }

  private buildList(): void {
    for (const hand of this.review.hands) {
      if (hand.decisions.length === 0) continue;
      const group = el("div", "hand-group");
      const title = el("div", "hand-title");
      title.append(el("strong", "", `Hand ${hand.handNumber}`), el("span", "hand-summary", handSummary(hand)));
      group.append(title);
      for (const decision of hand.decisions) {
        const i = this.items.length;
        const row = button("move-row", "", () => {
          this.go(i);
          row.focus({ preventScroll: true });
        });
        const label = el("span", "move-label");
        label.append(...actionLabel(decision.chosen, decision.before));
        row.append(this.badge(decision), el("span", "move-situation", situation(decision)), label);
        if (PROBLEMS.has(decision.grade)) {
          const loss = el("span", "move-loss", `−${decision.loss.toFixed(2)}`);
          loss.title = "Expected points given up";
          row.append(loss);
        }
        group.append(row);
        this.items.push({ decision, hand, row, group });
      }
      this.list.append(group);
    }
  }

  /** Whether a decision's grade is still a first look that the analysis is going back to. */
  private checking(d: DecisionReview): boolean {
    return (d.provisional ?? false) && (this.review.pending ?? false);
  }

  /** The grade mark for a move; one still being checked says so. */
  private badge(d: DecisionReview, withLabel = false): HTMLSpanElement {
    const badge = gradeBadge(d.grade, withLabel);
    if (this.checking(d)) {
      badge.classList.add("checking");
      badge.title = `${GRADE_LABELS[d.grade]} so far: still being checked`;
    }
    return badge;
  }

  private buildSummary(): void {
    const view = this.summaryView;
    const whose = playerPossessive();
    const x = this.extras;

    const top = el("div", "review-summary");
    const acc = el("div", "accuracy");
    acc.append(el("div", "accuracy-value", `${Math.round(this.review.accuracy)}%`), el("div", "accuracy-label", "Accuracy"));
    acc.title = "100% means every move was as good as the best one available. It falls as moves give up more expected points.";
    const counts = el("dl", "grade-counts");
    for (const g of GRADE_ORDER) {
      const row = el("div", "grade-count");
      const name = el("dt", "grade-name");
      const badge = gradeBadge(g);
      badge.querySelector(".sr-only")?.remove();
      name.append(badge, GRADE_LABELS[g]);
      row.append(name, el("dd", "grade-number", String(this.review.counts[g])));
      counts.append(row);
    }
    top.append(acc, counts);
    view.append(top);
    const open = this.items.filter((i) => i.decision.provisional).length;
    if (open > 0 && this.review.pending) {
      const note = el("p", "summary-note summary-checking", `Still checking ${open} close ${open === 1 ? "decision" : "decisions"} (ringed in the move list). ${open === 1 ? "Its grade" : "Their grades"} and the accuracy may shift a little.`);
      note.setAttribute("role", "status");
      view.append(note);
    }

    const stats = el("div", "summary-stats");
    const stat = (label: string, value: string, hint: string) => {
      const box = el("div", "stat");
      box.append(el("div", "stat-value", value), el("div", "stat-label", label));
      box.title = hint;
      return box;
    };
    stats.append(
      stat("Points given up", points(x.total), "Expected points lost against the best move each time, added up over the game."),
      stat("In bidding", points(x.bidding), "Given up on passes, calls and discards."),
      stat("In card play", points(x.play), "Given up on the cards played."),
    );
    view.append(stats);

    this.renderOthers(x.others, this.othersFailed ? "failed" : x.others.length === 0 && this.review.pending ? "pending" : "done");
    view.append(this.othersBox);

    // Key moments: the costliest moves, then the great ones.
    const worst = this.items
      .map((item, i) => ({ item, i }))
      .filter(({ item }) => PROBLEMS.has(item.decision.grade))
      .sort((a, b) => b.item.decision.loss - a.item.decision.loss)
      .slice(0, 5);
    const greats = this.items
      .map((item, i) => ({ item, i }))
      .filter(({ item }) => item.decision.grade === "great")
      .slice(0, 3);
    const moments = el("div", "summary-moments");
    moments.append(el("h3", "", "Key moments"));
    if (worst.length + greats.length === 0) {
      moments.append(el("p", "summary-note", `Nothing stands out: none of ${whose} moves gave up much.`));
    } else {
      if (worst.length === 0) moments.append(el("p", "summary-note", `No inaccuracies, mistakes or blunders in ${whose} game.`));
      const listEl = el("div", "moment-list");
      for (const { item, i } of [...worst, ...greats]) {
        const d = item.decision;
        const label = el("span", "moment-move");
        label.append(...actionLabel(d.chosen, d.before));
        const text = el("span", "moment-text");
        text.append(label, el("span", "moment-where", `Hand ${item.hand.handNumber} · ${situation(d)}`));
        const b = button("moment", [gradeBadge(d.grade), text], () => this.open(i));
        if (PROBLEMS.has(d.grade)) b.append(el("span", "moment-loss", `−${d.loss.toFixed(2)}`));
        else b.append(el("span", "moment-gain", GRADE_LABELS[d.grade]));
        listEl.append(b);
      }
      moments.append(listEl);
    }
    view.append(moments);

    // Hand by hand: what happened, and a bar of the points given up in it.
    const hands = el("div", "summary-hands");
    hands.append(el("h3", "", "Hand by hand"), el("p", "summary-note", "Bars show expected points given up in each hand."));
    const scale = Math.max(0.5, ...x.perHand);
    this.review.hands.forEach((hand, h) => {
      const first = this.items.findIndex((i) => i.hand === hand);
      const lost = x.perHand[h] ?? 0;
      const head = el("span", "handrow-head");
      head.append(el("strong", "", `Hand ${hand.handNumber}`), el("span", "handrow-result", handSummary(hand)));
      const bar = el("span", "handrow-bar");
      const fill = el("span", "handrow-fill");
      fill.style.width = `${Math.min(100, (lost / scale) * 100)}%`;
      const worstGrade = (["blunder", "mistake", "inaccuracy"] as const).find((g) => hand.decisions.some((d) => d.grade === g));
      fill.style.background = worstGrade ? GRADE_COLORS[worstGrade] : GRADE_COLORS.best;
      bar.append(fill);
      const dots = el("span", "handrow-dots");
      dots.setAttribute("aria-hidden", "true");
      for (const d of hand.decisions) {
        if (d.grade === "forced") continue;
        const dot = el("span", "dot");
        dot.style.background = GRADE_COLORS[d.grade];
        dots.append(dot);
      }
      const meter = el("span", "handrow-meter");
      meter.append(bar, el("span", "handrow-value", lost < 0.005 ? "0" : `−${lost.toFixed(2)}`));
      const content = [head, meter, dots];
      if (first < 0) {
        const row = el("div", "handrow");
        row.append(...content);
        hands.append(row);
        return;
      }
      // Open the hand at its costliest move, or its first.
      let target = first;
      this.items.forEach((item, i) => {
        if (item.hand === hand && PROBLEMS.has(item.decision.grade) && item.decision.loss > (PROBLEMS.has(this.items[target]!.decision.grade) ? this.items[target]!.decision.loss : 0)) target = i;
      });
      const row = button("handrow", content, () => this.open(target));
      row.setAttribute("aria-label", `Hand ${hand.handNumber}: ${handSummary(hand)}. Gave up ${points(lost)} points. Open in the review.`);
      hands.append(row);
    });
    view.append(hands);

    const how = el("p", "summary-note summary-how");
    how.textContent = `Every move is judged only on what ${you()} could see at the time, plus what could be worked out from the bidding and the cards already played. Numbers are expected points for ${whose} team in that hand.`;
    view.append(how);
  }

  /**
   * "Accuracy at the table": the player's row, then the other seats. Those
   * are analyzed after the player's own moves, so on a review opened early
   * their rows wait ("…") and are filled in when the rest arrives.
   */
  private renderOthers(others: readonly OtherSeat[], state: "pending" | "done" | "failed"): void {
    const box = this.othersBox;
    box.replaceChildren();
    const waiting = state === "pending";
    const seats: readonly (OtherSeat | { name: string; accuracy: null; lost: null })[] =
      state === "done" ? others : ([2, 1, 3] as const).filter((seat) => seat !== this.review.seat).map((seat) => ({ name: SEAT_NAMES[seat]!, accuracy: null, lost: null }));
    box.hidden = seats.length === 0 || state === "failed";
    if (box.hidden) return;
    box.setAttribute("aria-busy", String(waiting));
    box.append(el("h3", "", "Accuracy at the table"));
    const rows = [{ name: You(), accuracy: this.review.accuracy as number | null, lost: this.extras.total as number | null }, ...seats];
    for (const o of rows) {
      const row = el("div", "other-row");
      const bar = el("span", "other-bar");
      bar.setAttribute("aria-hidden", "true");
      const fill = el("span", "other-fill");
      fill.style.width = `${o.accuracy === null ? 0 : Math.max(0, Math.min(100, o.accuracy))}%`;
      bar.append(fill);
      const lost = el("span", "other-lost", o.lost === null ? "" : `−${points(o.lost)}`);
      lost.title = "Expected points given up over the game";
      const value = el("span", "other-value", o.accuracy === null ? "…" : `${Math.round(o.accuracy)}%`);
      if (o.accuracy === null) {
        row.classList.add("waiting");
        value.setAttribute("aria-label", "Still being worked out");
      }
      row.append(el("span", "other-name", o.name), bar, value, lost);
      box.append(row);
    }
    box.append(
      el(
        "p",
        "summary-note",
        waiting
          ? `Checking the other players' moves… ${playerPossessive().replace(/^y/, "Y")} review is ready now.`
          : "Accuracy, and expected points given up. Everyone is judged on what they could see.",
      ),
    );
  }

  // Navigation

  private matches(d: DecisionReview, filter: Filter): boolean {
    if (filter === "bidding") return isBidding(d);
    if (filter === "play") return !isBidding(d);
    if (filter === "mistakes") return PROBLEMS.has(d.grade);
    return true;
  }

  /** Indexes of the moves the filter shows, in order. */
  private visible(): number[] {
    return this.items.map((_, i) => i).filter((i) => this.matches(this.items[i]!.decision, this.filter));
  }

  private setTab(tab: "summary" | "moves"): void {
    this.tab = tab;
    this.panel.dataset.tab = tab;
    for (const id of ["summary", "moves"] as const) {
      this.tabs[id].setAttribute("aria-selected", String(id === tab));
      this.tabs[id].classList.toggle("selected", id === tab);
    }
    this.summaryView.hidden = tab !== "summary";
    this.movesView.hidden = tab !== "moves";
    if (tab === "moves") this.scrollToRow();
  }

  private setFilter(filter: Filter): void {
    this.filter = filter;
    for (const [id, b] of this.filterButtons) {
      b.classList.toggle("selected", id === filter);
      b.setAttribute("aria-pressed", String(id === filter));
    }
    const shown = new Set(this.visible());
    const groups = new Map<HTMLElement, boolean>();
    this.items.forEach((item, i) => {
      item.row.hidden = !shown.has(i);
      groups.set(item.group, (groups.get(item.group) ?? false) || shown.has(i));
    });
    for (const [group, any] of groups) group.hidden = !any;
    this.emptyNote.hidden = shown.size > 0;
    if (shown.size > 0 && !shown.has(this.index)) {
      // Stay as near as possible: the next shown move, else the last one.
      const list = [...shown];
      this.go(list.find((i) => i > this.index) ?? list.at(-1)!);
    } else this.scrollToRow();
  }

  /** Jumps to a move from the summary, whatever the filter. */
  private open(i: number): void {
    if (!this.matches(this.items[i]!.decision, this.filter)) this.setFilter("all");
    this.setTab("moves");
    this.go(i);
    this.items[i]!.row.focus({ preventScroll: true });
  }

  /** Shows move i in the moves tab. */
  private show(i: number): void {
    if (this.items.length === 0) return;
    if (this.tab !== "moves") this.setTab("moves");
    this.go(i);
  }

  private step(delta: number): void {
    const shown = this.visible();
    if (shown.length === 0) return;
    if (this.tab !== "moves") return this.show(this.index);
    const at = shown.indexOf(this.index);
    const target = at < 0 ? 0 : Math.max(0, Math.min(shown.length - 1, at + delta));
    this.show(shown[target]!);
  }

  /** Jumps to the first shown move of the next or previous hand. */
  private stepHand(delta: number): void {
    const shown = this.visible();
    const current = this.items[this.index];
    if (shown.length === 0 || !current) return;
    if (this.tab !== "moves") return this.show(this.index);
    const firstOf = (hand: HandReview) => shown.find((i) => this.items[i]!.hand === hand);
    if (delta > 0) {
      const next = shown.find((i) => i > this.index && this.items[i]!.hand !== current.hand);
      if (next !== undefined) this.show(next);
      return;
    }
    const start = firstOf(current.hand);
    if (start !== undefined && start < this.index) return this.show(start);
    const before = [...shown].reverse().find((i) => i < this.index && this.items[i]!.hand !== current.hand);
    if (before !== undefined) this.show(firstOf(this.items[before]!.hand) ?? before);
  }

  private nextProblem(): void {
    for (let k = 1; k <= this.items.length; k++) {
      const i = (this.index + k) % this.items.length;
      if (PROBLEMS.has(this.items[i]!.decision.grade)) {
        if (!this.matches(this.items[i]!.decision, this.filter)) this.setFilter("all");
        return this.show(i);
      }
    }
  }

  private go(i: number): void {
    if (this.items.length === 0) {
      this.detail.replaceChildren(el("p", "detail-explain", "There were no decisions to review in this game."));
      return;
    }
    const previous = this.items[this.index]?.row;
    this.index = Math.max(0, Math.min(this.items.length - 1, i));
    const { decision, hand, row } = this.items[this.index]!;
    this.mark(row);
    // Keep keyboard focus on the selected move when it was on another one.
    if (previous && previous !== row && document.activeElement === previous) row.focus({ preventScroll: true });
    this.scrollToRow();
    this.renderDetail(decision, hand);
    this.renderTable(decision);
    this.live.textContent = `Hand ${hand.handNumber}, ${situation(decision)}: ${plain(actionLabel(decision.chosen, decision.before))}. ${GRADE_LABELS[decision.grade]}.`;
  }

  /** Shows which row is the selected move. */
  private mark(row: HTMLButtonElement): void {
    for (const item of this.items) {
      item.row.classList.toggle("selected", item.row === row);
      if (item.row === row) item.row.setAttribute("aria-current", "true");
      else item.row.removeAttribute("aria-current");
    }
  }

  /** Scrolls only the move list (never the page) so the selected row and its hand title show. */
  private scrollToRow(): void {
    const item = this.items[this.index];
    if (!item || this.tab !== "moves" || item.row.hidden) return;
    const list = this.list;
    // On a short screen the whole tab scrolls as one, the move's details first: leave it there.
    if (getComputedStyle(list).overflowY === "visible") return;
    const r = item.row.getBoundingClientRect();
    const l = list.getBoundingClientRect();
    if (l.height === 0) return;
    const title = item.group.querySelector<HTMLElement>(".hand-title");
    const cover = title ? title.offsetHeight : 0;
    if (r.top >= l.top + cover && r.bottom <= l.bottom) return;
    // Put the hand's title at the top when the move still fits under it, else the move just below the title.
    const g = item.group.getBoundingClientRect();
    list.scrollTop += r.bottom - g.top <= l.height ? g.top - l.top : r.top - l.top - cover;
  }

  private toggleHands(): void {
    this.showAll = !this.showAll;
    this.updateHandsToggle();
    const d = this.items[this.index]?.decision;
    if (d) {
      void this.table.sync(this.layout(d.before), { duration: 300 });
      this.detail.querySelector(".options-title")?.replaceChildren(...this.optionsTitle());
    }
  }

  private updateHandsToggle(): void {
    const b = this.handsToggle;
    b.replaceChildren(el("span", "long", this.showAll ? "Hide other hands" : "Show all hands"), el("span", "short", this.showAll ? "Hide hands" : "All hands"));
    b.setAttribute("aria-pressed", String(this.showAll));
    b.setAttribute("aria-label", "Show all hands");
    b.title = this.showAll
      ? `Every hand is face up. Moves are still judged only on what ${you()} could see. (H)`
      : `The table shows only what ${you()} could see. Click to turn every hand face up. (H)`;
  }

  private watch(): void {
    const item = this.items[this.index];
    if (!item || !this.options.onWatch) return;
    this.options.onWatch({ handNumber: item.hand.handNumber, step: item.decision.step });
    this.close();
  }

  // The selected move

  private optionsTitle(): (string | Node)[] {
    return [`Expected points for ${playerPossessive()} team this hand, judged on what ${you()} could see`, this.showAll ? " (not the other hands shown now)" : ""];
  }

  private renderDetail(d: DecisionReview, hand: HandReview): void {
    this.detail.replaceChildren();
    const number = this.index + 1;
    const where = el("div", "detail-where", `Hand ${hand.handNumber} · ${situation(d)}`);
    where.append(el("span", "detail-count", `${number} / ${this.items.length}`));

    const headline = el("div", "detail-headline");
    const chosen = el("span", "detail-move");
    chosen.append(...actionLabel(d.chosen, d.before));
    headline.append(chosen, this.badge(d, true));

    this.detail.append(where, headline);
    if (this.checking(d)) {
      const note = el("p", "detail-checking", "A close one: still being checked on more deals. The grade and numbers may shift a little.");
      note.setAttribute("role", "status");
      this.detail.append(note);
    }
    this.detail.append(this.explain(d));

    if (d.grade !== "forced") {
      const options = el("div", "options");
      const title = el("div", "options-title");
      title.append(...this.optionsTitle());
      options.append(title);
      // The recommended move leads, then the rest from the highest down. Options
      // within the tie margin of the top count as equally good and say so, so a
      // row a hair above the recommended one doesn't read as a contradiction.
      const rank = (v: (typeof d.values)[number]) => (actionEquals(v.action, d.best) ? 2 : actionEquals(v.action, d.chosen) ? 1 : 0);
      const sorted = [...d.values].sort((a, b) => Number(rank(b) === 2) - Number(rank(a) === 2) || b.value - a.value || rank(b) - rank(a));
      const max = Math.max(...sorted.map((v) => Math.abs(v.value)), 0.5);
      const top = Math.max(...sorted.map((v) => v.value));
      const rows = el("ul", "option-list");
      for (const v of sorted) {
        const isChosen = actionEquals(v.action, d.chosen);
        const isBest = actionEquals(v.action, d.best);
        const row = el("li", "option-row");
        if (isChosen) row.classList.add("chosen");
        const name = el("span", "option-name");
        name.append(...actionLabel(v.action, d.before));
        if (isChosen) name.append(el("span", "option-tag yours", playerIsYou() ? "you" : "played"));
        if (isBest) name.append(el("span", "option-tag best", "best"));
        else if (top - v.value < THRESHOLDS.best || v.value >= d.bestValue) {
          const tag = el("span", "option-tag level", "as good");
          tag.title = "Within the margin of error of the best move";
          name.append(tag);
        }
        const bar = el("span", "option-bar");
        bar.setAttribute("aria-hidden", "true");
        const fill = el("span", `option-fill ${v.value < 0 ? "negative" : ""}`);
        fill.style.width = `${(Math.abs(v.value) / max) * 50}%`;
        bar.append(fill);
        const value = el("span", "option-value", signed(v.value));
        value.title = `About ${signed(v.value)} points for ${playerPossessive()} team this hand, on average`;
        row.append(name, bar, value);
        const odds = outcomeParts(v);
        if (odds.length > 0) {
          const line = el("span", "option-odds");
          odds.forEach((o, k) => {
            if (k > 0) line.append(" · ");
            line.append(el("span", `odds-${o.tone}`, `${o.label} ${Math.round(o.share * 100)}%`));
          });
          row.append(line);
        }
        rows.append(row);
      }
      options.append(rows);
      const deals = num(d.deals);
      if (deals !== null && deals > 0) {
        options.append(el("p", "options-note", `Averaged over ${deals} ways the unseen cards could lie, given the bidding and the cards played.`));
      }
      this.detail.append(options);
    }

    {
      const texts = this.facts(d);
      if (texts.length > 0) {
        const ul = el("ul", "detail-reasons");
        for (const t of texts) ul.append(el("li", "", t));
        this.detail.append(ul);
      }
    }

    this.detail.append(this.context(d));

    this.detail.scrollTop = 0;
    this.movesView.scrollTop = 0;
  }

  /** Whose game it is, for the analysis' texts: null when it is the reader's own. */
  private get playerName(): string | null {
    return playerIsYou() ? null : SEAT_NAMES[0]!;
  }

  /** What the player knew that bears on the move, worded for whoever is reading. */
  private facts(d: DecisionReview): string[] {
    try {
      return reasonsFor(observe(d.before, d.seat), d.chosen, d.best, d.values, this.playerName);
    } catch {
      return (d.reasons ?? []).filter((r) => typeof r === "string" && r.trim() !== "");
    }
  }

  /** One or two sentences on what the grade means for this move. */
  private explain(d: DecisionReview): HTMLParagraphElement {
    const p = el("p", "detail-explain");
    const name = (a: Action) => {
      const strong = el("strong");
      strong.append(...actionLabel(a, d.before));
      return strong;
    };
    if (d.grade === "forced") {
      p.textContent = "The only legal move, so there was nothing to decide.";
      return p;
    }
    const others = d.values.filter((v) => !actionEquals(v.action, d.chosen)).sort((a, b) => b.value - a.value);
    const next = others[0];
    if (d.loss < THRESHOLDS.best) {
      const gap = next ? d.chosenValue - next.value : 0;
      const closeOnes = others.filter((v) => Math.abs(v.value - d.chosenValue) < THRESHOLDS.best).length;
      if (d.grade === "great") {
        p.append(`The only good move here. The next best, `, name(next!.action), `, is worth ${gap.toFixed(2)} points less.`);
      } else if (!next) {
        p.textContent = "The best move.";
      } else if (gap >= THRESHOLDS.best) {
        p.append(`The best move. The next best, `, name(next.action), `, is worth ${gap.toFixed(2)} points less.`);
      } else if (gap <= -THRESHOLDS.best) {
        p.append(`As good as the best. `, name(next.action), ` scored a little higher, but the difference is within the noise of the estimate.`);
      } else if (closeOnes === others.length) {
        p.textContent = others.length === 1 ? "Both options are worth the same here." : "Every option is worth about the same here, so any of them is fine.";
      } else {
        p.append(`The best move, level with `, name(next.action), `. `, closeOnes === 1 ? "The rest are worse." : `${closeOnes} options tie for best.`);
      }
      return p;
    }
    const raw = Math.max(0, d.bestValue - d.chosenValue);
    const margin = num(d.lossError);
    p.append(`Gave up about ${d.loss.toFixed(2)} expected points`, margin !== null && margin >= 0.01 ? ` (give or take ${margin.toFixed(2)})` : "", `. Better: `, name(d.best), ".");
    if (raw - d.loss > 0.05) p.append(` The numbers below differ by ${raw.toFixed(2)}; part of that is treated as noise in the estimate.`);
    let insight: string | null = null;
    try {
      insight = insightFor(observe(d.before, d.seat), d.chosen, d.best, d.values, this.playerName);
    } catch {
      // An older review may lack what this needs; the numbers still stand.
    }
    if (insight) p.append(" ", el("span", "detail-insight", insight));
    return p;
  }

  /** What the player knew: the bidding so far, the upcard, trump, and the cards already played. */
  private context(d: DecisionReview): HTMLElement {
    const s = d.before;
    const box = el("div", "detail-context");
    const line = (label: string, content: (string | Node)[]) => {
      const row = el("div", "ctx-row");
      const body = el("span", "ctx-body");
      body.append(...content);
      row.append(el("span", "ctx-label", label), body);
      box.append(row);
    };
    const seatName = (seat: Seat) => SEAT_NAMES[seat]!;

    // The upcard: still up, turned down, or in the dealer's hand.
    const orderedBy = s.log.find((e) => e.action.type === "orderUp");
    const pickedUp = orderedBy !== undefined && s.sittingOut !== s.dealer;
    const up: (string | Node)[] = [...cardLabel(s.upcard)];
    if (s.phase === "bid1") up.push(` turned up · ${seatName(s.dealer)} ${verb(s.dealer, "deal", "deals")}`);
    else if (pickedUp) up.push(` picked up by ${s.dealer === 0 && playerIsYou() ? "you" : seatName(s.dealer)} (dealer)`);
    else if (orderedBy) up.push(` ordered up · ${seatName(s.dealer)} (dealer) sits out`);
    else up.push(` turned down · ${seatName(s.dealer)} ${verb(s.dealer, "deal", "deals")}`);
    line("Upcard", up);

    // Bids so far, by round.
    const bids = s.log.filter((e) => e.action.type === "pass" || e.action.type === "orderUp" || e.action.type === "callTrump");
    const chip = (e: (typeof bids)[number]) => {
      const c = el("span", `bid-chip ${e.action.type === "pass" ? "pass" : "call"}`);
      c.append(`${seatName(e.seat)} `);
      const alone = "alone" in e.action && e.action.alone ? " alone" : "";
      if (e.action.type === "pass") c.append(verb(e.seat, "pass", "passes"));
      else if (e.action.type === "orderUp") c.append(e.seat === s.dealer ? verb(e.seat, "pick it up", "picks it up") : verb(e.seat, "order it up", "orders it up"), alone);
      else if (e.action.type === "callTrump") c.append(verb(e.seat, "call ", "calls "), suitSpan(e.action.suit), alone);
      return c;
    };
    const rounds = [bids.slice(0, 4), bids.slice(4)];
    // A call inside the first four bids ends round 1, so nothing spills into round 2.
    rounds.forEach((round, r) => {
      if (round.length > 0) line(`Round ${r + 1}`, round.map(chip));
    });
    if (bids.length === 0) line("Round 1", [`${You()} ${verb(0, "are", "is")} first to speak`]);

    if (s.trump && s.maker !== null && s.phase === "play") {
      line("Trump", [suitSpan(s.trump), ` ${SUIT_NAMES[s.trump]}, called by ${s.maker === 0 && playerIsYou() ? "you" : seatName(s.maker)}${s.alone ? ", alone" : ""}`]);
    }
    if (s.phase === "play" && s.discarded && s.dealer === this.human) {
      line("Discarded", [...cardLabel(s.discarded), ` (only ${you()} know${playerIsYou() ? "" : "s"} this)`]);
    }

    // Tricks already played: face down on the table now, but seen when they were played.
    if (s.tricks.length > 0) {
      const seen = el("details", "ctx-played");
      const cards = s.tricks.reduce((n, t) => n + t.plays.length, 0);
      seen.append(el("summary", "", `Cards played so far (${cards})`));
      s.tricks.forEach((t, k) => {
        const row = el("div", "played-trick");
        row.append(el("span", "ctx-label", `Trick ${k + 1}`));
        const body = el("span", "ctx-body");
        t.plays.forEach((p, j) => {
          const play = el("span", p.seat === t.winner ? "played won" : "played");
          play.append(`${seatName(p.seat)} `, ...cardLabel(p.card));
          if (p.seat === t.winner) play.title = `${seatName(p.seat)} won the trick`;
          body.append(play, j < t.plays.length - 1 ? " · " : "");
        });
        row.append(body);
        seen.append(row);
      });
      seen.open = ReviewView.playedOpen;
      seen.addEventListener("toggle", () => (ReviewView.playedOpen = seen.open));
      box.append(seen);
    }
    return box;
  }

  /** Whether "Cards played so far" stays open from move to move. */
  private static playedOpen = false;

  // The table

  /**
   * The table at a decision. Unless every hand is shown, only what the player
   * could see is face up: their cards, the trick in play, and the upcard,
   * whether still on the kitty, turned down, or in the dealer's hand.
   */
  private layout(s: HandState): Map<string, Placement> {
    const hand = this.table.handFrame();
    const out = layoutTable(s, this.human, { hand, revealAll: this.showAll });
    if (this.showAll) return clearKitty(out, s, true);
    const key = cardKey(s.upcard);
    const dealerHolds = s.hands[s.dealer]!.some((c) => cardEquals(c, s.upcard));
    const played = s.tricks.some((t) => t.plays.some((p) => cardEquals(p.card, s.upcard))) || (s.trick?.plays.some((p) => cardEquals(p.card, s.upcard)) ?? false);
    if (played) return out;
    if (dealerHolds) {
      // Everyone saw the dealer take it: face up in their fan until it is played.
      if (s.dealer === this.human || s.sittingOut === s.dealer) return out;
      const at = out.get(key);
      if (at) {
        const position = at.position.clone();
        position.y += 0.03;
        const quaternion = new THREE.Quaternion()
          .setFromAxisAngle(new THREE.Vector3(0, 1, 0), SEAT_YAW[s.dealer]!)
          .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2));
        out.set(key, { ...at, position, quaternion });
      }
      return out;
    }
    // Turned down: everyone saw it, so it stays face up on the kitty. Unless it was the dealer's own discard.
    if (s.discarded && cardEquals(s.discarded, s.upcard)) return out;
    const open = layoutTable(s, this.human, { hand, revealAll: true }).get(key);
    if (open) out.set(key, open);
    return clearKitty(out, s, true);
  }

  private renderTable(d: DecisionReview): void {
    const s = d.before;
    const scores = this.scoresBefore(d);
    this.hud.setScores(scores);
    this.hud.setDealer(s.dealer);
    this.hud.setTurn(s.turn);
    this.hud.setTrump(s.trump, s.maker, s.alone);
    this.hud.setSittingOut(s.phase === "play" ? s.sittingOut : null);
    if (s.phase === "play") {
      const tricks = [0, 0];
      for (const t of s.tricks) tricks[teamOf(t.winner!)]!++;
      this.hud.setTricks(tricks);
    } else this.hud.setTricks(null);

    // What each player has said so far, while the bidding is still going on.
    this.hud.clearBids();
    if (s.phase !== "play") {
      for (const e of s.log) {
        if (e.action.type === "pass" || e.action.type === "orderUp" || e.action.type === "callTrump") {
          this.hud.showBid(e.seat, bidLabel(e.action, e.seat === s.dealer));
        }
      }
    }

    const highlights = new Map<string, number>();
    const best = d.best;
    if ((best.type === "play" || best.type === "discard") && d.grade !== "forced") highlights.set(cardKey(best.card), 0x2f8f2f);
    if ((d.chosen.type === "play" || d.chosen.type === "discard") && PROBLEMS.has(d.grade)) {
      highlights.set(cardKey(d.chosen.card), parseInt(GRADE_COLORS[d.grade].slice(1), 16));
    }
    this.table.setHighlights(highlights);
    void this.table.sync(this.layout(s), { duration: 300 });
  }

  /** The match score when this decision's hand was dealt. */
  private scoresBefore(d: DecisionReview): number[] {
    const scores = [0, 0];
    for (const hand of this.review.hands) {
      if (hand.decisions.includes(d)) break;
      const r = hand.end.result;
      if (r?.kind === "played") scores[r.scoringTeam]! += r.points;
    }
    return scores;
  }

  /** Re-lays the current position instantly, e.g. after a resize. */
  relayout(): void {
    const d = this.items[this.index]?.decision;
    if (d) void this.table.sync(this.layout(d.before), { instant: true });
    this.scrollToRow();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    window.removeEventListener("keydown", this.keyHandler);
    this.panel.remove();
    document.body.classList.remove("reviewing");
    this.table.setHighlights(new Map());
    this.hud.clearBids();
    this.table.resize();
    this.onClose();
  }
}
