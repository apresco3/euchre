import { type Action, type HandState, SEATS, type Seat, type Team, applyAction, legalActions, teamOf } from "../engine/hand";
import { createRng, mixSeed } from "../engine/rng";
import { type PlayerView, observe } from "../engine/view";
import { heuristicAction, plausibleBid, quickPass } from "./heuristic";
import { cardKey } from "../engine/cards";
import { type SamplingOptions, sampleDeals } from "./sampler";
import { type ActionValue, BOT_LEVELS, type BotLevel, CALL_MARGIN, type LeafValues, type Outcomes, type SearchOptions, chooseAction } from "./search";
import { DoubleDummy, makerTricksSoFar, positionOf } from "./solver";

/**
 * Honest rollouts, for the post-game review.
 *
 * The plain search (search.ts) deals the hidden cards many ways and then
 * plays the rest of the hand as if everyone could see every card. That
 * judges your decision on what you knew, but assumes perfect, all-seeing
 * play afterwards, so it undervalues things like voids and holding trump
 * (an all-seeing opponent never leads into your void).
 *
 * Here, after each option, the rest of the hand is bid and played by the
 * bots you actually sit with: each knows only what it has seen (its own
 * cards, cards played, shown voids and the bidding) and decides with a
 * smaller version of the search the table bots use. So "what happens if I
 * pass" is what these opponents and this partner would really do next.
 * Only the last few tricks, where little is still hidden, are solved
 * exactly.
 */

export interface RolloutOptions {
  /** Deals of the hidden cards, from the deciding player's point of view. */
  readonly deals: number;
  /** Deals each player samples for their own plays during a rollout. */
  readonly playerSamples: number;
  /** Deals each player samples for their own bids during a rollout. Defaults to BID_SAMPLES. */
  readonly bidSamples?: number;
  /**
   * Deals the dealer samples to choose a discard during a rollout; 0 (the
   * default) uses the rule-based discard, which is nearly always the bots'
   * own choice and much faster.
   */
  readonly discardSamples?: number;
  /** Solve exactly once this many tricks or fewer remain (in a lone hand, the last one at most). */
  readonly exactTricks: number;
  readonly seed: number;
  /** How the deals are drawn. Defaults to REVIEW_SAMPLING. */
  readonly sampling?: SamplingOptions;
  /**
   * How the deciding player's own later bid is made, when they pass and it
   * comes round again: "best" (default) tries each sensible option and
   * takes the one that does best, as a player judged on the first bid
   * should be assumed to get the second right; "bot" bids as a table bot
   * would, for comparing against playouts by the table bots.
   */
  readonly ownLaterBids?: "best" | "bot";
  /**
   * Who bids after the option: "bots" (default) is the table bots' own
   * search with fewer deals; "rules" is the plain rule-based bidder, which
   * is faster but does not bid the way the table bots do.
   */
  readonly bidder?: "bots" | "rules";
  /**
   * Who was at the table. Left out, every other player bids and plays (and
   * is read) as an Expert bot.
   */
  readonly table?: Table;
  /**
   * What the bots inside a playout play for, in place of hand points (see
   * SearchOptions.leaf). Left out (the default), they play for points.
   */
  readonly leaf?: LeafValues;
  /**
   * What each way the hand can end (an outcome code, as OUTCOME_POINTS) is
   * worth to the deciding player when their own later bid is chosen
   * ("best"): the review gives the chance of winning the game at the match
   * score. Left out, hand points. It does not change how anyone plays.
   */
  readonly ownWorth?: readonly number[];
  /** Handed each playout's finished hand (not called for one cut short by `exactTricks`): lets a caller keep playouts to show. */
  readonly onEnd?: (end: HandState) => void;
}

/** The players a hand was played with, so that a review reads and plays them as they are. */
export interface Table {
  /** The level of the bots. */
  readonly level: BotLevel;
  /**
   * The seat a person played, if any. Their bids and plays are read with
   * much less trust than a bot's (nobody knows how they bid), and when
   * another seat's decision is scored they are played as an Expert bot.
   */
  readonly human?: Seat | null;
  /** A level for single seats, where the table is mixed (the Hand lab); `level` where left out. */
  readonly levels?: readonly (BotLevel | undefined)[];
  /** Search options laid over a seat's level (a looser or tighter bidder, say), by seat. */
  readonly tweaks?: readonly (Partial<SearchOptions> | undefined)[];
}

