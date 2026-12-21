import { type DecisionReview, GRADE_LABELS, type GameReview, type Grade, type HandReview } from "../analysis/analyze";
import { type Card, cardKey } from "../engine/cards";
import { type Action, type HandState, type Seat, actionEquals, teamOf } from "../engine/hand";
import { layoutTable } from "../table/layout";
import type { Table3D } from "../table/scene";
import { type Hud, SEAT_NAMES, SUIT_NAMES, TEAM_NAMES, playerIsYou, playerPossessive, suitSpan, verb } from "./hud";

/** The post-game review: accuracy summary, your decisions, and the table at each one. */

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

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function gradeBadge(grade: Grade, withLabel = false): HTMLSpanElement {
  const badge = el("span", `grade grade-${grade}`);
  badge.style.setProperty("--grade", GRADE_COLORS[grade]);
  badge.append(el("span", "grade-glyph", GRADE_GLYPHS[grade]));
  if (withLabel) badge.append(el("span", "grade-label", GRADE_LABELS[grade]));
  badge.title = GRADE_LABELS[grade];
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

function situation(d: DecisionReview): string {
  const s = d.before;
  switch (s.phase) {
    case "bid1":
      return "Bidding, round 1";
    case "bid2":
      return "Bidding, round 2";
    case "discard":
      return playerIsYou() ? "Your discard" : `${SEAT_NAMES[0]}'s discard`;
    default: {
      const trick = s.tricks.length + 1;
      return s.trick!.plays.length === 0 ? `Trick ${trick}, ${playerIsYou() ? "you" : SEAT_NAMES[0]} ${verb(0, "lead", "leads")}` : `Trick ${trick}`;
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

export class ReviewView {
  private readonly panel = el("aside", "review-panel");
  private readonly detail = el("section", "review-detail");
  private readonly items: { decision: DecisionReview; hand: HandReview; row: HTMLButtonElement }[] = [];
  private index = 0;
  private readonly keyHandler = (e: KeyboardEvent) => {
    if (e.key === "ArrowRight" || e.key === "ArrowDown") this.go(this.index + 1);
    else if (e.key === "ArrowLeft" || e.key === "ArrowUp") this.go(this.index - 1);
    else if (e.key === "Escape") this.close();
    else return;
    e.preventDefault();
  };

  constructor(
    private readonly review: GameReview,
    private readonly table: Table3D,
    private readonly hud: Hud,
    private readonly human: Seat,
    private readonly onClose: () => void,
  ) {
    this.build();
    document.body.classList.add("reviewing");
    document.body.append(this.panel);
    this.table.resize();
    window.addEventListener("keydown", this.keyHandler);
    const firstProblem = this.items.findIndex((i) => PROBLEMS.has(i.decision.grade));
    this.go(firstProblem >= 0 ? firstProblem : 0);
  }

  private build(): void {
    const header = el("header", "review-header");
    header.append(el("h2", "", "Game review"));
    const close = el("button", "btn secondary", "Done");
    close.addEventListener("click", () => this.close());
    header.append(close);

    const summary = el("section", "review-summary");
    const acc = el("div", "accuracy");
    acc.append(el("div", "accuracy-value", `${Math.round(this.review.accuracy)}%`), el("div", "accuracy-label", "Accuracy"));
    const counts = el("div", "grade-counts");
    for (const g of GRADE_ORDER) {
      const row = el("div", "grade-count");
      row.append(gradeBadge(g), el("span", "grade-name", GRADE_LABELS[g]), el("span", "grade-number", String(this.review.counts[g])));
      counts.append(row);
    }
    summary.append(acc, counts);

    const list = el("section", "review-list");
    for (const hand of this.review.hands) {
      if (hand.decisions.length === 0) continue;
      const group = el("div", "hand-group");
      const title = el("div", "hand-title");
      title.append(el("strong", "", `Hand ${hand.handNumber}`), el("span", "hand-summary", handSummary(hand)));
      group.append(title);
      for (const decision of hand.decisions) {
        const row = el("button", "move-row");
        const i = this.items.length;
        row.addEventListener("click", () => this.go(i));
        const label = el("span", "move-label");
        label.append(...actionLabel(decision.chosen, decision.before));
        row.append(gradeBadge(decision.grade), el("span", "move-situation", situation(decision)), label);
        group.append(row);
        this.items.push({ decision, hand, row });
      }
      list.append(group);
    }

    const nav = el("nav", "review-nav");
    const prev = el("button", "btn secondary", "◀ Prev");
    prev.addEventListener("click", () => this.go(this.index - 1));
    const next = el("button", "btn secondary", "Next ▶");
    next.addEventListener("click", () => this.go(this.index + 1));
    const nextProblem = el("button", "btn primary", "Next mistake");
    nextProblem.addEventListener("click", () => this.nextProblem());
    nav.append(prev, next, nextProblem);

    this.panel.append(header, summary, this.detail, nav, list);
  }

  private nextProblem(): void {
    for (let k = 1; k <= this.items.length; k++) {
      const i = (this.index + k) % this.items.length;
      if (PROBLEMS.has(this.items[i]!.decision.grade)) return this.go(i);
    }
  }

  private go(i: number): void {
    if (this.items.length === 0) return;
    this.index = Math.max(0, Math.min(this.items.length - 1, i));
    const { decision, hand, row } = this.items[this.index]!;
    for (const item of this.items) item.row.classList.toggle("selected", item.row === row);
    // Scroll only the move list, never the whole page or panel.
    const list = row.closest(".review-list") as HTMLElement | null;
    if (list) {
      const r = row.getBoundingClientRect();
      const l = list.getBoundingClientRect();
      if (r.top < l.top || r.bottom > l.bottom) list.scrollTop += r.top - l.top - (l.height - r.height) / 2;
    }
    this.renderDetail(decision, hand);
    this.renderTable(decision);
  }

  private renderDetail(d: DecisionReview, hand: HandReview): void {
    this.detail.replaceChildren();
    const where = el("div", "detail-where", `Hand ${hand.handNumber} · ${situation(d)}`);

    const headline = el("div", "detail-headline");
    const chosen = el("span", "detail-move");
    chosen.append(...actionLabel(d.chosen, d.before));
    headline.append(chosen, gradeBadge(d.grade, true));

    const explain = el("p", "detail-explain");
    if (d.grade === "forced") explain.textContent = "This was the only legal move.";
    else if (d.loss < 0.03) {
      explain.textContent = d.grade === "great" ? "The best move by a clear margin. Every other option was much worse." : "As good as any other option.";
    } else {
      explain.append(`Cost about ${Math.max(0, d.bestValue - d.chosenValue).toFixed(2)} points on average. Better: `);
      const better = el("strong");
      better.append(...actionLabel(d.best, d.before));
      explain.append(better, ".");
    }

    this.detail.append(where, headline, explain);

    if (d.grade !== "forced") {
      const options = el("div", "options");
      options.append(el("div", "options-title", `Expected points for ${playerPossessive()} team, from what ${playerIsYou() ? "you" : SEAT_NAMES[0]} could see`));
      // Highest first; among equal values, the recommended move leads.
      const rank = (v: (typeof d.values)[number]) => (actionEquals(v.action, d.best) ? 1 : 0);
      const sorted = [...d.values].sort((a, b) => b.value - a.value || rank(b) - rank(a));
      const max = Math.max(...sorted.map((v) => Math.abs(v.value)), 0.5);
      for (const v of sorted) {
        const row = el("div", "option-row");
        if (actionEquals(v.action, d.chosen)) row.classList.add("chosen");
        const name = el("span", "option-name");
        name.append(...actionLabel(v.action, d.before));
        const bar = el("span", "option-bar");
        const fill = el("span", `option-fill ${v.value < 0 ? "negative" : ""}`);
        fill.style.width = `${(Math.abs(v.value) / max) * 50}%`;
        bar.append(fill);
        row.append(name, bar, el("span", "option-value", signed(v.value)));
        options.append(row);
      }
      this.detail.append(options);
    }
  }

  private renderTable(d: DecisionReview): void {
    const s = d.before;
    const scores = this.scoresBefore(d);
    this.hud.setScores(scores);
    this.hud.setDealer(s.dealer);
    this.hud.setTurn(s.turn);
    this.hud.setTrump(s.trump, s.maker, s.alone);
    this.hud.setSittingOut(s.phase === "play" ? s.sittingOut : null);
    this.hud.clearBids();
    if (s.phase === "play") {
      const tricks = [0, 0];
      for (const t of s.tricks) tricks[teamOf(t.winner!)]!++;
      this.hud.setTricks(tricks);
    } else this.hud.setTricks(null);

    const highlights = new Map<string, number>();
    const best = d.best;
    if ((best.type === "play" || best.type === "discard") && d.grade !== "forced") highlights.set(cardKey(best.card), 0x2f8f2f);
    if ((d.chosen.type === "play" || d.chosen.type === "discard") && PROBLEMS.has(d.grade)) {
      highlights.set(cardKey(d.chosen.card), parseInt(GRADE_COLORS[d.grade].slice(1), 16));
    }
    this.table.setHighlights(highlights);
    void this.table.sync(layoutTable(s, this.human, { hand: this.table.handFrame(), revealAll: true }), { duration: 300 });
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
    if (d) void this.table.sync(layoutTable(d.before, this.human, { hand: this.table.handFrame(), revealAll: true }), { instant: true });
  }

  close(): void {
    window.removeEventListener("keydown", this.keyHandler);
    this.panel.remove();
    document.body.classList.remove("reviewing");
    this.table.setHighlights(new Map());
    this.table.resize();
    this.onClose();
  }
}
