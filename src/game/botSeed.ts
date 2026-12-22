import type { BotOptions } from "../ai/botMove";
import { BOT_LEVELS, type BotLevel } from "../ai/search";
import type { Rules } from "../engine/hand";
import { mixSeed } from "../engine/rng";

/**
 * The seed a table bot searches with for one move: made from the match's seed, the number of the hand
 * and how many moves that hand has had. Beside it, only what the seat sees and, for bots that play to
 * it, the match score go into a bot's choice (no clock, no device, no setting), so the same cards and the same moves so far always get the same answer. The game
 * loop, the review's "what would the bot do here" and Today's deal's par all use this one function.
 */
export function botSeed(matchSeed: number, handNumber: number, step: number): number {
  return mixSeed(matchSeed, handNumber * 1000 + step);
}

/**
 * The levels that play to the match score where the game's rules say its bots do. Both win more games
 * for it (scripts/lab/results/matches.json); Casual bids by feel and has no use for it.
 */
const TO_SCORE: Record<BotLevel, boolean> = { casual: false, strong: true, expert: true };

/** Whether bots of this level, in a game with these rules, play to the match score. A game not played to 10 has no table to do it by. */
export const playsToScore = (level: BotLevel, rules: Rules): boolean => rules.toScore === true && rules.pointsToWin === 10 && TO_SCORE[level];

/** How a table bot searches for its move: `step` moves into hand `handNumber` of a match, dealt at `scores`. */
export function botSearch(level: BotLevel, match: { readonly seed: number; readonly rules: Rules }, handNumber: number, step: number, scores: readonly [number, number]): BotOptions {
  return { ...BOT_LEVELS[level], seed: botSeed(match.seed, handNumber, step), ...(playsToScore(level, match.rules) ? { scores } : {}) };
}