/** The level a seat is played and read at. */
const levelOf = (table: Table | undefined, seat: Seat): BotLevel => (!table || seat === table.human ? "expert" : (table.levels?.[seat] ?? table.level));

/** Share of a person's bids and plays taken to say nothing about their cards. */
const HUMAN_BID_FLOOR = 0.25;
const HUMAN_PLAY_FLOOR = 0.5;
/** Share of a person's discards taken to be any of the six cards; the rest are read as a Strong bot's, which keep less closely to the best throw than an Expert's. */
const HUMAN_DISCARD_FLOOR = 0.1;
/** How the review deals the hidden cards at a given table: REVIEW_SAMPLING, with each seat read as who it was. */
export function reviewSampling(table?: Table): SamplingOptions {
  if (!table) return REVIEW_SAMPLING;
  const person = (seat: Seat) => seat === table.human;
  return {
    ...REVIEW_SAMPLING,
    trust: {
      ...REVIEW_SAMPLING.trust!,
      styles: SEATS.map((seat) => levelOf(table, seat)),
      floors: SEATS.map((seat) => (person(seat) ? HUMAN_BID_FLOOR : undefined)),
    },
    ...(REVIEW_SAMPLING.plays ? { plays: { ...REVIEW_SAMPLING.plays, styles: SEATS.map((seat) => levelOf(table, seat)), floors: SEATS.map((seat) => (person(seat) ? HUMAN_PLAY_FLOOR : undefined)) } } : {}),
    ...(REVIEW_SAMPLING.discard ? { discard: { ...REVIEW_SAMPLING.discard, styles: SEATS.map((seat) => (person(seat) ? "strong" : levelOf(table, seat))), floors: SEATS.map((seat) => (person(seat) ? HUMAN_DISCARD_FLOOR : undefined)) } } : {}),
  };
}

/** A seat's own search inside a playout: its level's, on `samples` deals at most. */
function searchOptions(table: Table | undefined, seat: Seat, samples: number, seed: number, leaf?: LeafValues): SearchOptions {
  const level: Omit<SearchOptions, "seed"> = BOT_LEVELS[levelOf(table, seat)];
  return { ...level, samples: Math.min(level.samples, samples), ...(level.bidSamples ? { bidSamples: Math.min(level.bidSamples, samples) } : {}), ...table?.tweaks?.[seat], ...(leaf ? { leaf } : {}), seed };
}

export const BID_SAMPLES = 12;

/**
 * How the deals an option is scored on are drawn (the players inside a
 * rollout sample as the table bots do). The numbers shown with a review
 * are read straight off these deals, so they have to be many different
 * hands, not a few likely ones repeated, and the bid model is not taken
 * as gospel; see SamplingOptions. The cards the others have played are read
 * as the Expert bots read them, so a play an Expert makes on such a reading
 * is not marked down by a review that knows less than the bot did, and so
 * is what the dealer threw after picking up. Bids are read card by card
 * (BidTrust.cards), as the Expert bots read them.
 */
export const REVIEW_SAMPLING: SamplingOptions = { oversample: 8, spread: 6, maxOversample: 256, trust: { floor: 0.02, cards: true }, plays: { floor: 0.1 }, discard: { floor: 0.02 } };

/** Ways a hand can end, in the order of the fields of Outcomes; 8 is a hand thrown in. */
export const OUTCOME_KEYS = ["euchred", "makerOne", "march", "loner", "oppEuchred", "oppOne", "oppMarch", "oppLoner"] as const satisfies readonly (keyof Outcomes)[];
/** Hand points for the deciding team for each outcome code. */
export const OUTCOME_POINTS: readonly number[] = [-2, 1, 2, 4, 2, -1, -2, -4, 0];
const THROWN_IN = 8;

