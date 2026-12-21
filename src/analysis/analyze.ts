import { type Action, type HandState, type Seat, SEATS, actionEquals, legalActions } from "../engine/hand";
import type { MatchState } from "../engine/match";
import { matchHands, replayHand } from "../engine/timeline";
import { mixSeed } from "../engine/rng";
import { observe } from "../engine/view";
import { type ActionValue, mean, preferredIndex } from "../ai/search";
import { RolloutEvaluator } from "../ai/rollout";
import { heuristicAction } from "../ai/heuristic";
import type { Suit } from "../engine/cards";
import { reasonsFor } from "./reasons";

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
/**
 * A best move is "great" when it stood alone, every other option at least
 * this much worse, and it was not simply the routine move: the rule-based
 * player would have done something else.
 */
export const GREAT_GAP = 0.5;

/**
 * `secondBestGap` is how far the move was ahead of every other option;
 * `routine` says the rule-based player would have made the same move.
 */
export function gradeFor(loss: number, secondBestGap: number, options: number, routine = false): Grade {
  if (options <= 1) return "forced";
  if (loss < THRESHOLDS.best) return secondBestGap >= GREAT_GAP && !routine ? "great" : "best";
  if (loss < THRESHOLDS.good) return "good";
  if (loss < THRESHOLDS.inaccuracy) return "inaccuracy";
  if (loss < THRESHOLDS.mistake) return "mistake";
  return "blunder";
}

/**
 * 0-100 accuracy for play that gives up `meanLoss` expected points per
 * decision on average (counting only decisions with a real choice). 100 is
 * giving up nothing. The scale is set so that random legal play lands
 * around 30, the rule-based bot in the mid 80s and the table's search bots
 * at 98 to 99 (measured with `RUN=accuracy npm run arena`).
 */
export function accuracyFor(meanLoss: number): number {
  return 100 * Math.exp(-Math.pow(Math.max(0, meanLoss) / ACCURACY_SCALE, ACCURACY_POWER));
}
const ACCURACY_SCALE = 0.24;
const ACCURACY_POWER = 1.5;

/** The same score for a single decision. */
export function decisionAccuracy(loss: number): number {
  return accuracyFor(loss);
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
  /** Expected points given up versus the best option; the number the grade comes from. */
  readonly loss: number;
  readonly grade: Grade;
  /** Deals of the hidden cards the options were scored on. */
  readonly deals?: number;
  /** Standard error of `loss`: how far sampling luck could plausibly move it. */
  readonly lossError?: number;
  /** Short facts the player knew that bear on the decision. */
  readonly reasons?: string[];
}

export interface HandReview {
  readonly handNumber: number;
  /** The hand as dealt. */
  readonly start: HandState;
  /** The hand once finished. */
  readonly end: HandState;
  /** Every state from deal to finish: states[i] is the hand before log[i]. */
  readonly states: readonly HandState[];
  /** The reviewed player's decisions, in order. */
  readonly decisions: readonly DecisionReview[];
  /** The other three seats' decisions, in order, when every seat was reviewed. */
  readonly others?: readonly DecisionReview[];
  /** Expected points the reviewed player gave up in this hand. */
  readonly pointsLost?: number;
}

/** How one seat played over the match. */
export interface SeatSummary {
  readonly seat: Seat;
  /** 0-100; see GameReview.accuracy. */
  readonly accuracy: number;
  /** Expected points given up over the match, and its split. */
  readonly pointsLost: number;
  readonly biddingLost: number;
  readonly playLost: number;
  /** Decisions with a real choice. */
  readonly decisions: number;
  readonly counts: Readonly<Record<Grade, number>>;
}

/** Expected points given up over the match. Bidding includes the dealer's discard. */
export interface PointsLost {
  readonly total: number;
  readonly bidding: number;
  readonly play: number;
  /** One entry per hand, in order. */
  readonly perHand: readonly number[];
}

export interface GameReview {
  readonly seat: Seat;
  readonly hands: readonly HandReview[];
  /**
   * 0-100, from the expected points given up per decision that had a real
   * choice (see accuracyFor). Never shows as 100 when any move was an
   * inaccuracy or worse.
   */
  readonly accuracy: number;
  readonly counts: Readonly<Record<Grade, number>>;
  /** Expected points the reviewed player gave up. */
  readonly pointsLost: PointsLost;
  /**
   * Every seat's summary, indexed by seat. Seats that were not reviewed
   * (see AnalysisOptions.allSeats) are missing: check `players[seat]`.
   */
  readonly players: readonly (SeatSummary | undefined)[];
}

