import { type Action, type Rules, type Seat, actionEquals, legalActions } from "../engine/hand";
import { type MatchState, applyMatchAction, createMatch, nextHand } from "../engine/match";
import { decodeMatch, encodeMatch } from "../engine/record";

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
  readonly firstDealer: Seat;
  readonly rules: Rules;
  readonly actions: readonly Action[];
}

export function serializeMatch(match: MatchState): string {
  const hands = [...match.history, match.hand];
  const saved: SavedMatch = {
    v: VERSION,
    seed: match.seed,
    firstDealer: hands[0]!.dealer,
    rules: match.rules,
    actions: hands.flatMap((h) => h.log.map((e) => e.action)),
  };
  return JSON.stringify(saved);
}

/** Rebuilds a match from serializeMatch's text; null unless it is a sound, unfinished match. */
export function deserializeMatch(text: string): MatchState | null {
  try {
    const saved = JSON.parse(text) as Partial<SavedMatch>;
    if (saved.v !== VERSION || !Number.isInteger(saved.seed) || !Array.isArray(saved.actions)) return null;
    if (![0, 1, 2, 3].includes(saved.firstDealer as number)) return null;
    const rules = saved.rules;
    if (!rules || typeof rules.stickTheDealer !== "boolean" || !Number.isInteger(rules.pointsToWin) || rules.pointsToWin < 1) return null;
    let match = createMatch({
      seed: saved.seed!,
      firstDealer: saved.firstDealer!,
      rules: { stickTheDealer: rules.stickTheDealer, pointsToWin: rules.pointsToWin },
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

/** Storage can be unavailable (private browsing, full quota); the game goes on without saving. */
export function saveMatch(match: MatchState): void {
  try {
    if (match.winner !== null) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, serializeMatch(match));
  } catch {
    // Nothing to do.
  }
}

export function loadSavedMatch(): MatchState | null {
  try {
    const text = localStorage.getItem(KEY);
    return text === null ? null : deserializeMatch(text);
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
export function saveFinishedMatch(match: MatchState): void {
  try {
    localStorage.setItem(FINISHED_KEY, encodeMatch(match));
  } catch {
    // Nothing to do.
  }
}

export function loadFinishedMatch(): MatchState | null {
  try {
    const code = localStorage.getItem(FINISHED_KEY);
    return code === null ? null : decodeMatch(code);
  } catch {
    return null;
  }
}

export function clearFinishedMatch(): void {
  try {
    localStorage.removeItem(FINISHED_KEY);
  } catch {
    // Nothing to do.
  }
}
