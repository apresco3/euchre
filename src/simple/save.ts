import { DEFAULT_RULES, NEW_GAME_RULES, actionEquals, legalActions } from "../engine/hand";
import { type MatchState, applyMatchAction, createMatch, nextHand } from "../engine/match";
import { actionChar, charAction } from "../engine/record";
import type { Level } from "../lessons/types";
import { type LessonPlace, MEMORY_FROM, type MemoryPlace } from "./lesson";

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
/** Whether that is asked before each new game: "no" once the player has said not to. */
export const ASK_KEY = "euchre.simple.ask";
/** Whether the player had played euchre before they came here: "yes" or "no", asked on the first visit. */
export const PLAYED_KEY = "euchre.simple.played";
/** Nothing of this page has been kept here yet. (False where nothing can be: they would be asked every time.) */
export function firstVisit(store: () => Storage = () => localStorage): boolean {
  try {
    const kept = store();
    return !Array.from({ length: kept.length }, (_, i) => kept.key(i) ?? "").some((key) => key.startsWith("euchre.simple."));
  } catch {
    return false;
  }
}

/** Learning to play (course.ts): how far into a lesson the player is, and the lessons gone through, as "1,2". */
export const learnKey = (n: number): string => `euchre.simple.learn.${n}`;
/** The furthest step of a lesson that has been come to: what lies past it is locked. */
export const reachKey = (n: number): string => `euchre.simple.learn.${n}.reach`;
export const LEARNED_KEY = "euchre.simple.learned";
export const learnedOf = (text: string | null): number[] => (text ?? "").split(",").map(Number).filter((n) => Number.isInteger(n) && n > 0 && n < 100);

/** Where a lesson or the memory game is at (lesson.ts), by its name. */
export const lessonKey = (name: string): string => `euchre.simple.lesson.${name}`;
/** Set once a lesson's explainer has been gone through. */
export const seenKey = (name: string): string => (name === "count" ? SEVEN_KEY : `euchre.simple.seen.${name}`);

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

/** The same for as long as the page is open, for when storage is blocked: nobody is shown an explainer each time. */
const seenThisVisit = new Set<string>();
export const seen = (name: string, where?: () => Storage): boolean => seenThisVisit.has(name) || read(seenKey(name), where) !== null;
export function sawIt(name: string, where?: () => Storage): void {
  seenThisVisit.add(name);
  write(seenKey(name), "1", where);
}

const whole = (value: unknown, from: number, to: number): value is number => Number.isInteger(value) && (value as number) >= from && (value as number) <= to;
const SEED = 0xffffffff;
type Kept = Record<string, unknown> | null;
function parsed(text: string | null): Kept {
  try {
    const value: unknown = JSON.parse(text ?? "null");
    return typeof value === "object" ? (value as Kept) : null;
  } catch {
    return null;
  }
}

/** A lesson's place as it was kept; null for anything that is not one. */
export function unpackLesson(text: string | null): LessonPlace | null {
  const p = parsed(text);
  if (!p || !whole(p.level, 1, 3) || !whole(p.row, -9, 9) || !whole(p.seed, 0, SEED) || !whole(p.asked, 1, 3) || typeof p.answered !== "boolean") return null;
  return { level: p.level as Level, row: p.row, seed: p.seed, asked: p.asked as Level, answered: p.answered };
}

export function unpackMemory(text: string | null): MemoryPlace | null {
  const p = parsed(text);
  if (!p || !whole(p.level, MEMORY_FROM, 3) || !whole(p.row, -9, 9) || !whole(p.run, 0, SEED) || !whole(p.n, 0, SEED)) return null;
  if (!Array.isArray(p.marks) || p.marks.length > 4 || p.marks.some((m) => typeof m !== "boolean")) return null;
  if (!whole(p.best, 0, SEED) || !whole(p.right, 0, p.best) || !whole(p.before, 0, p.best)) return null;
  return { level: p.level as Level, row: p.row, run: p.run, n: p.n, marks: p.marks as boolean[], right: p.right, best: p.best, before: p.before };
}
