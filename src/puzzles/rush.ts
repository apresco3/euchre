import type { PuzzleData } from "./types";

/**
 * Puzzle Rush: the pack's puzzles one after another, easy first and harder as it goes, until three
 * wrong answers or (in the timed mode) the clock runs out. The score is its own: it never touches
 * the practice rating. Pure logic; the screen is in ui/rush.ts and the best scores are in rushStore.ts.
 */

export type RushMode = "timed" | "survival";

export const RUSH_MODES: readonly RushMode[] = ["timed", "survival"];
export const RUSH_SECONDS = 180;
export const MAX_STRIKES = 3;
/** Puzzles of nearly the same margin are taken in a shuffled order, so a second run isn't the first again. */
const BAND = 6;

export const RUSH_LABELS: Record<RushMode, string> = { timed: "Rush · 3 minutes", survival: "Survival" };

/** A seeded random number generator (mulberry32). */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * The order puzzles come in: by level (easy, medium, hard), and within a level the bigger the loss
 * of the usual move the easier, taken in small shuffled bands of neighbours.
 */
export function rushOrder(pack: readonly PuzzleData[], random: () => number = Math.random): PuzzleData[] {
  const sorted = [...pack].sort((a, b) => a.level - b.level || b.loss - a.loss || (a.id < b.id ? -1 : 1));
  const out: PuzzleData[] = [];
  for (let level = 1; level <= 3; level++) {
    const ofLevel = sorted.filter((p) => p.level === level);
    for (let i = 0; i < ofLevel.length; i += BAND) {
      const band = ofLevel.slice(i, i + BAND);
      for (let j = band.length - 1; j > 0; j--) {
        const k = Math.floor(random() * (j + 1));
        [band[j], band[k]] = [band[k]!, band[j]!];
      }
      out.push(...band);
    }
  }
  return out;
}

export interface RushRun {
  readonly mode: RushMode;
  readonly score: number;
  readonly strikes: number;
  /** Puzzles answered wrongly, in order. */
  readonly missed: readonly string[];
  readonly over: boolean;
  /** Why it ended: three strikes, the clock, or the pack running out. */
  readonly reason: "strikes" | "time" | "cleared" | null;
}

export const startRun = (mode: RushMode): RushRun => ({ mode, score: 0, strikes: 0, missed: [], over: false, reason: null });

/** The run after an answer: a puzzle solved at the first move scores one, a wrong one is a strike. */
export function answered(run: RushRun, id: string, right: boolean): RushRun {
  if (run.over) return run;
  if (right) return { ...run, score: run.score + 1 };
  const strikes = run.strikes + 1;
  const over = strikes >= MAX_STRIKES;
  return { ...run, strikes, missed: [...run.missed, id], over, reason: over ? "strikes" : null };
}

export function finish(run: RushRun, reason: "time" | "cleared"): RushRun {
  return run.over ? run : { ...run, over: true, reason };
}

/** "Euchre Room Puzzle Rush: 14 🔥" (survival says so). */
export function rushShareText(run: Pick<RushRun, "mode" | "score">): string {
  return `Euchre Room Puzzle ${run.mode === "timed" ? "Rush" : "Survival"}: ${run.score}${run.score > 0 ? " 🔥" : ""}`;
}
