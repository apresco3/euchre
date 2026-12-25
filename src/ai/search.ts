import { type Action, type HandState, type Team, actionEquals, applyAction, legalActions, teamOf, trickWinner } from "../engine/hand";
import { createRng, mixSeed } from "../engine/rng";
import { type PlayerView, observe } from "../engine/view";
import { type Card, RANKS, type Suit, cardStrength, effectiveSuit } from "../engine/cards";
import { dominated } from "../analysis/dominated";
import { bidPosition, cardValue, casualBid, heuristicAction, plausibleBid, quickPass } from "./heuristic";
import { honestResult, modelBid } from "./bidmodel";
import { blindTricks } from "./blind";
import { partnerLead } from "./partnerLead";
import { type SamplingOptions, sampleDeals } from "./sampler";
import { DoubleDummy, cardIndex, makerTricksSoFar, positionOf, teamPoints } from "./solver";

/**
 * The search bot: deal the hidden cards many plausible ways, play each option
 * out on every deal, and pick the option that scores best on average.
 *
 * In each deal, card play is solved exactly, and any bidding still to come is
 * filled in by a fast stand-in that bids as the bots do (bidmodel.ts). A bid is
 * then scored by what such a hand comes to when nobody sees the others' cards.
 */

export interface SearchOptions {
  /** Deals to try per decision. More is stronger and slower. */
  readonly samples: number;
  readonly seed: number;
  /**
   * Expected points a call must promise over passing before the bot bids.
   * Defaults to CALL_MARGIN.
   */
  readonly callMargin?: number;
  /**
   * The same margin seat by seat, where the search flatters a call more in
   * some seats than others: by round, then by place in the bidding (0 is
   * left of the dealer, 3 the dealer). Takes the place of `callMargin`.
   */
  readonly callMargins?: { readonly round1: readonly number[]; readonly round2: readonly number[] };
  /** Expected points going alone must promise over the same call with partner. Defaults to ALONE_MARGIN. */
  readonly aloneMargin?: number;
  /**
   * Who makes the bids still to come in each deal: "model" (default) bids
   * card by card as the table bots do (modelBid in bidmodel.ts), "rules" is
   * the cautious rule-based player.
   */
  readonly laterBids?: "model" | "rules";
  /**
   * Bids only: read each deal's face-up result as what such a hand really
   * comes to when nobody sees the others' cards (honestResult in
   * bidmodel.ts), instead of taking it at its word.
   */
  readonly honest?: boolean;
  /**
   * How bids are made: "search" (default) scores every bid on the sampled
   * deals; "rules" counts the hand against a fixed line that wanders a
   * little from bid to bid, as a casual player does (see casualBid).
   */
  readonly bidding?: "search" | "rules";
  /**
   * Slips, in expected points: 0 (default) always plays the best card
   * found. Otherwise a card that looks `slip` worse than the best is played
   * about a third as often as it, one twice that far behind a ninth as
   * often, and so on: close decisions sometimes go wrong, clear ones almost
   * never, which is how people err. Bids are not affected.
   */
  readonly slip?: number;
  /** Deals to try for a bid, when that differs from `samples` (a player who bids more carefully than they play). */
  readonly bidSamples?: number;
  /**
   * Passes without a search on a hand nowhere near a call (quickPass). A
   * search on few deals now and then likes a hopeless hand; a person who
   * knows the game never orders up on nothing.
   */
  readonly passWeak?: boolean;
  /** Bids only: scores only the bids a table bot could plausibly make with the hand (plausibleBid), which leaves time for more deals. */
  readonly sift?: boolean;
  /**
   * How much a lone caller who still has every trick goes by hands played
   * out by players who can't see each other's cards (blindTricks in
   * blind.ts), against the face-up solver: 0 (default) not at all, 1 by
   * them alone. To the solver a loser led first and a loser led last are
   * the same, since its defenders always keep the right card.
   */
  readonly sweep?: number;
  /**
   * Share of cards played by habit, with no thought for this hand: the
   * rule-based player's card (lead an off-suit ace, else the lowest card;
   * win the trick as cheaply as possible unless partner has it). These are
   * the usual mistakes of a casual player: a low lead when trump should be
   * drawn, an ace led into a suit someone is out of, trumping in second
   * hand only to be overtrumped. 0 (default) thinks about every card.
   */
  readonly habit?: number;
  /**
   * Leads trump to a partner who ordered up where that has been measured to
   * be right (partnerLead.ts), with no search: a search sees every card and
   * makes too little of drawing trump for partner.
   */
  readonly leadsToPartner?: boolean;
  /** How the hidden cards are dealt (how the bids are read, how many candidates are drawn). Defaults to the sampler's own. */
  readonly sampling?: SamplingOptions;
  /**
   * What each way the hand can end is worth to each team, in place of hand
   * points: leaf[team][outcome], outcomes in the order of OUTCOME_KEYS
   * (rollout.ts) with a hand thrown in last. Left out, a hand is worth its
   * points. src/lab/equity.ts builds these from the match score, in points'
   * own units so that the margins above keep their meaning (see botMove.ts).
   */
  readonly leaf?: LeafValues;
}

