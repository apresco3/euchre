import type { GameReview, HandReview } from "../analysis/analyze";
import type { Seat } from "../engine/hand";
import type { MatchState } from "../engine/match";
import { encodeMatch } from "../engine/record";
import { matchHands } from "../engine/timeline";

/**
 * Moves a bot made in your chair at a friends' table, because your time ran out or you were away.
 * They are part of the game, but they are not graded as yours.
 */
export interface CoveredMove {
  /** The hand's number (1-based). */
  readonly hand: number;
  /** The move's place in the hand's log. */
  readonly step: number;
}

/** Those of `moves` (each counted from the first move of the match) that were made in `seat`. */
export function coveredIn(match: MatchState, moves: readonly number[], seat: Seat = 0): CoveredMove[] {
  const wanted = new Set(moves);
  let n = 0;
  return matchHands(match).flatMap((hand, i) => hand.log.flatMap((e, step) => (wanted.has(n++) && e.seat === seat ? [{ hand: i + 1, step }] : [])));
}

/** A review without those moves among your decisions: nothing counted from it includes them. */
export function withoutCovered(review: GameReview, covered: readonly CoveredMove[], summarize: (seat: Seat, hands: HandReview[]) => GameReview): GameReview {
  if (covered.length === 0) return review;
  const hands = review.hands.map((hand): HandReview => {
    const decisions = hand.decisions.filter((d) => !covered.some((c) => c.hand === hand.handNumber && c.step === d.step));
    return decisions.length === hand.decisions.length ? hand : { ...hand, decisions, pointsLost: decisions.reduce((sum, d) => sum + d.loss, 0) };
  });
  return { ...summarize(review.seat, hands), ...(review.pending ? { pending: true } : {}) };
}

/** "A bot made 2 of your moves; the review doesn't grade them as yours." */
export function coveredNote(covered: readonly CoveredMove[]): string {
  return covered.length === 1 ? "A bot made 1 of your moves. The review doesn't grade it as yours." : `A bot made ${covered.length} of your moves. The review doesn't grade them as yours.`;
}

// Kept on this device beside the history, so a game opened from Stats later is graded the same way.

const KEY = "euchre.covered";
/** Games kept, newest first. */
const LIMIT = 60;

type Kept = [code: string, moves: [hand: number, step: number][]][];

function read(): Kept {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "[]") as unknown;
    if (!Array.isArray(raw)) return [];
    return raw.filter((e): e is Kept[number] => Array.isArray(e) && typeof e[0] === "string" && Array.isArray(e[1]) && e[1].every((m: unknown) => Array.isArray(m) && Number.isInteger(m[0]) && Number.isInteger(m[1])));
  } catch {
    return [];
  }
}

export function keepCovered(match: MatchState, covered: readonly CoveredMove[]): void {
  if (covered.length === 0) return;
  try {
    const code = encodeMatch(match);
    const kept: Kept = [[code, covered.map((c): [number, number] => [c.hand, c.step])], ...read().filter((e) => e[0] !== code)];
    localStorage.setItem(KEY, JSON.stringify(kept.slice(0, LIMIT)));
  } catch {
    // Storage unavailable: only a later look at the game would grade them.
  }
}

/** What is kept about the game with this code (HistoryEntry.code). */
export function loadCovered(code: string): CoveredMove[] {
  return (read().find((e) => e[0] === code)?.[1] ?? []).map(([hand, step]) => ({ hand, step }));
}
