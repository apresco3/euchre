import { GRADING, currentGrading } from "../analysis/grading";
import { CATEGORIES, type Category, type Level, type PuzzleData } from "./types";

/**
 * What Practice remembers on this device (localStorage): the rating, the streak, how each puzzle
 * went, and the puzzles made from the player's own mistakes. Nothing here needs the analysis, so
 * Stats can read it without loading the rest of Practice.
 */

const KEY = "euchre.practice";
const VERSION = 1;

export const START_RATING = 1200;
/** What a puzzle of each level is rated, for the player's own rating to be measured against. */
export const LEVEL_RATINGS: Record<Level, number> = { 1: 1000, 2: 1250, 3: 1500 };
const K = 28;
const MIN_RATING = 400;
/** The player's own mistakes kept as puzzles, newest first. */
export const MINE_LIMIT = 60;

export interface CategoryTally {
  /** Puzzles answered (each time one is put on the table counts once) and how many of those were solved at the first move. */
  tried: number;
  solved: number;
}

export interface PuzzleRecord {
  /** Times put on the table and answered. */
  n: number;
  /** Solved at the first move at least once. */
  solved: boolean;
  /** How the latest time went. */
  last: boolean;
}

export interface Progress {
  rating: number;
  /** Puzzles solved at the first move in a row, now and at best. */
  streak: number;
  bestStreak: number;
  cats: Record<Category, CategoryTally>;
  /** By puzzle id. */
  done: Record<string, PuzzleRecord>;
}

export interface Stored {
  progress: Progress;
  /** Puzzles from the player's own games, found with the grading in use now (PuzzleData.g). */
  mine: PuzzleData[];
  /** The games already looked through for mistakes with the grading in use now (`scannedKey` of their `gameKey`). */
  scanned: string[];
}

/**
 * How a game looked through for mistakes is listed: its key with the grading it was looked through
 * with. When the grading changes (GRADING), what was found before is not mixed with what is found
 * now: the old puzzles and the old list are left out when the store is read, and Practice looks
 * through the games in the history again, a few each time it is opened.
 */
export const scannedKey = (key: string): string => `${key}:${GRADING}`;
const SCANNED_NOW = `:${GRADING}`;

export function emptyProgress(): Progress {
  return {
    rating: START_RATING,
    streak: 0,
    bestStreak: 0,
    cats: Object.fromEntries(CATEGORIES.map((c) => [c, { tried: 0, solved: 0 }])) as Record<Category, CategoryTally>,
    done: {},
  };
}

const count = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= 0;

/** Reads stored practice text, keeping whatever of it is well formed. */
export function parseStored(text: string | null): Stored {
  const out: Stored = { progress: emptyProgress(), mine: [], scanned: [] };
  try {
    const raw = JSON.parse(text ?? "null") as { v?: unknown; progress?: Partial<Progress>; mine?: unknown; scanned?: unknown } | null;
    if (!raw || raw.v !== VERSION) return out;
    const p = raw.progress;
    if (p && typeof p === "object") {
      if (typeof p.rating === "number" && Number.isFinite(p.rating)) out.progress.rating = Math.max(MIN_RATING, p.rating);
      if (count(p.streak)) out.progress.streak = p.streak;
      if (count(p.bestStreak)) out.progress.bestStreak = Math.max(p.bestStreak, out.progress.streak);
      for (const c of CATEGORIES) {
        const t = p.cats?.[c];
        if (t && count(t.tried) && count(t.solved) && t.solved <= t.tried) out.progress.cats[c] = { tried: t.tried, solved: t.solved };
      }
      for (const [id, r] of Object.entries(p.done ?? {})) {
        if (r && count(r.n) && typeof r.solved === "boolean" && typeof r.last === "boolean") out.progress.done[id] = { n: r.n, solved: r.solved, last: r.last };
      }
    }
    if (Array.isArray(raw.mine)) {
      out.mine = (raw.mine as PuzzleData[])
        .filter((m) => m && typeof m.id === "string" && typeof m.acts === "string" && Array.isArray(m.opts) && currentGrading(m.g))
        .slice(0, MINE_LIMIT)
        .map((m) => {
          // The match score came later: a mistake stored without one (or with one that doesn't read) just has none.
          const s: unknown = m.score;
          if (s === undefined || (Array.isArray(s) && s.length === 2 && s.every(count))) return m;
          const { score: _dropped, ...rest } = m;
          return rest;
        });
    }
    if (Array.isArray(raw.scanned)) out.scanned = raw.scanned.filter((k): k is string => typeof k === "string" && k.endsWith(SCANNED_NOW)).slice(0, 400);
  } catch {
    // Unreadable: start afresh.
  }
  return out;
}

export function loadPractice(): Stored {
  try {
    return parseStored(localStorage.getItem(KEY));
  } catch {
    return parseStored(null);
  }
}