export type LeafValues = readonly (readonly number[])[];

/** What a hand that ends with the makers on `makerTricks` is worth to `team`: its points, or the leaf value given. */
function handWorth(leaf: LeafValues | undefined, makerTricks: number, alone: boolean, makers: Team, team: Team): number {
  if (!leaf) return teamPoints(makerTricks, alone, makers, team);
  return leaf[team]![(makers === team ? 0 : 4) + (makerTricks < 3 ? 0 : makerTricks < 5 ? 1 : alone ? 3 : 2)]!;
}

/** Whether all five tricks are worth more to `team` than the point for making it: not once it has 9. */
const marchPays = (leaf: LeafValues | undefined, team: Team) => handWorth(leaf, 5, false, team, team) > handWorth(leaf, 3, false, team, team);

/** Bids are scored on honest results (see `honest`), so a call need only just beat passing: the margin is for the luck of the deals drawn. */
export const CALL_MARGIN = 0.05;
/** Going alone needs a little more than a tie: it gives up partner for the sweep, and only that. */
export const ALONE_MARGIN = 0.05;

/**
 * How the Expert bots deal the hidden cards: bids read card by card, a fiftieth of every bid taken to say nothing, and the cards the
 * others have played read as well as their bids (see playmodel.ts). A dealer
 * who picked up is taken to have thrown what a sound dealer throws.
 */
export const EXPERT_SAMPLING: SamplingOptions = { trust: { floor: 0.02, cards: true }, plays: { floor: 0.1 }, discard: { floor: 0.02 } };

/** How the Strong and Expert bots score a bid. */
const SOUND_BIDDING = { callMargin: CALL_MARGIN, aloneMargin: ALONE_MARGIN, laterBids: "model", honest: true, sift: true } as const;

/** The Strong and Expert bots' `sweep`: between the best of what was tried (0.3, 0.5, 0.7, 0.9) over some 8,000 lone hands, all of them better than 0 (scripts/lab/sweeps.ts). */
const LONE_SWEEP = 0.4;

/**
 * The three bots the difficulty setting picks from. Each is a kind of
 * player, not just a search depth:
 *
 * - Expert counts cards: it reads the bids card by card and the cards
 *   played, looks at 96 deals (128 for a bid), and never slips.
 * - Strong is a sound club player: it bids with care (64 deals, and never
 *   on a hand nowhere near a call) but reads the bidding in the plain way
 *   (a pass means a weak hand, whatever the suit) and notices who is out of
 *   what while drawing nothing more from the cards played (that a dealer
 *   who picked up won't have thrown trump, it does know); it plays on 16
 *   deals, and now and then misjudges a close card.
 * - Casual plays by feel. It bids by a count of its hand that takes side
 *   aces and kings for more than they are worth and forgets who gets the
 *   turned-up card, against a line that moves with its mood, so it calls
 *   on thin trump and is euchred more. It never asks what the passes
 *   meant. Half its cards are played by habit (ace first, else a low card;
 *   take the trick as cheaply as possible), the rest on a look at 8 deals
 *   that gets close decisions wrong fairly often (clear ones rarely).
 *   Nobody told it to lead trump to a partner who ordered up.
 *
 * Measured on duplicate matches (1,000 games each): Expert beats Strong 60%,
 * Strong beats Casual 67% and Expert beats Casual 75%.
 */
export const BOT_LEVELS = {
  casual: { samples: 8, bidding: "rules", habit: 0.5, slip: 0.15, callMargin: 0, aloneMargin: 0, laterBids: "rules", sampling: { oversample: 1, trust: { floor: 1 } } },
  strong: { samples: 16, bidSamples: 64, passWeak: true, slip: 0.15, sweep: LONE_SWEEP, leadsToPartner: true, ...SOUND_BIDDING, sampling: { trust: { floor: 0 }, discard: { floor: 0.02 } } },
  expert: { samples: 96, bidSamples: 128, sweep: LONE_SWEEP, leadsToPartner: true, ...SOUND_BIDDING, sampling: EXPERT_SAMPLING },
} as const satisfies Record<string, Omit<SearchOptions, "seed">>;

