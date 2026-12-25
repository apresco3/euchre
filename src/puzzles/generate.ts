import { heuristicAction } from "../ai/heuristic";
import { BOT_LEVELS, chooseAction } from "../ai/search";
import { type AnalysisOptions, type DecisionReview, THRESHOLDS, interchangeable, reviewDecision } from "../analysis/analyze";
import { cardEquals } from "../engine/cards";
import { type Action, type Seat, actionEquals, applyAction, legalActions } from "../engine/hand";
import { createMatch } from "../engine/match";
import { mixSeed } from "../engine/rng";
import { observe } from "../engine/view";
import { CATEGORIES, type Category, type PuzzleData, actionToken, categorize, levelOf, optionOf, puzzleDecision, puzzleState } from "./puzzle";

/**
 * Finds puzzles for the practice pack (run by generate.mjs, never by the app). The Expert bots play a
 * hand. At each decision where the bot's search rates its own move clearly above the routine one (the
 * rule-based player's), and at bids the search found close, the routine move is reviewed with the
 * review's honest playouts. Where a first look says another move is clearly better, the spot is scored
 * again on many fresh deals, and kept only if the best move still beats the routine one by a clear
 * margin and no other option sits in between.
 */

/** A first look this far behind is worth the full check. */
const SCREEN_LOSS = 0.22;
const SCREEN_DEALS = 32;
/** What the full check must show: the routine move at least this far behind, beyond the noise. */
export const MIN_LOSS = THRESHOLDS.inaccuracy;
const MIN_SURE_LOSS = 0.2;
/**
 * The full check deals 120 at a time and stops once the figure is clearly on one side of the review's
 * grade lines (so a spot that isn't a puzzle after all is dropped early); one that is kept has had 240
 * deals at least, since the review never calls a Mistake on fewer than 160.
 */
const CHECK_BATCH = 120;
const CHECK_DEALS = { play: 480, bid: 360 } as const;

/** A card is looked at when the bot's own search (which sees every hand on each deal it tries) puts its move this far above the routine one. */
const SEARCH_LEAD = 0.1;

/** A bid the bot and the routine agree on is still looked at when the bot's own figures for its two best options are this close. */
const CLOSE_BID = 0.15;

const ROLLOUT: Pick<AnalysisOptions, "playerSamples" | "bidSamples" | "exactTricks"> = { playerSamples: 16, bidSamples: 16, exactTricks: 2 };

export interface Found {
  readonly puzzle: PuzzleData;
  /** The first look's figure, for the record. */
  readonly screenLoss: number;
  /** How far the best move is ahead of the next different one. */
  readonly margin: number;
}

/** What a scan looks at: every decision, only cards (discards and plays), or only the dealer's discards. */
export type Focus = "all" | "cards" | "discards";

export interface ScanCounts {
  decisions: number;
  screened: number;
  checked: number;
}

/** The fully checked decision as a puzzle, or null if it doesn't make a clean one. */
function accept(seed: number, dealer: Seat, d: DecisionReview, botMove: Action, screenLoss: number): Found | null {
  const error = d.lossError ?? 0;
  if ((d.deals ?? 0) < 2 * CHECK_BATCH) return null;
  if (d.loss < MIN_LOSS || d.loss - 2 * error < MIN_SURE_LOSS) return null;
  // One answer: every other option is either as good as the best (and counts as right) or plainly behind it.
  const same = interchangeable(observe(d.before, d.seat), d.values.map((v) => v.action));
  const bestIndex = d.values.findIndex((v) => actionEquals(v.action, d.best));
  let margin = Infinity;
  for (let i = 0; i < d.values.length; i++) {
    if (same[i] === same[bestIndex]) continue;
    const gap = d.bestValue - d.values[i]!.value;
    if (gap >= THRESHOLDS.best && gap < THRESHOLDS.good) return null;
    if (gap >= THRESHOLDS.best) margin = Math.min(margin, gap);
  }
  const botValue = d.values.find((v) => actionEquals(v.action, botMove))?.value ?? -Infinity;
  const botFound = d.bestValue - botValue < THRESHOLDS.best;
  const cat: Category = categorize(d.before, d.best, d.chosen);
  const puzzle: PuzzleData = {
    id: `g${seed.toString(36)}-${d.step}`,
    seed,
    hand: 1,
    dealer,
    acts: d.before.log.map((e) => actionToken(e.action)).join(" "),
    opts: d.values.map(optionOf),
    best: actionToken(d.best),
    obvious: actionToken(d.chosen),
    loss: Math.round(d.loss * 1000) / 1000,
    err: Math.round(error * 1000) / 1000,
    deals: d.deals ?? 0,
    cat,
    level: levelOf(d.loss, botFound),
    botFound,
  };
  return { puzzle, screenLoss, margin: Number.isFinite(margin) ? margin : 0 };
}

