import { DEFAULT_ANALYSIS, GRADING, type GameReview, THRESHOLDS, summarize } from "../analysis/analyze";
import { MatchAnalysis, poolSize } from "../analysis/client";
import { cardEquals } from "../engine/cards";
import type { Seat } from "../engine/hand";
import type { MatchState } from "../engine/match";
import { encodeMatch, decodeMatch } from "../engine/record";
import { loadCovered, withoutCovered } from "../game/covered";
import type { HistoryEntry } from "../game/history";
import { type PuzzleData, actionToken, categorize, levelOf, optionOf, puzzleDecision, scoreOf } from "./puzzle";
import { type Stored, addMine, gameKey, loadPractice, scannedKey } from "./store";

/**
 * Puzzles from the player's own games: every Mistake and Blunder of theirs (0.3 points or more
 * given up as the review grades it, with the match score counted, which it only calls on 160 deals
 * or more) becomes a spot to play again.
 * A finished review is harvested as it is; games that were never reviewed are reviewed here, in
 * the analysis workers, a game at a time.
 */

const HUMAN: Seat = 0;

/** The player's mistakes in a reviewed game, as puzzles. `at` is when the game was played. */
export function minePuzzles(match: MatchState, review: GameReview, at: number): PuzzleData[] {
  const key = gameKey(encodeMatch(match));
  const out: PuzzleData[] = [];
  // The match score as each hand was dealt (South's team first), for the score box beside the puzzle.
  const running: [number, number] = [0, 0];
  for (const hand of review.hands) {
    const score: [number, number] = [running[0], running[1]];
    const result = hand.end.result;
    if (result?.kind === "played") running[result.scoringTeam]! += result.points;
    for (const d of hand.decisions) {
      if (d.seat !== HUMAN || d.provisional || d.loss < THRESHOLDS.inaccuracy || (d.grade !== "mistake" && d.grade !== "blunder")) continue;
      const puzzle: PuzzleData = {
        id: `m${key}-${hand.handNumber}-${d.step}`,
        seed: match.seed,
        ...(match.key ? { key: match.key } : {}),
        hand: hand.handNumber,
        dealer: d.before.dealer,
        acts: d.before.log.map((e) => actionToken(e.action)).join(" "),
        opts: d.values.map(optionOf),
        best: actionToken(d.best),
        obvious: actionToken(d.chosen),
        loss: Math.round(d.loss * 1000) / 1000,
        err: Math.round((d.lossError ?? 0) * 1000) / 1000,
        deals: d.deals ?? 0,
        cat: categorize(d.before, d.best, d.chosen),
        level: levelOf(d.loss, true),
        at,
        score,
        g: GRADING,
        ...(d.match ? { m: scoreOf(d.match) } : {}),
      };
      try {
        // Only kept if it reads back as the same spot (a match with unusual rules would not).
        const back = puzzleDecision(puzzle).before;
        const mine = back.hands[HUMAN]!;
        const same = mine.length === d.before.hands[HUMAN]!.length && mine.every((c, i) => cardEquals(c, d.before.hands[HUMAN]![i]!)) && back.phase === d.before.phase;
        if (same) out.push(puzzle);
      } catch {
        // Left out.
      }
    }
  }
  return out;
}

/** Keeps the mistakes of a game whose review has finished. Safe to call again for the same game. */
export function harvest(match: MatchState, review: GameReview, at = Date.now()): Stored | null {
  if (review.pending || review.seat !== HUMAN) return null;
  try {
    return addMine(gameKey(encodeMatch(match)), minePuzzles(match, review, at));
  } catch {
    return null;
  }
}

export interface MineScan {
  /** Games still to look through, and how many there were to begin with. */
  readonly left: number;
  readonly total: number;
  /** The puzzles so far. */
  readonly mine: readonly PuzzleData[];
}

/**
 * Games looked through per visit to Practice, the newest first (the rest another time), and the workers
 * that do it. A game takes some seconds of every worker, so a phone or tablet gets fewer of both.
 */
function scanBudget(): { games: number; workers: number } {
  const handheld = typeof window !== "undefined" && window.matchMedia("(pointer: coarse)").matches && !window.matchMedia("(any-pointer: fine)").matches;
  return handheld ? { games: 4, workers: Math.min(2, poolSize()) } : { games: 12, workers: Math.min(4, poolSize()) };
}

/**
 * Looks through the finished games that haven't been yet, newest first, reviewing each in the
 * background. `onUpdate` hears after each game. Returns the function that stops it.
 */
export function scanHistory(entries: readonly HistoryEntry[], onUpdate: (scan: MineScan) => void): () => void {
  let stored = loadPractice();
  const budget = scanBudget();
  const todo = entries.filter((e) => !stored.scanned.includes(scannedKey(gameKey(e.code)))).slice(0, budget.games);
  let stopped = false;
  let analysis: MatchAnalysis | null = null;
  const report = (left: number) => {
    if (!stopped) onUpdate({ left, total: todo.length, mine: stored.mine });
  };
  void (async () => {
    report(todo.length);
    for (let i = 0; i < todo.length && !stopped; i++) {
      const entry = todo[i]!;
      try {
        const match = decodeMatch(entry.code);
        // Only the player's own moves are needed; a few workers leave the page lively.
        analysis = new MatchAnalysis(HUMAN, { ...DEFAULT_ANALYSIS, allSeats: false }, budget.workers);
        const job = analysis.finish(match, () => {});
        // Stopping the scan drops the analysis, which rejects both; only the full review is waited for.
        job.promise.catch(() => {});
        const review = withoutCovered(await job.full, loadCovered(entry.code), summarize);
        if (stopped) break;
        stored = harvest(match, review, entry.at) ?? stored;
      } catch {
        // A game that can't be read or analyzed is skipped; it is tried again another time unless it can't be read at all.
        if (stopped) break;
        try {
          decodeMatch(entry.code);
        } catch {
          stored = addMine(gameKey(entry.code), []);
        }
      } finally {
        analysis?.dispose();
        analysis = null;
      }
      report(todo.length - i - 1);
    }
  })();
  return () => {
    stopped = true;
    analysis?.dispose();
  };
}