export type BotLevel = keyof typeof BOT_LEVELS;

/**
 * How often each way a hand can end follows an option, as probabilities
 * that sum to 1 (less any hand thrown in), seen from the deciding player's
 * team. The first four are hands where that team names trump, the other
 * four hands where the opponents do.
 */
export interface Outcomes {
  /** Your team calls and is euchred: −2. */
  readonly euchred: number;
  /** Your team calls and takes 3 or 4 tricks: +1. */
  readonly makerOne: number;
  /** Your team calls and takes all five with partner: +2. */
  readonly march: number;
  /** Your team calls alone and takes all five: +4. */
  readonly loner: number;
  /** The opponents call and your team euchres them: +2. */
  readonly oppEuchred: number;
  /** The opponents call and take 3 or 4 tricks: −1. */
  readonly oppOne: number;
  /** The opponents call and take all five with partner: −2. */
  readonly oppMarch: number;
  /** The opponents call alone and take all five: −4. */
  readonly oppLoner: number;
}

export interface ActionValue {
  readonly action: Action;
  /** Expected hand points for the deciding player's team (-4 to +4). */
  readonly value: number;
  /** How the hand tends to end after this option. Filled in by the review, not by the bots. */
  readonly outcomes?: Outcomes;
}

/** Plays bidding (and the dealer's discard) forward with a fast stand-in for the other players. */
function finishBidding(state: HandState, laterBids: NonNullable<SearchOptions["laterBids"]>): HandState {
  const act = (view: PlayerView) => (view.phase === "discard" || laterBids === "rules" ? heuristicAction(view) : modelBid(view));
  let s = state;
  while (s.phase === "bid1" || s.phase === "bid2" || s.phase === "discard") {
    s = applyAction(s, act(observe(s, s.turn)));
  }
  return s;
}

/** Expected points for `team` from a state where play is about to start or under way. */
function playValue(state: HandState, team: Team, solvers: Map<string, DoubleDummy>, leaf?: LeafValues, honest = false): number {
  if (state.phase === "done") {
    const r = state.result!;
    if (r.kind === "thrownIn") return leaf ? leaf[team]![8]! : 0;
    if (leaf) return handWorth(leaf, r.makerTricks, r.alone, r.makers, team);
    return r.scoringTeam === team ? r.points : -r.points;
  }
  const solver = solverFor(state, solvers);
  const future = solver.solve(positionOf(state));
  const makers = teamOf(state.maker!);
  if (!honest) return handWorth(leaf, makerTricksSoFar(state) + future, state.alone, makers, team);
  const [euchred, some, all] = honestResult(state, future);
  return euchred * handWorth(leaf, 0, state.alone, makers, team) + some * handWorth(leaf, 3, state.alone, makers, team) + all * handWorth(leaf, 5, state.alone, makers, team);
}

function solverFor(state: HandState, solvers: Map<string, DoubleDummy>): DoubleDummy {
  const key = `${state.trump}/${state.maker}/${state.sittingOut}`;
  let solver = solvers.get(key);
  if (!solver) {
    solver = new DoubleDummy(state.trump!, state.sittingOut, teamOf(state.maker!));
    solvers.set(key, solver);
  }
  return solver;
}

/** Estimated value of every legal action for the player to move. */
export function evaluateActions(view: PlayerView, options: SearchOptions, consider?: (action: Action) => boolean): ActionValue[] {
  const { actions, perDeal } = evaluatePerDeal(view, options, consider);
  return actions.map((action, i) => ({ action, value: mean(perDeal[i]!) }));
}

export function mean(xs: readonly number[]): number {
  return xs.reduce((a, b) => a + b, 0) / xs.length;
}

/**
 * Every legal action's value on each sampled deal: perDeal[action][deal].
 * All actions are scored on the same deals, so differences between two
 * actions can be compared deal by deal. `consider` leaves options out
 * (a bid not worth scoring, say) to save time.
 */
