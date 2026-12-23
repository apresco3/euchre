import { SUPABASE_KEY, SUPABASE_URL } from "../online/config";

/**
 * Calls one of the database functions of supabase/migrations/20261222020000_launch.sql (and 20261223000000_use_counts.sql) with a plain
 * request, so the Supabase client isn't fetched for it. Only the public key goes along, never the
 * token of whoever is signed in: the database can't tell who is asking, and doesn't want to.
 */

/** Built in only when the build has the public Supabase address and key, like the rest of the online part. */
export const launchEnabled: boolean = SUPABASE_URL !== "" && SUPABASE_KEY !== "";

export interface Backend {
  readonly url: string;
  readonly key: string;
  readonly fetch: typeof fetch;
}

const backend = (): Backend => ({ url: SUPABASE_URL, key: SUPABASE_KEY, fetch: (...args) => fetch(...args) });

/** Resolves with the HTTP status; rejects when there was no answer. */
export async function callLaunch(name: "send_feedback" | "count_visit" | "count_use", body: Record<string, unknown>, to: Backend = backend(), timeout = 15_000): Promise<number> {
  const response = await to.fetch(`${to.url.replace(/\/$/, "")}/rest/v1/rpc/${name}`, {
    method: "POST",
    headers: { apikey: to.key, "Content-Type": "application/json" },
    body: JSON.stringify(body),
    credentials: "omit",
    referrerPolicy: "no-referrer",
    cache: "no-store",
    signal: AbortSignal.timeout(timeout),
  });
  return response.status;
}
