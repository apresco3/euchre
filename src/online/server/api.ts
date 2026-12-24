import { createClient } from "@supabase/supabase-js";
import { type Store, handleTable } from "./handle";

/**
 * The server that runs friends' tables (a Vercel Function): deals, checks every move, and plays the bots.
 * What it does is in src/online/server; here are only the database and the sign-in. The secret key it reads
 * and writes with comes from the environment and stays here: no browser code imports this file.
 */

/** (Node's own, spelled out here: the app is typed for browsers.) */
declare const process: { readonly env: Record<string, string | undefined> };

/** For the check of the access rules (scripts/online-rls-check.mjs). */
export { handleTable };

const url = process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
const key = process.env.SUPABASE_SECRET_KEY ?? process.env.SUPABASE_SERVICE_ROLE_KEY ?? "";
const db = url && key ? createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } }) : null;

const store: Store = {
  async who(token) {
    const { data, error } = await db!.auth.getUser(token);
    return error ? null : (data.user?.id ?? null);
  },
  async load(table) {
    const { data, error } = await db!.rpc("table_load", { p_table: table });
    if (error) throw new Error(`table_load: ${error.message}`);
    return data;
  },
  async store(table, rev, next) {
    const { data, error } = await db!.rpc("table_store", { p_table: table, p_rev: rev, p_status: next.status, p_level: next.level, p_turn_seconds: next.turnSeconds, p_state: next.state, p_data: next.data, p_hands: next.hands });
    if (error) throw new Error(`table_store: ${error.message}`);
    return data === true;
  },
};

const reply = (status: number, body: unknown): Response => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(request: Request): Promise<Response> {
  if (!db) return reply(503, { ok: false, why: "Tables aren't set up here" });
  try {
    const text = await request.text();
    if (text.length > 2000) return reply(413, { ok: false, why: "Too long" });
    const token = /^Bearer (\S+)$/.exec(request.headers.get("authorization") ?? "")?.[1] ?? null;
    const { status, answer } = await handleTable(token, JSON.parse(text), store);
    return reply(status, answer);
  } catch (error) {
    // (To the log and not to the player: it may name what is in the database.)
    console.error(error instanceof Error ? error.message : "failed");
    return reply(500, { ok: false, why: "The table can't be reached just now" });
  }
}
