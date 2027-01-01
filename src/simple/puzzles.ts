import type { DecisionReview } from "../analysis/analyze";
import { type Action, type HandState, actionEquals } from "../engine/hand";
import pack from "../puzzles/pack.json";
import { puzzleDecision, puzzleState } from "../puzzles/puzzle";
import type { PuzzleData } from "../puzzles/types";
import { observe } from "../engine/view";
import type { Mistake } from "./mistake";
import { reason } from "./why";

/**
 * The practice pack, cut down to the puzzles that explain themselves: a bid, a card to throw away,
 * or a card in the first three tricks. Left out are the ones about going alone, and the ones deep in
 * a hand, whose answer hangs on remembering tricks the player never played.
 */

/** Whole tricks played before the question; they are played out in front of the player first. */
const MOST_EARLIER_TRICKS = 2;

export function plain(p: PuzzleData): boolean {
  // (OUTCOME_ORDER in puzzle.ts: the fourth share is hands won alone.)
  if (p.best === "P" && (p.opts.find((o) => o.a === "P")?.o?.[3] ?? 0) >= 0.2) return false;
  if (p.cat === "loners" || p.acts.includes("!") || p.best.includes("!")) return false;
  const cards = p.acts.split(" ").filter((token) => /^(9|10|[JQKA])[SHCD]$/.test(token)).length;
  return Math.floor(cards / 4) <= MOST_EARLIER_TRICKS;
}

/**
 * Easy to hard, as the pack has them, and within a level the bids spread among the cards: with the
 * late puzzles taken out the pack's own order would open with a dozen bids in a row.
 */
export function inOrder(puzzles: readonly PuzzleData[]): PuzzleData[] {
  return ([1, 2, 3] as const).flatMap((level) => {
    const own = puzzles.filter((p) => p.level === level);
    const kinds = [own.filter((p) => p.cat === "bidding"), own.filter((p) => p.cat !== "bidding")];
    // Each puzzle at its place along the level, as if its kind had the level to itself.
    return kinds
      .flatMap((kind) => kind.map((p, i) => ({ p, at: (i + 0.5) / kind.length })))
      .sort((a, b) => a.at - b.at)
      .map(({ p }) => p);
  });
}

export const PUZZLES: readonly PuzzleData[] = inOrder((pack as unknown as PuzzleData[]).filter(plain));

/** The puzzle remembered as `id` (or the one that took its place in the pack), or the first; the next one after it with `step` 1. Round to the start after the last. */
export function puzzleAt(id: string | null, step = 0, puzzles: readonly PuzzleData[] = PUZZLES): number {
  const at = puzzles.findIndex((p) => p.id === id || (id !== null && p.was === id));
  return at < 0 ? 0 : (at + step) % puzzles.length;
}

/** The first puzzle from `index` on that can be read, with its hand as it was dealt; null if none can. */
export function openPuzzle(index: number, puzzles: readonly PuzzleData[] = PUZZLES): { index: number; decision: DecisionReview; dealt: HandState } | null {
  for (let i = 0; i < puzzles.length; i++) {
    const at = (index + i) % puzzles.length;
    try {
      const decision = puzzleDecision(puzzles[at]!);
      // An answer nobody can give a reason for teaches nothing.
      if (reason(observe(decision.before, decision.seat), decision.chosen, decision.best, decision.values)) return { index: at, decision, dealt: puzzleState({ ...puzzles[at]!, acts: "" }) };
    } catch {
      // One that can't be read is passed over.
    }
  }
  return null;
}

/** As good as the best within this many points counts as right, as in the main app's practice. */
const AS_GOOD = 0.03;

/**
 * How an answer did. `mistake` is what to show: the answer against the best move, or, when it was
 * right, the move most people would make here against it.
 */
export function mark(d: DecisionReview, answer: Action): { right: boolean; mistake: Mistake } {
  const value = d.values.find((v) => actionEquals(v.action, answer))?.value ?? -Infinity;
  const right = value > d.bestValue - AS_GOOD;
  const pair = right ? { chosen: d.chosen, better: answer } : { chosen: answer, better: d.best };
  return { right, mistake: { before: d.before, step: d.step, ...pair, values: d.values, loss: d.loss } };
}
