import { type Card, cardEquals, cardStrength, effectiveSuit } from "../engine/cards";
import { type Action, type HandState, type LoggedAction, type Seat, actionEquals, applyAction, dealHand, nextSeat, teamOf } from "../engine/hand";
import { mixSeed } from "../engine/rng";
import type { PlayerView } from "../engine/view";
import { interchangeable } from "../analysis/analyze";
import { OUTCOME_KEYS, OUTCOME_POINTS, RolloutEvaluator, type RolloutOptions } from "../ai/rollout";
import type { SamplingOptions } from "../ai/sampler";
import { heuristicAction } from "../ai/heuristic";
import { EXPERT_HOLDING } from "../ai/holding";
import { type Outcomes, TIE, preferredIndex } from "../ai/search";
import { type EquityTable, leafValues, tableFor, winAfter } from "./equity";
import { type LabPosition, type Place, type ValidPosition, requirePosition } from "./position";

/**
 * The Hand lab's numbers: every option of one decision played out on many
 * deals of the hidden cards, and what came of it in points and in the
 * chance of winning the game.
 *
 * The work is cut into chunks of CHUNK_DEALS deals. Chunk k of a position
 * is always the same deals, bids and plays, whichever worker runs it and
 * whenever, so a result is fixed by the position, the options below and the
 * number of chunks: the same inputs give the same numbers, on one core or
 * eight, in a browser or in Node. Results are read off a run of chunks from
 * the first (0, 1, 2 …) with `summarize`.
 */

/** Changes whenever the same position, seed and options could give different numbers than before. */
export const LAB_ENGINE = "lab-4";

export const CHUNK_DEALS = 8;

export interface LabOptions {
  readonly seed: number;
  /**
   * How hard the bots think inside a playout. "full" (the default) is the
   * table's bots as the game runs them, every trick played by them; "fast"
   * is the review's lighter version (16 deals a decision, the last two
   * tricks solved face up), about four times quicker and a little kinder
   * to passing (README, known limits).
   */
  readonly strength?: "full" | "fast";
  /**
   * Have everyone in the playouts play to the match score (a march at 9
   * points is worth no more than a point), with the equity table made for
   * such players. Off by default: the bots play each hand for points and
   * only the final figure knows the score.
   */
  readonly scoreAware?: boolean;
  /**
   * How the bids so far are read when the hidden cards are dealt:
   * "cards" (the default, as in the review) goes by every card a seat holds
   * (modelLikelihood in src/ai/bidmodel.ts). For comparison, "cutoffs" goes
   * by the hand's strength alone, and "holding" by that and what the seat
   * holds in the turned-up suit (HoldingTable in src/ai/heuristic.ts).
   */
  readonly reading?: "cards" | "holding" | "cutoffs";
  /** Options to leave out (going alone on nothing, say). Everything legal is scored where left out. */
  readonly only?: readonly Action[];
}

/** What one chunk found. Plain data: it is posted between workers and can be stored. */
export interface LabChunk {
  readonly index: number;
  /** Hand points for the deciding side, points[option][deal]; empty for an option left out. */
  readonly points: readonly (readonly number[])[];
  /** Deals that ended each way, outcomes[option][code]; codes as OUTCOME_KEYS, 8 a hand thrown in. */
  readonly outcomes: readonly (readonly number[])[];
  /** Candidate deals drawn, and how many evenly weighted deals they were worth once weighed by the bidding and the cards played. */
  readonly candidates: number;
  readonly effective: number;
}

/** A position with everything needed to run its chunks. */
export interface LabJob {
  readonly valid: ValidPosition;
  readonly options: LabOptions;
  readonly actions: readonly Action[];
  /** Which of `actions` have figures in a result. */
  readonly scored: readonly boolean[];
  /** Which are played out; the rest of the scored ones share the figures of the card they are the same as. */
  readonly played: readonly boolean[];
  /**
   * For each option, the first option it is the same move as in all but
   * name (K♠ and Q♠ held together win and lose the same tricks): its own
   * index if there is none. Such cards are played out once and share one
   * set of figures, instead of showing two noisy copies of one number.
   */
  readonly sameAs: readonly number[];
  /**
   * For each option, a cheaper card that is at least as good whatever the
   * hidden cards are, or −1. Taking a trick last to play with the king of
   * trump when the nine takes it too, or following with the ten when the
   * nine loses just the same, gains nothing in any ordinary hand; such cards
   * are not played out and are never named as best. (The one thing the
   * dearer card can buy is keeping a low card to give the lead away with
   * later. It is rare: the Expert bots chose a dearer winner on about one
   * trick in a thousand in the scan in README.md. Ask for the card by name
   * with `only` to have it scored.)
   */
  readonly dominatedBy: readonly number[];
  readonly equity: EquityTable;
}

