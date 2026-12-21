import type { RushMode } from "./rush";

/** The best Puzzle Rush scores on this device (localStorage), one for each mode. */

const KEY = "euchre.rush";
const VERSION = 1;

export type RushBests = Record<RushMode, number>;

const count = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= 0 && n < 10_000;

export function parseBests(text: string | null): RushBests {
  const out: RushBests = { timed: 0, survival: 0 };
  try {
    const raw = JSON.parse(text ?? "null") as { v?: unknown; best?: Partial<Record<RushMode, unknown>> } | null;
    if (!raw || raw.v !== VERSION || !raw.best) return out;
    if (count(raw.best.timed)) out.timed = raw.best.timed;
    if (count(raw.best.survival)) out.survival = raw.best.survival;
  } catch {
    // Unreadable: start afresh.
  }
  return out;
}

export function loadBests(): RushBests {
  try {
    return parseBests(localStorage.getItem(KEY));
  } catch {
    return parseBests(null);
  }
}

/** Notes a finished run; says whether it beat the best before it (a first score above nothing counts). */
export function recordRush(mode: RushMode, score: number): { best: number; record: boolean } {
  const bests = loadBests();
  const record = score > bests[mode];
  if (record) {
    bests[mode] = score;
    try {
      localStorage.setItem(KEY, JSON.stringify({ v: VERSION, best: bests }));
    } catch {
      // Storage unavailable or full: the best just isn't kept.
    }
  }
  return { best: bests[mode], record };
}
