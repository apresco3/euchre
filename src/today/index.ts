import { type Day, dayKey, dayOf } from "../puzzles/daily";
import { handInPlay, rebuildSet, setOver, todaySeed, total } from "./deal";
import { clearPlay, loadPlay, loadToday, savePlay } from "./store";

/**
 * Today's deal, as the rest of the game sees it. Two things to call:
 *
 *   todayStatus()      where the player stands with today's four hands, for a card or a button to show;
 *   openTodaysDeal()   go to it: the introduction the first time, the hands where they were left,
 *                      or the result once the day is done. Safe to call from anywhere a menu sheet
 *                      or a result panel has just closed.
 *
 * Everything else (the rules in deal.ts, what is stored in store.ts, the screens in ui.ts) is behind these.
 */

export type TodayStatus =
  /** Not played yet today. */
  | { readonly state: "new"; readonly day: Day }
  /** Started and not finished; `hand` is the one being played, 1 to 4. */
  | { readonly state: "playing"; readonly day: Day; readonly hand: number }
  /**
   * Finished. `score` is the player's points for less points against over the four hands and `hands`
   * the same hand by hand; `bot` and `botHands` are the Expert bot's in the same seat (null for the
   * moment it takes to work them out after a result arrives from another device).
   */
  | { readonly state: "done"; readonly day: Day; readonly score: number; readonly hands: readonly number[]; readonly bot: number | null; readonly botHands: readonly number[] | null };

/** Where the player stands with the deal of the day `now` falls on (their own local date). */
export function todayStatus(now = new Date()): TodayStatus {
  const day = dayOf(now);
  const key = dayKey(day);
  const result = loadToday()[key];
  if (result) return { state: "done", day, score: total(result.you), hands: result.you, bot: result.bot ? total(result.bot) : null, botHands: result.bot ?? null };
  const play = loadPlay();
  if (play && play.day === key && play.counted && play.moves !== "") {
    const match = rebuildSet(todaySeed(day), play.moves);
    if (match && !setOver(match)) return { state: "playing", day, hand: handInPlay(match) };
  }
  return { state: "new", day };
}

let opener: (() => Promise<void>) | null = null;

/** The page (main.ts) says how Today's deal is opened; it owns the table. */
export function setTodayOpener(open: () => Promise<void>): void {
  opener = open;
}

/** Opens Today's deal. Resolves once it is on the screen (or at once if the page isn't ready for it). */
export function openTodaysDeal(): Promise<void> {
  return opener ? opener() : Promise.resolve();
}

// Whether Today's deal has the table

let active: boolean | null = null;
const listeners = new Set<(on: boolean) => void>();

/**
 * Whether the table belongs to Today's deal just now (its hands, or its result straight after them),
 * so that whatever borrows the table hands it back there and not to the ordinary game. Kept with the
 * set on the go, so a reload comes back to it; a set left over from another day doesn't count.
 */
export function todayActive(now = new Date()): boolean {
  if (active === null) {
    const play = loadPlay();
    active = play !== null && play.open && play.day === dayKey(dayOf(now));
  }
  return active;
}

export function setTodayActive(on: boolean): void {
  const was = todayActive();
  active = on;
  const play = loadPlay();
  if (play && play.open !== on) savePlay({ ...play, open: on });
  if (was !== on) for (const listener of listeners) listener(on);
}

/** Tells `listener` whenever Today's deal takes or gives up the table. Returns how to stop. */
export function onTodayActive(listener: (on: boolean) => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** What kind of set has the table, if one does: the day's counted one, or one played again afterwards. */
export function todayOnTable(): "counted" | "again" | null {
  if (!todayActive()) return null;
  return loadPlay()?.counted === false ? "again" : "counted";
}

/**
 * The player walks away from the set on the table. The day's counted set waits as it is, to be picked
 * up again; one played again for fun is dropped. The caller then puts the ordinary game back.
 */
export function leaveToday(): void {
  if (loadPlay()?.counted === false) clearPlay();
  setTodayActive(false);
}
