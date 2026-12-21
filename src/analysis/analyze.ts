import { type Action, type HandState, type Seat, SEATS, actionEquals, legalActions } from "../engine/hand";
import type { MatchState } from "../engine/match";
import { matchHands, replayHand } from "../engine/timeline";
import { mixSeed } from "../engine/rng";
import { observe } from "../engine/view";
import { type ActionValue, type BotLevel, mean, preferredIndex } from "../ai/search";
import { type EvaluatorState, RolloutEvaluator } from "../ai/rollout";
import type { SamplingOptions } from "../ai/sampler";
import { heuristicAction } from "../ai/heuristic";
import { type Card, type Suit, cardEquals, cardStrength, createDeck, effectiveSuit } from "../engine/cards";
import type { PlayerView } from "../engine/view";
import { reasonsFor } from "./reasons";
import { DEAL_PLAYOUTS, type DealValue } from "./luck";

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
 * around 35, the rule-based bot in the high 80s and the table's search bots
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
  /**
   * The same points given up, estimated so that sampling noise does not
   * add to it (see evenLoss): what sums of losses over many decisions are
   * made from where they must not lean one way ("Cards or play?", luck.ts).
   * It can come out a little below zero. Never used for the grade.
   */
  readonly evenLoss?: number;
  /** Short facts the player knew that bear on the decision. */
  readonly reasons?: string[];
  /**
   * True when this is only a first look (see AnalysisOptions.firstLook) at a
   * decision too close to grade on one batch of deals: the grade may change
   * once it has had the rest.
   */
  readonly provisional?: boolean;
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
  /** What the deal was worth before the first bid (see luck.ts), once it has been played out. */
  readonly deal?: DealValue;
  /**
   * Set when the hand was not played to its end by the player (game/skip.ts): the moves from step `from`
   * on were made for them, as in an earlier game on the same cards ("same") or by a bot ("bot"), and are
   * not among `decisions`.
   */
  readonly skipped?: { readonly from: number; readonly how: "same" | "bot" };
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
  /**
   * True on a review handed over before the analysis has finished: close
   * decisions may still be `provisional`, and the other seats arrive hand
   * by hand: a hand has `others` once every decision in it has had at least
   * a first look, and `players` has the other seats' summaries once every
   * hand has (they move a little while their close decisions are settled).
   * `nextReview` brings the fuller version.
   */
  readonly pending?: boolean;
}

/** Where the version after a `pending` review arrives, and that version once it has. */
const laterReviews = new WeakMap<GameReview, { readonly promise: Promise<GameReview>; value: GameReview | null }>();

/** Records where the fuller version of a `pending` review will arrive. */
export function setNextReview(review: GameReview, next: Promise<GameReview>): void {
  const entry = { promise: next, value: null as GameReview | null };
  laterReviews.set(review, entry);
  next.then(
    (value) => (entry.value = value),
    () => {},
  );
}

/**
 * The version that follows a `pending` review: the same game with more of
 * the analysis in (which may itself be pending). Rejects if the analysis is
 * dropped. Null for a finished review.
 */
export function nextReview(review: GameReview): Promise<GameReview> | null {
  return laterReviews.get(review)?.promise ?? null;
}

/** The fullest version of a review that has arrived so far; the review itself if there is none. */
export function latestReview(review: GameReview): GameReview {
  for (let next = laterReviews.get(review)?.value; next; next = laterReviews.get(review)?.value) review = next;
  return review;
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
  /** How the deals are drawn; see RolloutOptions.sampling. For measurements: the review uses the default. */
  readonly sampling?: SamplingOptions;
  /**
   * Stop after the first batch of deals even if the grade is not yet clear;
   * the review is then marked `provisional`. Lets every decision be shown
   * quickly before the close ones get the rest of their deals.
   */
  readonly firstLook?: boolean;
  /**
   * The level of the bots the match was played against. With it the review
   * reads the other players' bids and plays as bots of that level make
   * them, and plays the rest of each hand out with those bots. Left out,
   * everyone is taken for an Expert bot.
   */
  readonly level?: BotLevel;
  /**
   * The seat a person played (with `level`; analyzeHand and MatchAnalysis
   * fill in the reviewed seat). When another seat's decision is reviewed,
   * that person's bids and plays are trusted far less than a bot's.
   */
  readonly human?: Seat | null;
  /** Review the other three seats too (for their accuracy), not just the player's. */
  readonly allSeats?: boolean;
  /**
   * With `allSeats`, in the worker pool (MatchAnalysis): also play each deal
   * out this many times to say what it was worth before the first bid
   * (HandReview.deal; see luck.ts). Left out or 0, deals are not valued.
   */
  readonly dealPlayouts?: number;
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
  dealPlayouts: DEAL_PLAYOUTS,
  others: { samples: 24, maxSamples: 48, maxBidSamples: 72 },
};