/**
 * Plays hand 1 of the match with this seed with Expert bots in every seat and returns the puzzles found.
 * Every seat's decisions are looked at: the deal is the same whoever sits where, so a decision of West's
 * becomes a puzzle for South by moving the deal round the table (the same cards, the dealer shifted).
 */
export function scanSeed(seed: number, counts: ScanCounts = { decisions: 0, screened: 0, checked: 0 }, focus: Focus = "all"): Found[] {
  const found: Found[] = [];
  let s = createMatch({ seed }).hand;
  const acts: string[] = [];
  for (let step = 0; s.phase !== "done"; step++) {
    // A scan for discards has no use for a hand once the upcard is turned down or the first card is led.
    if (focus === "discards" && (s.phase === "bid2" || s.phase === "play")) break;
    const { action: botMove, values: botValues } = chooseAction(observe(s, s.turn), { ...BOT_LEVELS.expert, seed: mixSeed(seed, 7000 + step) });
    // The same spot with the player to move sitting South.
    const dealer = ((s.dealer - s.turn + 4) % 4) as Seat;
    const spot = puzzleState({ seed, hand: 1, dealer, acts: acts.join(" ") });
    if (spot.turn !== 0 || spot.hands[0]!.some((c, i) => !cardEquals(c, s.hands[s.turn]![i]!))) throw new Error("The deal didn't turn round the table");
    const routine = heuristicAction(observe(spot, 0));
    // A move the bot's own search also makes is almost never a puzzle, and reviewing every decision would take
    // days. So only moves the search rates clearly above the routine one are looked at, and bids it found close.
    const bidding = s.phase === "bid1" || s.phase === "bid2";
    const top = [...botValues].sort((x, y) => y.value - x.value);
    const closeBid = bidding && top.length > 1 && top[0]!.value - top[1]!.value < CLOSE_BID;
    const valueOf = (action: Action) => botValues.find((v) => actionEquals(v.action, action))?.value;
    const lead = (valueOf(botMove) ?? 0) - (valueOf(routine) ?? 0);
    // (Trump led to a partner who called is led by rule, with no search to rate it: always worth a look.)
    const differs = !actionEquals(routine, botMove) && (bidding || botValues.length === 0 || lead >= (focus === "all" ? SEARCH_LEAD : SEARCH_LEAD / 2));
    // Bids take most of the time and turn up most of the puzzles; a scan of the cards alone fills in the other kinds.
    const wanted = focus === "all" || (focus === "cards" && !bidding) || (focus === "discards" && s.phase === "discard");
    if (legalActions(s).length > 1 && wanted && (closeBid || differs)) {
      counts.decisions++;
      const first = reviewDecision(spot, routine, step, { ...ROLLOUT, samples: SCREEN_DEALS, firstLook: true }, mixSeed(seed, 100 + step));
      if (first.loss >= SCREEN_LOSS) {
        counts.screened++;
        // Fresh deals, so the spot isn't kept for the luck that got it through the first look.
        const full = reviewDecision(spot, routine, step, { ...ROLLOUT, samples: CHECK_BATCH, maxSamples: CHECK_DEALS.play, maxBidSamples: CHECK_DEALS.bid }, mixSeed(seed, 9000 + step));
        counts.checked++;
        const puzzle = accept(seed, dealer, full, botMove, first.loss);
        if (puzzle) found.push(puzzle);
      }
    }
    acts.push(actionToken(botMove));
    s = applyAction(s, botMove);
  }
  return found;
}

/**
 * Picks the pack from everything found: about `size` puzzles, spread over the categories and the
 * three levels, the clearest answers first within each.
 */