function outcomeCode(makerTricks: number, alone: boolean, makers: Team, team: Team): number {
  const result = makerTricks < 3 ? 0 : makerTricks < 5 ? 1 : alone ? 3 : 2;
  return (makers === team ? 0 : 4) + result;
}

type Solvers = Map<string, DoubleDummy>;

function solverFor(state: HandState, solvers: Solvers): DoubleDummy {
  const key = `${state.trump}/${state.maker}/${state.sittingOut}`;
  let solver = solvers.get(key);
  if (!solver) {
    solver = new DoubleDummy(state.trump!, state.sittingOut, teamOf(state.maker!));
    solvers.set(key, solver);
  }
  return solver;
}

/** How the deciding player's own later bid is going, option by option. */
interface OwnBid {
  readonly options: Action[];
  /** Indices of the options still in the running. */
  live: number[];
  /**
   * How the hand ended after each option on each deal that reached this bid:
   * codes[option][deal]. A dropped option's list stops where it was dropped.
   */
  readonly codes: number[][];
}

/**
 * What is remembered across one decision's rollouts: bids already worked
 * out, by what the bidder could see; the seat whose decision is being
 * scored; and that player's own later bids.
 */
interface BidCache {
  readonly known: Map<string, Action>;
  readonly decider: Seat | null;
  readonly own: Map<string, OwnBid>;
  /** Set when the rollout under way passed through one of the decider's later bids: which, and on which of its deals. */
  viaOwn: { readonly bid: OwnBid; readonly deal: number } | null;
  /** What each outcome is worth when the decider's later bid is chosen (see RolloutOptions.ownWorth). */
  readonly worth: readonly number[];
}

const newCache = (decider: Seat | null, worth: readonly number[] = OUTCOME_POINTS): BidCache => ({ known: new Map(), decider, own: new Map(), viaOwn: null, worth });

/** The option of a later bid with the best record so far. */
function ownLeader(bid: OwnBid, worth: readonly number[]): number {
  const total = (i: number) => bid.codes[i]!.reduce((a, code) => a + worth[code]!, 0);
  return bid.live.reduce((best, i) => (total(i) > total(best) ? i : best), bid.live[0]!);
}

/** Deals an option of the deciding player's later bid is tried on before it can be dropped. */
const OWN_BID_TRIALS = 24;
/** An option is dropped once it trails the best by this many standard errors, deal for deal. */
const OWN_BID_CONFIDENCE = 2.5;

/**
 * A bot's bid depends only on its own cards and the bids so far, never on
 * the hidden hands, so the same hand in the same auction always bids alike.
 */
function bidKey(view: PlayerView): string {
  const bids = view.bids.map((e) => (e.action.type === "pass" ? "p" : "c")).join("");
  return `${view.seat}|${view.hand.map(cardKey).sort().join(" ")}|${bids}`;
}

/** True when the best call's edge over passing is within sampling noise of the bots' call margin. */
function closeCall(values: readonly ActionValue[], margin = CALL_MARGIN): boolean {
  const pass = values.find((v) => v.action.type === "pass");
  if (!pass) return false;
  const best = Math.max(...values.filter((v) => v !== pass).map((v) => v.value));
  return Math.abs(best - pass.value - margin) < CLOSE_BAND;
}
const CLOSE_BAND = 0.5;
export const DISCARD_SAMPLES = 0;
const CLOSE_BID_SAMPLES = 48;

