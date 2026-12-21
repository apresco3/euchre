import type { BotLevel } from "../ai/search";

/**
 * The game rating: one number, moved by every game played to the end against the bots, on the usual
 * Elo curve. The bots are opponents of a fixed rating, so a win over the Experts is worth far more
 * than one over the Casual bots, and a loss to them costs little until your own rating is near theirs.
 * Whole numbers throughout, so what is shown ("1214, +14") is exactly what is kept.
 */

/** What a table of each level is rated. Holding your own (winning half) against a level settles you at its rating. */
export const BOT_RATINGS: Record<BotLevel, number> = { casual: 1000, strong: 1300, expert: 1600 };
/** Where everyone starts: level with the Casual table, so a first loss there costs no more than a first win pays. */
export const START_RATING = 1000;
export const MIN_RATING = 400;
/** The first games move the rating faster, as it finds its level. */
export const PROVISIONAL_GAMES = 10;
const K_PROVISIONAL = 40;
const K_SETTLED = 24;

/** How likely a player of `rating` is to win a game at a table of `level`. */
export function expectedWin(rating: number, level: BotLevel): number {
  return 1 / (1 + 10 ** ((BOT_RATINGS[level] - rating) / 400));
}

export function kFactor(games: number): number {
  return games < PROVISIONAL_GAMES ? K_PROVISIONAL : K_SETTLED;
}

/**
 * What a game does to the rating: a whole number, at least a point either way (a win never shows
 * "+0"), and never taking the rating under the floor. `games` is how many were rated before this one.
 */
export function ratingChange(rating: number, games: number, level: BotLevel, won: boolean): number {
  const raw = kFactor(games) * ((won ? 1 : 0) - expectedWin(rating, level));
  const change = won ? Math.max(1, Math.round(raw)) : Math.min(-1, Math.round(raw));
  return Math.max(MIN_RATING, rating + change) - rating;
}
