import { type DecisionReview, type OptionValue, type ScoreReading, gradeFor } from "../analysis/analyze";
import type { Outcomes } from "../ai/search";
import { type Suit, cardKey, parseCard } from "../engine/cards";
import { type Action, type HandState, actionEquals, applyAction, dealHand, teamOf } from "../engine/hand";
import { deckFor, soundKey } from "../engine/match";

/**
 * A practice puzzle: one decision of South's, with what every option is worth (expected hand points,
 * from the review's honest playouts; one of the player's own mistakes is graded as the review graded
 * it, with the match score counted, and carries the win chances too). It is stored small: the deal comes back from its seed, the
 * moves up to the decision are replayed, and the options carry their values.
 */


import type { Category, Level, PuzzleData, PuzzleOption, PuzzleScore } from "./types";

export * from "./types";

const OUTCOME_ORDER = ["euchred", "makerOne", "march", "loner", "oppEuchred", "oppOne", "oppMarch", "oppLoner"] as const satisfies readonly (keyof Outcomes)[];

const SUIT_LETTER: Record<Suit, string> = { spades: "S", hearts: "H", clubs: "C", diamonds: "D" };
const LETTER_SUIT: Record<string, Suit> = { S: "spades", H: "hearts", C: "clubs", D: "diamonds" };

export function actionToken(action: Action): string {
  switch (action.type) {
    case "pass":
      return "P";
    case "orderUp":
      return action.alone ? "O!" : "O";
    case "callTrump":
      return `C${SUIT_LETTER[action.suit]}${action.alone ? "!" : ""}`;
    case "discard":
      return `X${cardKey(action.card)}`;
    case "play":
      return cardKey(action.card);
  }
}

export function parseAction(token: string): Action {
  if (token === "P") return { type: "pass" };
  if (token === "O" || token === "O!") return { type: "orderUp", alone: token === "O!" };
  if (/^C[SHCD]!?$/.test(token)) return { type: "callTrump", suit: LETTER_SUIT[token[1]!]!, alone: token.endsWith("!") };
  if (token.startsWith("X")) return { type: "discard", card: parseCard(token.slice(1)) };
  return { type: "play", card: parseCard(token) };
}

const round = (n: number, places = 3) => Math.round(n * 10 ** places) / 10 ** places;

export function optionOf(value: OptionValue): PuzzleOption {
  const o = value.outcomes;
  const scored = value.points !== undefined && value.win !== undefined ? { p: round(value.points), w: round(value.win, 4) } : {};
  return { a: actionToken(value.action), v: round(value.value), ...scored, ...(o ? { o: OUTCOME_ORDER.map((k) => round(o[k])) } : {}) };
}

/** How the score bore on a mistake, as it is stored with the puzzle. */
export function scoreOf(m: ScoreReading): PuzzleScore {
  return { pt: round(m.point, 4), r: round(m.rate, 4), w: round(m.winLoss, 4), we: round(m.winLossError, 4), pb: actionToken(m.pointsBest), pl: round(m.pointsLoss), ...(m.matters ? { k: m.matters === "answer" ? "a" : "s" } : {}) };
}

/** The hand just before a puzzle's decision. Throws if its moves don't replay as a legal hand. */
export function puzzleState(p: Pick<PuzzleData, "seed" | "key" | "hand" | "dealer" | "acts">): HandState {
  let s = dealHand(deckFor(p.seed, p.hand, soundKey(p.key) ? p.key : undefined), p.dealer);
  for (const token of p.acts.split(" ")) if (token) s = applyAction(s, parseAction(token));
  return s;
}

/**
 * The hand card by card from the first lead to the decision, when tricks were finished before it: what the
 * player would have seen, and has to be shown before being asked. Empty when everything played is on the table.
 */
export function leadUp(p: Pick<PuzzleData, "seed" | "key" | "hand" | "dealer" | "acts">): HandState[] {
  let s = dealHand(deckFor(p.seed, p.hand, soundKey(p.key) ? p.key : undefined), p.dealer);
  const states: HandState[] = [];
  for (const token of p.acts.split(" ")) {
    if (!token) continue;
    if (s.phase === "play") states.push(s);
    s = applyAction(s, parseAction(token));
  }
  return s.phase === "play" && s.tricks.length > 0 ? [...states, s] : [];
}

/** Whether everything played so far is there to be seen on the table: a Rush, which has no time to play tricks out, asks only these. */
export function nothingMissed(p: Parameters<typeof leadUp>[0]): boolean {
  try {
    return leadUp(p).length === 0;
  } catch {
    return false;
  }
}

/**
 * How hard a puzzle is taken to be, by rule of thumb: the smaller the gap, the less the routine move
 * looks wrong. Easy when the routine move is far behind, hard when the gap is small or when the
 * Expert bot's own search missed the best move too.
 */
export function levelOf(loss: number, botFound: boolean): Level {
  return !botFound || loss < HARD_BELOW ? 3 : loss >= EASY_FROM ? 1 : 2;
}
export const EASY_FROM = 0.7;
export const HARD_BELOW = 0.45;

/** Which kind of decision a spot is. */
export function categorize(before: HandState, best: Action, obvious: Action): Category {
  const alone = (a: Action) => (a.type === "orderUp" || a.type === "callTrump") && a.alone;
  if (alone(best) || alone(obvious) || (before.alone && before.phase === "play")) return "loners";
  if (before.phase === "bid1" || before.phase === "bid2") return "bidding";
  if (before.phase === "discard") return "discards";
  if (before.trick && before.trick.plays.length === 0) return "leads";
  return before.maker !== null && teamOf(before.maker) === teamOf(before.turn) ? "makers" : "defence";
}

/** The puzzle as the review's own kind of decision, so the review's Retry machinery can show and judge it. */
export function puzzleDecision(p: PuzzleData): DecisionReview {
  const before = puzzleState(p);
  if (before.turn !== 0 || before.phase === "done") throw new Error("Not a decision of South's");
  const values: OptionValue[] = p.opts.map((opt) => {
    const o = opt.o;
    const outcomes = o && o.length === OUTCOME_ORDER.length ? (Object.fromEntries(OUTCOME_ORDER.map((k, i) => [k, o[i]!])) as unknown as Outcomes) : undefined;
    const scored = typeof opt.p === "number" && typeof opt.w === "number" ? { points: opt.p, win: opt.w } : {};
    return { action: parseAction(opt.a), value: opt.v, ...scored, ...(outcomes ? { outcomes } : {}) };
  });
  const find = (token: string) => {
    const action = parseAction(token);
    const value = values.find((v) => actionEquals(v.action, action));
    if (!value) throw new Error("A puzzle move is not among its options");
    return value;
  };
  const best = find(p.best);
  const chosen = find(p.obvious);
  // One of the player's own mistakes, graded with the match score: how the score bore on it.
  const m = p.m;
  const match: ScoreReading | undefined =
    m && p.score ? { score: p.score, point: m.pt, rate: m.r, winLoss: m.w, winLossError: m.we, pointsBest: find(m.pb).action, pointsLoss: m.pl, ...(m.k ? { matters: m.k === "a" ? ("answer" as const) : ("size" as const) } : {}) } : undefined;
  return {
    step: before.log.length,
    seat: 0,
    before,
    chosen: chosen.action,
    chosenValue: chosen.value,
    best: best.action,
    bestValue: best.value,
    values,
    loss: p.loss,
    grade: gradeFor(p.loss, 0, values.length),
    ...(match ? { match } : {}),
    deals: p.deals,
    lossError: p.err,
  };
}