/** The move a table bot would make from what it can see, with a small search. */
function botMove(view: PlayerView, legal: Action[], options: Omit<RolloutOptions, "deals">, seed: number, bids: BidCache): Action {
  if (legal.length === 1) return legal[0]!;
  switch (view.phase) {
    case "bid1":
    case "bid2": {
      // Hands nowhere near a call pass without a search, as the bots do.
      if (options.bidder === "rules" || quickPass(view)) return heuristicAction(view);
      // The deciding player's own later bid, played as a table bot would: thought through afresh each deal.
      if (view.seat === bids.decider) return chooseAction(view, { ...BOT_LEVELS.expert, ...(options.leaf ? { leaf: options.leaf } : {}), seed }).action;
      const own = searchOptions(options.table, view.seat, options.bidSamples ?? BID_SAMPLES, seed, options.leaf);
      // A bid made by rule is cheap, and its line moves from deal to deal: nothing to remember.
      if (own.bidding === "rules") return chooseAction(view, own).action;
      const key = bidKey(view);
      let action = bids.known.get(key);
      if (!action) {
        const consider = plausibleBid(view);
        const first = chooseAction(view, own, consider);
        action = first.action;
        // A few deals leave a close call to luck, and luck calls too often (the best of
        // several noisy options looks better than it is). Look again, harder, when close.
        if (closeCall(first.values, own.callMargin)) action = chooseAction(view, { ...searchOptions(options.table, view.seat, CLOSE_BID_SAMPLES, seed + 1, options.leaf) }, consider).action;
        bids.known.set(key, action);
      }
      return action;
    }
    case "play":
      // The player whose decision is being scored is taken to play the rest of the hand well.
      return chooseAction(view, view.seat === bids.decider ? { ...BOT_LEVELS.expert, samples: options.playerSamples, ...(options.leaf ? { leaf: options.leaf } : {}), seed } : searchOptions(options.table, view.seat, options.playerSamples, seed, options.leaf)).action;
    case "discard": {
      const samples = options.discardSamples ?? DISCARD_SAMPLES;
      if (options.bidder === "rules" || samples <= 0) return heuristicAction(view);
      // The same six cards after the same call are thrown from alike, whatever the option being scored.
      const key = `d${view.maker}${view.alone ? "a" : ""}|${view.hand.map(cardKey).sort().join(" ")}`;
      let action = bids.known.get(key);
      if (!action) {
        action = chooseAction(view, { ...BOT_LEVELS.expert, samples, ...(options.leaf ? { leaf: options.leaf } : {}), seed }).action;
        bids.known.set(key, action);
      }
      return action;
    }
    default:
      return heuristicAction(view);
  }
}

/**
 * A lone hand is played on to its last trick whatever `exactTricks` says: a
 * sweep is often won with two tricks to go, by a defender keeping the wrong
 * card, and face-up defenders never do.
 */
const LONE_EXACT_TRICKS = 1;

/**
 * Bids and plays a hand to the end with informed players; returns the
 * outcome code for `team` (an index into OUTCOME_POINTS).
 */
export function rollout(start: HandState, team: Team, options: Omit<RolloutOptions, "deals">, seed: number, solvers: Solvers, bids: BidCache = newCache(null)): number {
  let s = start;
  while (s.phase !== "done") {
    if (s.phase === "play" && 5 - s.tricks.length <= (s.alone ? Math.min(options.exactTricks, LONE_EXACT_TRICKS) : options.exactTricks)) {
      const future = solverFor(s, solvers).solve(positionOf(s));
      return outcomeCode(makerTricksSoFar(s) + future, s.alone, teamOf(s.maker!), team);
    }
    const view = observe(s, s.turn);
    const legal = legalActions(s);
    const bidding = s.phase === "bid1" || s.phase === "bid2";
    if (bidding && s.turn === bids.decider && legal.length > 1 && options.bidder !== "rules" && options.ownLaterBids !== "bot") {
      return ownBidOutcome(s, view, legal, team, options, seed, solvers, bids);
    }
    s = applyAction(s, botMove(view, legal, options, mixSeed(seed, s.log.length), bids));
  }
  options.onEnd?.(s);
  const r = s.result!;
  if (r.kind === "thrownIn") return THROWN_IN;
  return outcomeCode(r.makerTricks, r.alone, r.makers, team);
}

/**
 * The deciding player's own later bid (they passed, and it comes round to
 * them again). Their cards and the auction are the same in every deal that
 * gets here, so it is one decision, and a player judged on the earlier bid
 * should be assumed to get this one right. Each sensible option is played
 * out on the deals that reach it, and options that have clearly lost are
 * dropped. Which option counts is whichever has the best record: the
 * evaluator reads that again as the record grows (see `viaOwn`).
 */
