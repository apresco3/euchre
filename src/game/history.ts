import type { BotLevel } from "../ai/search";
import { type Seat, teamOf } from "../engine/hand";
import type { MatchState } from "../engine/match";
import { encodeMatch } from "../engine/record";
import { matchHands } from "../engine/timeline";
import { isBotLevel } from "./save";
import { GRADING } from "../analysis/grading";

/**
 * The games you have finished, newest first, kept in localStorage for the Stats screen.
 * Each entry carries the match's record (see engine/record.ts), so any of them can be
 * replayed or reviewed again, and the few counts the totals are made from.
 */

const KEY = "euchre.history";
const VERSION = 1;
export const HISTORY_LIMIT = 100;

/** What happened in one match, counted from South's side of the table. */
export interface Tally {
  /** Hands played out (not thrown in). */
  readonly hands: number;
  /** Hands where you named trump yourself, and how many of those your team made. */
  readonly yourCalls: number;
  readonly yourCallsMade: number;
  /** The same for your team as a whole (your calls included). */
  readonly teamCalls: number;
  readonly teamCallsMade: number;
  /** Opponents' calls your team euchred, and your team's calls that were euchred. */
  readonly euchresFor: number;
  readonly euchresAgainst: number;
  /** Hands you played alone, and the ones where you took all five tricks. */
  readonly lonersTried: number;
  readonly lonersMade: number;
}

export interface HistoryEntry {
  /** When the match ended (milliseconds since 1970). */
  readonly at: number;
  /** The whole match, as encodeMatch packs it. Also what tells two entries apart. */
  readonly code: string;
  readonly level: BotLevel;
  /** Final score: your team, then the opponents. */
  readonly scores: readonly [number, number];
  readonly won: boolean;
  /** Your review accuracy (0-100), once the game has been reviewed. */
  readonly accuracy?: number;
  /**
   * The grading that accuracy was made with (GRADING in analysis/grading.ts); none on a figure kept
   * before the match score counted. Both are on the same 0 to 100 scale, set so that the same kind
   * of player lands in the same place, so Stats shows them side by side; a game reviewed again
   * takes the new figure.
   */
  readonly grading?: number;
  /** Mistakes and blunders that review found; none on a review from before they were counted here. */
  readonly mistakes?: number;
  readonly tally: Tally;
}

export function tallyMatch(match: MatchState, seat: Seat = 0): Tally {
  const team = teamOf(seat);
  const tally = { hands: 0, yourCalls: 0, yourCallsMade: 0, teamCalls: 0, teamCallsMade: 0, euchresFor: 0, euchresAgainst: 0, lonersTried: 0, lonersMade: 0 };
  for (const hand of matchHands(match)) {
    const result = hand.result;
    if (!result || result.kind !== "played") continue;
    tally.hands++;
    const made = result.scoringTeam === result.makers;
    if (result.makers !== team) {
      if (!made) tally.euchresFor++;
      continue;
    }
    tally.teamCalls++;
    if (made) tally.teamCallsMade++;
    else tally.euchresAgainst++;
    if (hand.maker !== seat) continue;
    tally.yourCalls++;
    if (made) tally.yourCallsMade++;
    if (result.alone) {
      tally.lonersTried++;
      if (result.points === 4) tally.lonersMade++;
    }
  }
  return tally;
}

/** The entry for a finished match. */
export function historyEntry(match: MatchState, level: BotLevel, at: number): HistoryEntry {
  if (match.winner === null) throw new Error("Only finished matches go in the history");
  return { at, code: encodeMatch(match), level, scores: [match.scores[0], match.scores[1]], won: match.winner === 0, tally: tallyMatch(match) };
}

/** Puts an entry first, unless that very match is already listed; the oldest fall off past the limit. */
export function withEntry(entries: readonly HistoryEntry[], entry: HistoryEntry, limit = HISTORY_LIMIT): HistoryEntry[] {
  if (entries.some((e) => e.code === entry.code)) return [...entries];
  return [entry, ...entries].slice(0, limit);
}

export interface Totals {
  readonly games: number;
  readonly wins: number;
  /** Games that have been reviewed, and their mean accuracy (null with none). */
  readonly reviewed: number;
  readonly accuracy: number | null;
  /** Accuracy of each reviewed game, oldest first. */
  readonly trend: readonly number[];
  readonly tally: Tally;
}

