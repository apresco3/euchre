import { type SupabaseClient, createClient } from "@supabase/supabase-js";
import { SUPABASE_KEY, SUPABASE_URL } from "./config";

/**
 * The one Supabase client. It holds the publishable (anon) key only, so everything it can do is
 * decided by the row level security policies in supabase/migrations.
 */
export const supabase: SupabaseClient = createClient(SUPABASE_URL, SUPABASE_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
  realtime: { params: { eventsPerSecond: 20 } },
});

/** The message of a failed request, in words fit to show. */
export function errorText(error: unknown): string {
  const message = error && typeof error === "object" && "message" in error ? String((error as { message: unknown }).message) : String(error);
  if (/failed to fetch|networkerror|load failed/i.test(message)) return "Can't reach the server. Check your connection.";
  return message;
}