export interface AnalysisOptions {
  /**
   * Deals of the hidden cards per decision, from the player's point of view.
   * With a higher cap below this is only the first batch: more are added
   * until the grade is settled.
   */
  readonly samples: number;
  /** Most deals to spend on a play or discard. Defaults to `samples`. */
  readonly maxSamples?: number;
  /** Most deals to spend on a bid. Defaults to `maxSamples`. */
  readonly maxBidSamples?: number;
  /** Deals each player samples for their own plays during a rollout. */
  readonly playerSamples?: number;
  /** Deals each player samples for their own bids during a rollout. */
  readonly bidSamples?: number;
  /** Solve exactly once this many tricks or fewer remain. */
  readonly exactTricks?: number;
  /** Who bids after an option; see RolloutOptions.bidder. */
  readonly bidder?: "bots" | "rules";
  /** Review the other three seats too (for their accuracy), not just the player's. */
  readonly allSeats?: boolean;
  /** Settings for the other seats' decisions, which only feed a summary. */
  readonly others?: Partial<Omit<AnalysisOptions, "allSeats" | "others">>;
}

/**
 * Hands are analyzed in the background while the next one is played, a
 * decision per worker. Clear decisions stop after the first batch; close
 * ones keep sampling up to the caps.
 */
export const DEFAULT_ANALYSIS: AnalysisOptions = {
  samples: 40,
  maxSamples: 160,
  maxBidSamples: 400,
  playerSamples: 16,
  bidSamples: 16,
  exactTricks: 2,
  allSeats: true,
  others: { samples: 30, maxSamples: 60, maxBidSamples: 90 },
};

/** The settings for one seat's decisions: the player's own, or the lighter ones for everyone else. */
export function optionsFor(options: AnalysisOptions, own: boolean): AnalysisOptions {
  return own || !options.others ? options : { ...options, ...options.others };
}

export { matchHands, replayHand };

/** Number of decisions `seat` made in the match (for progress bars). */
export function countDecisions(match: MatchState, seat: Seat): number {
  return matchHands(match).reduce((n, hand) => n + hand.log.filter((e) => e.seat === seat).length, 0);
}

/** Seed for one decision's analysis, so a decision reviews the same way wherever it is run. */
export function decisionSeed(matchSeed: number, handNumber: number, step: number): number {
  return mixSeed(matchSeed ^ 0x5eed, handNumber * 1000 + step);
}

/**
 * How sure the sampling has to be before it stops, in standard errors of the
 * loss. Each option is scored on the same sampled deals, so the noise is
 * that of the deal-by-deal difference between two options.
 */
export const CONFIDENCE = 2;

interface Verdict {
  readonly values: ActionValue[];
  readonly bestIndex: number;
  readonly loss: number;
  readonly lossError: number;
  /** True when more deals could not plausibly change the grade. */
  readonly settled: boolean;
}

/**
 * `a` minus `b` deal by deal, over the deals both were scored on (an option
 * retired early has fewer).
 */
function paired(a: readonly number[], b: readonly number[]): number[] {
  const n = Math.min(a.length, b.length);
  const out = new Array<number>(n);
  for (let d = 0; d < n; d++) out[d] = a[d]! - b[d]!;
  return out;
}

