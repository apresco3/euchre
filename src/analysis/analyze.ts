import { type Action, type HandState, type Seat, actionEquals, applyAction, dealHand, legalActions } from "../engine/hand";
import { type MatchState, deckFor } from "../engine/match";
import { mixSeed } from "../engine/rng";
import { observe } from "../engine/view";
import { type ActionValue, evaluateActions } from "../ai/search";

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
  /** Sampled deals per decision. */
  readonly samples: number;
}

export const DEFAULT_ANALYSIS: AnalysisOptions = { samples: 160 };

/** Replays a finished hand from its deal, returning every intermediate state. */
export function replayHand(match: MatchState, handNumber: number, finished: HandState): HandState[] {
  const states = [dealHand(deckFor(match.seed, handNumber), finished.dealer, match.rules)];
  for (const { action } of finished.log) states.push(applyAction(states.at(-1)!, action));
  return states;
}

/** All hands of a match in order, finished or not. */
export function matchHands(match: MatchState): HandState[] {
  return [...match.history, match.hand];
}

/** Number of decisions `seat` made in the match (for progress bars). */
export function countDecisions(match: MatchState, seat: Seat): number {
  return matchHands(match).reduce((n, hand) => n + hand.log.filter((e) => e.seat === seat).length, 0);
}

export function reviewDecision(before: HandState, chosen: Action, step: number, options: AnalysisOptions, seed: number): DecisionReview {
  const seat = before.turn;
  const legal = legalActions(before);
  const values =
    legal.length === 1 ? [{ action: legal[0]!, value: 0 }] : evaluateActions(observe(before, seat), { samples: options.samples, seed });
  const chosenEntry = values.find((v) => actionEquals(v.action, chosen));
  if (!chosenEntry) throw new Error("The chosen action wasn't legal");
  const sorted = [...values].sort((a, b) => b.value - a.value);
  const best = sorted[0]!;
  const loss = Math.max(0, best.value - chosenEntry.value);
  const secondBestGap = sorted.length > 1 ? best.value - sorted[1]!.value : 0;
  const isBest = loss < THRESHOLDS.best;
  return {
    step,
    seat,
    before,
    chosen,
    chosenValue: chosenEntry.value,
    // When the player's move was as good as the top one, show theirs as best.
    best: isBest ? chosen : best.action,
    bestValue: best.value,
    values,
    loss,
    grade: gradeFor(loss, isBest ? secondBestGap : 0, legal.length),
  };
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
  const hands: HandReview[] = matchHands(match).map((finished, i) => {
    const handNumber = i + 1;
    const states = replayHand(match, handNumber, finished);
    const decisions: DecisionReview[] = [];
    finished.log.forEach(({ seat: actor, action }, step) => {
      if (actor !== seat) return;
      const seed = mixSeed(match.seed ^ 0x5eed, handNumber * 1000 + step);
      decisions.push(reviewDecision(states[step]!, action, step, options, seed));
      onProgress?.(++done, total);
    });
    return { handNumber, start: states[0]!, end: states.at(-1)!, states, decisions };
  });
  return summarize(seat, hands);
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