function ownBidOutcome(s: HandState, view: PlayerView, legal: Action[], team: Team, options: Omit<RolloutOptions, "deals">, seed: number, solvers: Solvers, bids: BidCache): number {
  const key = bidKey(view);
  let bid = bids.own.get(key);
  if (!bid) {
    const sensible = quickPass(view) ? legal.filter((a) => a.type === "pass") : legal.filter(plausibleBid(view));
    bid = { options: sensible, live: sensible.map((_, i) => i), codes: sensible.map(() => []) };
    bids.own.set(key, bid);
  }
  const deal = bid.codes[bid.live[0]!]!.length;
  for (const i of bid.live) bid.codes[i]!.push(rollout(applyAction(s, bid.options[i]!), team, options, seed, solvers, bids));
  const top = ownLeader(bid, bids.worth);
  const trials = deal + 1;
  if (bid.live.length > 1 && trials >= OWN_BID_TRIALS) {
    const points = (i: number, d: number) => bids.worth[bid.codes[i]![d]!]!;
    bid.live = bid.live.filter((i) => {
      if (i === top) return true;
      let sum = 0;
      let squares = 0;
      for (let d = 0; d < trials; d++) {
        const behind = points(top, d) - points(i, d);
        sum += behind;
        squares += behind * behind;
      }
      const m = sum / trials;
      const error = Math.sqrt(Math.max(0, squares / trials - m * m) / (trials - 1));
      return m - OWN_BID_CONFIDENCE * error <= 0;
    });
  }
  bids.viaOwn = { bid, deal };
  return bid.codes[top]![deal]!;
}

/** A scored deal whose result depends on which of the player's later bids is best. */
interface PendingDeal {
  readonly action: number;
  readonly at: number;
  readonly bid: OwnBid;
  readonly deal: number;
  code: number;
}

/** Where a RolloutEvaluator has got to; see `snapshot`. Plain data, so it can be posted between workers. */
export interface EvaluatorState {
  readonly perDeal: number[][];
  readonly outcomeCounts: number[][];
  readonly retired: boolean[];
  readonly pending: PendingDeal[];
  readonly batches: number;
  readonly known: Map<string, Action>;
  readonly own: Map<string, OwnBid>;
}

/**
 * Scores every legal action for one decision on sampled deals, a batch at a
 * time, so the caller can stop as soon as the answer is clear. Rollouts for
 * different actions on the same deal share random seeds, so differences
 * between actions are compared like for like. An option that has clearly
 * lost can be retired: it keeps its numbers but is left out of later deals.
 */
export class RolloutEvaluator {
  readonly actions: Action[];
  /**
   * Hand points for the deciding team: perDeal[action][deal]. Every action
   * is scored on the same deals in the same order; a retired action's list
   * simply stops early.
   */
  readonly perDeal: number[][];
  /** How many deals ended each way: outcomeCounts[action][outcome code]. */
  readonly outcomeCounts: number[][];
  private readonly team: Team;
  private readonly bids: BidCache;
  private readonly retired: boolean[];
  /** Scored deals whose result depends on which of the player's later bids is best. */
  private readonly pending: PendingDeal[];
  private batches: number;

  /**
   * `resume` takes up where another evaluator of the same decision (same
   * view, options and seed) left off, with what its `snapshot` gave: the
   * deals it scored are not scored again, and the next ones are the very
   * deals it would have gone on to.
   */
  constructor(
    private readonly view: PlayerView,
    private readonly options: Omit<RolloutOptions, "deals">,
    resume?: EvaluatorState,
  ) {
    if (view.turn !== view.seat) throw new Error("It isn't this player's turn");
    this.team = teamOf(view.seat);
    // Legal actions depend only on what the player can see, so any deal gives them.
    this.actions = legalActions(sampleDeals(view, 1, createRng(options.seed), 1)[0]!);
    if (resume && resume.perDeal.length !== this.actions.length) throw new Error("The work to resume is for another decision");
    const worth = options.ownWorth ?? OUTCOME_POINTS;
    this.bids = resume ? { known: resume.known, decider: view.seat, own: resume.own, viaOwn: null, worth } : newCache(view.seat, worth);
    this.perDeal = resume?.perDeal ?? this.actions.map(() => []);
    this.outcomeCounts = resume?.outcomeCounts ?? this.actions.map(() => new Array<number>(OUTCOME_POINTS.length).fill(0));
    this.retired = resume?.retired ?? this.actions.map(() => false);
    this.pending = resume?.pending ?? [];
    this.batches = resume?.batches ?? 0;
  }

