import { mixSeed } from "../engine/rng";

/**
 * The seed a table bot searches with for one move: made from the match's seed, the number of the hand
 * and how many moves that hand has had. Nothing else goes into a bot's choice (no clock, no device,
 * no setting), so the same cards and the same moves so far always get the same answer. The game
 * loop, the review's "what would the bot do here" and Today's deal's par all use this one function.
 */
export function botSeed(matchSeed: number, handNumber: number, step: number): number {
  return mixSeed(matchSeed, handNumber * 1000 + step);
}