/** Cards that can never do better than a cheaper one of the same suit: see LabJob.dominatedBy. */
export function dominated(view: PlayerView, actions: readonly Action[]): number[] {
  const out = actions.map(() => -1);
  const trump = view.trump;
  const trick = view.trick;
  if (view.phase !== "play" || !trump || !trick || trick.plays.length === 0) return out;
  const led = effectiveSuit(trick.plays[0]!.card, trump);
  const power = (c: Card) => cardStrength(c, trump, led);
  const winning = Math.max(...trick.plays.map((p) => power(p.card)));
  const last = trick.plays.length === (view.sittingOut === null ? 4 : 3) - 1;
  const rank = (c: Card) => cardStrength(c, trump, effectiveSuit(c, trump));
  actions.forEach((a, i) => {
    if (a.type !== "play") return;
    actions.forEach((b, j) => {
      if (b.type !== "play" || j === i || effectiveSuit(a.card, trump) !== effectiveSuit(b.card, trump) || rank(b.card) >= rank(a.card)) return;
      const bothLose = power(a.card) <= winning && power(b.card) <= winning;
      const bothWin = last && power(a.card) > winning && power(b.card) > winning;
      if ((bothLose || bothWin) && (out[i] === -1 || rank(b.card) < rank((actions[out[i]!] as typeof b).card))) out[i] = j;
    });
  });
  return out;
}

/** How the lab draws its deals: many candidates per deal kept, so that a chunk's few deals are a fair draw even after a long auction. */
const LAB_SAMPLING: SamplingOptions = { oversample: 32, spread: 24, maxOversample: 1024, trust: { floor: 0.02 }, plays: { floor: 0.1 }, discard: { floor: 0.02 } };

/** How the lab deals the hidden cards for a position (for anything that wants to look at the deals themselves). */
export function samplingFor(valid: ValidPosition, report?: SamplingOptions["report"], reading?: LabOptions["reading"]): SamplingOptions {
  return {
    ...LAB_SAMPLING,
    trust: { ...LAB_SAMPLING.trust!, styles: valid.styles, ...(reading === "cutoffs" ? { bySuit: true } : reading === "holding" ? { bySuit: true, holding: EXPERT_HOLDING } : { cards: true }) },
    plays: { ...LAB_SAMPLING.plays!, styles: valid.styles },
    discard: { ...LAB_SAMPLING.discard!, styles: valid.styles },
    ...(valid.known.holds || valid.known.voids ? { known: valid.known } : {}),
    ...(report ? { report } : {}),
  };
}

/** The match score as the engine's teams see it (team 0 is South and North). */
function teamScores(valid: ValidPosition): [number, number] {
  const [us, them] = valid.position.score;
  return teamOf(valid.view.seat) === 0 ? [us, them] : [them, us];
}

function rolloutOptions(job: LabJob, seed: number, report?: SamplingOptions["report"]): Omit<RolloutOptions, "deals"> {
  const { valid, options } = job;
  const full = (options.strength ?? "full") === "full";
  return {
    playerSamples: full ? 96 : 16,
    bidSamples: full ? 96 : 16,
    discardSamples: full ? 48 : 0,
    exactTricks: full ? 1 : 2,
    seed,
    sampling: samplingFor(valid, report, options.reading),
    // After the decision the player is played by a bot like everyone else: no hindsight about their own later bids.
    ownLaterBids: "bot",
    table: valid.table,
    ...(options.scoreAware ? { leaf: leafValues(job.equity, teamScores(valid), valid.view.dealer) } : {}),
  };
}

