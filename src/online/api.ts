import { SUPABASE_KEY, SUPABASE_URL } from "./config";
import type { DailyRow, DailySubmit } from "./daily";
import type { TodayRow } from "./today";

/**
 * The online features that the rest of the game may call without caring whether they are built in.
 * Nothing heavy is imported here: the Supabase client and the screens are fetched on first use, and
 * with the online features off every call answers at once as "not available".
 *
 * For the daily puzzle:
 *   submitDaily("2026-12-21", true, 41200)   post the player's result (first result of the day stands);
 *   dailyBoard("2026-12-21")                  the day's rows, best first;
 *   mountDailyBoard(element, "2026-12-21")    draw the board into an element; returns a refresh function.
 *
 * For Today's deal (src/today), the same three:
 *   submitToday("2026-12-21", [1, -2, 2, 1])  post the player's four hands (first result of the day stands);
 *   todayBoard("2026-12-21")                  the day's rows, best first;
 *   mountTodayBoard(element, "2026-12-21", 1) draw the board, with the bot's score as a row of its own.
 */

export const onlineEnabled: boolean = SUPABASE_URL !== "" && SUPABASE_KEY !== "";

export type { DailyRow, DailySubmit, TodayRow };

const OFF: DailySubmit = { ok: false, reason: "offline", message: "Online features aren't set up for this site." };

export async function submitDaily(dateKey: string, solvedFirstTry: boolean, ms: number): Promise<DailySubmit> {
  if (!onlineEnabled) return OFF;
  try {
    return await (await import("./daily")).submitDaily(dateKey, solvedFirstTry, ms);
  } catch (error) {
    return { ok: false, reason: "offline", message: error instanceof Error ? error.message : String(error) };
  }
}

export async function dailyBoard(dateKey: string): Promise<DailyRow[]> {
  if (!onlineEnabled) return [];
  try {
    return await (await import("./daily")).dailyBoard(dateKey);
  } catch {
    return [];
  }
}

/** Draws the day's leaderboard into `container`. Resolves with a function that reads it again, or null when online features are off. */
export async function mountDailyBoard(container: HTMLElement, dateKey: string): Promise<(() => Promise<void>) | null> {
  if (!onlineEnabled) return null;
  try {
    const [{ mountDailyBoard: mount }] = await Promise.all([import("./ui/leaderboard"), import("./ui/online.css")]);
    return mount(container, dateKey);
  } catch {
    return null;
  }
}

/** Posts the player's four hands of Today's deal (points for, or less points against, hand by hand). */
export async function submitToday(dateKey: string, hands: readonly number[]): Promise<DailySubmit> {
  if (!onlineEnabled) return OFF;
  try {
    return await (await import("./today")).submitToday(dateKey, hands);
  } catch (error) {
    return { ok: false, reason: "offline", message: error instanceof Error ? error.message : String(error) };
  }
}

export async function todayBoard(dateKey: string): Promise<TodayRow[]> {
  if (!onlineEnabled) return [];
  try {
    return (await (await import("./today")).todayBoard(dateKey)) ?? [];
  } catch {
    return [];
  }
}

/**
 * Draws the day's board for Today's deal into `container`, for a signed-in player; `bot` is the Expert
 * bot's score that day, shown as a row among the players (null leaves it out). Resolves with "shown",
 * with "signed-out" when there is nobody signed in to show it to (nothing is drawn), or with null
 * when the online features are off, didn't load, or the board can't be read.
 */
export async function mountTodayBoard(container: HTMLElement, dateKey: string, bot: number | null): Promise<"shown" | "signed-out" | null> {
  if (!onlineEnabled) return null;
  try {
    const [{ mountTodayBoard: mount }] = await Promise.all([import("./ui/todayBoard"), import("./ui/online.css")]);
    return await mount(container, dateKey, bot);
  } catch {
    return null;
  }
}