/** Reads the grade-deciding numbers off the deals scored so far. */
function judge(evaluator: RolloutEvaluator, chosenIndex: number, natural: Action, trump: Suit | null, softCap: number): Verdict {
  const { perDeal } = evaluator;
  // Options still in the running share every deal, so their means compare directly.
  // A retired option is placed by how far it trailed the leader on the deals it did play.
  const live = evaluator.actions.map((_, i) => !evaluator.isRetired(i));
  const leader = live.reduce((best, on, i) => (on && (best < 0 || mean(perDeal[i]!) > mean(perDeal[best]!)) ? i : best), -1);
  const values: ActionValue[] = evaluator.actions.map((action, i) => ({
    action,
    value: live[i] ? mean(perDeal[i]!) : mean(perDeal[leader]!) - mean(paired(perDeal[leader]!, perDeal[i]!)),
    outcomes: evaluator.outcomes(i),
  }));
  const bestIndex = recommendedIndex(values, natural, trump);
  const ahead = (i: number) => paired(perDeal[i]!, perDeal[chosenIndex]!);

  let loss = 0;
  let lossError = 0;
  let low = 0;
  let high = 0;
  if (bestIndex !== chosenIndex && values[bestIndex]!.value > values[chosenIndex]!.value) {
    const diffs = ahead(bestIndex);
    loss = mean(diffs);
    lossError = standardError(diffs);
    low = loss - CONFIDENCE * lossError;
    high = loss + CONFIDENCE * lossError;
  } else {
    // The chosen move is on top: the doubt is whether some other option is really better.
    for (let i = 0; i < values.length; i++) {
      if (i === chosenIndex || !live[i]) continue;
      const diffs = ahead(i);
      const error = standardError(diffs);
      if (mean(diffs) + CONFIDENCE * error > high) {
        high = mean(diffs) + CONFIDENCE * error;
        lossError = error;
      }
    }
  }
  const between = (t: number) => low < t && t < high;
  // The lines that decide whether a move is flagged get the full budget;
  // telling Best from Good is worth only a little extra.
  const flagged = between(THRESHOLDS.good) || between(THRESHOLDS.inaccuracy) || between(THRESHOLDS.mistake);
  const fine = between(THRESHOLDS.best) && evaluator.deals < softCap;

  // Stop spending deals on options that are plainly out of it: not the move
  // made, not the recommendation, and behind the leader beyond any doubt.
  for (let i = 0; i < values.length; i++) {
    if (!live[i] || i === chosenIndex || i === bestIndex || i === leader) continue;
    const behind = paired(perDeal[leader]!, perDeal[i]!);
    if (mean(behind) - RETIRE_CONFIDENCE * standardError(behind) > RETIRE_GAP) evaluator.retire(i);
  }
  return { values, bestIndex, loss, lossError, settled: !flagged && !fine };
}

/** An option is dropped from further deals once it trails the leader by more than this, this surely. */
const RETIRE_GAP = 0.1;
const RETIRE_CONFIDENCE = 3;

