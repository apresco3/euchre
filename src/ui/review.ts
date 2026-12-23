import type { FeedbackStart } from "../launch/feedbackSheet";
import { moveRef, moveWords } from "../launch/reviewRef";
import "./review.css";
import { type DecisionReview, GREAT_GAP, GRADE_LABELS, type GameReview, type Grade, type HandReview, THRESHOLDS, latestReview, nextReview, showsWinChance } from "../analysis/analyze";
import { insightFor, reasonsFor, scoreInsight } from "../analysis/reasons";
import { observe } from "../engine/view";
import { type Card, cardKey } from "../engine/cards";
import { type Action, type HandState, type Seat, actionEquals, teamOf } from "../engine/hand";
import type { ActionValue, Outcomes } from "../ai/search";
import type { CardMarker, Table3D } from "../table/scene";
import { type Hud, SEAT_NAMES, SUIT_NAMES, SUIT_SYMBOLS, TEAM_NAMES, playerIsYou, playerPossessive, suitSpan, verb } from "./hud";
import { placeNote, placeShown } from "./seatPlace";
import { DEAL_PLAYOUTS, splitLuck } from "../analysis/luck";
import { RATE_MAX, RATE_MIN } from "../analysis/scoreScale";
import { bestStreak, coachFor } from "./reviewCoach";
import { type LuckVoice, luckSection, luckWaiting } from "./reviewLuck";
import { celebrate, countUp, popIn } from "./reviewFx";
import { SpotTable, clearKitty, sameCall, seenLayout, showSpotHud, verdictHead, verdictOf } from "./spot";
import { forkIcon, stepAside } from "./whatIf";
import { skippedNote } from "./skipText";

export { clearKitty };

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

/** The green a best card is marked out in on the table. */
export const MARK_BEST = 0x74d455;

const GRADE_ORDER: Grade[] = ["great", "best", "good", "inaccuracy", "mistake", "blunder"];
const PROBLEMS = new Set<Grade>(["inaccuracy", "mistake", "blunder"]);

/** A decision's place in the match: the hand (numbered from 1) and the index of the action in that hand's log. */
export interface ReviewSpot {
  readonly handNumber: number;
  readonly step: number;
}

/**
 * What the reader has set in the review. The caller keeps it so the settings last when the review is
 * closed and opened again (as "Watch from here" does); the review reads it once and writes changes back.
 */
export interface ReviewUi {
  /** Whose moves the Moves tab lists. */
  seat?: Seat;
  /** Every hand face up on the table. */
  showAll?: boolean;
  filter?: Filter;
}

