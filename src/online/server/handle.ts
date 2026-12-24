import { packKey, unpackKey } from "../../engine/record";
import { isBotLevel } from "../../game/save";
import type { TableAnswer, TableCall } from "../calls";
import { type LastDeal, type StoredMatch, type StoredOpen, type StoredTable, handsOf, load, publicOf, runCall } from "./run";

/**
 * One request to the server that runs friends' tables: who is asking, the table as it is stored, the step
 * (run.ts), and the storing. The database and the check of the sign-in are given to it, so that it can be
 * tested without either.
 */

export interface Store {
  /** The player a sign-in token belongs to; null for one that isn't good. */
  who(token: string): Promise<string | null>;
  load(table: string): Promise<unknown>;
  /** False when somebody else's change came first. */
  store(table: string, rev: number, next: Record<string, unknown>): Promise<boolean>;
}

/** The match's secret in the letters it is stored in, wherever it is in the row. */
interface Row {
  readonly host: string;
  readonly status: StoredTable["status"];
  readonly level: StoredTable["level"];
  readonly turnSeconds: number;
  readonly seats: StoredTable["seats"];
  readonly rev: number;
  readonly data: { readonly match?: (Omit<StoredMatch, "key"> & { readonly key?: string }) | null; readonly open?: StoredOpen | null; readonly last?: (Omit<LastDeal, "key"> & { readonly key?: string }) | null };
}

export function fromRow(raw: unknown): { readonly table: StoredTable; readonly rev: number } | null {
  const row = raw as Row | null;
  if (!row || typeof row !== "object") return null;
  const { match } = row.data;
  const { key, ...rest } = match ?? { key: undefined };
  const { last } = row.data;
  return {
    rev: Number(row.rev),
    table: {
      host: row.host,
      status: row.status,
      level: isBotLevel(row.level) ? row.level : "strong",
      turnSeconds: Number(row.turnSeconds) || 0,
      seats: row.seats.map((s) => ({ ...s, seen: Number(s.seen) })),
      match: match ? { ...(rest as Omit<StoredMatch, "key">), ...(key ? { key: unpackKey(key) } : {}) } : null,
      open: row.data.open ?? null,
      last: last ? { seed: last.seed, firstDealer: last.firstDealer, same: last.same, ...(last.key ? { key: unpackKey(last.key) } : {}) } : null,
    },
  };
}

export function toRow(table: StoredTable): Record<string, unknown> {
  const game = table.match && load(table.match);
  const { key, ...match } = table.match ?? { key: undefined };
  const { last } = table;
  return {
    status: table.status,
    level: table.level,
    turnSeconds: table.turnSeconds,
    state: publicOf(table, game),
    data: { match: table.match ? { ...match, ...(key ? { key: packKey(key) } : {}) } : null, open: table.open, ...(last ? { last: { seed: last.seed, firstDealer: last.firstDealer, same: last.same, ...(last.key ? { key: packKey(last.key) } : {}) } } : {}) },
    hands: handsOf(table, game),
  };
}

const whole = (x: unknown, most: number): x is number => Number.isInteger(x) && (x as number) >= 0 && (x as number) <= most;

/** What came over the network as a call, or null if it isn't one. */
export function readCall(raw: unknown): TableCall | null {
  const c = raw as Record<string, unknown> | null;
  if (!c || typeof c !== "object") return null;
  switch (c.do) {
    case "begin":
    case "again":
    case "shown":
      return { do: c.do };
    case "options":
      return isBotLevel(c.level) && whole(c.turnSeconds, 600) ? { do: "options", level: c.level, turnSeconds: c.turnSeconds } : null;
    case "cards":
      return typeof c.same === "boolean" ? { do: "cards", same: c.same } : null;
    case "move":
      return whole(c.hand, 1000) && whole(c.step, 100) && whole(c.action, 63) ? { do: "move", hand: c.hand, step: c.step, action: c.action } : null;
    case "ready":
      return whole(c.hand, 1000) ? { do: "ready", hand: c.hand } : null;
    case "tick":
      return whole(c.v, 100_000) ? { do: "tick", v: c.v } : null;
    case "open":
      return typeof c.want === "boolean" ? { do: "open", want: c.want, again: c.again === true, ...(whole(c.watching, 1_000_000) ? { watching: c.watching } : {}) } : null;
    case "answer":
      return typeof c.yes === "boolean" ? { do: "answer", yes: c.yes } : null;
    default:
      return null;
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function handleTable(token: string | null, body: unknown, db: Store, clock: () => number = Date.now): Promise<{ readonly status: number; readonly answer: TableAnswer }> {
  const { table: id, ...rest } = (body && typeof body === "object" ? body : {}) as { table?: unknown };
  const call = readCall(rest);
  if (typeof id !== "string" || !UUID.test(id) || !call) return { status: 400, answer: { ok: false, why: "That isn't something a table can do" } };
  if (!token) return { status: 401, answer: { ok: false, why: "Sign in first" } };
  const known = db.who(token);
  // Two asks at the same moment: the one that comes second is made again from where the first left the table.
  for (let tries = 0; tries < 6; tries++) {
    const [user, raw] = await Promise.all([known, db.load(id)]);
    if (!user) return { status: 401, answer: { ok: false, why: "Sign in first" } };
    const row = fromRow(raw);
    // (Nothing is said of a table somebody isn't at, not even that there is one.)
    if (!row || !row.table.seats.some((s) => s.user === user)) return { status: 404, answer: { ok: false, why: "You aren't at this table" } };
    const { answer, next } = runCall(row.table, user, call, clock());
    if (!next || (await db.store(id, row.rev, toRow(next)))) return { status: 200, answer };
  }
  return { status: 409, answer: { ok: false, why: "The table is busy. Try again" } };
}