export function reviewDecision(before: HandState, chosen: Action, step: number, options: AnalysisOptions, seed: number): DecisionReview {
  const seat = before.turn;
  const legal = legalActions(before);
  if (legal.length === 1) {
    const values = [{ action: legal[0]!, value: 0 }];
    return { step, seat, before, chosen, chosenValue: 0, best: chosen, bestValue: 0, values, loss: 0, grade: "forced" };
  }
  const view = observe(before, seat);
  // After each option, the rest of the hand is bid and played by players who
  // only know what they have seen, so nobody (you included) plays as if they
  // could see the hidden cards.
  const evaluator = new RolloutEvaluator(view, {
    playerSamples: options.playerSamples ?? 16,
    bidSamples: options.bidSamples,
    exactTricks: options.exactTricks ?? 2,
    bidder: options.bidder,
    seed,
  });
  const chosenIndex = evaluator.actions.findIndex((a) => actionEquals(a, chosen));
  if (chosenIndex < 0) throw new Error("The chosen action wasn't legal");
  const natural = heuristicAction(view);
  const batch = Math.max(1, options.samples);
  const bidding = before.phase === "bid1" || before.phase === "bid2";
  const cap = Math.max(batch, (bidding ? options.maxBidSamples : undefined) ?? options.maxSamples ?? batch);

  // Keep dealing until the grade is clear or the budget runs out.
  let verdict: Verdict;
  do {
    evaluator.add(Math.min(batch, cap - evaluator.deals));
    verdict = judge(evaluator, chosenIndex, natural, before.trump, 2 * batch);
  } while (!verdict.settled && evaluator.deals < cap);

  const { values, bestIndex, loss, lossError } = verdict;
  const chosenValue = values[chosenIndex]!.value;
  const isBest = loss < THRESHOLDS.best;
  const others = values.filter((_, i) => i !== chosenIndex).map((v) => v.value);
  const secondBestGap = isBest ? chosenValue - Math.max(...others) : 0;
  // When the player's move was as good as the top one, show theirs as best.
  const best = isBest ? chosen : values[bestIndex]!.action;
  return {
    step,
    seat,
    before,
    chosen,
    chosenValue,
    best,
    bestValue: isBest ? chosenValue : values[bestIndex]!.value,
    values,
    loss,
    grade: gradeFor(loss, secondBestGap, legal.length, actionEquals(natural, chosen)),
    deals: evaluator.deals,
    lossError,
    reasons: reasonsFor(view, chosen, best, values),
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
  return preferredIndex(values, natural, trump, undefined, THRESHOLDS.best);
}

function standardError(xs: readonly number[]): number {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  const variance = xs.reduce((a, x) => a + (x - m) ** 2, 0) / (xs.length - 1);
  return Math.sqrt(variance / xs.length);
}

/** Reviews every decision `seat` made in a match (and the other seats', with `options.allSeats`). */
export function analyzeMatch(
  match: MatchState,
  seat: Seat,
  options: AnalysisOptions = DEFAULT_ANALYSIS,
  onProgress?: (done: number, total: number) => void,
): GameReview {
  const total = options.allSeats ? matchHands(match).reduce((n, hand) => n + hand.log.length, 0) : countDecisions(match, seat);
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
  const reviews: DecisionReview[] = [];
  finished.log.forEach(({ seat: actor, action }, step) => {
    if (actor !== seat && !options.allSeats) return;
    reviews.push(reviewDecision(states[step]!, action, step, optionsFor(options, actor === seat), decisionSeed(match.seed, handNumber, step)));
    onDecision?.();
  });
  return buildHandReview(handNumber, states, seat, reviews, options.allSeats ?? false);
}

/** Puts one hand's reviewed decisions together. */
export function buildHandReview(handNumber: number, states: readonly HandState[], seat: Seat, reviews: readonly DecisionReview[], allSeats: boolean): HandReview {
  const ordered = [...reviews].sort((a, b) => a.step - b.step);
  const decisions = ordered.filter((d) => d.seat === seat);
  const base = { handNumber, start: states[0]!, end: states.at(-1)!, states, decisions, pointsLost: decisions.reduce((n, d) => n + d.loss, 0) };
  return allSeats ? { ...base, others: ordered.filter((d) => d.seat !== seat) } : base;
}

const isBidding = (d: DecisionReview) => d.before.phase !== "play";
const PROBLEMS: readonly Grade[] = ["inaccuracy", "mistake", "blunder"];

function summarizeSeat(seat: Seat, decisions: readonly DecisionReview[]): SeatSummary {
  const counts: Record<Grade, number> = { great: 0, best: 0, good: 0, inaccuracy: 0, mistake: 0, blunder: 0, forced: 0 };
  let scored = 0;
  let biddingLost = 0;
  let playLost = 0;
  for (const d of decisions) {
    counts[d.grade]++;
    if (d.grade === "forced") continue;
    scored++;
    if (isBidding(d)) biddingLost += d.loss;
    else playLost += d.loss;
  }
  let accuracy = scored ? accuracyFor((biddingLost + playLost) / scored) : 100;
  // A game with a flagged move never reads as a perfect 100.
  if (PROBLEMS.some((g) => counts[g] > 0)) accuracy = Math.min(accuracy, 99.4);
  return { seat, accuracy, pointsLost: biddingLost + playLost, biddingLost, playLost, decisions: scored, counts };
}

export function summarize(seat: Seat, hands: HandReview[]): GameReview {
  const bySeat = SEATS.map((s) => hands.flatMap((h) => (s === seat ? h.decisions : (h.others ?? []).filter((d) => d.seat === s))));
  const reviewedAll = hands.length > 0 && hands.every((h) => h.others !== undefined);
  const players = SEATS.map((s) => (s === seat || reviewedAll ? summarizeSeat(s, bySeat[s]!) : undefined));
  const own = players[seat]!;
  const perHand = hands.map((h) => h.decisions.reduce((n, d) => n + d.loss, 0));
  return {
    seat,
    hands,
    accuracy: own.accuracy,
    counts: own.counts,
    pointsLost: { total: own.pointsLost, bidding: own.biddingLost, play: own.playLost, perHand },
    players,
  };
}