export interface ReviewOptions {
  /** The score the game started at, by team, for one brought in part-way. */
  readonly startScores?: readonly [number, number];
  /** The game as it may be sent with a message about its review (gameNote in ui/share.ts); null where it isn't offered. */
  readonly game?: string | null;
  /** Open on this decision instead of the summary. */
  readonly startAt?: ReviewSpot | null;
  /** The reader's settings from the last time this review was open, kept up to date. */
  readonly ui?: ReviewUi;
  /**
   * Adds a "Watch from here" button. Called with the decision on screen just
   * before the review closes itself, so the caller can open the replay there.
   */
  readonly onWatch?: (spot: ReviewSpot) => void;
  /**
   * What one of the table's bots would have done in the player's place at a
   * decision (the same search the bots played the game with), and the name of
   * their level. Shown with each move when given.
   */
  readonly botMove?: (hand: HandReview, decision: DecisionReview) => Promise<Action>;
  readonly botLevel?: string;
  /** Whether the bots of this game played to the match score, or every hand for its points. */
  readonly botsToScore?: boolean;
  /**
   * Adds "Open in the Hand lab" to a decision. Called with it just before the review closes itself, so
   * the caller can open the lab on that position (what the player could see, and the score).
   */
  readonly onLab?: (hand: HandReview, decision: DecisionReview) => void;
  /**
   * Adds "Play it out from here" to the player's own moves (and to a move just retried, which is then
   * the move the playout opens with). The review steps aside while the hand is played on and comes
   * back as it was; the promise says whether it is to close instead (see ui/whatIf.ts).
   */
  readonly playOut?: (spot: ReviewSpot, first: Action | null) => Promise<boolean>;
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

/**
 * The "again" mark at the start of a button (Try again, Retry, Play again): drawn, because the
 * arrow character comes out of most fonts small and thin beside the button's words.
 */
export function againIcon(): HTMLSpanElement {
  const icon = el("span", "again-icon");
  icon.setAttribute("aria-hidden", "true");
  icon.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 4v6h-6"/><path d="M19.4 15a8 8 0 1 1-1.9-8.3L21 10"/></svg>';
  return icon;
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

/** Whether a seat is the person reading. */
const isYou = (seat: Seat) => seat === 0 && playerIsYou();
/** "you" / "Partner": the seat whose move is on screen, in running text. */
const subj = (seat: Seat) => (isYou(seat) ? "you" : SEAT_NAMES[seat]!);
const Subj = (seat: Seat) => (isYou(seat) ? "You" : SEAT_NAMES[seat]!);
/** "your" / "Partner's". */
/** Whether the online part, which takes the messages, is built in. */
declare const __ONLINE__: boolean;

const poss = (seat: Seat) => (isYou(seat) ? "your" : `${SEAT_NAMES[seat]!}'s`);
const capitalPoss = (seat: Seat) => (isYou(seat) ? "Your" : `${SEAT_NAMES[seat]!}'s`);

/** The seats in the order they are offered: the player, their partner, then the opponents. */
const SEAT_ORDER: readonly Seat[] = [0, 2, 1, 3];

/** One seat's decisions in a hand: the reviewed player's own, or another seat's where the analysis covered it. */
/** The mark on a hand that was not simply played: the moves made for the player are not graded as theirs. */
function skippedTag(skip: NonNullable<HandReview["skipped"]>): HTMLElement {
  const tag = el("span", "hand-skipped", skip.how === "retry" || skip.how === "redo" ? "Replayed" : "Skipped");
  tag.title = skippedNote(skip);
  return tag;
}

function decisionsOf(hand: HandReview, seat: Seat, own: Seat): readonly DecisionReview[] {
  return seat === own ? hand.decisions : (hand.others ?? []).filter((d) => d.seat === seat);
}

/**
 * The analysis words its facts for the deciding player and calls the others by compass point. For a seat
 * other than the player's, this puts them in the table's names: "Partner's partner" is you, North is Partner.
 */
function reword(text: string, seat: Seat): string {
  if (seat === 0) return text;
  const name = SEAT_NAMES[seat]!;
  const partner = ((seat + 2) % 4) as Seat;
  let out = text.split(`${name}'s partner's`).join(poss(partner)).split(`${name}'s partner`).join(subj(partner));
  out = out.replace(/\bSouth's/g, poss(0)).replace(/\bSouth\b/g, subj(0)).replace(/\bNorth\b/g, SEAT_NAMES[2]!);
  if (playerIsYou()) out = out.replace(/\b([Yy])ou is\b/g, "$1ou are").replace(/\b([Yy])ou has(n't)?(?![\w'])/g, "$1ou have$2");
  out = out.replace(/^you/, "You").replace(/([.:] )you\b/g, "$1You");
  // "You picked up the A♠ and hasn't played it".
  return playerIsYou() && out.startsWith("You ") ? out.replace(" and hasn't ", " and haven't ") : out;
}

export function situation(d: DecisionReview, place = false): string {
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
      return s.trick!.plays.length === 0 ? `Trick ${trick}, ${subj(d.seat)}${place ? placeNote(s.dealer, d.seat) : ""} ${verb(d.seat, "lead", "leads")}` : `Trick ${trick}`;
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

export const signed = (v: number) => (v >= 0 ? "+" : "−") + Math.abs(v).toFixed(2);
const points = (v: number) => (Math.abs(v) < 0.005 ? "0" : v.toFixed(2));
const isBidding = (d: DecisionReview) => d.before.phase !== "play";

/**
 * Whether a move's figures are shown as chances of winning the game: where the match score changed the verdict, and
 * wherever the graded figure of any option is visibly not its plain expected points (late in a game the grade's
 * points are win chance at the going rate, and can be figures no hand could score). Everywhere else the figure
 * shown is the expected points, to within the review's own tie line.
 */
export const byScore = (d: DecisionReview) => showsWinChance(d);
/** What a flagged move gave up, as it is listed beside the move: win chance where the figures are win chances, else points. */
export const lossShown = (d: DecisionReview) => (byScore(d) ? `−${winLost(d)}` : `−${d.loss.toFixed(2)}`);
/** What that figure is, for a hover. */
export const lossHint = (d: DecisionReview) => (byScore(d) ? "Chance of winning the game given up against the best move" : "Expected points given up against the best move");
/** A chance of winning the game as it is listed: "73.4%". */
export const winShown = (win: number) => `${(100 * win).toFixed(1)}%`;
/** One option's chance of winning the game, where the review has it. */
export const winOf = (d: DecisionReview, action: Action): number | null => num(d.values.find((v) => actionEquals(v.action, action))?.win);
/** The gap between two listed win chances, as the difference of the figures shown (so the list adds up to it). */
export function winGap(a: number, b: number): string {
  return `${(Math.abs(Math.round(1000 * a) - Math.round(1000 * b)) / 10).toFixed(1)}%`;
}
/** The win chance a move gave up against the best one, from the figures listed; from the review's own figure where an option has none. */
export function winLost(d: DecisionReview): string {
  const [best, chosen] = [winOf(d, d.best), winOf(d, d.chosen)];
  return best !== null && chosen !== null ? winGap(best, chosen) : winShown(d.match?.winLoss ?? 0);
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

type Tone = "bad" | "ok" | "good";

/**
 * How a hand can end after an option, from the deciding team's side, in the order they are listed.
 * A share follows each ("Loner 4 pts 34%"): a label that counts points says "pt", so that two figures never run together.
 */
const OUTCOME_LABELS: readonly { key: keyof Outcomes; label: string; tone: Tone }[] = [
  { key: "euchred", label: "Euchred", tone: "bad" },
  { key: "makerOne", label: "1 pt", tone: "ok" },
  { key: "march", label: "March", tone: "good" },
  { key: "loner", label: "Loner 4 pts", tone: "good" },
  { key: "oppEuchred", label: "Euchre them", tone: "good" },
  { key: "oppOne", label: "They make 1 pt", tone: "ok" },
  { key: "oppMarch", label: "They march", tone: "bad" },
  { key: "oppLoner", label: "Their loner 4 pts", tone: "bad" },
];

interface Odds {
  readonly label: string;
  readonly share: number;
  readonly tone: Tone;
}

/** The four outcomes where the deciding team named trump; the rest are hands the opponents called. */
const OWN_CALL = new Set<keyof Outcomes>(["euchred", "makerOne", "march", "loner"]);

/**
 * Outcome odds for one option, e.g. "Euchred 34%", split by which side ends
 * up naming trump (after a pass it can be either); empty when the analysis gave none.
 */
function outcomeParts(value: ActionValue): { own: Odds[]; theirs: Odds[]; thrownIn: number } {
  const o = value.outcomes;
  const own: Odds[] = [];
  const theirs: Odds[] = [];
  if (!o) return { own, theirs, thrownIn: 0 };
  let rest = 1;
  for (const { key, label, tone } of OUTCOME_LABELS) {
    const share = num(o[key]);
    if (share === null) continue;
    rest -= share;
    if (share >= 0.005) (OWN_CALL.has(key) ? own : theirs).push({ label, share, tone });
  }
  return { own, theirs, thrownIn: rest >= 0.005 ? rest : 0 };
}

const percent = (share: number) => `${Math.round(share * 100)}%`;

/** The odds line under an option. When either side may still name trump, each side's hands get their own line. */
function oddsLines(value: ActionValue, team: number): HTMLSpanElement[] {
  const { own, theirs, thrownIn } = outcomeParts(value);
  const list = (odds: readonly Odds[], lead = "") => {
    const line = el("span", "option-odds");
    if (lead) line.append(el("span", "odds-lead", lead));
    odds.forEach((o, k) => {
      if (k > 0) line.append(" · ");
      line.append(el("span", `odds-${o.tone}`, `${o.label} ${percent(o.share)}`));
    });
    return line;
  };
  const sum = (odds: readonly Odds[]) => odds.reduce((n, o) => n + o.share, 0);
  if (own.length > 0 && theirs.length > 0) {
    const lines = [list(own, `${TEAM_NAMES[team]} call ${percent(sum(own))}: `), list(theirs, `${TEAM_NAMES[1 - team]} call ${percent(sum(theirs))}: `)];
    if (thrownIn > 0) lines.push(list([{ label: "Thrown in", share: thrownIn, tone: "ok" }]));
    return lines;
  }
  const all = [...own, ...theirs, ...(thrownIn > 0 ? [{ label: "Thrown in", share: thrownIn, tone: "ok" as Tone }] : [])];
  return all.length > 0 ? [list(all)] : [];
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

export type Filter = "all" | "bidding" | "play" | "mistakes";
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

/** One of the player's moves with the hand it was made in. */
interface OwnMove {
  readonly decision: DecisionReview;
  readonly hand: HandReview;
}

/**
 * "Retry": the player's inaccuracies, mistakes and blunders put back on the table one at a time, to be
 * played again. The answer is judged from the values the review already has for every option.
 */
interface Retry {
  /** The moves to try again, in the order they were made. */
  readonly queue: readonly OwnMove[];
  at: number;
  /** Waiting for a move, a move just judged, or the best move laid out. */
  state: "asking" | "answered" | "shown";
  picked: Action | null;
  /** Moves tried at this spot so far. */
  tries: number;
  /** Per spot: whether the first move tried was the best (null until one is tried). */
  readonly firstTry: (boolean | null)[];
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
  /** The accuracy figure on the summary, counted up once when the summary is first on screen. */
  private accuracyFigure: HTMLElement | null = null;
  private countedUp = false;
  /** Moves whose grade mark has already had its pop (seat and place), so a fuller review never replays it. */
  private readonly popped = new Set<string>();
  /** The reviewed player's own moves, which the summary is about whoever's moves are listed. */
  private readonly own: OwnMove[] = [];
  /** The retry under way, if any: it owns the table and the panel until it is left. */
  private retry: Retry | null = null;
  /** The position the table last showed, kept for a seat that has no moves listed yet. */
  private onTable: HandState | null = null;
  /** The table and the bid prompt while a spot is being retried. */
  private readonly spot: SpotTable;
  private readonly retryView = el("section", "review-retry");
  /** A fuller version of the review that arrived during a retry; swapped in when the retry is left. */
  private deferred: { review: GameReview; failed: boolean } | null = null;
  /** Stepped aside for a playout (see playOut): the table isn't this review's until it is back. */
  private aside = false;
  /** Whose moves the Moves tab lists and the table is seen through. */
  private seat: Seat;
  private readonly seatButtons = new Map<Seat, HTMLButtonElement>();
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
    if (this.retry) {
      // The bid prompt has the bid keys (P, O, the suits, A); these are the rest.
      if (e.repeat) return;
      if (key === "Escape") this.exitRetry();
      else if (key === "r") this.retryAgain();
      else if (key === "b") this.showBest();
      else if (key === "n" || key === "ArrowRight") this.retryStep(1);
      else if (key === "ArrowLeft") this.retryStep(-1);
      else if (key === "p" && this.retry.state !== "asking") this.playOutRetry();
      else if (key >= "1" && key <= "6" && key.length === 1) this.retryPickIndex(Number(key) - 1);
      else return;
      e.preventDefault();
      return;
    }
    if (key === "ArrowRight") this.step(1);
    else if (key === "ArrowLeft") this.step(-1);
    else if (key === "ArrowDown") this.stepHand(1);
    else if (key === "ArrowUp") this.stepHand(-1);
    else if (key === "m") this.nextProblem();
    else if (key === "h") this.toggleHands();
    else if (key === "r") this.startRetry(this.tab === "moves" ? this.items[this.index]?.decision : undefined);
    else if (key === "p" && this.tab === "moves" && this.items[this.index]) this.playOut(this.items[this.index]!.decision, this.items[this.index]!.hand);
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
    this.spot = new SpotTable(table, hud, human);
    this.spot.dock(this.panel);
    this.extras = extras(this.review);
    const ui = options.ui;
    this.seat = ui?.seat ?? human;
    this.showAll = ui?.showAll ?? false;
    // A move asked for by its place may be another seat's than the one last looked at.
    const at = options.startAt;
    const has = (seat: Seat) => at != null && this.review.hands.some((h) => h.handNumber === at.handNumber && decisionsOf(h, seat, human).some((d) => d.step === at.step));
    if (at && !has(this.seat)) this.seat = SEAT_ORDER.find(has) ?? this.seat;
    this.tabs = {
      summary: button("review-tab", "Summary", () => this.pickTab("summary")),
      moves: button("review-tab", "Moves", () => this.pickTab("moves")),
    };
    this.handsToggle = button("btn secondary review-hands", "", () => this.toggleHands());
    this.build();
    document.body.classList.add("reviewing");
    document.body.append(this.panel);
    this.table.resize();
    window.addEventListener("keydown", this.keyHandler);

    const start = at ? this.items.findIndex((i) => i.hand.handNumber === at.handNumber && i.decision.step === at.step) : -1;
    const firstProblem = this.items.findIndex((i) => PROBLEMS.has(i.decision.grade));
    const filter = ui?.filter ?? "all";
    this.setFilter(start >= 0 && !this.matches(this.items[start]!.decision, filter) ? "all" : filter);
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
    // A retry keeps the review it started from; the fuller one goes in when it is left.
    if (this.retry || this.aside) {
      this.deferred = { review, failed };
      return;
    }
    this.review = review;
    this.extras = extras(review);
    this.othersFailed = failed;
    this.rebuild(false);
  }

  /** Lists another seat's moves (or the player's own again), staying as near the move on screen as that seat has one. */
  private setSeat(seat: Seat): void {
    if (seat === this.seat) return;
    this.seat = seat;
    if (this.options.ui) this.options.ui.seat = seat;
    this.rebuild(true);
  }

  /** Builds the panel again from the review and the seat chosen, keeping the reader's place. */
  private rebuild(seatChanged: boolean): void {
    const current = this.items[this.index];
    const spot = current ? { handNumber: current.hand.handNumber, step: current.decision.step } : null;
    const scroll = { list: this.list.scrollTop, summary: this.summaryView.scrollTop, moves: this.movesView.scrollTop, detail: this.detail.scrollTop };
    const focused = document.activeElement instanceof HTMLElement && this.panel.contains(document.activeElement) ? document.activeElement : null;
    const onRow = focused?.classList.contains("move-row") ?? false;
    const onSeat = focused?.classList.contains("review-seat") ?? false;
    const onTell = focused?.classList.contains("review-tell") ?? false;
    const onLuck = focused?.classList.contains("luck-chart") ?? false;

    this.items.length = 0;
    this.own.length = 0;
    this.filterButtons.clear();
    this.seatButtons.clear();
    for (const part of [this.panel, this.summaryView, this.movesView, this.list]) part.replaceChildren();
    this.build();

    // The same move if it is still listed; else this seat's next move in that hand, its last there, or the first after.
    const same = (i: Item) => i.hand.handNumber === spot!.handNumber;
    const at = !spot
      ? -1
      : [
          this.items.findIndex((i) => same(i) && i.decision.step === spot.step),
          this.items.findIndex((i) => same(i) && i.decision.step > spot.step),
          this.items.length - 1 - [...this.items].reverse().findIndex(same),
          this.items.findIndex((i) => i.hand.handNumber > spot.handNumber),
        ].find((i) => i >= 0 && i < this.items.length) ?? -1;
    this.index = Math.max(0, at);
    this.setFilter(this.filter);
    this.setTab(this.tab);
    const now = this.items[this.index];
    if (seatChanged || !current || !now) {
      // Another seat's moves, or the first of them to arrive: the table changes too.
      this.go(this.index);
      // A seat whose moves aren't in yet: the position stays, with that seat's hand now face up.
      if (!now && this.onTable) void this.table.sync(this.layout(this.onTable), { duration: 300 });
    } else {
      this.mark(now.row);
      // Only a move whose review changed is drawn again; the table is as it was.
      if (now.decision !== current.decision) {
        this.renderDetail(now.decision, now.hand);
        // A grade that settled differently changes the mark on the card played.
        this.markCards(now.decision);
      }
      else this.detail.querySelector(".detail-count")?.replaceChildren(`${this.index + 1} / ${this.items.length}`);
    }
    if (!seatChanged) {
      this.list.scrollTop = scroll.list;
      this.summaryView.scrollTop = scroll.summary;
      this.movesView.scrollTop = scroll.moves;
      this.detail.scrollTop = scroll.detail;
    }
    if (focused && !this.panel.contains(document.activeElement)) {
      const to = onTell ? this.tellLink() : onSeat ? this.seatButtons.get(this.seat) : onRow && now ? now.row : onLuck ? this.summaryView.querySelector<HTMLElement>(".luck-chart") : null;
      (to ?? this.panel).focus({ preventScroll: true });
    }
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
    const close = button("btn secondary review-close", "Close", () => this.close());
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
    this.movesView.append(this.seatBar(), this.detail, filters, this.list);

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

    this.retryView.setAttribute("aria-label", "Retry a move");
    this.retryView.tabIndex = -1;
    this.retryView.hidden = this.retry === null;
    this.panel.append(header, this.summaryView, this.movesView, this.retryView, nav, this.live);
  }

  /** Whether the analysis has been through this seat's moves (the other seats come after the player's own). */
  private reviewed(seat: Seat): boolean {
    if (seat === this.human) return true;
    const { players }: OptionalSummary = this.review;
    return players?.[seat] !== undefined || this.review.hands.some((h) => (h.others ?? []).some((d) => d.seat === seat));
  }

  /** "You · Partner · West · East": whose moves are listed, each with their accuracy once it is known. */
  private seatBar(): HTMLElement {
    const bar = el("div", "review-seats");
    bar.setAttribute("role", "group");
    bar.setAttribute("aria-label", "Whose moves to show");
    const { players }: OptionalSummary = this.review;
    const waiting = (this.review.pending ?? false) && !this.othersFailed;
    for (const seat of SEAT_ORDER) {
      const name = seat === this.human ? You() : SEAT_NAMES[seat]!;
      const accuracy = seat === this.human ? this.review.accuracy : num(players?.[seat]?.accuracy);
      const ready = this.reviewed(seat);
      const figure = el("span", "seat-accuracy", ready && accuracy !== null ? `${Math.round(accuracy)}%` : waiting ? "…" : "–");
      const b = button("review-seat", [el("span", "seat-who", name), figure], () => this.setSeat(seat));
      b.classList.toggle("selected", seat === this.seat);
      b.classList.toggle("waiting", !ready && waiting);
      b.setAttribute("aria-pressed", String(seat === this.seat));
      const whose = seat === this.human && playerIsYou() ? "Your" : `${name}'s`;
      b.setAttribute("aria-label", `${whose} moves${ready && accuracy !== null ? `, accuracy ${Math.round(accuracy)}%` : ready ? "" : waiting ? ", still being analyzed" : ", not analyzed"}`);
      b.title = ready ? `${whose} moves, graded the same way: only on what ${subj(seat)} could see` : waiting ? `${whose} moves are still being analyzed` : `${whose} moves weren't analyzed`;
      this.seatButtons.set(seat, b);
      bar.append(b);
    }
    return bar;
  }

  private buildList(): void {
    for (const hand of this.review.hands) for (const decision of hand.decisions) this.own.push({ decision, hand });
    for (const hand of this.review.hands) {
      const decisions = decisionsOf(hand, this.seat, this.human);
      // A hand that was skipped (game/skip.ts) keeps its heading in the player's own list, saying so, with whatever they did play in it.
      const skipped = this.seat === this.human ? hand.skipped : undefined;
      if (decisions.length === 0 && !skipped) continue;
      const group = el("div", "hand-group");
      const title = el("div", "hand-title");
      const summary = el("span", "hand-summary", handSummary(hand));
      // One line here (the heading sticks as the list scrolls): the whole of it is there on hover when it is cut short.
      summary.title = handSummary(hand);
      title.append(el("strong", "", `Hand ${hand.handNumber}`), ...(skipped ? [skippedTag(skipped)] : []), summary);
      group.append(title);
      for (const decision of decisions) {
        const i = this.items.length;
        const row = button("move-row", "", () => {
          this.go(i);
          row.focus({ preventScroll: true });
        });
        const label = el("span", "move-label");
        label.append(...actionLabel(decision.chosen, decision.before));
        row.append(this.badge(decision), el("span", "move-situation", situation(decision)), label);
        if (PROBLEMS.has(decision.grade)) {
          const loss = el("span", "move-loss", lossShown(decision));
          loss.title = lossHint(decision);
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

    // The coach names what the costliest move gave up in the same figure the move itself shows.
    const coached = { ...this.review, hands: this.review.hands.map((h) => ({ ...h, decisions: h.decisions.map((d) => (byScore(d) ? { ...d, given: `${winLost(d)} of win chance` } : d)) })) };
    const coach = coachFor(coached, { name: playerIsYou() ? null : SEAT_NAMES[0]! });
    const verdict = el("div", `coach coach-${coach.tone}`);
    verdict.append(el("div", "coach-headline", coach.headline));
    if (coach.lesson) verdict.append(el("div", "coach-lesson", coach.lesson));
    view.append(verdict);

    const top = el("div", "review-summary");
    const acc = el("div", "accuracy");
    const figure = el("div", "accuracy-value", `${Math.round(this.review.accuracy)}%`);
    figure.setAttribute("aria-hidden", "true");
    this.accuracyFigure = figure;
    acc.append(figure, el("span", "sr-only", `Accuracy ${Math.round(this.review.accuracy)}%`), el("div", "accuracy-label", "Accuracy"));
    acc.title = "100% means every move was as good as the best one available. It falls as moves give up more expected points.";
    // "How to read this review" is at the foot of the summary: this is the way to it from the grades.
    const help = button("accuracy-help", "?", () => {});
    help.setAttribute("aria-label", "How to read this review");
    help.title = "How to read this review";
    acc.append(help);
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
    const open = this.own.filter((i) => i.decision.provisional).length;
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
      stat("Points given up", points(x.total), "What each move gave up against the best one, added up over the game: expected points, weighed by what they did to the chance of winning at the score."),
      stat("In bidding", points(x.bidding), "Given up on passes, calls and discards."),
      stat("In card play", points(x.play), "Given up on the cards played."),
    );
    const streak = bestStreak(this.review);
    if (streak >= 2) {
      stats.append(stat("Best streak", String(streak), "The longest run of Best or Great moves in a row (forced moves don't break it)."));
      stats.classList.add("with-streak");
    }
    view.append(stats);
    if (this.own.some((i) => i.decision.grade !== "forced" && byScore(i.decision))) {
      view.append(el("p", "summary-note summary-unit", "These totals are in points as the grades count them: expected points, and near the end of the game the win chance a move gave up at what a point was worth there."));
    }

    // Key moments: the costliest moves, then the great ones.
    const worst = this.own
      .map((item, i) => ({ item, i }))
      .filter(({ item }) => PROBLEMS.has(item.decision.grade))
      .sort((a, b) => b.item.decision.loss - a.item.decision.loss)
      .slice(0, 5);
    const greats = this.own
      .map((item, i) => ({ item, i }))
      .filter(({ item }) => item.decision.grade === "great")
      .slice(0, 3);
    const moments = el("div", "summary-moments");
    const problems = this.problems().length;
    if (problems > 0) {
      const head = el("div", "moments-head");
      const retry = button("btn primary summary-retry", [againIcon(), `Retry ${problems === 1 ? "mistake" : `mistakes (${problems})`}`], () => this.startRetry());
      retry.title = `Play ${problems === 1 ? "that spot" : "each of those spots"} again and see how ${playerPossessive()} new move rates (R)`;
      head.append(el("h3", "", "Key moments"), retry);
      moments.append(head);
    } else moments.append(el("h3", "", "Key moments"));
    if (worst.length + greats.length === 0) {
      // A clean game: one line in place of the section, and the next one moves up.
      moments.replaceChildren(el("p", "summary-note summary-clean", `A clean game: none of ${whose} moves gave up enough to look at again.`));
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
        if (PROBLEMS.has(d.grade)) b.append(el("span", "moment-loss", lossShown(d)));
        else b.append(el("span", "moment-gain", GRADE_LABELS[d.grade]));
        listEl.append(b);
      }
      moments.append(listEl);
    }
    view.append(moments);

    // Hand by hand: what happened, and a bar of the points given up in it.
    const hands = el("div", "summary-hands");
    hands.append(el("h3", "", "Hand by hand"), el("p", "summary-note", "Bars show the points given up in each hand."));
    const scale = Math.max(0.5, ...x.perHand);
    this.review.hands.forEach((hand, h) => {
      const target = this.handTarget(hand);
      const lost = x.perHand[h] ?? 0;
      const head = el("span", "handrow-head");
      head.append(el("strong", "", `Hand ${hand.handNumber}`), ...(hand.skipped ? [skippedTag(hand.skipped)] : []), el("span", "handrow-result", handSummary(hand)));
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
      if (target < 0) {
        const row = el("div", "handrow");
        row.append(...content);
        hands.append(row);
        return;
      }
      // Open the hand at its costliest move, or its first.
      const row = button("handrow", content, () => this.open(target));
      row.setAttribute("aria-label", `Hand ${hand.handNumber}${hand.skipped ? (hand.skipped.how === "retry" || hand.skipped.how === "redo" ? ", replayed" : ", skipped") : ""}: ${handSummary(hand)}. Gave up ${points(lost)} points. Open in the review.`);
      hands.append(row);
    });
    view.append(hands);

    // What the player did and can work on comes first; the wider game (which arrives later, so nothing above it moves when it does)
    // and the explanation follow.
    this.renderOthers(x.others, this.othersFailed ? "failed" : !this.review.pending ? "done" : x.others.length === 0 ? "pending" : "first");
    view.append(this.othersBox);
    const luck = this.luck();
    if (luck) view.append(luck);
    const explainer = this.explainer() as HTMLDetailsElement;
    view.append(explainer);
    help.addEventListener("click", () => {
      explainer.open = true;
      explainer.scrollIntoView({ block: "start", behavior: "smooth" });
      explainer.querySelector("summary")?.focus({ preventScroll: true });
    });

    const how = el("p", "summary-note summary-how");
    how.textContent = `Every move is judged only on what ${you()} could see at the time, plus what could be worked out from the bidding and the cards already played. Numbers are expected points for ${whose} team in that hand, weighed by what they did to the chance of winning at the score.`;
    view.append(how);
    if (__ONLINE__) view.append(this.tellUs(() => ({ screen: "review:summary", place: "the review's summary", about: "the review of this game", ask: "What looks wrong?" })));
  }

  /** Whether the hands of "Cards or play?" are showing, across rebuilds and reviews. */
  private static luckOpen = false;

  /**
   * "Cards or play?": the result split into the cards and each side's play
   * (see splitLuck). It needs every seat's moves, so it waits with the other
   * seats' rows and is left out when their analysis never arrives.
   */
  private luck(): HTMLElement | null {
    const review = this.review;
    const waiting = (review.pending ?? false) && !this.othersFailed;
    const split = splitLuck(review);
    if (!split) return waiting ? luckWaiting(review.hands.filter((h) => h.others).length, review.hands.length) : null;
    const seat = review.seat;
    const voice: LuckVoice = {
      name: playerIsYou() ? null : SEAT_NAMES[seat]!,
      opponents: TEAM_NAMES[1 - teamOf(seat)]!,
      seats: [0, 1, 2, 3].map((k) => SEAT_NAMES[(seat + k) % 4]!) as [string, string, string, string],
    };
    return luckSection(split, {
      voice,
      open: ReviewView.luckOpen,
      onToggle: (open) => (ReviewView.luckOpen = open),
      openHand: (handNumber) => {
        const target = this.handTarget(review.hands.find((h) => h.handNumber === handNumber));
        return target < 0 ? null : () => this.open(target);
      },
      handSummary: (handNumber) => handSummary(review.hands.find((h) => h.handNumber === handNumber)!),
      dealsComing: waiting,
    });
  }

  /** Where a hand opens in the player's own moves: its costliest flagged move, else its first; −1 if they made none in it. */
  private handTarget(hand: HandReview | undefined): number {
    let target = this.own.findIndex((i) => i.hand === hand);
    if (target < 0) return -1;
    this.own.forEach((item, i) => {
      if (item.hand === hand && PROBLEMS.has(item.decision.grade) && item.decision.loss > (PROBLEMS.has(this.own[target]!.decision.grade) ? this.own[target]!.decision.loss : 0)) target = i;
    });
    return target;
  }

  /** Whether "How to read this review" stays open, across rebuilds and reviews. */
  private static explainerOpen = false;

  /** "How to read this review": what the numbers are, where the grade lines fall, and what is never used. */
  private explainer(): HTMLElement {
    const box = el("details", "summary-explainer");
    box.append(el("summary", "", "How to read this review"));
    const item = (term: string, text: string | Node) => {
      const p = el("p");
      p.append(el("strong", "", term), " ", text);
      box.append(p);
    };
    const whose = playerPossessive();
    item(
      "Expected points.",
      `At each decision the cards ${you()} couldn't see are dealt out many different ways that fit the bidding and the play so far. Every option is then played to the end on each deal by the same bots ${you()} sat with. An option's number is ${whose} team's average score for the hand over those deals: +1 for making it, +2 for a march or a euchre, +4 for a loner, and minus those when they go to the other side.`,
    );
    item(
      "The score counts.",
      `The match score is something ${you()} knew, so each of those deals is also read as what it did to ${whose} team's chance of winning the game: from the score, whose deal is next, and a table of how often each score goes on to win (made from the Expert bots' own games). Options are compared on that chance, and the difference is written back in points at what one point is worth at that score. Early in a game that is the plain expected points to within a few hundredths. Near the end it is not: at 9 a march wins no more than a point does, and a lone hand against a side at 9 can be the game. A point is never counted as worth less than ${RATE_MIN * 100}% of the game or more than ${RATE_MAX * 100}%, so a slip in a game already decided stays small and one at 9–9 is not blown up.`,
    );
    item("Points given up.", `The best option's figure less that of the move made. The grade comes straight from it:`);
    const scale = el("div", "explainer-grades");
    const t = THRESHOLDS;
    const rows: [Grade, string][] = [
      ["best", `under ${t.best}`],
      ["good", `under ${t.good}`],
      ["inaccuracy", `under ${t.inaccuracy.toFixed(1)}`],
      ["mistake", `under ${t.mistake.toFixed(1)}`],
      ["blunder", `${t.mistake.toFixed(1)} or more`],
    ];
    for (const [grade, range] of rows) {
      const row = el("div", "explainer-grade");
      row.append(gradeBadge(grade, true), el("span", "", range));
      scale.append(row);
    }
    box.append(scale);
    item("Great move:", `the best move when every other option was at least ${GREAT_GAP} worse and it wasn't the routine play. Forced: only one legal move, not counted.`);
    item(
      "When the score decides.",
      `Where the score changes which move is best, or how much a move cost, the review says so in a sentence and lists each option's chance of winning the game ("wins") beside its expected points. ${this.options.botsToScore ? "The bots of this game played to the score too, on fewer deals than the review looks at" : "The bots of this game played every hand for its points and took no account of the score"}, so "${this.options.botLevel ?? "Expert"} bot in ${whose} seat" can show a move the review marks down there.`,
    );
    item("Accuracy", `is 100 when nothing was given up and falls with the points given up per real decision. On this scale random legal play scores about 35 and the table's Expert bots 98 to 99.`);
    item(
      "Luck isn't graded.",
      `The result of the hand and cards that only showed up later are never used, so a sound play that lost still grades well and a lucky one doesn't. "Give or take" is the sampling margin; close calls are checked on more deals before they are graded.`,
    );
    item(
      "The deal.",
      `Every hand is one shuffle of the 24 cards, fixed by the game's seed before anyone bids. Nothing in it looks at who sits where, at the score or at how anyone is doing, and no hand is ever adjusted for a player or a bot.`,
    );
    item(
      "Cards or play?",
      `The play is the expected points each player gave up over their decisions, judged as the grades are, on what that player could see; what the opponents gave up counts for ${whose} side. This part stays in plain hand points whatever the score, because it has to add up to the real result: a move made for the score, such as ordering up at 9–6 to stop a lone hand, is graded Best and still shows here as the fraction of a point it gave up. (For this sum each loss is also measured on deals other than the ones that picked the best option, so that noise doesn't lean against whoever had fewer deals; a player's figure can differ a little from their points given up above, and a move that was best can show a shade above zero.) The cards are the rest of the real result, so the parts add up to the final margin. Of the cards, "dealt" is what the four hands were worth before the bidding: the average of ${DEAL_PLAYOUTS} playouts of that deal by Expert bots, against an average deal (dealing is worth about half a point to the dealer's side, shown apart). "Fell" is what is left: how the unseen cards lay for the choices made. All of it is estimated: a game's cards and play are good to about half a point, the split of the cards into dealt and fell to nearly a point.`,
    );
    box.open = ReviewView.explainerOpen;
    box.addEventListener("toggle", () => (ReviewView.explainerOpen = box.open));
    return box;
  }

  /**
   * "Accuracy at the table": the player's row, then the other seats. Those
   * are analyzed after the player's own moves, so on a review opened early
   * their rows wait ("…") and are filled in when the rest arrives.
   */
  private renderOthers(others: readonly OtherSeat[], state: "pending" | "first" | "done" | "failed"): void {
    const box = this.othersBox;
    box.replaceChildren();
    const waiting = state === "pending";
    const seats: readonly (OtherSeat | { name: string; accuracy: null; lost: null })[] =
      state === "done" || state === "first" ? others : ([2, 1, 3] as const).filter((seat) => seat !== this.review.seat).map((seat) => ({ name: SEAT_NAMES[seat]!, accuracy: null, lost: null }));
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
      lost.title = "Points given up over the game, as the grades count them";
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
          : state === "first"
          ? "A first look: the other players' moves are still being checked, so their figures can change."
          : "Accuracy, and points given up. Everyone is judged on what they could see.",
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
    if (tab === "moves") {
      this.scrollToRow();
      this.popNew();
    } else if (!this.countedUp && this.accuracyFigure?.isConnected) {
      this.countedUp = true;
      countUp(this.accuracyFigure, Math.round(this.review.accuracy), (n) => `${n}%`);
    }
  }

  /** Pops the grade marks of moves that have only just appeared in the list (a few at most, so it never becomes a storm). */
  private popNew(): void {
    let shown = 0;
    this.items.forEach((item, i) => {
      const key = `${this.seat}:${item.hand.handNumber}:${item.decision.step}`;
      if (this.popped.has(key)) return;
      this.popped.add(key);
      const mark = item.row.querySelector<HTMLElement>(".grade-glyph");
      if (mark && !item.row.hidden && shown < 12 && Math.abs(i - this.index) < 14) popIn(mark, shown++ * 35);
    });
  }

  private setFilter(filter: Filter): void {
    this.filter = filter;
    if (this.options.ui) this.options.ui.filter = filter;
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

  /** Jumps to one of the player's own moves from the summary, whatever the filter and whoever's moves were listed. */
  private open(i: number): void {
    if (this.seat !== this.human) {
      this.seat = this.human;
      if (this.options.ui) this.options.ui.seat = this.human;
      this.rebuild(true);
    }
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
      this.index = 0;
      this.detail.replaceChildren(this.nothingListed());
      this.emptyNote.hidden = true;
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
    this.renderTable(decision, hand);
    if (decision.grade === "great" && this.tab === "moves" && !this.checking(decision)) celebrate(this.detail.querySelector<HTMLElement>(".detail-headline .grade"));
    this.live.textContent = `Hand ${hand.handNumber}, ${situation(decision)}: ${plain(actionLabel(decision.chosen, decision.before))}. ${GRADE_LABELS[decision.grade]}.`;
  }

  /** What stands in for a move when the seat chosen has none listed: still on its way, or never analyzed. */
  private nothingListed(): HTMLElement {
    const seat = this.seat;
    if (seat === this.human || this.reviewed(seat)) return el("p", "detail-explain", "There were no decisions to review in this game.");
    const waiting = (this.review.pending ?? false) && !this.othersFailed;
    const box = el("div", `detail-waiting${waiting ? " busy" : ""}`);
    box.setAttribute("role", "status");
    if (waiting) {
      box.append(el("span", "waiting-spinner"), el("p", "", `Checking ${poss(seat)} moves…`));
      box.append(el("p", "detail-waiting-note", `The other players are analyzed after ${playerPossessive()} own moves. Theirs will show up here in a moment.`));
    } else {
      box.append(el("p", "", `${Subj(seat)}'s moves weren't analyzed in this review.`));
      if (this.reviewed(this.human)) box.append(button("btn secondary", `Back to ${playerPossessive()} moves`, () => this.setSeat(this.human)));
    }
    return box;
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
    if (this.options.ui) this.options.ui.showAll = this.showAll;
    this.updateHandsToggle();
    const d = this.items[this.index]?.decision;
    if (d) {
      void this.table.sync(this.layout(d.before), { duration: 300 });
      this.detail.querySelector(".options-title")?.replaceChildren(...this.optionsTitle(d));
    }
  }

  private updateHandsToggle(): void {
    const b = this.handsToggle;
    b.replaceChildren(el("span", "long", this.showAll ? "Hide other hands" : "Show all hands"), el("span", "short", this.showAll ? "Hide hands" : "All hands"));
    b.setAttribute("aria-pressed", String(this.showAll));
    b.setAttribute("aria-label", "Show all hands");
    b.title = this.showAll
      ? `Every hand is face up. Moves are still judged only on what ${subj(this.seat)} could see. (H)`
      : this.seat === this.human
        ? `The table shows only what ${subj(this.seat)} could see. Click to turn every hand face up. (H)`
        : `The table is seen from ${poss(this.seat)} seat and shows only what ${subj(this.seat)} could see. Click to turn every hand face up. (H)`;
  }

  private watch(): void {
    const item = this.items[this.index];
    if (!item || !this.options.onWatch) return;
    this.options.onWatch({ handNumber: item.hand.handNumber, step: item.decision.step });
    this.close();
  }

  // The selected move

  private optionsTitle(d?: DecisionReview): (string | Node)[] {
    const what = d && byScore(d) ? `${capitalPoss(this.seat)} team's chance of winning the game, and its expected points this hand` : `Expected points for ${poss(this.seat)} team this hand`;
    return [`${what}, judged on what ${subj(this.seat)} could see`, this.showAll ? " (not the other hands shown now)" : ""];
  }

  private renderDetail(d: DecisionReview, hand: HandReview): void {
    this.detail.replaceChildren();
    const number = this.index + 1;
    const where = el("div", "detail-where", `Hand ${hand.handNumber} · ${situation(d, true)}`);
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
    if (this.canRetry(d)) {
      const retry = button("btn secondary detail-retry", [againIcon(), "Retry this move"], () => this.startRetry(d));
      retry.title = "Play this spot again and see how the new move rates (R)";
      this.detail.append(retry);
    }
    if (this.canPlayOut(d, hand)) this.detail.append(this.playOutButton("detail-retry detail-playout", "Play it out from here", () => this.playOut(d, hand)));
    const onLab = this.options.onLab;
    if (onLab && d.grade !== "forced") {
      const lab = button("link-btn detail-lab", "Open in the Hand lab", () => {
        onLab(hand, d);
        this.close();
      });
      lab.title = "Run this decision on thousands of deals: points, chance of winning from this score, and every score";
      this.detail.append(lab);
    }
    if (__ONLINE__ && d.grade !== "forced") {
      const about = moveWords(hand.handNumber, poss(d.seat), d.chosen, d.before);
      this.detail.append(this.tellUs(() => ({ screen: `review:${moveRef(hand.handNumber, d.seat, d.before)}`, place: `the review, ${about}`, about, ask: "What looks wrong? What would you do, and why?" })));
    }
    const bot = this.botLine(d, hand);
    if (bot) this.detail.append(bot);

    if (d.grade !== "forced") {
      this.detail.append(optionsBox(d, { title: this.optionsTitle(d), chosenTag: isYou(d.seat) ? "you" : "played" }));
      this.detail.append(this.actual(hand));
    }

    {
      const texts = factsOf(d, this.human);
      if (texts.length > 0) {
        const ul = el("ul", "detail-reasons");
        for (const t of texts) ul.append(el("li", "", t));
        this.detail.append(ul);
      }
    }

    this.detail.append(contextBox(d));

    this.detail.scrollTop = 0;
    this.movesView.scrollTop = 0;
  }

  /**
   * The way to say that a grade looks wrong. The sheet opens over the review, which stays as it is under
   * it; the focus comes back to this link, or to the one in its place if a fuller review came in meanwhile.
   */
  private tellUs(about: () => FeedbackStart): HTMLButtonElement {
    const link = button("link-btn review-tell", "Does this look wrong? Tell us", () => {
      void import("../launch/feedbackSheet")
        .then(({ openFeedback }) => openFeedback({ ...about(), game: this.options.game ?? null }))
        .then(
          () => {
            if (!this.closed && !link.isConnected) (this.tellLink() ?? this.panel).focus({ preventScroll: true });
          },
          // Its files didn't download: the link is still there to try again.
          (error: unknown) => console.error(error),
        );
    });
    return link;
  }

  /** That link on the tab in view. */
  private tellLink(): HTMLElement | null {
    return (this.tab === "summary" ? this.summaryView : this.detail).querySelector<HTMLElement>(".review-tell");
  }

  /** What the table's bot would have done at each decision, once asked: the move, or null if it couldn't be worked out. */
  private readonly botMoves = new Map<DecisionReview, Promise<Action | null>>();

  /**
   * "An Expert bot would have played ...": the table's own bot put in the
   * player's seat, with what the review makes of its move. Worked out when
   * the move is first shown, so the line fills in a moment later.
   */
  private botLine(d: DecisionReview, hand: HandReview): HTMLElement | null {
    const ask = this.options.botMove;
    // The other seats were the table's bots: the move they made is what a bot does there.
    if (!ask || d.grade === "forced" || d.seat !== this.human) return null;
    const level = this.options.botLevel ?? "table";
    const line = el("p", "detail-bot");
    line.title = `The ${level} bot's own search, run on what ${you()} could see. The review checks every option more thoroughly than the bots do${this.options.botsToScore ? "" : ", and unlike them it counts the match score"}, so it can disagree with them.`;
    const lead = el("span", "detail-bot-lead", `${level} bot in ${playerPossessive()} seat: `);
    const body = el("span", "detail-bot-move", "…");
    line.append(lead, body);
    const fill = (action: Action | null) => {
      if (!action) {
        line.remove();
        return;
      }
      const name = el("strong");
      name.append(...actionLabel(action, d.before));
      const value = d.values.find((v) => actionEquals(v.action, action));
      const top = Math.max(...d.values.map((v) => v.value));
      const gap = value ? Math.max(0, top - value.value) : null;
      body.replaceChildren(name);
      if (actionEquals(action, d.chosen)) body.append(playerIsYou() ? ", the move you made." : ", the move played.");
      else if (actionEquals(action, d.best) || (gap !== null && gap < THRESHOLDS.best)) body.append(", which the review rates best.");
      else if (gap !== null) {
        const [top, its] = [winOf(d, d.best), winOf(d, action)];
        body.append(byScore(d) && top !== null && its !== null ? `, which the review rates ${winGap(top, its)} of win chance below the best.` : `, which the review rates ${gap.toFixed(2)} below the best.`);
      } else body.append(".");
      // These bots play each hand for its points. Where the score is what makes another move best, say so, or the two lines contradict each other.
      if (!this.options.botsToScore && d.match?.matters === "answer" && gap !== null && gap >= THRESHOLDS.good) body.append(" This game's bots played every hand for its points and didn't look at the score, which is what changes the answer here.");
    };
    const known = this.botMoves.get(d);
    if (known) void known.then(fill);
    else {
      // Asked only once the move has stayed on screen a moment, so stepping quickly through the list doesn't queue a search per move.
      window.setTimeout(() => {
        if (!line.isConnected) return;
        const move =
          this.botMoves.get(d) ??
          ask(hand, d).then(
            (action) => action,
            () => null,
          );
        this.botMoves.set(d, move);
        void move.then(fill);
      }, 180);
    }
    return line;
  }

  /** How the hand really went, kept apart from the estimate: the grade never looks at it. */
  private actual(hand: HandReview): HTMLElement {
    const line = el("p", "detail-actual");
    const r = hand.end.result;
    const went = !r ? "the hand was not finished" : r.kind === "thrownIn" ? "everyone passed and the hand was thrown in" : this.wentText(hand);
    line.append(el("span", "detail-actual-lead", "In the game: "), `${went}. `);
    line.append(el("span", "detail-actual-note", "The grade never uses the result."));
    return line;
  }

  private wentText(hand: HandReview): string {
    const r = hand.end.result;
    if (!r || r.kind !== "played") return "";
    const makers = TEAM_NAMES[r.makers]!;
    const made = `${makers} called ${SUIT_NAMES[hand.end.trump!].toLowerCase()}${r.alone ? " alone" : ""} and took ${r.makerTricks} of 5 tricks`;
    return `${made}: ${TEAM_NAMES[r.scoringTeam]} +${r.points}`;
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
      // The best move only because of the score: say so, or it reads as a slip the review missed.
      const score = scoreOf(d);
      if (score) {
        p.append(d.grade === "great" ? "The only good move at this score. " : "The best move at this score. ", el("span", "detail-insight", score));
        return p;
      }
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
    const score = scoreOf(d);
    if (byScore(d) && d.match) {
      // The grade went by the win chance here: that is the figure, with what it counts as on the grades' scale.
      const winMargin = num(d.match.winLossError);
      p.append(`Gave up about ${winLost(d)} of win chance`, winMargin !== null && winMargin >= 0.001 ? ` (give or take ${winShown(winMargin)})` : "", `, which the grades count as ${d.loss.toFixed(2)} points at this score. Better: `, name(d.best), ".");
      if (score) p.append(" ", el("span", "detail-insight", score));
      // Where the points alone would pick another move, the usual sentence about the hand would argue for the wrong one.
      if (d.match.matters === "answer") return p;
    } else {
      p.append(`Gave up about ${d.loss.toFixed(2)} expected points`, margin !== null && margin >= 0.01 ? ` (give or take ${margin.toFixed(2)})` : "", `. Better: `, name(d.best), ".");
      if (raw - d.loss > 0.05) p.append(` The numbers below differ by ${raw.toFixed(2)}; part of that is treated as noise in the estimate.`);
    }
    let insight: string | null = null;
    try {
      insight = insightFor(observe(d.before, d.seat), d.chosen, d.best, d.values, nameOf(d.seat));
      if (insight) insight = reword(insight, d.seat);
    } catch {
      // An older review may lack what this needs; the numbers still stand.
    }
    if (insight) p.append(" ", el("span", "detail-insight", insight));
    return p;
  }

  // Retry

  /** The reviewed player's inaccuracies, mistakes and blunders, in the order they were made. */
  private problems(): OwnMove[] {
    return this.own.filter((i) => PROBLEMS.has(i.decision.grade));
  }

  /**
   * Whether a move can be tried again: one that gave something up, the player's own or, with the table
   * turned to another seat's chair, that seat's (settled ones only: a grade still being checked may go).
   */
  private canRetry(d: DecisionReview): boolean {
    if (!PROBLEMS.has(d.grade)) return false;
    return d.seat === this.human || (d.seat === this.seat && !this.checking(d));
  }

  /** A seat's inaccuracies, mistakes and blunders that can be tried again, in the order they were made. */
  private problemsOf(seat: Seat): OwnMove[] {
    if (seat === this.human) return this.problems();
    return this.review.hands.flatMap((hand) => decisionsOf(hand, seat, this.human).filter((d) => PROBLEMS.has(d.grade) && !this.checking(d)).map((decision) => ({ decision, hand })));
  }

  /** A tab picked in the header; during a retry that leaves it. */
  private pickTab(tab: "summary" | "moves"): void {
    if (this.retry) this.exitRetry(tab);
    else {
      // The summary is about the player's own game: the table goes back to their chair with it.
      if (tab === "summary" && this.seat !== this.human) this.setSeat(this.human);
      this.setTab(tab);
    }
  }

  /**
   * Puts the player's mistakes back on the table to be played again, starting at `from` (the first when
   * not given). The table shows what the player saw; the move is made with the game's own bid buttons and
   * cards, and judged at once from the values the review has for every option.
   */
  private startRetry(from?: DecisionReview): void {
    if (this.retry || (from && !this.canRetry(from))) return;
    // One move picked in the list is retried from its player's chair (the table is already turned there),
    // and the walk goes on through that seat's mistakes; "Retry mistakes" is always the player's own.
    const seat = from ? from.seat : this.human;
    if (this.problemsOf(seat).length === 0) return;
    if (this.seat !== seat) {
      this.seat = seat;
      if (this.options.ui) this.options.ui.seat = seat;
      this.rebuild(true);
    }
    const queue = this.problemsOf(seat);
    const at = Math.max(0, from ? queue.findIndex((i) => i.decision === from) : 0);
    this.retry = { queue, at, state: "asking", picked: null, tries: 0, firstTry: queue.map(() => null) };
    this.panel.dataset.mode = "retry";
    this.retryView.hidden = false;
    document.body.classList.add("retrying");
    // The table may get more of the screen during a retry: measure again, then deal the position.
    this.table.resize();
    this.ask();
    this.retryView.focus({ preventScroll: true });
  }

  /** Back to the review, on the move that was being retried. */
  private exitRetry(tab: "summary" | "moves" = "moves"): void {
    const r = this.retry;
    if (!r) return;
    const spot = r.queue[r.at]!;
    this.spot.release();
    this.retry = null;
    delete this.panel.dataset.mode;
    this.retryView.hidden = true;
    this.retryView.replaceChildren();
    document.body.classList.remove("retrying");
    const i = this.items.findIndex((x) => x.decision === spot.decision);
    if (i >= 0) this.index = i;
    this.table.resize();
    if (this.items[this.index] && !this.matches(this.items[this.index]!.decision, this.filter)) this.setFilter("all");
    this.setTab(tab);
    this.go(this.index);
    const later = this.deferred;
    this.deferred = null;
    if (later) this.update(later.review, later.failed);
    // Left for the summary from another seat's retry: the table goes back to the player's chair (see pickTab).
    if (tab === "summary" && this.seat !== this.human) this.setSeat(this.human);
    (tab === "moves" ? (this.items[this.index]?.row ?? this.panel) : this.tabs.summary).focus({ preventScroll: true });
  }

  /** Lays the position out as the player saw it and waits for their move. */
  private ask(): void {
    const r = this.retry;
    if (!r) return;
    const { decision: d, hand } = r.queue[r.at]!;
    r.state = "asking";
    r.picked = null;
    this.spot.ask(d, this.scoresBefore(hand), (action) => {
      if (this.retry === r && r.state === "asking") this.answer(action);
    });
    this.renderRetry();
    this.live.textContent = `Retry: hand ${hand.handNumber}, ${situation(d)}. In the game: ${plain(actionLabel(d.chosen, d.before))}.`;
  }

  private answer(action: Action): void {
    const r = this.retry;
    if (!r) return;
    const { decision: d, hand } = r.queue[r.at]!;
    const v = verdictOf(d, action);
    if (r.tries === 0 && r.firstTry[r.at] === null) r.firstTry[r.at] = v.grade === "best";
    r.tries++;
    r.picked = action;
    r.state = "answered";
    const fine = v.grade === "best" || v.grade === "good";
    this.spot.lay(d, this.scoresBefore(hand), action, v.grade === null ? null : fine ? 0x2f8f2f : parseInt(GRADE_COLORS[v.grade].slice(1), 16));
    this.renderRetry();
    this.live.textContent = `${plain(actionLabel(action, d.before))}: ${verdictHead(v)}`;
  }

  /** "Try again": the same position, asked afresh. */
  private retryAgain(): void {
    if (!this.retry || this.retry.state === "asking") return;
    this.ask();
  }

  /** "Show best": gives the answer, laid out on the table with every option's value. */
  private showBest(): void {
    const r = this.retry;
    if (!r || r.state === "shown") return;
    const { decision: d, hand } = r.queue[r.at]!;
    // Already found: there is nothing more to show.
    if (r.state === "answered" && r.picked && verdictOf(d, r.picked).grade === "best") return;
    if (r.firstTry[r.at] === null) r.firstTry[r.at] = false;
    r.state = "shown";
    this.spot.lay(d, this.scoresBefore(hand), d.best, 0x2f8f2f);
    this.renderRetry();
    this.live.textContent = `The best move: ${plain(actionLabel(d.best, d.before))}.`;
  }

  /** The next (or previous) mistake of the walk-through. */
  private retryStep(delta: number): void {
    const r = this.retry;
    if (!r) return;
    const to = r.at + delta;
    if (to < 0 || to >= r.queue.length) return;
    r.at = to;
    r.tries = 0;
    this.ask();
  }

  // "Play it out from here" (ui/whatIf.ts)

  /** Whether a move's hand can be played on from it: one of the player's own, in a hand that was finished. */
  private canPlayOut(d: DecisionReview, hand: HandReview): boolean {
    return this.options.playOut !== undefined && d.seat === this.human && hand.end.phase === "done";
  }

  private playOutButton(className: string, label: string, run: () => void): HTMLButtonElement {
    const b = button(`btn secondary ${className}`, [forkIcon(), label], run);
    b.title = "The hand put back to this moment with the same cards: play on against the bots. Counts for nothing. (P)";
    return b;
  }

  /** From a retry: the hand played on with the move just tried (or the best one, once shown). */
  private playOutRetry(): void {
    const r = this.retry;
    if (!r || r.state === "asking") return;
    const { decision: d, hand } = r.queue[r.at]!;
    this.playOut(d, hand, r.state === "shown" ? d.best : r.picked);
  }

  /**
   * Steps aside while the hand is played on from a move, then comes back exactly as it was: the same
   * tab, move and scroll, or the same retry.
   */
  private playOut(d: DecisionReview, hand: HandReview, first: Action | null = null): void {
    const play = this.options.playOut;
    if (!play || this.aside || !this.canPlayOut(d, hand)) return;
    this.aside = true;
    window.removeEventListener("keydown", this.keyHandler);
    const back = stepAside([this.panel], ["reviewing", "retrying"]);
    void play({ handNumber: hand.handNumber, step: d.step }, first).then((leave) => {
      this.aside = false;
      back();
      if (this.closed) return;
      window.addEventListener("keydown", this.keyHandler);
      this.table.resize();
      if (leave) return this.close();
      // The table as this review had it.
      const r = this.retry;
      const item = this.items[this.index];
      if (!r) {
        if (item) this.renderTable(item.decision, item.hand);
      } else if (r.state === "asking") this.ask();
      else {
        const spot = r.queue[r.at]!;
        const action = r.state === "shown" ? spot.decision.best : r.picked!;
        const v = verdictOf(spot.decision, action);
        const fine = r.state === "shown" || v.grade === "best" || v.grade === "good";
        this.spot.lay(spot.decision, this.scoresBefore(spot.hand), action, v.grade === null ? null : fine ? 0x2f8f2f : parseInt(GRADE_COLORS[v.grade].slice(1), 16));
      }
      const later = this.retry ? null : this.deferred;
      if (later) {
        this.deferred = null;
        this.update(later.review, later.failed);
      }
    });
  }

  /** The number keys: the card in that place in the hand, as in the game. */
  private retryPickIndex(index: number): void {
    if (this.retry?.state === "asking") this.spot.pickIndex(index);
  }

  /** A click on a card that isn't a playable one, passed on by the page: during a retry a card that may not be played says why. */
  cardClicked(key: string): void {
    if (this.retry?.state === "asking") this.spot.cardClicked(key);
  }

  private renderRetry(): void {
    const r = this.retry;
    if (!r) return;
    const { decision: d, hand } = r.queue[r.at]!;
    const s = d.before;
    const view = this.retryView;
    const hadFocus = view.contains(document.activeElement);
    const strong = (action: Action) => {
      const node = el("strong");
      node.append(...actionLabel(action, s));
      return node;
    };
    const body = el("div", "retry-body");
    const top = el("div", "retry-top");
    const back = button("link-btn retry-back", "‹ Back to review", () => this.exitRetry());
    back.title = "Back to this move in the review (Esc)";
    top.append(back, el("span", "detail-count", r.queue.length > 1 ? `Retry ${r.at + 1} of ${r.queue.length}` : "Retry"));
    const where = el("div", "detail-where", `Hand ${hand.handNumber} · ${situation(d, true)}`);
    const was = el("p", "retry-was");
    const loss = el("span", "retry-was-loss", lossShown(d));
    loss.title = lossHint(d);
    was.append("In the game: ", strong(d.chosen), " ", this.badge(d, true), " ", loss);
    body.append(top, where, was);

    const v = r.picked ? verdictOf(d, r.picked) : null;
    const solved = r.state === "shown" || (r.state === "answered" && v?.grade === "best");
    // Where the score decided the grade the figures are win chances, as in the review; else expected points.
    const scored = byScore(d);
    const gain = scored ? `${winLost(d)} more than the move in the game` : `${d.loss.toFixed(2)} more than the move in the game`;
    const worth = (action: Action, value: number) => {
      const win = scored ? winOf(d, action) : null;
      return win === null ? ` worth about ${signed(value)} expected points` : ` ${winShown(win)} to win the game from here`;
    };
    if (r.state === "asking") {
      const ask = el("div", "retry-ask");
      const how = s.phase === "play" ? `Play a card from ${poss(d.seat)} hand.` : s.phase === "discard" ? "Choose the card to discard." : "Make the bid again on the table.";
      ask.append(el("strong", "", "Find a better move. "), how);
      const keys = el("p", "retry-keys", s.phase === "play" || s.phase === "discard" ? "Keys: 1–6 pick the card in that place · B shows the best · Esc goes back" : "Keys: the bid keys as in the game · B shows the best · Esc goes back");
      body.append(ask, keys);
    } else {
      const tone = r.state === "shown" ? "shown" : v!.grade === null ? "none" : v!.grade === "best" ? "good" : v!.grade === "good" ? "ok" : "bad";
      const box = el("div", `retry-feedback tone-${tone}`);
      box.setAttribute("role", "status");
      const head = el("div", "retry-head");
      const text = el("p", "retry-text");
      if (r.state === "shown") {
        const label = el("span", "", "The best move: ");
        label.append(strong(d.best));
        head.append(gradeBadge("best"), label);
        text.append(`${worth(d.best, d.bestValue).trim().replace(/^w/, "W")}, ${gain}.`);
      } else if (v!.grade === null) {
        head.append(el("span", "", "Not rated"));
        text.append(strong(r.picked!), " isn't among the options the review scored here, so it can't be rated.");
      } else {
        // The move from the game keeps its grade; one tried afresh is only said to be short of the best.
        const graded = v!.same || v!.grade === "best" || v!.grade === "good";
        if (graded) head.append(gradeBadge(v!.grade));
        head.append(el("span", "", !graded && sameCall(r.picked!, d.best) ? `Right idea, but not the best: ${v!.gap!.toFixed(2)} below it` : verdictHead(v!)));
        if (v!.grade === "best") text.append(strong(r.picked!), ` is${worth(r.picked!, v!.value!)}, ${gain}.`);
        else if (v!.same) text.append(scored ? `It gave up about ${winLost(d)} of win chance. Try a different move.` : `It gave up about ${d.loss.toFixed(2)} expected points. Try a different move.`);
        else {
          text.append(strong(r.picked!), ` is${worth(r.picked!, v!.value!)}.`);
          if (v!.grade === "good") text.append(" There is still a slightly better move.");
          else if (v!.gap! > d.loss + 0.02) text.append(" That is worse than the move in the game.");
          else if (v!.gap! < d.loss - 0.02) text.append(" Better than the move in the game, but not the best.");
        }
      }
      box.append(head, text);
      // Once it is solved the score's part is said first; before that it would give the answer away.
      const why = solved ? (scoreOf(d) ?? insightOf(d, d.chosen)) : r.picked && !scored ? hintFor(d, r.picked) : null;
      if (why) box.append(el("p", "retry-why", why));
      body.append(box);
      if (this.canPlayOut(d, hand) && (r.state === "shown" || v!.grade !== null)) {
        body.append(this.playOutButton("detail-retry detail-playout retry-playout", r.state === "shown" ? "Play it out with the best move" : "Play it out with this move", () => this.playOutRetry()));
      }
      const last = r.at === r.queue.length - 1;
      const tried = r.firstTry.filter((x) => x !== null).length;
      if (last && solved && tried > 1) {
        const hits = r.firstTry.filter((x) => x === true).length;
        body.append(el("p", "retry-tally", `That was the last one. Best move at the first try on ${hits} of ${tried}.`));
      }
      if (solved) {
        body.append(optionsBox(d, { title: this.optionsTitle(d), chosenTag: "in the game", tried: r.state === "answered" ? r.picked : null, bestOnly: true }));
        const facts = factsOf(d, this.human);
        if (facts.length > 0) {
          const ul = el("ul", "detail-reasons");
          for (const t of facts) ul.append(el("li", "", t));
          body.append(ul);
        }
      }
    }
    body.append(contextBox(d));

    const actions = el("nav", "retry-actions");
    actions.setAttribute("aria-label", "Retry");
    const hasNext = r.at < r.queue.length - 1;
    const again = button(`btn ${r.state === "answered" && !solved ? "primary" : "secondary"}`, [againIcon(), "Try again"], () => this.retryAgain());
    again.title = "The same spot again (R)";
    const best = button("btn secondary", "Show best", () => this.showBest());
    best.title = "Show the best move (B)";
    const next = button(`btn ${solved ? "primary" : "secondary"} retry-next`, [r.state === "asking" ? "Skip " : "Next mistake ", el("span", "", "▶")], () => this.retryStep(1));
    next.title = "The next mistake (N or →)";
    const done = button("btn primary", "Back to review", () => this.exitRetry());
    done.title = "Back to this move in the review (Esc)";
    if (r.state !== "asking") actions.append(again);
    if (r.state !== "shown" && !solved) actions.append(best);
    if (hasNext) actions.append(next);
    else if (solved) actions.append(done);

    view.replaceChildren(body, actions);
    if (hadFocus) view.focus({ preventScroll: true });
  }


  // The table

  /** The table at a position, seen from the seat whose moves are listed (see seenLayout). */
  private layout(s: HandState) {
    return seenLayout(this.table, s, this.human, this.seat, this.showAll);
  }

  private renderTable(d: DecisionReview, hand: HandReview): void {
    const s = d.before;
    this.onTable = s;
    this.renderHud(d, hand);

    this.markCards(d);
    void this.table.sync(this.layout(s), { duration: 300 });
  }

  /** Marks out the best card and the card played at a decision (and again when its review changes). */
  private markCards(d: DecisionReview): void {
    const s = d.before;
    // The best card and the card played are marked out on the table, each with a label that says which it is
    // (the colour alone never does), and a card as good as the best with a thin outline.
    const marks = new Map<string, CardMarker>();
    const cardOf = (a: Action) => (a.type === "play" || a.type === "discard" ? a.card : null);
    if (d.grade !== "forced") {
      const [best, chosen] = [cardOf(d.best), cardOf(d.chosen)];
      const same = actionEquals(d.best, d.chosen);
      const top = Math.max(...d.values.map((v) => v.value));
      for (const v of d.values) {
        const card = cardOf(v.action);
        if (card && (top - v.value < THRESHOLDS.best || v.value >= d.bestValue)) marks.set(cardKey(card), { color: MARK_BEST, thin: true });
      }
      if (best) marks.set(cardKey(best), { color: MARK_BEST, sign: GRADE_GLYPHS.best, label: same ? `Best · ${subj(d.seat)} played it` : "Best" });
      if (chosen && !same) marks.set(cardKey(chosen), { color: parseInt(GRADE_COLORS[d.grade].slice(1), 16), sign: GRADE_GLYPHS[d.grade], label: `${Subj(d.seat)} played` });
    }
    const dim = marks.size > 0 ? s.hands[d.seat]!.map(cardKey).filter((key) => !marks.has(key)) : [];
    this.table.setMarkers(marks, dim);
  }

  /** The scores, names, trump and bids as they stood at a decision. */
  private renderHud(d: DecisionReview, hand: HandReview): void {
    showSpotHud(this.hud, d.before, this.scoresBefore(hand));
  }

  /** The match score when this decision's hand was dealt. */
  private scoresBefore(of: HandReview): number[] {
    const scores = [...(this.options.startScores ?? [0, 0])];
    for (const hand of this.review.hands) {
      if (hand === of) break;
      const r = hand.end.result;
      if (r?.kind === "played") scores[r.scoringTeam]! += r.points;
    }
    return scores;
  }

  /** Re-lays the current position instantly, e.g. after a resize. */
  relayout(): void {
    // Closed: the table is no longer this review's to lay out (it has been turned back to the player's chair).
    if (this.closed || this.aside) return;
    if (this.retry) return this.spot.relayout();
    const s = this.items[this.index]?.decision.before ?? this.onTable;
    if (s) void this.table.sync(this.layout(s), { instant: true });
    this.scrollToRow();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.retry) {
      this.spot.release();
      this.retry = null;
      document.body.classList.remove("retrying");
    }
    window.removeEventListener("keydown", this.keyHandler);
    this.panel.remove();
    document.body.classList.remove("reviewing");
    this.table.setHighlights(new Map());
    this.hud.clearBids();
    // The table goes back to the player's own chair.
    this.table.setBottom(this.human);
    this.table.setRevealed(false);
    this.table.resize();
    this.onClose();
  }
}

/** Whose game it is, for the analysis' texts: null when it is the reader's own. */
function nameOf(seat: Seat): string | null {
  return isYou(seat) ? null : SEAT_NAMES[seat]!;
}

/** What the player knew that bears on the move, worded for whoever is reading. */
export function factsOf(d: DecisionReview, human: Seat): string[] {
  try {
    return reasonsFor(observe(d.before, d.seat), d.chosen, d.best, d.values, nameOf(d.seat)).map((r) => reword(r, d.seat));
  } catch {
    // Stored facts are worded for the reader ("you"), which is only right for the player's own moves.
    return d.seat === human ? (d.reasons ?? []).filter((r) => typeof r === "string" && r.trim() !== "") : [];
  }
}

/** The sentence on what the match score did to the verdict, in the reader's words; null when the score changed nothing. */
export function scoreOf(d: DecisionReview): string | null {
  if (!byScore(d)) return null;
  try {
    const text = scoreInsight(observe(d.before, d.seat), d, nameOf(d.seat));
    return text ? reword(text, d.seat) : null;
  } catch {
    return null;
  }
}

/** The sentence on what separates a move from the best one, in the reader's words; null when there is none. */
export function insightOf(d: DecisionReview, chosen: Action): string | null {
  try {
    const text = insightFor(observe(d.before, d.seat), chosen, d.best, d.values, nameOf(d.seat));
    return text ? reword(text, d.seat) : null;
  } catch {
    return null;
  }
}

/** That sentence for a move just tried, only when it doesn't give the best move away. */
export function hintFor(d: DecisionReview, tried: Action): string | null {
  const text = insightOf(d, tried);
  if (!text) return null;
  const best = d.best;
  if (best.type === "play" || best.type === "discard") return text.includes(`${best.card.rank}${SUIT_SYMBOLS[best.card.suit]}`) ? null : text;
  return best.type === "pass" ? text : null;
}

export interface OptionsBoxSettings {
  /** The line above the options. */
  readonly title: (string | Node)[];
  /** The tag on the move the decision was reviewed for: "you", "in the game", "the routine move". */
  readonly chosenTag: string;
  /** A move tried again, tagged "retry" (or `triedTag`). */
  readonly tried?: Action | null;
  readonly triedTag?: string;
  /** No longer used: the cards on the table carry their own labels. */
  readonly bestOnly?: boolean;
}

/** Every option at a decision with its expected points and odds, the recommended one first. */
export function optionsBox(d: DecisionReview, settings: OptionsBoxSettings): HTMLElement {
  const { tried = null } = settings;
  {
    const options = el("div", "options");
    const title = el("div", "options-title");
    title.append(...settings.title);
    options.append(title);
    // The recommended move leads, then the rest from the highest down. Options
    // within the tie margin of the top count as equally good and say so, so a
    // row a hair above the recommended one doesn't read as a contradiction.
    const rank = (v: (typeof d.values)[number]) => (actionEquals(v.action, d.best) ? 2 : actionEquals(v.action, d.chosen) ? 1 : 0);
    const sorted = [...d.values].sort((a, b) => Number(rank(b) === 2) - Number(rank(a) === 2) || b.value - a.value || rank(b) - rank(a));
    const top = Math.max(...sorted.map((v) => v.value));
    // Where the score decided the verdict each option shows its chance of winning the game (what the grade went by) with
    // its plain expected points beside it; everywhere else the one figure, as ever.
    const wins = byScore(d) && sorted.every((v) => num(v.win) !== null && num(v.points) !== null);
    const shown = (v: (typeof d.values)[number]) => (wins ? v.points! : v.value);
    const max = Math.max(...sorted.map((v) => Math.abs(shown(v))), 0.5);
    if (wins) options.classList.add("with-win");
    const rows = el("ul", "option-list");
    for (const v of sorted) {
      const isChosen = actionEquals(v.action, d.chosen);
      const isBest = actionEquals(v.action, d.best);
      const row = el("li", "option-row");
      if (isChosen) row.classList.add("chosen");
      const name = el("span", "option-name");
      name.append(...actionLabel(v.action, d.before));
      if (isChosen) name.append(el("span", "option-tag yours", settings.chosenTag));
      if (tried && actionEquals(v.action, tried) && !isChosen) name.append(el("span", "option-tag yours", settings.triedTag ?? "retry"));
      if (isBest) name.append(el("span", "option-tag best", "best"));
      else if (top - v.value < THRESHOLDS.best || v.value >= d.bestValue) {
        const tag = el("span", "option-tag level", "as good");
        tag.title = "Within the margin of error of the best move";
        name.append(tag);
      }
      const bar = el("span", "option-bar");
      bar.setAttribute("aria-hidden", "true");
      const worth = shown(v);
      const fill = el("span", `option-fill ${wins ? "win" : worth < 0 ? "negative" : ""}`);
      // The bar is the figure the grade went by: the chance of winning from the left edge, or the points either side of zero.
      fill.style.width = wins ? `${Math.max(0, Math.min(100, 100 * v.win!))}%` : `${(Math.abs(worth) / max) * 50}%`;
      if (wins) bar.classList.add("win");
      bar.append(fill);
      const value = el("span", "option-value", signed(worth));
      value.title = `About ${signed(worth)} points for ${poss(d.seat)} team this hand, on average`;
      if (!wins) row.append(name, bar, value);
      if (wins) {
        const win = el("span", "option-win", winShown(v.win!));
        win.title = `${capitalPoss(d.seat)} team wins the game about ${winShown(v.win!)} of the time after this`;
        win.setAttribute("aria-label", `wins the game ${winShown(v.win!)}`);
        row.append(name, bar, win, value);
      }
      row.append(...oddsLines(v, teamOf(d.seat)));
      rows.append(row);
    }
    if (wins) {
      const head = el("div", "option-heads");
      head.setAttribute("aria-hidden", "true");
      head.append(el("span", "", "wins"), el("span", "", "points"));
      options.append(head);
    }
    options.append(rows);
    const deals = num(d.deals);
    if (deals !== null && deals > 0) {
      options.append(el("p", "options-note", `Averaged over ${deals} ways the unseen cards could lie, given the bidding and the cards played.`));
    }
    if (wins) options.append(el("p", "options-note", `Wins: the chance of winning the game after each option, read from how the hand ends on each of those deals and the score. The grade goes by it.`));
    return options;
  }
}


/** What the player knew: the bidding so far, the upcard, trump, and the cards already played. */
export function contextBox(d: DecisionReview): HTMLElement {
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
  if ((s.phase === "bid1" || s.phase === "bid2") && s.log.length > 0 && placeShown(s.dealer, d.seat)) up.push(` · ${subj(d.seat)} ${verb(d.seat, "are", "is")} ${placeShown(s.dealer, d.seat)}`);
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
  if (bids.length === 0) line("Round 1", [`${Subj(d.seat)}${placeNote(s.dealer, d.seat)} ${verb(d.seat, "are", "is")} first to speak`]);

  if (s.trump && s.maker !== null && s.phase === "play") {
    line("Trump", [suitSpan(s.trump), ` ${SUIT_NAMES[s.trump]}, called by ${s.maker === 0 && playerIsYou() ? "you" : seatName(s.maker)}${s.alone ? ", alone" : ""}`]);
  }
  if (s.phase === "play") {
    const tricks = [0, 0];
    for (const t of s.tricks) tricks[teamOf(t.winner!)]!++;
    const need = 3 - tricks[teamOf(d.seat)]!;
    const left = 5 - s.tricks.length;
    // With the tricks, what the count means for the side to move, where it isn't plain.
    const goal = s.maker !== null && teamOf(s.maker) === teamOf(d.seat) ? "to make it" : "for a euchre";
    const note = need <= 0 || need !== left ? "" : ` · ${poss(d.seat)} side needs ${left === 1 ? "this one" : left === 2 ? "both that are left" : `all ${left} that are left`} ${goal}`;
    line("Tricks", [`${TEAM_NAMES[0]} ${tricks[0]} · ${TEAM_NAMES[1]} ${tricks[1]}${note}`]);
  }
  if (s.phase === "play" && s.discarded && s.dealer === d.seat) {
    line("Discarded", [...cardLabel(s.discarded), ` (only ${subj(d.seat)} ${verb(d.seat, "know", "knows")} this)`]);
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
    seen.open = playedOpen;
    seen.addEventListener("toggle", () => (playedOpen = seen.open));
    box.append(seen);
  }
  return box;
}

/** Whether "Cards played so far" stays open from move to move. */
let playedOpen = false;
