import type { HandState } from "../engine/hand";
import { mixSeed } from "../engine/rng";
import { OUTCOME_POINTS, rollout } from "../ai/rollout";
import { DEAL_PLAYOUTS, type DealValue } from "./luck";

/**
 * What a deal was worth before anyone had done anything, for "Cards or
 * play?" (luck.ts). Apart from luck.ts so that the screens that only read
 * the split do not carry the bots with them.
 */

/** How a deal is played out to value it: the review's own stand-ins for the Expert bots. */
const PLAYER_SAMPLES = 16;
const BID_SAMPLES = 16;
const EXACT_TRICKS = 2;

/**
 * Plays the deal out `playouts` times from the first bid with Expert bots in
 * all four seats (each knowing only its own cards and what has been shown;
 * every playout bids and plays afresh on its own seed) and averages the
 * result. `start` is the hand as dealt, every card known.
 */
export function dealValue(start: HandState, seed: number, playouts = DEAL_PLAYOUTS): DealValue {
  if (start.log.length > 0) throw new Error("A deal is valued from before the first bid");
  let sum = 0;
  let squares = 0;
  const solvers = new Map();
  const options = { playerSamples: PLAYER_SAMPLES, bidSamples: BID_SAMPLES, exactTricks: EXACT_TRICKS, seed };
  for (let i = 0; i < playouts; i++) {
    const points = OUTCOME_POINTS[rollout(start, 0, options, mixSeed(seed, 7919 * (i + 1)), solvers)]!;
    sum += points;
    squares += points * points;
  }
  const value = sum / playouts;
  const error = playouts > 1 ? Math.sqrt(Math.max(0, squares / playouts - value * value) / (playouts - 1)) : 0;
  return { value, error, playouts };
}
