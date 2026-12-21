import { type Action, type HandState, type Team, actionEquals, applyAction, legalActions, teamOf } from "../engine/hand";
import { createRng } from "../engine/rng";
import { type PlayerView, observe } from "../engine/view";
import { RANKS, type Suit } from "../engine/cards";
import { botLikeAction, cardValue, heuristicAction } from "./heuristic";
import { sampleDeals } from "./sampler";
import { DoubleDummy, cardIndex, makerTricksSoFar, positionOf, teamPoints } from "./solver";

/**
 * The search bot: deal the hidden cards many plausible ways, play each option
 * out on every deal, and pick the option that scores best on average.
 *
 * In each deal, card play is solved exactly, and any bidding still to come is
 * filled in by a fast rule-based stand-in that bids at the bots' own cut-offs.
 */

export interface SearchOptions {
  /** Deals to try per decision. More is stronger and slower. */
  readonly samples: number;
  readonly seed: number;
  /**
   * Expected points a call must promise over passing before the bot bids.
   * The face-up solver flatters whoever names trump, so a call that only
   * just beats passing loses in practice. Defaults to CALL_MARGIN.
   */
  readonly callMargin?: number;
  /** Expected points going alone must promise over the same call with partner. Defaults to ALONE_MARGIN. */
  readonly aloneMargin?: number;
  /**
   * Who makes the bids still to come in each deal: "bots" (default) bids at
   * the table bots' own cut-offs, "rules" is the cautious rule-based player.
   */
  readonly laterBids?: "bots" | "rules";
}

export const CALL_MARGIN = 0.25;
export const ALONE_MARGIN = 0;

/** Bot strengths, for a difficulty setting. The table currently plays "expert". */
export const BOT_LEVELS = {
  /** Sees few deals and bids on any edge: plays loose and gets euchred more. */
  casual: { samples: 8, callMargin: 0, aloneMargin: 0 },
  strong: { samples: 32, callMargin: CALL_MARGIN, aloneMargin: ALONE_MARGIN },
  expert: { samples: 96, callMargin: CALL_MARGIN, aloneMargin: ALONE_MARGIN },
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
function finishBidding(state: HandState, laterBids: "bots" | "rules"): HandState {
  const act = laterBids === "rules" ? heuristicAction : botLikeAction;
  let s = state;
  while (s.phase === "bid1" || s.phase === "bid2" || s.phase === "discard") {
    s = applyAction(s, act(observe(s, s.turn)));
  }
  return s;
}

/** Expected points for `team` from a state where play is about to start or under way. */
function playValue(state: HandState, team: Team, solvers: Map<string, DoubleDummy>): number {
  if (state.phase === "done") {
    const r = state.result!;
    if (r.kind === "thrownIn") return 0;
    return r.scoringTeam === team ? r.points : -r.points;
  }
  const solver = solverFor(state, solvers);
  const future = solver.solve(positionOf(state));
  return teamPoints(makerTricksSoFar(state) + future, state.alone, teamOf(state.maker!), team);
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
  const deals = sampleDeals(view, options.samples, rng);
  const legal = legalActions(deals[0]!);
  const actions = consider ? legal.filter(consider) : legal;
  const team = teamOf(view.seat);
  const perDeal = actions.map(() => [] as number[]);

  for (const deal of deals) {
    const solvers = new Map<string, DoubleDummy>();
    if (deal.phase === "play") {
      const solver = solverFor(deal, solvers);
      const futures = solver.evaluateMoves(positionOf(deal));
      const past = makerTricksSoFar(deal);
      const makers = teamOf(deal.maker!);
      actions.forEach((action, i) => {
        if (action.type !== "play") throw new Error("Expected a card play");
        const future = futures.get(cardIndex(action.card))!;
        perDeal[i]!.push(teamPoints(past + future, deal.alone, makers, team));
      });
    } else {
      actions.forEach((action, i) => {
        perDeal[i]!.push(playValue(finishBidding(applyAction(deal, action), options.laterBids ?? "bots"), team, solvers));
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
export function pickIndex(values: readonly ActionValue[], view: PlayerView, options: Pick<SearchOptions, "callMargin" | "aloneMargin"> = {}): number {
  const natural = heuristicAction(view);
  if (view.phase !== "bid1" && view.phase !== "bid2") return preferredIndex(values, natural, view.trump);

  const callMargin = options.callMargin ?? CALL_MARGIN;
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

/** The search bot's move, with the values it compared. */
export function chooseAction(view: PlayerView, options: SearchOptions, consider?: (action: Action) => boolean): { action: Action; values: ActionValue[] } {
  const values = evaluateActions(view, options, consider);
  return { action: values[pickIndex(values, view, options)]!.action, values };
}
