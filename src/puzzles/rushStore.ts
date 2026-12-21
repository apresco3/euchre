import { loadProgressState, recordEvent } from "../progress";
import type { RushMode } from "./rush";

/**
 * The best Puzzle Rush scores. They are kept with the rest of the player's progress (progress/store.ts),
 * which follows the account; this file reads them from there and brings over the bests an earlier
 * version kept on their own under `euchre.rush`.
 */

const LEGACY_KEY = "euchre.rush";
const LEGACY_VERSION = 1;

export type RushBests = Record<RushMode, number>;

const count = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= 0 && n < 10_000;

/** Reads the earlier store's text: what is well formed, and nothing for the rest. */
export function parseBests(text: string | null): RushBests {
  const out: RushBests = { timed: 0, survival: 0 };
  try {
    const raw = JSON.parse(text ?? "null") as { v?: unknown; best?: Partial<Record<RushMode, unknown>> } | null;
    if (!raw || raw.v !== LEGACY_VERSION || !raw.best) return out;
    if (count(raw.best.timed)) out.timed = raw.best.timed;
    if (count(raw.best.survival)) out.survival = raw.best.survival;
  } catch {
    // Unreadable: nothing to bring over.
  }
  return out;
}

/**
 * Brings bests kept by the earlier store into the progress, once: each that beats what the progress
 * has is noted there as a run (quietly: no toast for a badge it earns), and the old store is removed.
 */
export function migrateBests(): void {
  let text: string | null = null;
  try {
    text = localStorage.getItem(LEGACY_KEY);
  } catch {
    return;
  }
  if (text === null) return;
  const old = parseBests(text);
  const now = loadProgressState().rush;
  for (const mode of ["timed", "survival"] as const) {
    if (old[mode] > now[mode].best) recordEvent({ kind: "puzzleRush", score: old[mode], mode }, { quiet: true });
  }
  try {
    localStorage.removeItem(LEGACY_KEY);
  } catch {
    // Storage unavailable: it will be looked at again, and nothing beats what was brought over.
  }
}

/** The best score of each mode. */
export function loadBests(): RushBests {
  migrateBests();
  const rush = loadProgressState().rush;
  return { timed: rush.timed.best, survival: rush.survival.best };
}

/** Notes a finished run with the progress; says the best now and whether this run beat the one before (a first score above nothing counts). */
export function recordRush(mode: RushMode, score: number): { best: number; record: boolean } {
  migrateBests();
  const result = recordEvent({ kind: "puzzleRush", score, mode });
  return { best: result.rush?.best ?? score, record: result.rush?.isBest ?? false };
}
