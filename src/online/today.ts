import { currentAccount, startAuth } from "./auth";
import { errorText, supabase } from "./client";
import type { DailySubmit } from "./daily";

/** The board of Today's deal (src/today): one result per signed-in player per day, shown by display name. */

export interface TodayRow {
  readonly name: string;
  /** Points for less points against over the four hands. */
  readonly net: number;
  readonly hands: readonly number[];
  /** Whether this row is the signed-in player's own. */
  readonly you: boolean;
}

const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;
const HAND_POINTS = [-4, -2, -1, 1, 2, 4];

/** Whether a signed-in player (not a guest) is there to post a result and be shown the board. */
export async function signedIn(): Promise<boolean> {
  await startAuth();
  const account = currentAccount();
  return account !== null && !account.guest;
}

/**
 * Posts a day's four hands. A player's first result for a day stands: posting again changes nothing
 * (and still answers ok). Guests and signed-out players aren't on the board.
 */
export async function submitToday(dateKey: string, hands: readonly number[]): Promise<DailySubmit> {
  if (!DATE_KEY.test(dateKey) || hands.length !== 4 || !hands.every((n) => HAND_POINTS.includes(n))) return { ok: false, reason: "invalid", message: "That isn't a result of Today's deal." };
  await startAuth();
  const account = currentAccount();
  if (!account || account.guest) return { ok: false, reason: "signed-out", message: "Sign in to post your result." };
  const { error } = await supabase.from("today_results").upsert({ date_key: dateKey, user_id: account.id, hands: [...hands] }, { onConflict: "date_key,user_id", ignoreDuplicates: true });
  if (error) return { ok: false, reason: "offline", message: errorText(error) };
  return { ok: true };
}

/** The day's board, best first: the higher score, then whoever posted earlier. Null when it can't be read (offline, or the board's migration hasn't been run). */
export async function todayBoard(dateKey: string, limit = 50): Promise<TodayRow[] | null> {
  if (!DATE_KEY.test(dateKey)) return null;
  const { data, error } = await supabase.rpc("today_board", { p_date: dateKey, p_limit: limit });
  if (error || !Array.isArray(data)) return null;
  return (data as { name: string; net: number; hands: number[]; you: boolean | null }[]).map((r) => ({ name: r.name, net: r.net, hands: r.hands, you: r.you === true }));
}