export function evaluatePerDeal(
  view: PlayerView,
  options: SearchOptions,
  consider?: (action: Action) => boolean,
): { actions: Action[]; perDeal: number[][] } {
  if (view.turn !== view.seat) throw new Error("It isn't this player's turn");
  const rng = createRng(options.seed);
  const deals = sampleDeals(view, options.samples, rng, options.sampling);
  const legal = legalActions(deals[0]!);
  const actions = consider ? legal.filter(consider) : legal;
  const team = teamOf(view.seat);
  const perDeal = actions.map(() => [] as number[]);

  let previous: HandState | null = null;
  for (const deal of deals) {
    // Deals are drawn by weight, so a likely one can come up several times running: it scores as it did.
    if (deal === previous) {
      for (const values of perDeal) values.push(values.at(-1)!);
      continue;
    }
    previous = deal;
    const solvers = new Map<string, DoubleDummy>();
    if (deal.phase === "play") {
      const solver = solverFor(deal, solvers);
      const futures = solver.evaluateMoves(positionOf(deal));
      const past = makerTricksSoFar(deal);
      const makers = teamOf(deal.maker!);
      const share = deal.alone && makers === team && past === deal.tricks.length ? (options.sweep ?? 0) : 0;
      actions.forEach((action, i) => {
        if (action.type !== "play") throw new Error("Expected a card play");
        const future = futures.get(cardIndex(action.card))!;
        const seen = handWorth(options.leaf, past + future, deal.alone, makers, team);
        perDeal[i]!.push(share > 0 ? (1 - share) * seen + share * handWorth(options.leaf, blindTricks(deal, action.card), deal.alone, makers, team) : seen);
      });
    } else {
      actions.forEach((action, i) => {
        perDeal[i]!.push(playValue(finishBidding(applyAction(deal, action), options.laterBids ?? "model"), team, solvers, options.leaf, options.honest && deal.phase !== "discard"));
      });
    }
  }
  return { actions, perDeal };
}

/** Options within this many expected points of each other count as equally good. */
export const TIE = 0.03;

/**
 * Which of several equally good options to take. Options are often worth
 * the same (K♠, Q♠ and 10♦ might all be −1.09), so among those within
 * `tolerance` of the top one, prefer the move a sound player would
 * naturally make, then the cheapest card to give up: never trump or an ace
 * when a low card does as well. `among` limits the choice to some indices.
 */
export function preferredIndex(
  values: readonly ActionValue[],
  natural: Action,
  trump: Suit | null,
  among: readonly number[] = values.map((_, i) => i),
  tolerance = TIE,
): number {
  const top = Math.max(...among.map((i) => values[i]!.value));
  const tied = among.filter((i) => top - values[i]!.value < tolerance);
  const naturalIndex = tied.find((i) => actionEquals(values[i]!.action, natural));
  if (naturalIndex !== undefined) return naturalIndex;
  const cost = (a: Action) =>
    (a.type === "play" || a.type === "discard") && trump ? cardValue(a.card, trump) + RANKS.indexOf(a.card.rank) / 100 : 0;
  return tied.reduce((best, i) => {
    const [ci, cb] = [cost(values[i]!.action), cost(values[best]!.action)];
    return ci < cb || (ci === cb && values[i]!.value > values[best]!.value) ? i : best;
  });
}

/**
 * The bot's pick from scored options. Cards: the best value, ties going to
 * the natural, cheapest card. Bids: a call has to beat passing by the call
 * margin, and going alone has to beat taking partner along.
 */
export function pickIndex(values: readonly ActionValue[], view: PlayerView, options: Pick<SearchOptions, "callMargin" | "callMargins" | "aloneMargin"> = {}): number {
  const natural = heuristicAction(view);
  if (view.phase !== "bid1" && view.phase !== "bid2") return preferredIndex(values, natural, view.trump);

  const bySeat = options.callMargins?.[view.phase === "bid1" ? "round1" : "round2"][bidPosition(view.seat, view.dealer)];
  const callMargin = bySeat ?? options.callMargin ?? CALL_MARGIN;
  const aloneMargin = options.aloneMargin ?? ALONE_MARGIN;
  const passIndex = values.findIndex((v) => v.action.type === "pass");
  const floor = passIndex < 0 ? -Infinity : values[passIndex]!.value + callMargin;
  const withPartner = (a: Action) =>
    values.find((v) => v.action.type === a.type && !isAlone(v.action) && (a.type !== "callTrump" || (v.action.type === "callTrump" && v.action.suit === a.suit)));
  const calls = values
    .map((_, i) => i)
    .filter((i) => i !== passIndex && values[i]!.value >= floor)
    .filter((i) => {
      const a = values[i]!.action;
      return !isAlone(a) || values[i]!.value >= (withPartner(a)?.value ?? -Infinity) + aloneMargin;
    });
  if (calls.length === 0) {
    if (passIndex >= 0) return passIndex;
    // Stuck dealer with nothing clearing the alone margin: best call with partner.
    return preferredIndex(values, natural, view.trump, values.map((_, i) => i).filter((i) => !isAlone(values[i]!.action)));
  }
  return preferredIndex(values, natural, view.trump, calls);
}