  /**
   * Everything scored so far, for another evaluator to resume from (in
   * another worker, say: it survives being posted). The evaluator it came
   * from should not be used again.
   */
  snapshot(): EvaluatorState {
    return { perDeal: this.perDeal, outcomeCounts: this.outcomeCounts, retired: this.retired, pending: this.pending, batches: this.batches, known: this.bids.known, own: this.bids.own };
  }

  /** Deals scored so far (for the actions still in the running). */
  get deals(): number {
    return Math.max(...this.perDeal.map((p) => p.length));
  }

  /** Stops scoring an action on further deals. */
  retire(actionIndex: number): void {
    this.retired[actionIndex] = true;
  }

  isRetired(actionIndex: number): boolean {
    return this.retired[actionIndex]!;
  }

  /** Scores `count` more deals. */
  add(count: number): void {
    const batchSeed = mixSeed(this.options.seed, 104729 * this.batches++);
    const deals = sampleDeals(this.view, count, createRng(batchSeed), this.options.sampling ?? reviewSampling(this.options.table));
    deals.forEach((deal, d) => {
      const solvers: Solvers = new Map();
      const seed = mixSeed(batchSeed, 7919 * (d + 1));
      this.actions.forEach((action, i) => {
        if (this.retired[i]) return;
        this.bids.viaOwn = null;
        const code = rollout(applyAction(deal, action), this.team, this.options, seed, solvers, this.bids);
        // Set inside the rollout when it ran through one of the player's own later bids.
        const via = this.bids.viaOwn as BidCache["viaOwn"];
        if (via) this.pending.push({ action: i, at: this.perDeal[i]!.length, code, bid: via.bid, deal: via.deal });
        this.perDeal[i]!.push(OUTCOME_POINTS[code]!);
        this.outcomeCounts[i]![code]!++;
      });
    });
    this.settleOwnBids();
  }

  /**
   * Deals that ran through the player's own later bid are scored by the
   * option of that bid with the best record. The record grows with every
   * deal, so earlier deals are re-read whenever the best option changes.
   */
  private settleOwnBids(): void {
    const leaders = new Map<OwnBid, number>();
    for (const p of this.pending) {
      let top = leaders.get(p.bid);
      if (top === undefined) leaders.set(p.bid, (top = ownLeader(p.bid, this.bids.worth)));
      const code = p.bid.codes[top]![p.deal]!;
      if (code === p.code) continue;
      this.outcomeCounts[p.action]![p.code]!--;
      this.outcomeCounts[p.action]![code]!++;
      this.perDeal[p.action]![p.at] = OUTCOME_POINTS[code]!;
      p.code = code;
    }
  }

  /** How often each outcome followed an action, as probabilities. */
  outcomes(actionIndex: number): Outcomes {
    const counts = this.outcomeCounts[actionIndex]!;
    const n = Math.max(1, this.perDeal[actionIndex]!.length);
    const share = (code: number) => counts[code]! / n;
    return {
      euchred: share(0),
      makerOne: share(1),
      march: share(2),
      loner: share(3),
      oppEuchred: share(4),
      oppOne: share(5),
      oppMarch: share(6),
      oppLoner: share(7),
    };
  }
}

/** Every legal action's value on each of `options.deals` sampled deals: perDeal[action][deal]. */
export function evaluateWithRollouts(view: PlayerView, options: RolloutOptions): { actions: Action[]; perDeal: number[][] } {
  const evaluator = new RolloutEvaluator(view, options);
  evaluator.add(options.deals);
  return { actions: evaluator.actions, perDeal: evaluator.perDeal };
}
