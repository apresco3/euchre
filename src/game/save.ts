import { type Action, type Rules, type Seat, actionEquals, legalActions } from "../engine/hand";
import { type DealKey, type MatchState, applyMatchAction, createMatch, nextHand, soundKey } from "../engine/match";
import { decodeMatch, encodeMatch } from "../engine/record";
import { BOT_LEVELS, type BotLevel } from "../ai/search";

/**
 * Keeps the match in progress in localStorage, so closing or reloading the page doesn't lose it.
 * Like a shared game, only the seed, the rules, the first dealer and the actions are stored;
 * the match is rebuilt by replaying them, and thrown away if any of it doesn't check out.
 */

const KEY = "euchre.matchInProgress";
const FINISHED_KEY = "euchre.matchFinished";
const VERSION = 1;

interface SavedMatch {
  readonly v: number;
  readonly seed: number;
  readonly key?: DealKey;
  readonly firstDealer: Seat;
  readonly rules: Rules;
  readonly actions: readonly Action[];
  /** The bots' strength for this match; older saves have none and were played against the strongest. */
  readonly level?: BotLevel;
}

/** A match together with the strength of the bots it is played against. */
export interface StoredMatch {
  readonly match: MatchState;
  readonly level: BotLevel;
}

/** The level the table played at before there was a setting. */
export const DEFAULT_LEVEL: BotLevel = "expert";

export function isBotLevel(value: unknown): value is BotLevel {
  return typeof value === "string" && Object.hasOwn(BOT_LEVELS, value);
}

export function serializeMatch(match: MatchState, level?: BotLevel): string {
  const hands = [...match.history, match.hand];
  const saved: SavedMatch = {
    v: VERSION,
    seed: match.seed,
    ...(match.key ? { key: match.key } : {}),
    firstDealer: hands[0]!.dealer,
    rules: match.rules,
    actions: hands.flatMap((h) => h.log.map((e) => e.action)),
    ...(level ? { level } : {}),
  };
  return JSON.stringify(saved);
}

/** Rebuilds a match from serializeMatch's text; null unless it is a sound, unfinished match. */
export function deserializeMatch(text: string): MatchState | null {
  try {
    const saved = JSON.parse(text) as Partial<SavedMatch>;
    if (saved.v !== VERSION || !Number.isInteger(saved.seed) || !Array.isArray(saved.actions)) return null;
    if (![0, 1, 2, 3].includes(saved.firstDealer as number)) return null;
    if (saved.key !== undefined && !soundKey(saved.key)) return null;
    const rules = saved.rules;
    if (!rules || typeof rules.stickTheDealer !== "boolean" || !Number.isInteger(rules.pointsToWin) || rules.pointsToWin < 1) return null;
    let match = createMatch({
      seed: saved.seed!,
      key: saved.key,
      firstDealer: saved.firstDealer!,
      rules: { stickTheDealer: rules.stickTheDealer, pointsToWin: rules.pointsToWin, ...(rules.toScore === true ? { toScore: true } : {}) },
    });
    for (const action of saved.actions) {
      if (match.winner !== null) return null;
      if (match.hand.phase === "done") match = nextHand(match);
      const legal = legalActions(match.hand).find((a) => actionEquals(a, action));
      if (!legal) return null;
      match = applyMatchAction(match, legal);
    }
    return match.winner === null ? match : null;
  } catch {
    return null;
  }
}

/** The bot level saved with a match in progress; the default for saves from before levels. */
export function savedLevel(text: string): BotLevel {
  try {
    const level = (JSON.parse(text) as Partial<SavedMatch>).level;
    return isBotLevel(level) ? level : DEFAULT_LEVEL;
  } catch {
    return DEFAULT_LEVEL;
  }
}

/**
 * Storage can be unavailable (private browsing, full quota); the game goes on without saving. With its last
 * card a match becomes the one that just ended, there and then: the page may be closed before its result is up.
 */
export function saveMatch(match: MatchState, level: BotLevel): void {
  try {
    if (match.winner !== null) {
      saveFinishedMatch(match, level);
      localStorage.removeItem(KEY);
    } else localStorage.setItem(KEY, serializeMatch(match, level));
  } catch {
    // Nothing to do.
  }
}

export function loadSavedMatch(): StoredMatch | null {
  try {
    const text = localStorage.getItem(KEY);
    const match = text === null ? null : deserializeMatch(text);
    return match && { match, level: savedLevel(text!) };
  } catch {
    return null;
  }
}

export function clearSavedMatch(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // Nothing to do.
  }
}

/** The match that just ended, kept while its result is on screen so its review survives a reload. */
export function saveFinishedMatch(match: MatchState, level: BotLevel): void {
  try {
    localStorage.setItem(FINISHED_KEY, JSON.stringify({ code: encodeMatch(match), level }));
  } catch {
    // Nothing to do.
  }
}

export function loadFinishedMatch(): StoredMatch | null {
  try {
    const text = localStorage.getItem(FINISHED_KEY);
    if (text === null) return null;
    // Before levels, only the record itself was stored.
    if (!text.startsWith("{")) return { match: decodeMatch(text), level: DEFAULT_LEVEL };
    const saved = JSON.parse(text) as { code?: unknown; level?: unknown };
    if (typeof saved.code !== "string") return null;
    return { match: decodeMatch(saved.code), level: isBotLevel(saved.level) ? saved.level : DEFAULT_LEVEL };
  } catch {
    return null;
  }
}

const ASKED_KEY = "euchre.asked";

/** The shuffles of a game that was asked for by its first hand (one from a link): it is gone back to before a move in it. */
export function saveAsked(seed: number): void {
  try {
    localStorage.setItem(ASKED_KEY, String(seed));
  } catch {
    // Nothing to do.
  }
}

export function wasAsked(match: MatchState): boolean {
  try {
    return localStorage.getItem(ASKED_KEY) === String(match.seed);
  } catch {
    return false;
  }
}

export function clearFinishedMatch(): void {
  try {
    localStorage.removeItem(FINISHED_KEY);
  } catch {
    // Nothing to do.
  }
}
