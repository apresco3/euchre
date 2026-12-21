import { type Action, type HandState, type Seat, actionEquals, legalActions } from "../engine/hand";
import type { MatchState } from "../engine/match";
import { matchHands, replayHand } from "../engine/timeline";
import { mixSeed } from "../engine/rng";
import { observe } from "../engine/view";
import { type ActionValue, mean } from "../ai/search";
import { evaluateWithRollouts } from "../ai/rollout";
import { cardValue, heuristicAction } from "../ai/heuristic";
import { RANKS, type Suit } from "../engine/cards";

/**
 * Post-game review. Replays every hand and, for each decision a player made,
 * scores all the options they had with a deeper search than the bots use.
 * Options are judged only on what that player could see at the time, never
 * on cards revealed later, so a sound play that happened to lose still grades
 * well. Values are expected hand points for the player's team.
 */

export type Grade = "great" | "best" | "good" | "inaccuracy" | "mistake" | "blunder" | "forced";

export const GRADE_LABELS: Record<Grade, string> = {
  great: "Great move",
  best: "Best",
  good: "Good",
  inaccuracy: "Inaccuracy",
  mistake: "Mistake",
  blunder: "Blunder",
  forced: "Forced",
};

/** Expected points given up versus the best option, at or above which each grade starts. */
export const THRESHOLDS = { best: 0.03, good: 0.12, inaccuracy: 0.3, mistake: 0.6 } as const;
/** A best move is "great" when every other option was at least this much worse. */
export const GREAT_GAP = 0.5;

export function gradeFor(loss: number, secondBestGap: number, options: number): Grade {
  if (options <= 1) return "forced";
  if (loss < THRESHOLDS.best) return secondBestGap >= GREAT_GAP ? "great" : "best";
  if (loss < THRESHOLDS.good) return "good";
  if (loss < THRESHOLDS.inaccuracy) return "inaccuracy";
  if (loss < THRESHOLDS.mistake) return "mistake";
  return "blunder";
}

/** 0-100 score for one decision; 100 for the best move, falling off as more points are given up. */
export function decisionAccuracy(loss: number): number {
  return 100 * Math.exp(-1.2 * Math.max(0, loss));
}

export interface DecisionReview {
  /** Index of this action in the hand's log. */
  readonly step: number;
  readonly seat: Seat;
  /** The hand just before the decision. */
  readonly before: HandState;
  readonly chosen: Action;
  readonly chosenValue: number;
  readonly best: Action;
  readonly bestValue: number;
  readonly values: readonly ActionValue[];
  readonly loss: number;
  readonly grade: Grade;
}

export interface HandReview {
  readonly handNumber: number;
  /** The hand as dealt. */
  readonly start: HandState;
  /** The hand once finished. */
  readonly end: HandState;
  /** Every state from deal to finish: states[i] is the hand before log[i]. */
  readonly states: readonly HandState[];
  readonly decisions: readonly DecisionReview[];
}

export interface GameReview {
  readonly seat: Seat;
  readonly hands: readonly HandReview[];
  /** Mean decision accuracy over decisions that had a real choice. */
  readonly accuracy: number;
  readonly counts: Readonly<Record<Grade, number>>;
}

export interface AnalysisOptions {
  /** Deals of the hidden cards per decision, from your point of view. */
  readonly samples: number;
  /** Deals each player samples for their own plays during a rollout. */
  readonly playerSamples?: number;
  /** Solve exactly once this many tricks or fewer remain. */
  readonly exactTricks?: number;
}

/**
 * About 10 s per hand on a laptop; hands are analyzed in the background
 * while the next one is played.
 */
export const DEFAULT_ANALYSIS: AnalysisOptions = { samples: 80, playerSamples: 16, exactTricks: 2 };

export { matchHands, replayHand };

/** Number of decisions `seat` made in the match (for progress bars). */
export function countDecisions(match: MatchState, seat: Seat): number {
  return matchHands(match).reduce((n, hand) => n + hand.log.filter((e) => e.seat === seat).length, 0);
}

/**
 * How much of a measured loss to forgive as sampling noise, in standard errors.
 * Each option is scored on the same sampled deals, so the noise is that of
 * the deal-by-deal difference between the chosen and the best option.
 */
export const NOISE_ALLOWANCE = 1;