const isAlone = (a: Action) => (a.type === "orderUp" || a.type === "callTrump") && a.alone;

/**
 * The bot's move, with the values it compared (none for a move made by
 * rule or habit, which compares nothing).
 */
export function chooseAction(view: PlayerView, options: SearchOptions, consider?: (action: Action) => boolean): { action: Action; values: ActionValue[] } {
  const bidding = view.phase === "bid1" || view.phase === "bid2";
  if (bidding && options.bidding === "rules") return { action: casualBid(view, createRng(mixSeed(options.seed, 0xb1d))), values: [] };
  if (bidding && options.passWeak && quickPass(view)) return { action: { type: "pass" }, values: [] };
  if (view.phase === "play" && (options.habit ?? 0) > 0 && createRng(mixSeed(options.seed, 0x4ab1))() < options.habit!) return { action: heuristicAction(view), values: [] };
  // (Before a slip can be drawn: a player who knows to lead trump to partner doesn't forget it.)
  const lead = options.leadsToPartner ? partnerLead(view, marchPays(options.leaf, teamOf(view.seat))) : null;
  if (lead) return { action: { type: "play", card: lead }, values: [] };
  const worth = consider ?? (bidding && options.sift ? plausibleBid(view) : undefined);
  const values = evaluateActions(view, bidding && options.bidSamples ? { ...options, samples: options.bidSamples } : options, worth);
  const best = pickIndex(values, view, options);
  const slip = options.slip ?? 0;
  if (bidding || slip <= 0 || values.length < 2) return { action: values[best]!.action, values };
  return { action: values[slipIndex(values, best, view, slip, createRng(mixSeed(options.seed, 0x511b)))]!.action, values };
}

/**
 * The card a player who sometimes slips ends up playing: an option is drawn
 * with odds that fall off with how far it looks behind the best, and of the
 * options worth the same as the one drawn, the natural, cheapest one is
 * played. A slip is a misjudged card, never one wasted for nothing: it steps
 * down to the cheapest card that does the same (see cheapestAlike), and last
 * to play it doesn't take a trick partner has already won.
 */
function slipIndex(values: readonly ActionValue[], best: number, view: PlayerView, slip: number, rng: () => number): number {
  const top = values[best]!.value;
  const odds = values.map((v) => Math.exp(Math.min(0, v.value - top) / slip));
  let r = rng() * odds.reduce((a, b) => a + b, 0);
  let drawn = 0;
  while (drawn < odds.length - 1 && r >= odds[drawn]!) r -= odds[drawn++]!;
  if (top - values[drawn]!.value < TIE) return best;
  const level = values[drawn]!.value;
  const alike = values.map((_, i) => i).filter((i) => Math.abs(values[i]!.value - level) < TIE);
  const slipped = preferredIndex(values, heuristicAction(view), view.trump, alike);
  const actions = values.map((v) => v.action);
  return takesPartners(view, actions[slipped]!) && !takesPartners(view, actions[best]!) ? best : cheapestAlike(view, actions, slipped);
}

/**
 * The cheapest card that does what this one does whoever holds what: the ace
 * of trump takes a trick last to play as the right bower would, the nine
 * loses one as the king would (dominated.ts), and a dealer who throws an ace
 * may as well throw the ten of its suit.
 */
function cheapestAlike(view: PlayerView, actions: readonly Action[], index: number): number {
  const from = actions[index]!;
  if (from.type !== "discard") {
    const cheaper = dominated(view, actions)[index]!;
    return cheaper < 0 ? index : cheaper;
  }
  const suit = (c: Card) => effectiveSuit(c, view.trump);
  const rank = (a: Action) => (a.type === "discard" && suit(a.card) === suit(from.card) ? cardStrength(a.card, view.trump!, suit(a.card)) : Infinity);
  return actions.reduce((low, a, i) => (rank(a) < rank(actions[low]!) ? i : low), index);
}

/** Whether this card, last to play, would take a trick partner has already won. */
function takesPartners({ trick, trump, seat, sittingOut }: PlayerView, action: Action): boolean {
  if (action.type !== "play" || !trick || !trump || trick.plays.length !== (sittingOut === null ? 3 : 2)) return false;
  return teamOf(trickWinner(trick.plays, trump)) === teamOf(seat) && trickWinner([...trick.plays, { seat, card: action.card }], trump) === seat;
}
