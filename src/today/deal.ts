import type { BotOptions } from "../ai/botMove";
import type { BotLevel } from "../ai/search";
import { type Action, type Rules, type Seat, actionEquals, legalActions } from "../engine/hand";
import { type MatchState, applyMatchAction, createMatch, nextHand } from "../engine/match";
import { actionChar, charAction } from "../engine/record";
import { mixSeed } from "../engine/rng";
import { type PlayerView, observe } from "../engine/view";
import { botSearch } from "../game/botSeed";
import { type Day, dayLabel, dayNumber } from "../puzzles/daily";

/**
 * Today's deal: each calendar day (the player's own local date) everybody gets the same four hands,
 * in the same seat, against the same bots, with no server: the date makes the seed, the seed makes
 * the shuffles and the first dealer, and the deal passes to the left, so each seat deals once.
 *
 * The score is the points your side made less the points the other side made over the four hands.
 * It is set beside "the bot's" score: what an Expert bot makes of the same four deals sitting in
 * your chair, with the same bots in the other three (see `playSet` and `botMover`).
 *
 * This file is the rules of it and nothing else: no storage, no screen.
 */

export const TODAY_HANDS = 4;

/** The bots at the table, for everyone, whatever the difficulty setting says. */
export const TODAY_LEVEL: BotLevel = "expert";

/**
 * A set is four hands however the points fall, so no score ends it: 63 is the most a record can
 * carry and far more than four hands can make (16).
 */
export const TODAY_RULES: Rules = { stickTheDealer: true, pointsToWin: 63 };

export const YOU: Seat = 0;

/** The seed of a day's four hands. */
export function todaySeed(day: Day): number {
  return mixSeed(0x70da7dea, dayNumber(day));
}

/** A day's set, about to be dealt. */
export function todayMatch(day: Day): MatchState {
  return setMatch(todaySeed(day));
}

export function setMatch(seed: number): MatchState {
  return createMatch({ seed, rules: TODAY_RULES });
}

/** Whether all four hands have been played. */
export function setOver(match: MatchState): boolean {
  return match.handNumber >= TODAY_HANDS && match.hand.phase === "done";
}

const hands = (match: MatchState) => [...match.history, match.hand];

/** The hand being played, counted from 1 (the fourth once the set is over). */
export function handInPlay(match: MatchState): number {
  return Math.min(TODAY_HANDS, match.hand.phase === "done" ? match.handNumber + 1 : match.handNumber);
}

/** Each finished hand's points from your side of the table: what your team made, or less what the other team made. */
export function handPoints(match: MatchState): number[] {
  return hands(match).flatMap((hand) => {
    const result = hand.result;
    if (!result || result.kind !== "played") return [];
    return [result.scoringTeam === 0 ? result.points : -result.points];
  });
}

export const total = (points: readonly number[]): number => points.reduce((a, b) => a + b, 0);

/** Every move so far, one character each (as a game link packs them). */
export function setMoves(match: MatchState): string {
  return hands(match)
    .flatMap((hand) => hand.log.map((e) => actionChar(e.action)))
    .join("");
}

/** The set as it stood after those moves; null if any of them isn't a legal move there, or they run past the fourth hand. */
export function rebuildSet(seed: number, moves: string): MatchState | null {
  try {
    let match = setMatch(seed);
    for (const char of moves) {
      if (setOver(match)) return null;
      if (match.hand.phase === "done") match = nextHand(match);
      const action = charAction(char);
      const legal = legalActions(match.hand).find((a) => actionEquals(a, action));
      if (!legal) return null;
      match = applyMatchAction(match, legal);
    }
    return match;
  } catch {
    return null;
  }
}

/**
 * A finished set as the review, the replay and the practice puzzles take a game: marked as ended
 * (to whoever is ahead, your side on a tie). Only for looking at; nothing rates or records it as a game.
 */
export function sealed(match: MatchState): MatchState {
  return { ...match, winner: match.scores[0] >= match.scores[1] ? 0 : 1 };
}

/** Who makes a seat's move: the player, a bot, a test. */
export type Mover = (match: MatchState, seat: Seat) => Action | Promise<Action>;

/** Asks a bot for a move: the worker in the app, the search itself in a test. */
export type Chooser = (view: PlayerView, options: BotOptions) => Action | Promise<Action>;

/** The table's bot in any seat: what it sees from there, searched with the seed that move has (game/botSeed.ts). */
export function botMover(choose: Chooser, level: BotLevel = TODAY_LEVEL): Mover {
  return (match, seat) => choose(observe(match.hand, seat), botSearch(level, match, match.handNumber, match.hand.log.length, match.scores));
}

/** Plays a set from where it stands to the end of its fourth hand. `alive` returning false abandons it (null). */
export async function playSet(match: MatchState, mover: Mover, alive: () => boolean = () => true): Promise<MatchState | null> {
  let at = match;
  while (!setOver(at)) {
    if (at.hand.phase === "done") {
      at = nextHand(at);
      continue;
    }
    const action = await mover(at, at.hand.turn);
    if (!alive()) return null;
    at = applyMatchAction(at, action);
  }
  return at;
}

/** The bot's set for a seed: Expert bots in all four seats, yours included. */
export function botSet(seed: number, choose: Chooser, alive?: () => boolean): Promise<MatchState | null> {
  return playSet(setMatch(seed), botMover(choose), alive);
}

// How a result reads

export type Versus = "better" | "level" | "worse";

export function versus(you: number, bot: number): Versus {
  return you > bot ? "better" : you < bot ? "worse" : "level";
}

/** "+3", "−2", "0": a real minus sign, so the figures line up with the plus. */
export function signed(n: number): string {
  return n > 0 ? `+${n}` : n < 0 ? `\u2212${-n}` : "0";
}

/** Your four hands against the bot's in a few words: "2 better than the bot", "Level with the bot", "3 behind the bot". */
export function verdict(you: number, bot: number): string {
  const by = Math.abs(you - bot);
  return you > bot ? `${by} better than the bot` : you < bot ? `${by} behind the bot` : "Level with the bot";
}

/**
 * One square a hand: green where you did better than the bot, blue where you were level, orange
 * where you were behind. Three colours that stay apart on a light or a dark background.
 */
export const SQUARES: Record<Versus, string> = { better: "\u{1F7E9}", level: "\u{1F7E6}", worse: "\u{1F7E7}" };

/**
 * The result as text to send to a friend: the day, then a row of four squares with the verdict.
 * It says nothing about the cards. A link, if wanted, goes on a line of its own.
 */
export function shareLines(day: Day, you: readonly number[], bot: readonly number[], link?: string): string {
  const row = you.map((points, i) => SQUARES[versus(points, bot[i] ?? 0)]).join("");
  return [`Euchre Room · Today's deal · ${dayLabel(day)}`, `${row} ${verdict(total(you), total(bot))}`, ...(link ? [link] : [])].join("\n");
}
