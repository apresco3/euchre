import { DEFAULT_RULES, NEW_GAME_RULES, actionEquals, legalActions } from "../engine/hand";
import { type MatchState, applyMatchAction, createMatch, nextHand } from "../engine/match";
import { actionChar, charAction } from "../engine/record";

/**
 * What the page remembers, under names of its own: the game being played and the puzzle that is up.
 * Nothing here is ever read or written by the main app, nor the other way round. Storage that is
 * full, blocked or full of rubbish only means starting afresh.
 */

export const GAME_KEY = "euchre.simple.game";
export const PUZZLE_KEY = "euchre.simple.puzzle";
/** Which screen this tab was on, so that a reload comes back to it (gone when the tab is closed). */
export const HERE_KEY = "euchre.simple.here";

/** The mistakes of the hand being played that the player was told of and chose to keep, so that they are not gone over again at its end. */
export const KEPT_KEY = "euchre.simple.kept";

/** The deal "Count trump" is at. */
export const COUNT_KEY = "euchre.simple.count";

/** When the player wants to hear about mistakes: a Tell (words.ts). */
export const TELL_KEY = "euchre.simple.tell";

/** Set once the seven trump have been shown before "Count trump". */
export const SEVEN_KEY = "euchre.simple.seven";

const VERSION = 1;

/** The game as its seed, first dealer and moves. It is rebuilt by playing them again. */
export function packGame(match: MatchState): string {
  const hands = [...match.history, match.hand];
  return JSON.stringify({ v: VERSION, seed: match.seed, dealer: hands[0]!.dealer, ...(match.rules.toScore ? { toScore: true } : {}), moves: hands.flatMap((h) => h.log.map((e) => actionChar(e.action))).join("") });
}

/** The game back again, finished or not; null unless every move in it is a legal one. */
export function unpackGame(text: string | null): MatchState | null {
  try {
    const saved = JSON.parse(text ?? "null") as { v?: unknown; seed?: unknown; dealer?: unknown; toScore?: unknown; moves?: unknown } | null;
    if (!saved || saved.v !== VERSION || !Number.isInteger(saved.seed) || typeof saved.moves !== "string") return null;
    const dealer = ([0, 1, 2, 3] as const).find((s) => s === saved.dealer);
    if (dealer === undefined || saved.moves.length > 5000) return null;
    let match = createMatch({ seed: saved.seed as number, firstDealer: dealer, rules: saved.toScore === true ? NEW_GAME_RULES : DEFAULT_RULES });
    for (const char of saved.moves) {
      if (match.hand.phase === "done") match = nextHand(match);
      const action = charAction(char);
      if (!legalActions(match.hand).some((a) => actionEquals(a, action))) return null;
      match = applyMatchAction(match, action);
    }
    return match;
  } catch {
    return null;
  }
}

/** `where` is asked for each time: with storage blocked, merely naming it throws. */
export function read(key: string, where: () => Storage = () => localStorage): string | null {
  try {
    return where().getItem(key);
  } catch {
    return null;
  }
}

export function write(key: string, value: string | null, where: () => Storage = () => localStorage): void {
  try {
    if (value === null) where().removeItem(key);
    else where().setItem(key, value);
  } catch {
    // The game goes on; it just won't be there next time.
  }
}

/** The same for as long as the page is open, for when storage is blocked: nobody is shown the seven trump each time. */
let sevenThisVisit = false;
export const seenSeven = (where?: () => Storage): boolean => sevenThisVisit || read(SEVEN_KEY, where) !== null;
export function sawSeven(where?: () => Storage): void {
  sevenThisVisit = true;
  write(SEVEN_KEY, "1", where);
}