/** Checks a position and gets it ready. Throws PositionError (with every problem listed) if it isn't a legal one. */
export function prepare(position: LabPosition, options: LabOptions): LabJob {
  const valid = requirePosition(position);
  const equity = tableFor(valid.view.rules, options.scoreAware);
  const probe: LabJob = { valid, options, actions: [], scored: [], played: [], sameAs: [], dominatedBy: [], equity };
  const actions = new RolloutEvaluator(valid.view, rolloutOptions(probe, options.seed)).actions;
  const wanted = actions.map((a) => !options.only || options.only.some((o) => actionEquals(o, a)));
  if (!wanted.some(Boolean)) throw new Error("None of the options asked for is legal here");
  const dominatedBy = dominated(valid.view, actions);
  const sameAs = interchangeable(valid.view, actions);
  // A card asked for by name is scored even if a cheaper one is as good; left to itself the lab skips it.
  const scored = actions.map((_, i) => wanted[i]! && (options.only !== undefined || dominatedBy[i] === -1));
  // Of cards that are the same move, the first one scored is played out for all of them.
  const lead = actions.map((_, i) => (scored[i] ? actions.findIndex((_x, j) => scored[j] && sameAs[j] === sameAs[i]) : i));
  return { valid, options, actions, scored, played: actions.map((_, i) => scored[i]! && lead[i] === i), sameAs: lead, dominatedBy, equity };
}

/** Runs chunk `index` of a job. */
export function runChunk(job: LabJob, index: number): LabChunk {
  let candidates = 0;
  let effective = 0;
  const evaluator = new RolloutEvaluator(
    job.valid.view,
    rolloutOptions(job, mixSeed(job.options.seed, 0x1ab00000 + index), (drawn) => {
      candidates += drawn.candidates;
      effective += drawn.effective;
    }),
  );
  job.played.forEach((on, i) => {
    if (!on) evaluator.retire(i);
  });
  evaluator.add(CHUNK_DEALS);
  return { index, points: evaluator.perDeal, outcomes: evaluator.outcomeCounts, candidates, effective };
}

/** A figure with its standard error. */
export interface Estimate {
  readonly mean: number;
  readonly error: number;
}

export interface LabOptionResult {
  readonly action: Action;
  /** False for an option left out (with `only`, or because a cheaper card is at least as good): its figures are empty. */
  readonly scored: boolean;
  /** The index of the option this one shares its figures with, being the same move in all but name; its own index otherwise. */
  readonly sameAs: number;
  /** The index of a cheaper card that can never do worse than this one, or −1. */
  readonly dominatedBy: number;
  /** Expected hand points for your side. */
  readonly points: Estimate;
  /** Chance of winning the game. */
  readonly win: Estimate;
  /** How the hand ends, as shares of the deals (see Outcomes), with a standard error each; `thrownIn` only without stick the dealer. */
  readonly outcomes: Outcomes & { readonly thrownIn: number };
  readonly outcomeErrors: Outcomes & { readonly thrownIn: number };
  /** Share of deals on which your side ends up naming trump, and what happens then, as shares of those deals. */
  readonly weCall: number;
  readonly whenWeCall: SideRates;
  /** The same for deals on which the other side names trump. */
  readonly theyCall: number;
  readonly whenTheyCall: SideRates;
  /** Share of deals on which your side scores at all (a made call or a euchre of theirs). */
  readonly scores: number;
}

/** What happens to a side's calls: shares of the hands it named trump on. `made` takes in marches and lone sweeps. */
export interface SideRates {
  readonly made: number;
  readonly euchred: number;
  readonly march: number;
  readonly loner: number;
}

export type Verdict = "first" | "second" | "tooClose";

/** Two options set against each other on the same deals. */
export interface Comparison {
  readonly first: number;
  readonly second: number;
  readonly deals: number;
  /** First minus second, in hand points and in the chance of winning, with a standard error and a 95% interval. */
  readonly points: Difference;
  readonly win: Difference;
  /** Share of the deals on which the two came out differently. */
  readonly differ: number;
  /** Deals by how many points the first did better than the second (−8 … 8), for a histogram. */
  readonly histogram: readonly { readonly points: number; readonly deals: number }[];
}

export interface Difference extends Estimate {
  readonly low: number;
  readonly high: number;
  /** Which is better at this sample; "tooClose" when the interval takes in zero. */
  readonly verdict: Verdict;
}

