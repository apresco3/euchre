import { type HandState, type Seat, applyAction, dealHand, legalActions } from "../engine/hand";
import { deckFor } from "../engine/match";
import { createRng } from "../engine/rng";
import { observe } from "../engine/view";
import { heuristicAction } from "../ai/heuristic";
import { LAB_DEALER, type LabPosition, placeOf } from "./position";

/** Helpers for the lab's tests and scripts: real positions to describe. */

/** A lab position describing what the player to move sees in a hand dealt by the lab's dealer (seat 3). */
export function describe(state: HandState, extra: Partial<LabPosition> = {}): LabPosition {
  if (state.dealer !== LAB_DEALER) throw new Error("The lab's dealer is seat 3");
  const seat = state.turn;
  const tricks = [...state.tricks, ...(state.trick && state.trick.plays.length > 0 ? [state.trick] : [])].map((t) => t.plays.map((p) => p.card));
  const bids = state.log.filter((e) => e.action.type === "pass" || e.action.type === "orderUp" || e.action.type === "callTrump").map((e) => e.action);
  return {
    position: placeOf(seat),
    upcard: state.upcard,
    hand: state.hands[seat]!,
    bids,
    tricks,
    stickTheDealer: state.rules.stickTheDealer,
    ...(seat === state.dealer && state.discarded ? { discard: state.discarded } : {}),
    ...extra,
  };
}

/**
 * A hand from seed `seed`, bid and played by the rule-based player (with a
 * random legal move now and then, so that odd lines come up too) and
 * stopped before move number `stop`, or at the end if it has fewer.
 */
export function randomSpot(seed: number, stop: number, stickTheDealer = true): HandState {
  const rng = createRng(seed * 31 + 7);
  let s = dealHand(deckFor(seed, 515), LAB_DEALER as Seat, { stickTheDealer, pointsToWin: 10 });
  for (let k = 0; k < stop; k++) {
    const legal = legalActions(s);
    const action = rng() < 0.3 ? legal[Math.floor(rng() * legal.length)]! : heuristicAction(observe(s, s.turn));
    const next = applyAction(s, action);
    if (next.phase === "done") return s;
    s = next;
  }
  return s;
}