/** With a bot level given and nobody named as the person at the table, the reviewed seat is the person. */
export function withTable(options: AnalysisOptions, seat: Seat): AnalysisOptions {
  return options.level && options.human === undefined ? { ...options, human: seat } : options;
}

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
  readonly evenLoss: number;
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
function judge(evaluator: RolloutEvaluator, chosen: number, same: readonly number[], natural: Action, trump: Suit | null, softCap: number): Verdict {
  const { perDeal } = evaluator;
  // An option interchangeable with an earlier one is not played out itself: it reads that one's numbers.
  const chosenIndex = same[chosen]!;
  const scored = (i: number) => same[i] === i;
  // Options still in the running share every deal, so their means compare directly.
  // A retired option is placed by how far it trailed the leader on the deals it did play.
  const live = evaluator.actions.map((_, i) => scored(i) && !evaluator.isRetired(i));
  const leader = live.reduce((best, on, i) => (on && (best < 0 || mean(perDeal[i]!) > mean(perDeal[best]!)) ? i : best), -1);
  // (Kept within the points it actually scored, so an option euchred every time never reads below −2.)
  const valueOf = (i: number) => {
    if (live[i]) return mean(perDeal[i]!);
    const placed = mean(perDeal[leader]!) - mean(paired(perDeal[leader]!, perDeal[i]!));
    return Math.min(Math.max(placed, Math.min(...perDeal[i]!)), Math.max(...perDeal[i]!));
  };
  const values: ActionValue[] = evaluator.actions.map((action, i) => ({ action, value: valueOf(same[i]!), outcomes: evaluator.outcomes(same[i]!) }));
  // The recommendation may be a twin of a scored option (the cheaper of two touching cards, say).
  const recommended = recommendedIndex(values, natural, trump);
  const bestIndex = same[recommended]!;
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
  // A Mistake or Blunder is the review's strongest claim, and one batch of deals can put the
  // size of a big loss off by half a point. It gets a proper sample before it is final.
  const thin = loss >= THRESHOLDS.inaccuracy && evaluator.deals < SERIOUS_MIN_DEALS;
  const rivals = values.map((_, i) => i).filter((i) => live[i] && i !== chosenIndex);
  return { values, bestIndex: recommended, loss, evenLoss: evenLoss(perDeal, chosenIndex, rivals), lossError, settled: !flagged && !fine && !thin };
}

/**
 * Points given up, measured without the flattery of hindsight. `loss` picks
 * the best option and measures its lead on the same deals, so when two
 * options are really worth the same, noise alone makes one of them "better"
 * and the loss is never below zero: added up over a game's decisions that
 * is a few tenths of a point for a player who gave nothing away, and more
 * the fewer deals a decision had. Here the deals are split in two: the best
 * option is picked on one half and its lead over the move made is measured
 * on the other, both ways round, and the two are averaged. Noise then
 * cancels over many decisions instead of piling up (a move that really was
 * best comes out at zero or a shade under), while a real loss keeps its
 * size.
 */
export function evenLoss(perDeal: readonly (readonly number[])[], chosen: number, rivals: readonly number[]): number {
  const own = perDeal[chosen]!;
  // Options still in the running share every deal; a short list (it shouldn't happen) is left out.
  const others = rivals.filter((i) => perDeal[i]!.length >= own.length);
  const n = own.length;
  if (others.length === 0 || n < 2) return 0;
  let total = 0;
  for (const half of [0, 1]) {
    let pick = chosen;
    let top = -Infinity;
    for (const i of [chosen, ...others]) {
      let sum = 0;
      for (let d = half; d < n; d += 2) sum += perDeal[i]![d]!;
      if (sum > top) {
        top = sum;
        pick = i;
      }
    }
    if (pick === chosen) continue;
    let lead = 0;
    let count = 0;
    for (let d = 1 - half; d < n; d += 2) {
      lead += perDeal[pick]![d]! - own[d]!;
      count++;
    }
    total += lead / count;
  }
  return total / 2;
}

/** Deals a Mistake or Blunder rests on before it is final (or the decision's cap, if lower). */
export const SERIOUS_MIN_DEALS = 160;

/** An option is dropped from further deals once it trails the leader by more than this, this surely. */
const RETIRE_GAP = 0.1;
const RETIRE_CONFIDENCE = 3;

export function reviewDecision(before: HandState, chosen: Action, step: number, options: AnalysisOptions, seed: number): DecisionReview {
  return reviewInStages(before, chosen, step, options, seed).review;
}

/** A first look's deals and playouts, for the rest of the decision's review to build on. Plain data: it can be posted between workers. */
export type ReviewProgress = EvaluatorState;

/**
 * reviewDecision in stages. A `provisional` review (a first look at a close
 * decision) comes with its `progress`; given back with the same decision,
 * seed and options (but for `firstLook`), the review carries on from there
 * rather than dealing and playing the same deals again, and ends exactly
 * as it would have in one go.
 */
