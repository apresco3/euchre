import type { BotLevel } from "../ai/search";
import { MIN_RATING, START_RATING, ratingChange } from "./rating";

/**
 * What the game remembers about how you are getting on, on this device (localStorage): the game
 * rating with the games behind it, the badges unlocked, Puzzle Rush bests, and how many puzzles were
 * solved on each recent day (for the week's goals). Pure functions and a small load/save; the events
 * that change it are in index.ts, and merge.ts folds two devices' copies together.
 */

const KEY = "euchre.progress";
const VERSION = 1;

/** Rated games remembered one by one: enough to never count one twice, and for a sync to add up what each device did. */
export const RECENT_LIMIT = 60;
/** Days of puzzle counts kept. */
export const DAYS_KEPT = 70;
const UNRATED_LIMIT = 50;

const LEVELS: readonly BotLevel[] = ["casual", "strong", "expert"];

export interface RatedGame {
  /** The game's key (see `gameKey` in puzzles/store.ts): what tells two games apart. */
  readonly k: string;
  /** The match's seed, so the same deals played again are not rated twice. */
  readonly s: number;
  /** When it ended. */
  readonly at: number;
  readonly l: BotLevel;
  readonly w: boolean;
  /** What it did to the rating. */
  readonly d: number;
}

export interface GameRating {
  readonly rating: number;
  readonly peak: number;
  /** Rated games played, and won. */
  readonly games: number;
  readonly wins: number;
  /** Rated games won in a row, now and at best. */
  readonly streak: number;
  readonly bestStreak: number;
  /** The latest rated games, newest first. */
  readonly recent: readonly RatedGame[];
}

export const RUSH_MODES = ["timed", "survival"] as const;
export type RushMode = (typeof RUSH_MODES)[number];

export interface RushRecord {
  /** Most puzzles solved in one run. */
  readonly best: number;
  readonly runs: number;
}

export interface ProgressState {
  readonly game: GameRating;
  /** Badge id to when it was unlocked (milliseconds since 1970). */
  readonly badges: Readonly<Record<string, number>>;
  readonly rush: Readonly<Record<RushMode, RushRecord>>;
  /** Puzzles solved at the first move, by day ("2026-12-21"). */
  readonly days: Readonly<Record<string, number>>;
  /** Seeds of matches whose deals you have seen before (Play same cards): they are played unrated. This device only. */
  readonly unrated: readonly number[];
  /** Whether the rating has been started from the games already in the history (done once). This device only. */
  readonly seeded: boolean;
  /** Puzzles solved at the first move when last looked (see `puzzlesSolved`), so new ones can be counted to their day. This device only. */
  readonly puzzlesSeen: number;
}

/** What a sync sends to the account: everything but what belongs to the device. */
export type SyncedProgress = Pick<ProgressState, "game" | "badges" | "rush" | "days">;

export function syncedPart(state: ProgressState): SyncedProgress {
  return { game: state.game, badges: state.badges, rush: state.rush, days: state.days };
}

export function emptyRating(): GameRating {
  return { rating: START_RATING, peak: START_RATING, games: 0, wins: 0, streak: 0, bestStreak: 0, recent: [] };
}

export function emptyProgressState(): ProgressState {
  return { game: emptyRating(), badges: {}, rush: { timed: { best: 0, runs: 0 }, survival: { best: 0, runs: 0 } }, days: {}, unrated: [], seeded: false, puzzlesSeen: -1 };
}

const count = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= 0;
const whole = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n);
const DAY = /^\d{4}-\d{2}-\d{2}$/;

function parseRating(raw: unknown): GameRating {
  const out = emptyRating();
  if (!raw || typeof raw !== "object") return out;
  const g = raw as Partial<Record<keyof GameRating, unknown>>;
  const recent: RatedGame[] = [];
  const seen = new Set<string>();
  if (Array.isArray(g.recent)) {
    for (const r of g.recent as Partial<RatedGame>[]) {
      if (!r || typeof r.k !== "string" || seen.has(r.k) || !whole(r.s) || typeof r.at !== "number" || !LEVELS.includes(r.l as BotLevel) || typeof r.w !== "boolean" || !whole(r.d)) continue;
      seen.add(r.k);
      recent.push({ k: r.k, s: r.s, at: r.at, l: r.l as BotLevel, w: r.w, d: r.d });
    }
  }
  recent.sort((a, b) => b.at - a.at);
  const games = count(g.games) ? Math.max(g.games, recent.length) : recent.length;
  const wins = count(g.wins) ? Math.min(g.wins, games) : recent.filter((r) => r.w).length;
  const rating = whole(g.rating) ? Math.max(MIN_RATING, g.rating) : out.rating;
  const streak = count(g.streak) ? Math.min(g.streak, wins) : 0;
  return {
    rating,
    peak: Math.max(rating, whole(g.peak) ? g.peak : rating),
    games,
    wins,
    streak,
    bestStreak: Math.min(wins, Math.max(streak, count(g.bestStreak) ? g.bestStreak : 0)),
    recent: recent.slice(0, RECENT_LIMIT),
  };
}