export function reviewDecision(before: HandState, chosen: Action, step: number, options: AnalysisOptions, seed: number): DecisionReview {
  const seat = before.turn;
  const legal = legalActions(before);
  if (legal.length === 1) {
    const values = [{ action: legal[0]!, value: 0 }];
    return { step, seat, before, chosen, chosenValue: 0, best: chosen, bestValue: 0, values, loss: 0, grade: "forced" };
  }
  const view = observe(before, seat);
  // After each option, the rest of the hand is played by players who only
  // know what they have seen, so nobody (you included) plays as if they
  // could see the hidden cards.
  const { actions, perDeal } = evaluateWithRollouts(view, {
    deals: options.samples,
    playerSamples: options.playerSamples ?? 16,
    exactTricks: options.exactTricks ?? 2,
    seed,
  });
  const values = actions.map((action, i) => ({ action, value: mean(perDeal[i]!) }));
  const chosenIndex = actions.findIndex((a) => actionEquals(a, chosen));
  if (chosenIndex < 0) throw new Error("The chosen action wasn't legal");

  const bestIndex = recommendedIndex(values, heuristicAction(view), before.trump);
  const bestValue = values[bestIndex]!.value;

  const diffs = perDeal[bestIndex]!.map((b, d) => b - perDeal[chosenIndex]![d]!);
  const measured = Math.max(0, mean(diffs));
  const loss = Math.max(0, measured - NOISE_ALLOWANCE * standardError(diffs));
  const others = values.filter((_, i) => i !== chosenIndex).map((v) => v.value);
  const isBest = loss < THRESHOLDS.best;
  const secondBestGap = isBest ? values[chosenIndex]!.value - Math.max(...others) : 0;
  return {
    step,
    seat,
    before,
    chosen,
    chosenValue: values[chosenIndex]!.value,
    // When the player's move was as good as the top one, show theirs as best.
    best: isBest ? chosen : actions[bestIndex]!,
    bestValue,
    values,
    loss,
    grade: gradeFor(loss, secondBestGap, legal.length),
  };
}

/**
 * The option to recommend. Several options are often worth the same (in
 * your hand, K♠, Q♠ and 10♦ might all be −1.09), so among those as good as
 * the top one, prefer the move a sound player would naturally make, then
 * the cheapest card to give up: never trump or an ace when a low card does
 * as well.
 */
export function recommendedIndex(values: readonly ActionValue[], natural: Action, trump: Suit | null): number {
  const top = Math.max(...values.map((v) => v.value));
  const tied = values.map((_, i) => i).filter((i) => top - values[i]!.value < THRESHOLDS.best);
  const naturalIndex = tied.find((i) => actionEquals(values[i]!.action, natural));
  if (naturalIndex !== undefined) return naturalIndex;
  const cost = (a: Action) =>
    (a.type === "play" || a.type === "discard") && trump ? cardValue(a.card, trump) + RANKS.indexOf(a.card.rank) / 100 : 0;
  return tied.reduce((best, i) => {
    const [ci, cb] = [cost(values[i]!.action), cost(values[best]!.action)];
    return ci < cb || (ci === cb && values[i]!.value > values[best]!.value) ? i : best;
  });
}

function standardError(xs: readonly number[]): number {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  const variance = xs.reduce((a, x) => a + (x - m) ** 2, 0) / (xs.length - 1);
  return Math.sqrt(variance / xs.length);
}

/** Reviews every decision `seat` made in a match. */
export function analyzeMatch(
  match: MatchState,
  seat: Seat,
  options: AnalysisOptions = DEFAULT_ANALYSIS,
  onProgress?: (done: number, total: number) => void,
): GameReview {
  const total = countDecisions(match, seat);
  let done = 0;
  const hands = matchHands(match).map((finished, i) =>
    analyzeHand({ seed: match.seed, rules: match.rules }, i + 1, finished, seat, options, () => onProgress?.(++done, total)),
  );
  return summarize(seat, hands);
}

/**
 * Reviews `seat`'s decisions in one finished hand. Hands are independent, so
 * each can be analyzed as soon as it ends, while the next one is played.
 */
export function analyzeHand(
  match: Pick<MatchState, "seed" | "rules">,
  handNumber: number,
  finished: HandState,
  seat: Seat,
  options: AnalysisOptions = DEFAULT_ANALYSIS,
  onDecision?: () => void,
): HandReview {
  const states = replayHand(match, handNumber, finished);
  const decisions: DecisionReview[] = [];
  finished.log.forEach(({ seat: actor, action }, step) => {
    if (actor !== seat) return;
    const seed = mixSeed(match.seed ^ 0x5eed, handNumber * 1000 + step);
    decisions.push(reviewDecision(states[step]!, action, step, options, seed));
    onDecision?.();
  });
  return { handNumber, start: states[0]!, end: states.at(-1)!, states, decisions };
}

export function summarize(seat: Seat, hands: HandReview[]): GameReview {
  const counts: Record<Grade, number> = { great: 0, best: 0, good: 0, inaccuracy: 0, mistake: 0, blunder: 0, forced: 0 };
  const scored: number[] = [];
  for (const hand of hands) {
    for (const d of hand.decisions) {
      counts[d.grade]++;
      if (d.grade !== "forced") scored.push(decisionAccuracy(d.loss));
    }
  }
  const accuracy = scored.length ? scored.reduce((a, b) => a + b, 0) / scored.length : 100;
  return { seat, hands, accuracy, counts };
}