export function curate(all: readonly Found[], size = 54): PuzzleData[] {
  const seen = new Set<string>();
  const unique = all
    .filter((f) => !seen.has(f.puzzle.id) && seen.add(f.puzzle.id))
    // The level is worked out afresh, so its rule can change without the hands being played again.
    .map((f) => ({ ...f, puzzle: { ...f.puzzle, level: levelOf(f.puzzle.loss, f.puzzle.botFound ?? true) } }));
  // How surely the best move is the answer: its lead over the routine move in standard errors, and over the next option.
  const clarity = (f: Found) => Math.min((f.puzzle.loss - MIN_SURE_LOSS) / Math.max(f.puzzle.err, 0.01), 10) + Math.min(f.margin, 1) * 4;
  const groups = new Map<string, Found[]>();
  for (const f of unique) {
    const key = `${f.puzzle.cat}/${f.puzzle.level}`;
    groups.set(key, [...(groups.get(key) ?? []), f]);
  }
  for (const group of groups.values()) group.sort((a, b) => clarity(b) - clarity(a));
  // Round-robin over category and level, so no one kind crowds the rest out.
  // Each takes its clearest one not yet taken; one puzzle a deal, so no two are the same hand seen from two seats.
  const picked: Found[] = [];
  const perCategory = new Map<Category, number>();
  const deals = new Set<number>();
  const cap = Math.ceil(size / 4);
  const order = [...groups].sort(([a], [b]) => a.localeCompare(b)).map(([, group]) => group);
  for (let took = true; took && picked.length < size; ) {
    took = false;
    for (const group of order) {
      let f = group.shift();
      while (f && deals.has(f.puzzle.seed)) f = group.shift();
      if (!f || picked.length >= size || (perCategory.get(f.puzzle.cat) ?? 0) >= cap) continue;
      picked.push(f);
      deals.add(f.puzzle.seed);
      perCategory.set(f.puzzle.cat, (perCategory.get(f.puzzle.cat) ?? 0) + 1);
      took = true;
    }
  }
  // Easiest first; within a level the kinds take turns, so a run through the pack keeps changing subject.
  const turn = new Map<PuzzleData, number>();
  const seenOfKind = new Map<string, number>();
  for (const { puzzle } of picked) {
    const key = `${puzzle.level}/${puzzle.cat}`;
    turn.set(puzzle, seenOfKind.get(key) ?? 0);
    seenOfKind.set(key, (seenOfKind.get(key) ?? 0) + 1);
  }
  return picked.map((f) => f.puzzle).sort((a, b) => a.level - b.level || turn.get(a)! - turn.get(b)! || CATEGORIES.indexOf(a.cat) - CATEGORIES.indexOf(b.cat));
}

export interface Recheck {
  readonly id: string;
  /** Another player had picked up: the discard is one of the hidden cards. */
  readonly pickup: boolean;
  /** Why it would not be taken into the pack today, or null when it would. */
  readonly fault: string | null;
  readonly was: Pick<PuzzleData, "best" | "loss" | "err" | "level" | "botFound">;
  /** The puzzle with its figures worked out afresh: same id, deal, moves, category and routine move. */
  readonly now: PuzzleData;
}

/** Another player had picked up and thrown a card before the decision. */
export function afterPickup(p: PuzzleData): boolean {
  const spot = puzzleState(p);
  return spot.phase === "play" && spot.discarded !== null && spot.dealer !== 0;
}

/**
 * Scores a puzzle of the pack again, on `deals` fresh deals, as the review now is, and holds it to what
 * a new one is held to: for when the review's figures have changed under a pack people have progress in.
 */
export function recheck(p: PuzzleData, deals = 960): Recheck {
  const spot = puzzleState(p);
  const step = p.acts.split(" ").filter(Boolean).length;
  const obvious = puzzleDecision(p).chosen;
  const d = reviewDecision(spot, obvious, step, { ...ROLLOUT, samples: deals, maxSamples: deals, maxBidSamples: deals }, mixSeed(p.seed, 11000 + step));
  const error = d.lossError ?? 0;
  const botMove = chooseAction(observe(spot, 0), { ...BOT_LEVELS.expert, seed: mixSeed(p.seed, 7000 + step) }).action;
  const same = interchangeable(observe(spot, 0), d.values.map((v) => v.action));
  const bestIndex = d.values.findIndex((v) => actionEquals(v.action, d.best));
  const between = d.values.filter((v, i) => same[i] !== same[bestIndex] && d.bestValue - v.value >= THRESHOLDS.best && d.bestValue - v.value < THRESHOLDS.good);
  const oldBest = d.values.findIndex((v) => actionToken(v.action) === p.best);
  const kept = same[oldBest] === same[bestIndex] || d.bestValue - d.values[oldBest]!.value < THRESHOLDS.best;
  const fault = !kept
    ? `best is now ${actionToken(d.best)}, ${(d.bestValue - d.values[oldBest]!.value).toFixed(3)} ahead of ${p.best}`
    : d.loss < MIN_LOSS
      ? `the routine move is only ${d.loss.toFixed(3)} behind`
      : d.loss - 2 * error < MIN_SURE_LOSS
        ? `the gap is not sure: ${d.loss.toFixed(3)} ±${error.toFixed(3)}`
        : between.length > 0
          ? `in between: ${between.map((v) => `${actionToken(v.action)} ${(d.bestValue - v.value).toFixed(3)} behind`).join(", ")}`
          : null;
  const botValue = d.values.find((v) => actionEquals(v.action, botMove))?.value ?? -Infinity;
  const botFound = d.bestValue - botValue < THRESHOLDS.best;
  const now: PuzzleData = {
    ...p,
    opts: d.values.map(optionOf),
    best: kept ? p.best : actionToken(d.best),
    loss: Math.round(d.loss * 1000) / 1000,
    err: Math.round(error * 1000) / 1000,
    deals: d.deals ?? 0,
    level: levelOf(d.loss, botFound),
    botFound,
  };
  return { id: p.id, pickup: afterPickup(p), fault, was: { best: p.best, loss: p.loss, err: p.err, level: p.level, botFound: p.botFound }, now };
}
