import { type Action, type HandState, type Team, applyAction, legalActions, teamOf } from "../engine/hand";
import { createRng } from "../engine/rng";
import { type PlayerView, observe } from "../engine/view";
import { heuristicAction } from "./heuristic";
import { sampleDeals } from "./sampler";
import { DoubleDummy, cardIndex, makerTricksSoFar, positionOf, teamPoints } from "./solver";

/**
 * The search bot: deal the hidden cards many plausible ways, play each option
 * out on every deal, and pick the option that scores best on average.
 *
 * In each deal, card play is solved exactly, and any bidding still to come is
 * filled in by the rule-based bidder.
 */

export interface SearchOptions {
  /** Deals to try per decision. More is stronger and slower. */
  readonly samples: number;
  readonly seed: number;
}

export interface ActionValue {
  readonly action: Action;
  /** Expected hand points for the deciding player's team (-4 to +4). */
  readonly value: number;
}

/** Plays bidding (and the dealer's discard) forward with the rule-based player. */
function finishBidding(state: HandState): HandState {
  let s = state;
  while (s.phase === "bid1" || s.phase === "bid2" || s.phase === "discard") {
    s = applyAction(s, heuristicAction(observe(s, s.turn)));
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
export function evaluateActions(view: PlayerView, options: SearchOptions): ActionValue[] {
  const { actions, perDeal } = evaluatePerDeal(view, options);
  return actions.map((action, i) => ({ action, value: mean(perDeal[i]!) }));
}

export function mean(xs: readonly number[]): number {
  return xs.reduce((a, b) => a + b, 0) / xs.length;
}

/**
 * Every legal action's value on each sampled deal: perDeal[action][deal].
 * All actions are scored on the same deals, so differences between two
 * actions can be compared deal by deal.
 */
export function evaluatePerDeal(view: PlayerView, options: SearchOptions): { actions: Action[]; perDeal: number[][] } {
  if (view.turn !== view.seat) throw new Error("It isn't this player's turn");
  const rng = createRng(options.seed);
  const deals = sampleDeals(view, options.samples, rng);
  const actions = legalActions(deals[0]!);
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
        perDeal[i]!.push(playValue(finishBidding(applyAction(deal, action)), team, solvers));
      });
    }
  }
  return { actions, perDeal };
}

/** The search bot's move, with the values it compared. */
export function chooseAction(view: PlayerView, options: SearchOptions): { action: Action; values: ActionValue[] } {
  const values = evaluateActions(view, options);
  let best = values[0]!;
  for (const v of values) if (v.value > best.value + 1e-9) best = v;
  return { action: best.action, values };
}
