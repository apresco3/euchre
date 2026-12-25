import { type Action, NEW_GAME_RULES } from "../engine/hand";
import { type MatchState, applyMatchAction, createMatch } from "../engine/match";
import { parseAction } from "./puzzle";
import type { PuzzleData } from "./types";

/** A game that opens with a puzzle's hand. */
export interface Onward {
  readonly match: MatchState;
  /** Whether it goes on from the question; else the hand is dealt from the start. */
  readonly here: boolean;
  /** The match at the question, when the answer to it is the last move in `match`. */
  readonly before?: MatchState;
}

/**
 * From a puzzle into a game: the first hand of a new game to 10 is the puzzle's own. It goes on from the
 * player's answer, or from the question if they were shown the answer (`answer` null): the moves of a game
 * are all the player's own, and are looked at as theirs. So where moves other than a pass were made for
 * them before the question, the hand is dealt from the start. Null for a hand that can't open a game: not
 * the first of its shuffles, dealt from a key, or one whose moves don't replay.
 */
export function onward(p: Pick<PuzzleData, "seed" | "key" | "hand" | "dealer" | "acts">, answer: Action | null): Onward | null {
  if (p.hand !== 1 || p.key !== undefined) return null;
  const dealt = createMatch({ seed: p.seed, rules: NEW_GAME_RULES, firstDealer: p.dealer });
  try {
    let match = dealt;
    for (const token of p.acts.split(" ")) {
      if (!token) continue;
      const action = parseAction(token);
      if (match.hand.turn === 0 && action.type !== "pass") return { match: dealt, here: false };
      match = applyMatchAction(match, action);
    }
    if (match.hand.turn !== 0) return null;
    return answer ? { match: applyMatchAction(match, answer), here: true, before: match } : { match, here: true };
  } catch {
    return null;
  }
}
