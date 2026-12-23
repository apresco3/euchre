import { dayKey, dayOf } from "../puzzles/daily";
import { USES_KEY, type Asked, countsOff, mayCount } from "./counts";
import { type Backend, callLaunch, launchEnabled } from "./rpc";

/**
 * Which parts of the game people use: for each, a number that goes up by one, at most once a day for each
 * device. What is sent is the date and the part's name; the database adds it to a total and keeps nothing
 * else (supabase/migrations/20261223000000_use_counts.sql and the one after it). The same switch and the same browser requests
 * that stop the count of visits stop this.
 *
 *   countUse("review")     when the part has really been used. Never throws, never makes anything wait.
 */

/** (The last eight: a game asked for from under a linked hand, a lesson of learning to play begun, and each of the six finished.) */
export const PARTS = ["game", "hand", "finish", "review", "puzzle", "rush", "daily", "today", "lesson", "lab", "settle", "stats", "open", "friends", "linked", "onward", "learn", "learn1", "learn2", "learn3", "learn4", "learn5", "learn6"] as const;
export type UsedPart = (typeof PARTS)[number];

interface UseLog {
  readonly day: string;
  readonly parts: readonly UsedPart[];
}

/** What was counted today; nothing when the last count was on another day, or can't be read. */
export function usesOn(text: string | null, today: string): UseLog {
  try {
    const raw = JSON.parse(text ?? "null") as { day?: unknown; parts?: unknown } | null;
    if (raw?.day === today && Array.isArray(raw.parts)) return { day: today, parts: PARTS.filter((p) => (raw.parts as unknown[]).includes(p)) };
  } catch {
    // Started again.
  }
  return { day: today, parts: [] };
}

/** Counts this part if it is the first time today here. */
export async function countUse(part: UsedPart, to?: Backend): Promise<void> {
  try {
    if (!to && !launchEnabled) return;
    if (!mayCount(location.hostname, navigator as Asked, countsOff()) || navigator.onLine === false) return;
    const today = dayKey(dayOf(new Date()));
    const log = usesOn(localStorage.getItem(USES_KEY), today);
    if (log.parts.includes(part)) return;
    // Kept first, as for a visit: whatever becomes of the request there is no second one today.
    localStorage.setItem(USES_KEY, JSON.stringify({ day: today, parts: [...log.parts, part] }));
    await callLaunch("count_use", { p_day: today, p_part: part }, to);
  } catch {
    // Not counted.
  }
}
