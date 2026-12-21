import type { PuzzleData } from "./types";

/**
 * The daily puzzle: one puzzle of the pack for each calendar day (the player's own local date), the
 * same one for everybody, with no server. The days are counted from a fixed date; each run of as
 * many days as the pack has puzzles goes through the whole pack once, in an order shuffled from
 * that run's number, so no puzzle comes back before every other has had its day. What the player
 * did with each day's puzzle is kept on this device (localStorage).
 */

const KEY = "euchre.daily";
const VERSION = 1;
/** Days kept: more than enough for the streak and well under what storage has room for. */
const KEEP = 800;

/** A calendar day as its year, month (1 to 12) and day of the month. */
export interface Day {
  readonly y: number;
  readonly m: number;
  readonly d: number;
}

export function dayOf(date: Date): Day {
  return { y: date.getFullYear(), m: date.getMonth() + 1, d: date.getDate() };
}

/** "2026-12-21": what a day is stored under. */
export function dayKey(day: Day): string {
  return `${day.y}-${String(day.m).padStart(2, "0")}-${String(day.d).padStart(2, "0")}`;
}

/** Days since 1 January 2026, whatever the time zone or the clocks did in between. */
export function dayNumber(day: Day): number {
  return Math.round((Date.UTC(day.y, day.m - 1, day.d) - Date.UTC(2026, 0, 1)) / 86_400_000);
}

/** The day so many days after (or before) another. */
export function addDays(day: Day, n: number): Day {
  const t = new Date(Date.UTC(day.y, day.m - 1, day.d + n));
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The order the pack is gone through in one run of days: a shuffle that depends only on the run's number and the pack's size. */
function runOrder(run: number, size: number): number[] {
  const order = Array.from({ length: size }, (_, i) => i);
  const random = mulberry32(0x9e3779b9 ^ Math.imul(run + 1, 0x85ebca6b));
  for (let i = size - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [order[i], order[j]] = [order[j]!, order[i]!];
  }
  return order;
}

/** The puzzle of a day. Null only for an empty pack. */
export function dailyPuzzle(pack: readonly PuzzleData[], day: Day): PuzzleData | null {
  const size = pack.length;
  if (size === 0) return null;
  const n = dayNumber(day);
  const run = Math.floor(n / size);
  const at = ((n % size) + size) % size;
  return pack[runOrder(run, size)[at]!]!;
}

export interface DailyResult {
  /** The puzzle that day (the pack can change between versions). */
  readonly id: string;
  /** Whether the first move was the best one. */
  readonly solved: boolean;
  /** When it was answered (ms). Missing on days answered before this was kept: those count as the earlier. */
  readonly at?: number;
}

/** What was done with each day's puzzle, by `dayKey`. */
export type DailyLog = Record<string, DailyResult>;

/** Reads the stored days, keeping whatever of them is well formed. */
export function parseDaily(text: string | null): DailyLog {
  const out: DailyLog = {};
  try {
    const raw = JSON.parse(text ?? "null") as { v?: unknown; days?: unknown } | null;
    if (!raw || raw.v !== VERSION || !raw.days || typeof raw.days !== "object") return out;
    for (const [key, r] of Object.entries(raw.days as Record<string, Partial<DailyResult> | null>)) {
      if (/^\d{4}-\d{2}-\d{2}$/.test(key) && r && typeof r.id === "string" && typeof r.solved === "boolean") {
        out[key] = { id: r.id, solved: r.solved, ...(typeof r.at === "number" && Number.isFinite(r.at) && r.at > 0 ? { at: r.at } : {}) };
      }
    }
  } catch {
    // Unreadable: start afresh.
  }
  return out;
}

/** The stored form of a log: its newest days, as many as are kept. */
export function dailyStored(log: DailyLog): { v: number; days: DailyLog } {
  return { v: VERSION, days: Object.fromEntries(Object.entries(log).sort(([a], [b]) => (a < b ? 1 : -1)).slice(0, KEEP)) };
}

/** Puts a whole log in storage (a sync has folded another device's days in). Returns whether it could. */
export function storeDaily(log: DailyLog): boolean {
  try {
    localStorage.setItem(KEY, JSON.stringify(dailyStored(log)));
    return true;
  } catch {
    return false;
  }
}

/**
 * This device's days and the account's, as one log: every day either side has, and for a day both
 * answered, the answer given first (a day's puzzle counts once, wherever it was played). An answer
 * with no time is from before times were kept, so it is the earlier; with nothing to tell two apart,
 * the account's stands, so every device ends up with the same one.
 */
export function mergeDaily(local: DailyLog, remote: DailyLog): DailyLog {
  const out: DailyLog = { ...remote };
  for (const [key, mine] of Object.entries(local)) {
    const theirs = remote[key];
    if (!theirs) out[key] = mine;
    else if (theirs.at === undefined) out[key] = theirs;
    else if (mine.at === undefined || mine.at < theirs.at) out[key] = mine;
  }
  return dailyStored(out).days;
}

export function loadDaily(): DailyLog {
  try {
    return parseDaily(localStorage.getItem(KEY));
  } catch {
    return {};
  }
}

/** Notes how a day's puzzle went. Only the first answer of a day counts: a later one changes nothing. */
export function recordDaily(day: Day, id: string, solved: boolean): DailyLog {
  const log = loadDaily();
  const key = dayKey(day);
  if (log[key]) return log;
  log[key] = { id, solved, at: Date.now() };
  const kept = dailyStored(log).days;
  // Storage unavailable or full: today's result just isn't kept.
  storeDaily(kept);
  return kept;
}

/**
 * Days the daily puzzle was solved in a row up to `today` (a day not played yet doesn't end the run).
 * A figure for the badges only: the streak the game shows is the day streak in progress/habits.ts,
 * which any play keeps going and which covers a missed day.
 */
export function dailyStreak(log: DailyLog, today: Day): number {
  let day = log[dayKey(today)] ? today : addDays(today, -1);
  let streak = 0;
  while (log[dayKey(day)]?.solved) {
    streak++;
    day = addDays(day, -1);
  }
  return streak;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Dec 21". */
export function dayLabel(day: Day): string {
  return `${MONTHS[day.m - 1]} ${day.d}`;
}

/** The day's result as a line of text to send to a friend. `streak` is the day streak (progress/habits.ts). */
export function dailyShareText(day: Day, result: DailyResult, streak: number): string {
  const how = result.solved ? "solved first try" : "missed";
  return `Euchre Room daily · ${dayLabel(day)} · ${how}${streak > 0 ? ` 🔥 ${streak}` : ""}`;
}