export function reviewInStages(
  before: HandState,
  chosen: Action,
  step: number,
  options: AnalysisOptions,
  seed: number,
  progress?: ReviewProgress,
): { readonly review: DecisionReview; readonly progress?: ReviewProgress } {
  const seat = before.turn;
  const legal = legalActions(before);
  if (legal.length === 1) {
    const values = [{ action: legal[0]!, value: 0 }];
    return { review: { step, seat, before, chosen, chosenValue: 0, best: chosen, bestValue: 0, values, loss: 0, grade: "forced" } };
  }
  const view = observe(before, seat);
  // After each option, the rest of the hand is bid and played by players who
  // only know what they have seen, so nobody (you included) plays as if they
  // could see the hidden cards.
  const evaluator = new RolloutEvaluator(
    view,
    {
      playerSamples: options.playerSamples ?? 16,
      bidSamples: options.bidSamples,
      exactTricks: options.exactTricks ?? 2,
      bidder: options.bidder,
      sampling: options.sampling,
      table: options.level ? { level: options.level, human: options.human ?? null } : undefined,
      seed,
    },
    progress,
  );
  const chosenIndex = evaluator.actions.findIndex((a) => actionEquals(a, chosen));
  if (chosenIndex < 0) throw new Error("The chosen action wasn't legal");
  const natural = heuristicAction(view);
  // Touching cards play the same, so only one of them is played out.
  const same = interchangeable(view, evaluator.actions);
  same.forEach((first, i) => {
    if (first !== i) evaluator.retire(i);
  });
  const batch = Math.max(1, options.samples);
  const bidding = before.phase === "bid1" || before.phase === "bid2";
  const cap = Math.max(batch, (bidding ? options.maxBidSamples : undefined) ?? options.maxSamples ?? batch);

  // Keep dealing until the grade is clear or the budget runs out. (Work taken up again starts from the verdict it stopped at.)
  const more = () => evaluator.add(Math.min(batch, cap - evaluator.deals));
  if (evaluator.deals === 0) more();
  let verdict = judge(evaluator, chosenIndex, same, natural, before.trump, 2 * batch);
  while (!verdict.settled && evaluator.deals < cap && !options.firstLook) {
    more();
    verdict = judge(evaluator, chosenIndex, same, natural, before.trump, 2 * batch);
  }
  const provisional = !verdict.settled && evaluator.deals < cap;

  const { values, bestIndex, loss, evenLoss, lossError } = verdict;
  const chosenValue = values[chosenIndex]!.value;
  const isBest = loss < THRESHOLDS.best;
  // A twin of the move made is the same move, not an alternative to it.
  const others = values.filter((_, i) => same[i] !== same[chosenIndex]).map((v) => v.value);
  const secondBestGap = isBest && others.length > 0 ? chosenValue - Math.max(...others) : 0;
  // When the player's move was as good as the top one, show theirs as best.
  const best = isBest ? chosen : values[bestIndex]!.action;
  const review: DecisionReview = {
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
    evenLoss,
    reasons: reasonsFor(view, chosen, best, values),
    ...(provisional ? { provisional } : {}),
  };
  return provisional ? { review, progress: evaluator.snapshot() } : { review };
}

/**
 * Which options are the same move in all but name: for each, the index of
 * the first option it is interchangeable with (its own if there is none).
 * Two cards of a suit are interchangeable when every card ranking between
 * them is in the player's own hand or out of play (played in an earlier
 * trick, turned down, or the player's own discard), so K♠ and Q♠ held
 * together win and lose exactly the same tricks. Scoring them apart would
 * only show two noisy copies of one number.
 */
export function interchangeable(view: PlayerView, actions: readonly Action[]): number[] {
  const own = actions.map((_, i) => i);
  const trump = view.trump;
  if (!trump || (view.phase !== "play" && view.phase !== "discard")) return own;
  // Cards that can no longer take part: earlier tricks, a turned-down or orphaned upcard, the dealer's own discard.
  const gone: Card[] = view.tricks.flatMap((t) => t.plays.map((p) => p.card));
  if (!view.pickedUp) gone.push(view.upcard);
  if (view.discarded) gone.push(view.discarded);
  const idle = (c: Card) => [...view.hand, ...gone].some((x) => cardEquals(x, c));
  const cardOf = (a: Action) => (a.type === "play" || a.type === "discard" ? a.card : null);
  const power = (c: Card) => cardStrength(c, trump, effectiveSuit(c, trump));

  actions.forEach((action, i) => {
    const card = cardOf(action);
    if (!card) return;
    const suit = effectiveSuit(card, trump);
    for (let j = 0; j < i; j++) {
      const other = cardOf(actions[j]!);
      if (!other || actions[j]!.type !== action.type || effectiveSuit(other, trump) !== suit) continue;
      const [low, high] = [Math.min(power(card), power(other)), Math.max(power(card), power(other))];
      const between = ALL_CARDS.filter((c) => effectiveSuit(c, trump) === suit && power(c) > low && power(c) < high);
      if (between.every(idle)) {
        own[i] = own[j]!;
        break;
      }
    }
  });
  return own;
}

const ALL_CARDS: readonly Card[] = createDeck();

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
  options = withTable(options, seat);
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
