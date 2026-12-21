import { TODAY_HANDS } from "./deal";

/**
 * What this device remembers of Today's deal (localStorage):
 *
 * - the log (`euchre.today`): each day's counted result, which an account's sync carries to the
 *   player's other devices (online/sync.ts, column `user_state.today`);
 * - the set on the go (`euchre.todayPlay`): the moves so far of the one being played, so a reload or a
 *   visit to the ordinary game picks it up exactly. It never leaves the device.
 */

const KEY = "euchre.today";
const PLAY_KEY = "euchre.todayPlay";
const VERSION = 1;
/** Days kept, as the daily puzzle keeps them. */
const KEEP = 800;
/** Days whose moves are kept with the result (for the review and the replay); older days keep their points only. */
const KEEP_MOVES = 14;

const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;
const MOVES = /^[A-Za-z0-9_-]{1,200}$/;
const HAND_POINTS = [-4, -2, -1, 1, 2, 4];

/** A day's counted result. */
export interface TodayResult {
  /** When the fourth hand ended (ms): the earlier of two results for a day is the one that stands. */
  readonly at: number;
  /** Your points hand by hand (your side's, or less the other side's). */
  readonly you: readonly number[];
  /** The bot's, in your seat on the same deals, once it has been worked out. */
  readonly bot?: readonly number[];
  /** Every move of your set and of the bot's (deal.ts `setMoves`), on recent days. */
  readonly moves?: string;
  readonly botMoves?: string;
}

/** Results by day ("2026-12-21"). */
export type TodayLog = Record<string, TodayResult>;

function points(raw: unknown): number[] | null {
  if (!Array.isArray(raw) || raw.length !== TODAY_HANDS || !raw.every((n) => HAND_POINTS.includes(n as number))) return null;
  return raw as number[];
}

const moves = (raw: unknown): string | null => (typeof raw === "string" && MOVES.test(raw) ? raw : null);

/** Reads a stored log (or an account's copy of one), keeping whatever of it is well formed. */
export function parseToday(text: string | null): TodayLog {
  const out: TodayLog = {};
  try {
    const raw = JSON.parse(text ?? "null") as { v?: unknown; days?: unknown } | null;
    if (!raw || raw.v !== VERSION || !raw.days || typeof raw.days !== "object") return out;
    for (const [key, r] of Object.entries(raw.days as Record<string, Partial<TodayResult> | null>)) {
      const you = points(r?.you);
      if (!DAY_KEY.test(key) || !r || !you || typeof r.at !== "number" || !Number.isFinite(r.at) || r.at <= 0) continue;
      const bot = points(r.bot);
      const mine = moves(r.moves);
      const its = moves(r.botMoves);
      out[key] = { at: r.at, you, ...(bot ? { bot } : {}), ...(mine ? { moves: mine } : {}), ...(bot && its ? { botMoves: its } : {}) };
    }
  } catch {
    // Unreadable: start afresh.
  }
  return out;
}

/** The stored form of a log: its newest days, the moves kept for the most recent of them. */
export function todayStored(log: TodayLog): { v: number; days: TodayLog } {
  const newest = Object.entries(log)
    .sort(([a], [b]) => (a < b ? 1 : -1))
    .slice(0, KEEP)
    .map(([key, r], i): [string, TodayResult] => (i < KEEP_MOVES ? [key, r] : [key, { at: r.at, you: r.you, ...(r.bot ? { bot: r.bot } : {}) }]));
  return { v: VERSION, days: Object.fromEntries(newest) };
}

export function loadToday(): TodayLog {
  try {
    return parseToday(localStorage.getItem(KEY));
  } catch {
    return {};
  }
}

/** Puts a whole log in storage. Returns whether it could. */
export function storeToday(log: TodayLog): boolean {
  try {
    localStorage.setItem(KEY, JSON.stringify(todayStored(log)));
    return true;
  } catch {
    return false;
  }
}

/**
 * This device's days and the account's, as one log: every day either side has, and for a day both
 * played, the result that came first (a day counts once, wherever it was played; with nothing to
 * tell them apart the account's stands, so every device ends up with the same one). The bot's
 * score is the same whoever worked it out, so it is taken from either side.
 */
export function mergeToday(local: TodayLog, remote: TodayLog): TodayLog {
  const out: TodayLog = { ...remote };
  for (const [key, mine] of Object.entries(local)) {
    const theirs = remote[key];
    if (!theirs) {
      out[key] = mine;
      continue;
    }
    const first = mine.at < theirs.at ? mine : theirs;
    const other = first === mine ? theirs : mine;
    out[key] = first.bot || !other.bot ? first : { ...first, bot: other.bot, ...(other.botMoves ? { botMoves: other.botMoves } : {}) };
  }
  return todayStored(out).days;
}

/**
 * Notes a day's result. Only the first one of a day counts: `first` is false, and nothing changes,
 * when the day already has one (played here earlier, or on another device and synced since).
 */
export function recordToday(key: string, result: TodayResult): { log: TodayLog; first: boolean } {
  const log = loadToday();
  if (log[key]) return { log, first: false };
  log[key] = result;
  const kept = todayStored(log).days;
  // Storage unavailable or full: the result just isn't kept.
  storeToday(kept);
  return { log: kept, first: true };
}

/** Adds the bot's score to a day's result that doesn't have it yet. */
export function recordBot(key: string, bot: readonly number[], botMoves: string): void {
  const log = loadToday();
  const result = log[key];
  if (!result || result.bot) return;
  log[key] = { ...result, bot, botMoves };
  storeToday(log);
}

/** The set being played (or just finished, with its result still up). */
export interface TodayPlay {
  /** The day it was dealt for; it stays that day's if midnight passes while it is played. */
  readonly day: string;
  readonly moves: string;
  /** False for a set played again after the day's result was in: nothing of it is recorded. */
  readonly counted: boolean;
  /** Whether it is what the table is showing, so that a reload comes back to it and not to the ordinary game. */
  readonly open: boolean;
}

export function loadPlay(): TodayPlay | null {
  try {
    const raw = JSON.parse(localStorage.getItem(PLAY_KEY) ?? "null") as (Partial<TodayPlay> & { v?: unknown }) | null;
    if (!raw || raw.v !== VERSION || typeof raw.day !== "string" || !DAY_KEY.test(raw.day)) return null;
    if (typeof raw.moves !== "string" || (raw.moves !== "" && !MOVES.test(raw.moves))) return null;
    return { day: raw.day, moves: raw.moves, counted: raw.counted === true, open: raw.open === true };
  } catch {
    return null;
  }
}

export function savePlay(play: TodayPlay): void {
  try {
    localStorage.setItem(PLAY_KEY, JSON.stringify({ v: VERSION, ...play }));
  } catch {
    // Storage unavailable: the set goes on, and just isn't there after a reload.
  }
}

export function clearPlay(): void {
  try {
    localStorage.removeItem(PLAY_KEY);
  } catch {
    // Nothing to do.
  }
}