export function totals(entries: readonly HistoryEntry[]): Totals {
  const tally = { hands: 0, yourCalls: 0, yourCallsMade: 0, teamCalls: 0, teamCallsMade: 0, euchresFor: 0, euchresAgainst: 0, lonersTried: 0, lonersMade: 0 };
  for (const e of entries) for (const key of Object.keys(tally) as (keyof Tally)[]) tally[key] += e.tally[key];
  const trend = entries.flatMap((e) => (e.accuracy === undefined ? [] : [e.accuracy])).reverse();
  return {
    games: entries.length,
    wins: entries.filter((e) => e.won).length,
    reviewed: trend.length,
    accuracy: trend.length ? trend.reduce((a, b) => a + b, 0) / trend.length : null,
    trend,
    tally,
  };
}

const TALLY_KEYS: readonly (keyof Tally)[] = ["hands", "yourCalls", "yourCallsMade", "teamCalls", "teamCallsMade", "euchresFor", "euchresAgainst", "lonersTried", "lonersMade"];
const count = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= 0;

/** Reads stored history text, dropping anything that isn't a well-formed entry. */
export function parseHistory(text: string | null): HistoryEntry[] {
  try {
    const stored = JSON.parse(text ?? "null") as { v?: unknown; entries?: unknown } | null;
    if (!stored || stored.v !== VERSION || !Array.isArray(stored.entries)) return [];
    const entries: HistoryEntry[] = [];
    for (const raw of stored.entries as Partial<HistoryEntry>[]) {
      if (!raw || typeof raw !== "object" || typeof raw.code !== "string" || typeof raw.at !== "number" || !isBotLevel(raw.level)) continue;
      if (!Array.isArray(raw.scores) || !count(raw.scores[0]) || !count(raw.scores[1]) || typeof raw.won !== "boolean") continue;
      const t = raw.tally as Partial<Tally> | undefined;
      if (!t || !TALLY_KEYS.every((k) => count(t[k]))) continue;
      const accuracy = typeof raw.accuracy === "number" && raw.accuracy >= 0 && raw.accuracy <= 100 ? raw.accuracy : undefined;
      entries.push({
        at: raw.at,
        code: raw.code,
        level: raw.level,
        scores: [raw.scores[0], raw.scores[1]],
        won: raw.won,
        ...(accuracy === undefined ? {} : { accuracy }),
        ...(accuracy !== undefined && count(raw.grading) && raw.grading > 0 ? { grading: raw.grading } : {}),
        ...(accuracy !== undefined && count(raw.mistakes) ? { mistakes: raw.mistakes } : {}),
        tally: Object.fromEntries(TALLY_KEYS.map((k) => [k, t[k]])) as unknown as Tally,
      });
    }
    return entries.slice(0, HISTORY_LIMIT);
  } catch {
    return [];
  }
}

export function loadHistory(): HistoryEntry[] {
  try {
    return parseHistory(localStorage.getItem(KEY));
  } catch {
    return [];
  }
}

/** Replaces the stored history, e.g. with the list merged from your account. */
export function storeHistory(entries: readonly HistoryEntry[]): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ v: VERSION, entries }));
  } catch {
    // Storage unavailable or full: the history just isn't kept.
  }
}

/** Adds a match that just ended. Safe to call again for the same match (e.g. after a reload at its result). */
export function recordMatch(match: MatchState, level: BotLevel, at = Date.now()): void {
  try {
    const entries = loadHistory();
    const next = withEntry(entries, historyEntry(match, level, at));
    if (next.length !== entries.length || next[0] !== entries[0]) storeHistory(next);
  } catch {
    // A match that can't be packed (unusual rules) is left out.
  }
}

/**
 * Notes your accuracy (and how many mistakes) from a finished review against that match in the history.
 * Does nothing for a match that isn't listed (a shared game, say).
 */
export function recordReviewAccuracy(match: MatchState, accuracy: number, mistakes?: number): void {
  try {
    const code = encodeMatch(match);
    const entries = loadHistory();
    const rounded = Math.round(accuracy * 10) / 10;
    if (!Number.isFinite(rounded) || !entries.some((e) => e.code === code && (e.accuracy !== rounded || e.grading !== GRADING || (mistakes !== undefined && e.mistakes !== mistakes)))) return;
    storeHistory(entries.map((e) => (e.code === code ? { ...e, accuracy: Math.max(0, Math.min(100, rounded)), grading: GRADING, ...(mistakes === undefined ? {} : { mistakes }) } : e)));
  } catch {
    // Nothing to do.
  }
}

/** When the history was last cleared on this device; an account sync uses it so cleared games stay gone everywhere. */
export const CLEARED_KEY = "euchre.historyClearedAt";

export function clearHistory(): void {
  try {
    localStorage.removeItem(KEY);
    localStorage.setItem(CLEARED_KEY, String(Date.now()));
  } catch {
    // Nothing to do.
  }
}
