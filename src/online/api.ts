import { SUPABASE_KEY, SUPABASE_URL } from "./config";
import type { DailyRow, DailySubmit } from "./daily";

/**
 * The online features that the rest of the game may call without caring whether they are built in.
 * Nothing heavy is imported here: the Supabase client and the screens are fetched on first use, and
 * with the online features off every call answers at once as "not available".
 *
 * For the daily puzzle:
 *   submitDaily("2026-12-21", true, 41200)   post the player's result (first result of the day stands);
 *   dailyBoard("2026-12-21")                  the day's rows, best first;
 *   mountDailyBoard(element, "2026-12-21")    draw the board into an element; returns a refresh function.
 */

export const onlineEnabled: boolean = SUPABASE_URL !== "" && SUPABASE_KEY !== "";

export type { DailyRow, DailySubmit };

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