export interface LabResult {
  readonly engine: string;
  readonly seed: number;
  readonly strength: "full" | "fast";
  readonly scoreAware: boolean;
  /** The equity table the win probabilities come from. */
  readonly equity: string;
  /** True when that table is a stand-in made from too few hands (see EquityTable.provisional): the chances of winning are then rough. */
  readonly equityProvisional: boolean;
  /** Deals each scored option was played out on. */
  readonly deals: number;
  readonly chunks: number;
  /**
   * How many independent deals those are worth. The same as `deals` unless
   * the bidding and play so far leave so few likely layouts that even
   * thousands of candidates are dominated by a handful; then errors are
   * widened to match.
   */
  readonly effectiveDeals: number;
  /** Candidate deals drawn in all before weighing them. */
  readonly candidates: number;
  /**
   * How much of what was drawn the bidding and the cards played so far left
   * standing: the candidates' worth in evenly weighted deals, as a share of
   * them. A simulator that throws away deals on which an earlier player
   * would have acted keeps about this share; the lab weighs deals instead
   * of throwing them away, which comes to the same thing. 1 when nobody
   * has acted yet.
   */
  readonly kept: number;
  /** Whose side every figure is for: always the side of the player to act (place 1 to 4). */
  readonly pointOfView: Place;
  /** Your side's score, then the other side's, and whether your side deals the next hand. */
  readonly score: readonly [number, number];
  readonly weDealNext: boolean;
  /** Chance of winning from this score before the hand was dealt (the dealer known), for reference. */
  readonly winBefore: number;
  readonly options: readonly LabOptionResult[];
  /** The option with the most expected points, and the one with the best chance of winning the game; they can differ. */
  readonly bestByPoints: number;
  readonly bestByWin: number;
  /** Those two compared, when they differ: the case for taking the riskier line because of the score. */
  readonly riskTrade: Comparison | null;
  /** Every other scored option against `bestByWin`. */
  readonly againstBest: readonly Comparison[];
}

/** Standard errors are multiplied by this for an interval (about 95%). */
export const CONFIDENCE = 1.96;

function estimate(values: readonly number[], inflate: number): Estimate {
  const n = values.length;
  if (n === 0) return { mean: 0, error: 0 };
  let sum = 0;
  let squares = 0;
  for (const v of values) {
    sum += v;
    squares += v * v;
  }
  const mean = sum / n;
  const variance = n > 1 ? Math.max(0, squares - n * mean * mean) / (n - 1) : 0;
  return { mean, error: Math.sqrt(variance / n) * inflate };
}

function difference(values: readonly number[], inflate: number): Difference {
  const e = estimate(values, inflate);
  const low = e.mean - CONFIDENCE * e.error;
  const high = e.mean + CONFIDENCE * e.error;
  // A difference of exactly nothing on every deal is a tie, not a win for either.
  return { ...e, low, high, verdict: low > 0 ? "first" : high < 0 ? "second" : "tooClose" };
}

/** The chunks from the first up to the first gap, in order. */
export function prefix(chunks: readonly LabChunk[]): LabChunk[] {
  const byIndex = new Map(chunks.map((c) => [c.index, c]));
  const out: LabChunk[] = [];
  for (let i = 0; byIndex.has(i); i++) out.push(byIndex.get(i)!);
  return out;
}

interface Pooled {
  readonly points: number[][];
  readonly win: number[][];
  readonly counts: number[][];
  readonly inflate: number;
  readonly effectiveDeals: number;
  readonly candidates: number;
  /** The candidates' worth in evenly weighted deals, in all. */
  readonly worth: number;
  readonly deals: number;
}

function pool(job: LabJob, chunks: readonly LabChunk[]): Pooled {
  const [us, them] = job.valid.position.score;
  const weDealNext = teamOf(nextSeat(job.valid.view.dealer)) === teamOf(job.valid.view.seat);
  const points = job.actions.map(() => [] as number[]);
  const counts = job.actions.map(() => new Array<number>(OUTCOME_POINTS.length).fill(0));
  let effective = 0;
  let candidates = 0;
  let worth = 0;
  let deals = 0;
  for (const chunk of chunks) {
    worth += chunk.effective;
    const size = Math.max(...chunk.points.map((p) => p.length));
    deals += size;
    effective += Math.min(size, chunk.effective);
    candidates += chunk.candidates;
    chunk.points.forEach((p, i) => {
      for (const v of p) points[i]!.push(v);
      chunk.outcomes[i]!.forEach((n, code) => (counts[i]![code]! += n));
    });
  }
  // Cards that are the same move share the figures of the one played out.
  job.sameAs.forEach((from, i) => {
    if (from !== i && job.scored[i]) {
      points[i] = points[from]!;
      counts[i] = counts[from]!;
    }
  });
  const seenWorth = new Map<number, number>();
  const winOf = (p: number) => {
    let w = seenWorth.get(p);
    if (w === undefined) seenWorth.set(p, (w = winAfter(job.equity, us, them, p, weDealNext)));
    return w;
  };
  const win = points.map((list) => list.map(winOf));
  return { points, win, counts, inflate: deals > 0 && effective > 0 ? Math.sqrt(deals / effective) : 1, effectiveDeals: effective, candidates, worth, deals };
}

