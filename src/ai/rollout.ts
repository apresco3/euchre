import { type Action, type HandState, type Team, applyAction, legalActions, teamOf } from "../engine/hand";
import { createRng, mixSeed } from "../engine/rng";
import { type PlayerView, observe } from "../engine/view";
import { heuristicAction } from "./heuristic";
import { sampleDeals } from "./sampler";
import { DoubleDummy, cardIndex, makerTricksSoFar, positionOf, teamPoints } from "./solver";

/**
 * Honest rollouts, for the post-game review.
 *
 * The plain search (search.ts) deals the hidden cards many ways and then
 * plays the rest of the hand as if everyone could see every card. That
 * judges your decision on what you knew, but assumes perfect, all-seeing
 * play afterwards, so it undervalues things like voids and holding trump
 * (an all-seeing opponent never leads into your void).
 *
 * Here, after each option, the rest of the hand is played by players who
 * each know only what they have seen: their own cards, cards played, shown
 * voids and the bidding. Each of them decides with a small search of their
 * own. Only the last few tricks, where little is still hidden, are solved
 * exactly.
 */

export interface RolloutOptions {
  /** Deals of the hidden cards, from the deciding player's point of view. */
  readonly deals: number;
  /** Deals each player samples for their own decisions during a rollout. */
  readonly playerSamples: number;
  /** Solve exactly once this many tricks or fewer remain. */
  readonly exactTricks: number;
  readonly seed: number;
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

function pointsFor(state: HandState, team: Team): number {
  const r = state.result!;
  if (r.kind === "thrownIn") return 0;
  return r.scoringTeam === team ? r.points : -r.points;
}

/** A card play chosen from the player's own point of view, with a small search. */
function informedPlay(view: PlayerView, legal: Action[], samples: number, seed: number, solvers: Solvers): Action {
  if (legal.length === 1) return legal[0]!;
  const deals = sampleDeals(view, samples, createRng(seed));
  const totals = new Map<number, number>();
  for (const deal of deals) {
    const futures = solverFor(deal, solvers).evaluateMoves(positionOf(deal));
    // Maximize the mover's team's tricks: futures are maker tricks.
    const makersMove = teamOf(deal.maker!) === teamOf(view.seat);
    for (const [card, tricks] of futures) totals.set(card, (totals.get(card) ?? 0) + (makersMove ? tricks : -tricks));
  }
  let best = legal[0]!;
  let bestScore = -Infinity;
  for (const a of legal) {
    if (a.type !== "play") continue;
    const score = totals.get(cardIndex(a.card)) ?? -Infinity;
    if (score > bestScore) {
      bestScore = score;
      best = a;
    }
  }
  return best;
}

/** Plays a hand to the end with informed players; returns points for `team`. */
export function rollout(start: HandState, team: Team, options: Omit<RolloutOptions, "deals">, seed: number, solvers: Solvers): number {
  let s = start;
  while (s.phase !== "done") {
    if (s.phase !== "play") {
      // Bidding and the discard: the rule-based player.
      s = applyAction(s, heuristicAction(observe(s, s.turn)));
      continue;
    }
    if (5 - s.tricks.length <= options.exactTricks) {
      const future = solverFor(s, solvers).solve(positionOf(s));
      return teamPoints(makerTricksSoFar(s) + future, s.alone, teamOf(s.maker!), team);
    }
    const stepSeed = mixSeed(seed, s.log.length);
    s = applyAction(s, informedPlay(observe(s, s.turn), legalActions(s), options.playerSamples, stepSeed, solvers));
  }
  return pointsFor(s, team);
}

/**
 * Every legal action's value on each sampled deal: perDeal[action][deal].
 * Rollouts for different actions on the same deal share random seeds, so
 * differences between actions are compared like for like.
 */
export function evaluateWithRollouts(view: PlayerView, options: RolloutOptions): { actions: Action[]; perDeal: number[][] } {
  if (view.turn !== view.seat) throw new Error("It isn't this player's turn");
  const deals = sampleDeals(view, options.deals, createRng(options.seed));
  const actions = legalActions(deals[0]!);
  const team = teamOf(view.seat);
  const perDeal = actions.map(() => [] as number[]);
  deals.forEach((deal, d) => {
    const solvers: Solvers = new Map();
    const seed = mixSeed(options.seed, 7919 * (d + 1));
    actions.forEach((action, i) => perDeal[i]!.push(rollout(applyAction(deal, action), team, options, seed, solvers)));
  });
  return { actions, perDeal };
}
