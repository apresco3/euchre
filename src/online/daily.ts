import { currentAccount, startAuth } from "./auth";
import { errorText, supabase } from "./client";

/** The daily puzzle's leaderboard: one result per signed-in player per day. */

export interface DailyRow {
  readonly name: string;
  readonly solvedFirstTry: boolean;
  readonly ms: number;
  /** Whether this row is the signed-in player's own. */
  readonly you: boolean;
}

export type DailySubmit = { readonly ok: true } | { readonly ok: false; readonly reason: "signed-out" | "offline" | "invalid"; readonly message: string };

const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Posts today's result. A player's first result for a day stands: posting again changes nothing
 * (and still answers ok). Guests and signed-out players aren't on the board.
 */
export async function submitDaily(dateKey: string, solvedFirstTry: boolean, ms: number): Promise<DailySubmit> {
  if (!DATE_KEY.test(dateKey) || !Number.isFinite(ms) || ms < 0) return { ok: false, reason: "invalid", message: "That isn't a daily result." };
  await startAuth();
  const account = currentAccount();
  if (!account || account.guest) return { ok: false, reason: "signed-out", message: "Sign in to post your result." };
  const { error } = await supabase
    .from("daily_results")
    .upsert({ date_key: dateKey, user_id: account.id, solved_first_try: solvedFirstTry, ms: Math.min(86_400_000, Math.round(ms)) }, { onConflict: "date_key,user_id", ignoreDuplicates: true });
  if (error) return { ok: false, reason: "offline", message: errorText(error) };
  return { ok: true };
}

/** The day's board, best first: solved at the first try before not, then the quicker. Empty when it can't be read. */
export async function dailyBoard(dateKey: string, limit = 50): Promise<DailyRow[]> {
  if (!DATE_KEY.test(dateKey)) return [];
  const { data, error } = await supabase.rpc("daily_board", { p_date: dateKey, p_limit: limit });
  if (error || !Array.isArray(data)) return [];
  return (data as { name: string; solved_first_try: boolean; ms: number; you: boolean | null }[]).map((r) => ({ name: r.name, solvedFirstTry: r.solved_first_try, ms: r.ms, you: r.you === true }));
}