function compareIn(p: Pooled, first: number, second: number): Comparison {
  const n = Math.min(p.points[first]!.length, p.points[second]!.length);
  const dPoints: number[] = [];
  const dWin: number[] = [];
  const bins = new Map<number, number>();
  let differ = 0;
  for (let d = 0; d < n; d++) {
    const dp = p.points[first]![d]! - p.points[second]![d]!;
    dPoints.push(dp);
    dWin.push(p.win[first]![d]! - p.win[second]![d]!);
    bins.set(dp, (bins.get(dp) ?? 0) + 1);
    if (dp !== 0) differ++;
  }
  return {
    first,
    second,
    deals: n,
    points: difference(dPoints, p.inflate),
    win: difference(dWin, p.inflate),
    differ: n > 0 ? differ / n : 0,
    histogram: [...bins.entries()].sort((a, b) => a[0] - b[0]).map(([points, deals]) => ({ points, deals })),
  };
}

/** Two options of a job compared deal for deal over the chunks given (the run from the first chunk is used). */
export function compare(job: LabJob, chunks: readonly LabChunk[], first: number, second: number): Comparison {
  return compareIn(pool(job, prefix(chunks)), first, second);
}

/** The result so far, from the run of chunks starting at the first. */
export function summarize(job: LabJob, chunks: readonly LabChunk[]): LabResult {
  const run = prefix(chunks);
  const p = pool(job, run);
  const [us, them] = job.valid.position.score;
  const weDealNext = teamOf(nextSeat(job.valid.view.dealer)) === teamOf(job.valid.view.seat);
  const options: LabOptionResult[] = job.actions.map((action, i) => {
    const n = p.points[i]!.length;
    const share = (code: number) => (n > 0 ? p.counts[i]![code]! / n : 0);
    const shareError = (code: number) => (n > 0 ? Math.sqrt((share(code) * (1 - share(code))) / n) * p.inflate : 0);
    const named = <T>(f: (code: number) => number): T => Object.fromEntries([...OUTCOME_KEYS.map((key, code) => [key, f(code)]), ["thrownIn", f(8)]]) as T;
    const side = (base: number): { share: number; rates: SideRates } => {
      const total = share(base) + share(base + 1) + share(base + 2) + share(base + 3);
      const of = (x: number) => (total > 0 ? x / total : 0);
      return { share: total, rates: { made: of(total - share(base)), euchred: of(share(base)), march: of(share(base + 2)), loner: of(share(base + 3)) } };
    };
    const ours = side(0);
    const theirs = side(4);
    return {
      action,
      scored: job.scored[i]!,
      sameAs: job.sameAs[i]!,
      dominatedBy: job.dominatedBy[i]!,
      points: estimate(p.points[i]!, p.inflate),
      win: estimate(p.win[i]!, p.inflate),
      outcomes: named(share),
      outcomeErrors: named(shareError),
      weCall: ours.share,
      whenWeCall: ours.rates,
      theyCall: theirs.share,
      whenTheyCall: theirs.rates,
      scores: share(1) + share(2) + share(3) + share(4),
    };
  });
  const scoredIndices = job.actions.map((_, i) => i).filter((i) => job.scored[i]);
  // Cards worth the same (within the bots' own tie line of 0.03 points) are one choice: the natural, cheapest of them is named,
  // never a king where the nine does as well. Bids are simply the highest.
  const view = job.valid.view;
  const cardsToChoose = view.phase === "play" || view.phase === "discard";
  const top = (value: (o: LabOptionResult) => number, tie: number) => {
    if (!cardsToChoose) return scoredIndices.reduce((best, i) => (value(options[i]!) > value(options[best]!) ? i : best), scoredIndices[0]!);
    return preferredIndex(options.map((o) => ({ action: o.action, value: value(o) })), heuristicAction(view), view.trump, scoredIndices, tie);
  };
  /** What a point is worth in chance of winning at this score: half the gap between scoring one and giving one up. */
  const unit = (winAfter(job.equity, us, them, 1, weDealNext) - winAfter(job.equity, us, them, -1, weDealNext)) / 2;
  const bestByPoints = top((o) => o.points.mean, TIE);
  const bestByWin = top((o) => o.win.mean, TIE * unit);
  return {
    engine: LAB_ENGINE,
    seed: job.options.seed,
    strength: job.options.strength ?? "full",
    scoreAware: job.options.scoreAware ?? false,
    equity: job.equity.name,
    equityProvisional: job.equity.provisional,
    deals: p.deals,
    chunks: run.length,
    effectiveDeals: Math.round(p.effectiveDeals),
    candidates: p.candidates,
    kept: p.candidates > 0 ? p.worth / p.candidates : 1,
    pointOfView: job.valid.position.position,
    score: [us, them],
    weDealNext,
    winBefore: winAfter(job.equity, us, them, 0, !weDealNext),
    options,
    bestByPoints,
    bestByWin,
    riskTrade: bestByPoints === bestByWin || p.deals === 0 ? null : compareIn(p, bestByWin, bestByPoints),
    againstBest: p.deals === 0 ? [] : scoredIndices.filter((i) => i !== bestByWin).map((i) => compareIn(p, bestByWin, i)),
  };
}