/** The newest `DAYS_KEPT` days of a day-by-day count. */
export function pruneDays(days: Readonly<Record<string, number>>): Record<string, number> {
  return Object.fromEntries(
    Object.entries(days)
      .filter(([, n]) => n > 0)
      .sort(([a], [b]) => (a < b ? 1 : -1))
      .slice(0, DAYS_KEPT),
  );
}

/** Reads a stored (or synced) copy, keeping whatever of it is well formed. */
export function parseProgressState(raw: unknown): ProgressState {
  const out = emptyProgressState();
  if (!raw || typeof raw !== "object") return out;
  const p = raw as Partial<Record<keyof ProgressState, unknown>>;
  const badges: Record<string, number> = {};
  if (p.badges && typeof p.badges === "object") {
    for (const [id, at] of Object.entries(p.badges as Record<string, unknown>)) {
      if (typeof at === "number" && Number.isFinite(at) && at > 0 && id.length <= 40) badges[id] = at;
    }
  }
  const rush = { ...out.rush };
  if (p.rush && typeof p.rush === "object") {
    for (const mode of RUSH_MODES) {
      const r = (p.rush as Partial<Record<RushMode, Partial<RushRecord>>>)[mode];
      if (r && count(r.best) && count(r.runs)) rush[mode] = { best: r.best, runs: Math.max(r.runs, r.best > 0 ? 1 : 0) };
    }
  }
  const days: Record<string, number> = {};
  if (p.days && typeof p.days === "object") {
    for (const [key, n] of Object.entries(p.days as Record<string, unknown>)) if (DAY.test(key) && count(n)) days[key] = n;
  }
  const unrated = Array.isArray(p.unrated) ? p.unrated.filter(whole).slice(0, UNRATED_LIMIT) : [];
  return { game: parseRating(p.game), badges, rush, days: pruneDays(days), unrated, seeded: p.seeded === true, puzzlesSeen: count(p.puzzlesSeen) ? p.puzzlesSeen : -1 };
}

export function parseProgressText(text: string | null): ProgressState {
  try {
    const raw = JSON.parse(text ?? "null") as { v?: unknown } | null;
    return raw && raw.v === VERSION ? parseProgressState(raw) : emptyProgressState();
  } catch {
    return emptyProgressState();
  }
}

export function loadProgressState(): ProgressState {
  try {
    return parseProgressText(localStorage.getItem(KEY));
  } catch {
    return emptyProgressState();
  }
}

/** Writes everything kept here; also how progress merged from your account is put in place. */
export function saveProgressState(state: ProgressState): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ v: VERSION, ...state }));
  } catch {
    // Storage unavailable or full: this session's progress just isn't kept.
  }
}

export const PROGRESS_KEY = KEY;

/** Why a finished game doesn't move the rating, if it doesn't. */
export type Unrated = "again" | "replay";

/**
 * Whether a game may be rated: not one already counted, and not one whose deals you have played or
 * seen before ("Play same cards", a shared game's "Play these cards").
 */
export function unratedReason(state: ProgressState, key: string, seed: number): Unrated | null {
  if (state.game.recent.some((r) => r.k === key)) return "again";
  if (state.unrated.includes(seed) || state.game.recent.some((r) => r.s === seed)) return "replay";
  return null;
}

/** The rating after a game, and the entry kept for it. The caller has checked `unratedReason`. */
export function withGame(game: GameRating, played: Omit<RatedGame, "d">): { game: GameRating; entry: RatedGame } {
  const d = ratingChange(game.rating, game.games, played.l, played.w);
  const entry: RatedGame = { ...played, d };
  const rating = game.rating + d;
  const streak = played.w ? game.streak + 1 : 0;
  return {
    entry,
    game: {
      rating,
      peak: Math.max(game.peak, rating),
      games: game.games + 1,
      wins: game.wins + (played.w ? 1 : 0),
      streak,
      bestStreak: Math.max(game.bestStreak, streak),
      recent: [entry, ...game.recent].slice(0, RECENT_LIMIT),
    },
  };
}

/** Marks a match's deals as seen: the game played on them won't be rated. */
export function withUnrated(state: ProgressState, seed: number): ProgressState {
  if (state.unrated.includes(seed)) return state;
  return { ...state, unrated: [seed, ...state.unrated].slice(0, UNRATED_LIMIT) };
}

/** A Puzzle Rush run that ended on `score`. */
export function withRush(state: ProgressState, mode: RushMode, score: number): ProgressState {
  const before = state.rush[mode];
  return { ...state, rush: { ...state.rush, [mode]: { best: Math.max(before.best, score), runs: before.runs + 1 } } };
}

/** One more puzzle solved at the first move on `dayKey`. */
export function withPuzzleDay(state: ProgressState, dayKey: string): ProgressState {
  return { ...state, days: pruneDays({ ...state.days, [dayKey]: (state.days[dayKey] ?? 0) + 1 }) };
}

/** Adds the badges not yet held, dated `at`; the same state when there is nothing new. */
export function withBadges(state: ProgressState, ids: readonly string[], at: number): ProgressState {
  const fresh = ids.filter((id) => state.badges[id] === undefined);
  if (fresh.length === 0) return state;
  return { ...state, badges: { ...state.badges, ...Object.fromEntries(fresh.map((id) => [id, at])) } };
}