/** Writes everything Practice keeps; also how progress merged from your account is put in place. */
export function savePractice(stored: Stored): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ v: VERSION, ...stored }));
  } catch {
    // Storage unavailable or full: this session's progress just isn't kept.
  }
}

/** How likely a player of `rating` is to solve a puzzle of `level`, on the usual Elo curve. */
export function expectedScore(rating: number, level: Level): number {
  return 1 / (1 + 10 ** ((LEVEL_RATINGS[level] - rating) / 400));
}

/** Progress after a puzzle was answered: `solved` means the first move was the best one. */
export function withResult(progress: Progress, puzzle: Pick<PuzzleData, "id" | "cat" | "level">, solved: boolean): Progress {
  const rating = Math.max(MIN_RATING, progress.rating + K * ((solved ? 1 : 0) - expectedScore(progress.rating, puzzle.level)));
  const streak = solved ? progress.streak + 1 : 0;
  const tally = progress.cats[puzzle.cat];
  const before = progress.done[puzzle.id];
  return {
    rating,
    streak,
    bestStreak: Math.max(progress.bestStreak, streak),
    cats: { ...progress.cats, [puzzle.cat]: { tried: tally.tried + 1, solved: tally.solved + (solved ? 1 : 0) } },
    done: { ...progress.done, [puzzle.id]: { n: (before?.n ?? 0) + 1, solved: solved || (before?.solved ?? false), last: solved } },
  };
}

/** Notes how a puzzle went and returns the progress after it. */
export function recordResult(puzzle: Pick<PuzzleData, "id" | "cat" | "level">, solved: boolean): Progress {
  const stored = loadPractice();
  stored.progress = withResult(stored.progress, puzzle, solved);
  savePractice(stored);
  return stored.progress;
}

/** How many different puzzles have been solved at the first move. */
export function solvedCount(progress: Progress): number {
  return Object.values(progress.done).filter((r) => r.solved).length;
}

/** Totals over the categories. */
export function overall(progress: Progress): CategoryTally {
  return CATEGORIES.reduce((sum, c) => ({ tried: sum.tried + progress.cats[c].tried, solved: sum.solved + progress.cats[c].solved }), { tried: 0, solved: 0 });
}

/**
 * The puzzle to put up next from a set: one never answered (the pack is in order of difficulty), else
 * one last got wrong, else the one answered least often. Never the one just shown, if there is another.
 * `shown` is what has been up since the set was opened, oldest first: those come round again only after
 * the rest, the longest ago first, so that skipping goes on through the set and then starts over.
 */
export function nextPuzzle(puzzles: readonly PuzzleData[], progress: Progress, last: string | null, shown: readonly string[] = []): PuzzleData | null {
  const pool = puzzles.length > 1 ? puzzles.filter((p) => p.id !== last) : puzzles;
  const record = (p: Pick<PuzzleData, "id">) => progress.done[p.id];
  const since = new Map(shown.map((id, i) => [id, i]));
  /** -1 for one that hasn't been up, else the higher the more lately it was. */
  const ago = (p: Pick<PuzzleData, "id">) => since.get(p.id) ?? -1;
  const open = pool.filter((p) => record(p)?.last !== true);
  return (
    open.find((p) => ago(p) < 0 && !record(p)) ??
    open.find((p) => ago(p) < 0) ??
    [...open].sort((a, b) => ago(a) - ago(b))[0] ??
    [...pool].sort((a, b) => ago(a) - ago(b) || record(a)!.n - record(b)!.n)[0] ??
    null
  );
}

/** A short name for a game in the list of those already looked through (FNV-1a over its record). */
export function gameKey(code: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < code.length; i++) hash = Math.imul(hash ^ code.charCodeAt(i), 0x01000193) >>> 0;
  return hash.toString(36) + code.length.toString(36);
}

/** Adds puzzles from one of the player's games (newest first, each once) and marks the game as looked through. */
export function addMine(key: string, puzzles: readonly PuzzleData[]): Stored {
  const stored = loadPractice();
  const have = new Set(stored.mine.map((m) => m.id));
  stored.mine = [...puzzles.filter((p) => !have.has(p.id)), ...stored.mine].sort((a, b) => (b.at ?? 0) - (a.at ?? 0)).slice(0, MINE_LIMIT);
  const listed = scannedKey(key);
  if (!stored.scanned.includes(listed)) stored.scanned = [listed, ...stored.scanned].slice(0, 400);
  savePractice(stored);
  return stored;
}

/**
 * Starts Practice over: the rating, the streak and how every puzzle went are forgotten. The puzzles
 * made from the player's own mistakes are kept (they come from the games, not from practising).
 */
export function resetProgress(): Stored {
  const stored = loadPractice();
  stored.progress = emptyProgress();
  savePractice(stored);
  return stored;
}

/** Forgets everything Practice has kept. */
export function clearPractice(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // Nothing to do.
  }
}