/** One score of a grid: the chance of winning there, or a gap between two options, with which way it points. */
export interface GridCell extends Estimate {
  /** For a gap: which option is better at this score, or "tooClose". Left out of a single option's grid. */
  readonly verdict?: Verdict;
}

/**
 * The chance of winning the game at every score, for one option or for the
 * gap between two (first minus second), from the deals already played: no
 * new playouts. grid[yours][theirs], both 0 to 9, your side's score first.
 *
 * It answers "at which scores does this choice change?". One caution, which
 * a screen should repeat: unless the job was made with `scoreAware`, the
 * hands were played out for points, the same at every score. Real players
 * change their play near the end of a game (at 9 points nobody risks a
 * euchre for a march, and a side at 6 goes alone more freely), so cells
 * where either side has 6 or more are the ones a score-aware run could move.
 * A score-aware job was played for one score only: its grid is exact in
 * that cell and a guide elsewhere.
 */
export function scoreGrid(job: LabJob, chunks: readonly LabChunk[], first: number, second?: number): GridCell[][] {
  const run = prefix(chunks);
  const grid: GridCell[][] = [];
  for (let us = 0; us < job.equity.target; us++) {
    const row: GridCell[] = [];
    for (let them = 0; them < job.equity.target; them++) {
      const at: LabJob = { ...job, valid: { ...job.valid, position: { ...job.valid.position, score: [us, them] } } };
      const p = pool(at, run);
      if (second === undefined) row.push(estimate(p.win[first]!, p.inflate));
      else {
        const { mean, error, verdict } = compareIn(p, first, second).win;
        row.push({ mean, error, verdict });
      }
    }
    grid.push(row);
  }
  return grid;
}

/** A position evaluated on `deals` deals (rounded up to whole chunks), in this thread. For Node and tests; a page uses LabRun (client.ts). */
export function evaluatePosition(position: LabPosition, options: LabOptions & { readonly deals: number }): LabResult {
  const job = prepare(position, options);
  const chunks: LabChunk[] = [];
  for (let i = 0; i * CHUNK_DEALS < options.deals; i++) chunks.push(runChunk(job, i));
  return summarize(job, chunks);
}

/** One playout to watch: the whole deal and every bid and card of the hand. `replayPlayout` turns it back into positions. */
export interface SamplePlayout {
  /** The option taken at the decision. */
  readonly action: Action;
  readonly dealer: Seat;
  readonly stickTheDealer: boolean;
  /** The four hands as dealt in this layout (one of those the lab drew: yours is real, the rest fit what you knew), by seat. */
  readonly hands: readonly (readonly Card[])[];
  readonly upcard: Card;
  readonly kitty: readonly Card[];
  /** Every move of the hand from the first bid: those given in the position, the option, then the bots' moves. */
  readonly log: readonly LoggedAction[];
  /** How many of those moves had been made when the decision came; log[given] is the option. */
  readonly given: number;
  /** Hand points for your side, and how the hand ended (a key of Outcomes, or "thrownIn"). */
  readonly points: number;
  readonly outcome: string;
  /** How common that ending was among the playouts looked at. */
  readonly share: number;
}

/**
 * A few playouts of one option, move by move, for anyone who wants to see
 * how the simulated players handle the cards. They are picked to be
 * typical, not flattering: `looked` playouts are run (every trick played by
 * the bots, none solved face up), and the first one of each of the most
 * common endings is returned, most common first.
 */
export function samplePlayouts(job: LabJob, optionIndex: number, count = 3, looked = 24): SamplePlayout[] {
  const action = job.actions[optionIndex];
  if (!action) throw new Error("No such option");
  const view = job.valid.view;
  const ends: HandState[] = [];
  const evaluator = new RolloutEvaluator(view, { ...rolloutOptions(job, mixSeed(job.options.seed, 0x5a3b1e)), exactTricks: 0, onEnd: (end) => ends.push(end) });
  job.actions.forEach((_, i) => {
    if (i !== optionIndex) evaluator.retire(i);
  });
  evaluator.add(looked);
  const team = teamOf(view.seat);
  const outcomeOf = (end: HandState): string => {
    const r = end.result!;
    if (r.kind !== "played") return "thrownIn";
    return OUTCOME_KEYS[(r.makers === team ? 0 : 4) + (r.makerTricks < 3 ? 0 : r.makerTricks < 5 ? 1 : r.alone ? 3 : 2)]!;
  };
  const groups = new Map<string, { points: number; end: HandState }[]>();
  evaluator.perDeal[optionIndex]!.forEach((points, d) => {
    const end = ends[d]!;
    const key = outcomeOf(end);
    groups.set(key, [...(groups.get(key) ?? []), { points, end }]);
  });

  // The moves the position came with, in the order they were made.
  const before: LoggedAction[] = [...view.bids];
  const earlierPlays: LoggedAction[] = [];
  for (const trick of view.trick ? [...view.tricks, view.trick] : view.tricks) for (const p of trick.plays) earlierPlays.push({ seat: p.seat, action: { type: "play", card: p.card } });

  return [...groups.entries()]
    .sort((a, b) => b[1].length - a[1].length)
    .slice(0, count)
    .map(([outcome, list]) => {
      const { points, end } = list[0]!;
      const discardedBefore = view.pickedUp && view.phase === "play";
      const given: LoggedAction[] = [...before, ...(discardedBefore ? [{ seat: view.dealer, action: { type: "discard" as const, card: end.discarded! } }] : []), ...earlierPlays];
      // The deal's own log holds the bids; what the playout did comes after them.
      const log = [...given, ...end.log.slice(view.bids.length)];
      // Each seat's five cards as dealt: what it still holds, what it played, and for a dealer who picked up, the discard in place of the upcard.
      const hands = end.hands.map((h) => [...h]);
      for (const trick of end.tricks) for (const p of trick.plays) hands[p.seat]!.push(p.card);
      if (end.discarded) hands[end.dealer] = [...hands[end.dealer]!.filter((c) => !cardEquals(c, end.upcard)), ...(cardEquals(end.discarded, end.upcard) ? [] : [end.discarded])];
      return { action, dealer: end.dealer, stickTheDealer: view.rules.stickTheDealer, hands, upcard: end.upcard, kitty: end.kitty, log, given: given.length, points, outcome, share: list.length / ends.length };
    });
}

/** Every position of a sample playout, from the deal to the end: states[i] is the hand before log[i]. Throws if the playout is not a legal hand. */
export function replayPlayout(sample: SamplePlayout): HandState[] {
  const deck: Card[] = [];
  let seat = nextSeat(sample.dealer);
  for (let i = 0; i < 4; i++) {
    deck.push(...sample.hands[seat]!);
    seat = nextSeat(seat);
  }
  deck.push(sample.upcard, ...sample.kitty);
  const states = [dealHand(deck, sample.dealer, { stickTheDealer: sample.stickTheDealer, pointsToWin: 10 })];
  for (const entry of sample.log) {
    const state = states[states.length - 1]!;
    if (state.turn !== entry.seat) throw new Error("A move out of turn in a sample playout");
    states.push(applyAction(state, entry.action));
  }
  return states;
}
