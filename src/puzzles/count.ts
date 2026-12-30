import { knownVoids } from "../ai/sampler";
import { mayHold, opponentsOf, unseenCards } from "../analysis/reasons";
import { type Card, cardStrength, effectiveSuit } from "../engine/cards";
import { type HandState, type Seat, SEATS, applyAction } from "../engine/hand";
import { createMatch } from "../engine/match";
import { observe } from "../engine/view";
import { plainlyWrong, sensibleAction } from "../lessons/sound";

/**
 * Count trump: a hand you called, a few tricks in, and one question: could anyone else still have trump?
 * Knowing that it is all gone is what lets a caller stop spending trump and go for all five tricks.
 *
 * The answer is what can be known from your own cards and the cards played, never what is really in the
 * other hands: a trump you have not seen may be in one of them or out of play, and that is a "yes".
 */

const YOU: Seat = 0;
export const TRUMP_IN_ALL = 7;

export interface CountPuzzle {
  readonly seed: number;
  /** You called trump, you are on lead, and `state.tricks` are the tricks to have been watched. */
  readonly state: HandState;
  /** The answer: someone else could still have trump. */
  readonly left: boolean;
  /** Trump played so far, in order. */
  readonly played: readonly Card[];
  /** Trump in your hand, best first. */
  readonly mine: readonly Card[];
  /** Trump you have not seen, best first. */
  readonly out: readonly Card[];
  /** Of those, the ones the other side could have: not the turned card your partner picked up. */
  readonly theirs: readonly Card[];
  /** Your best trump beats every one still out. */
  readonly best: boolean;
}

/** The question that comes of the deal `seed`, or null if it makes none, or if someone at the table does something plainly wrong (lessons/sound.ts). */
export function countPuzzle(seed: number): CountPuzzle | null {
  let state = createMatch({ seed }).hand;
  // Two tricks or three, so that how many to watch is not known beforehand.
  const tricks = 2 + (seed % 2);
  while (state.phase !== "done" && state.tricks.length < tricks) {
    if (state.maker !== null && (state.maker !== YOU || state.alone)) return null;
    const view = observe(state, state.turn);
    const action = sensibleAction(view);
    // A hand someone plays foolishly teaches nothing: another seed has a better one.
    if (plainlyWrong(view, action)) return null;
    state = applyAction(state, action);
  }
  if (state.phase !== "play" || state.turn !== YOU || state.trick?.plays.length) return null;
  const trump = state.trump!;
  const view = observe(state, YOU);
  const isTrump = (c: Card) => effectiveSuit(c, trump) === trump;
  const power = (c: Card) => cardStrength(c, trump, trump);
  const sorted = (cards: readonly Card[]) => cards.filter(isTrump).sort((a, b) => power(b) - power(a));
  const [mine, out] = [sorted(view.hand), sorted(unseenCards(view))];
  const played = state.tricks.flatMap((t) => t.plays.map((p) => p.card)).filter(isTrump);
  // Something to save, and something else to play; and every trump accounted for (none thrown away by the dealer).
  if (mine.length === 0 || mine.length === view.hand.length || played.length + mine.length + out.length !== TRUMP_IN_ALL) return null;
  const voids = knownVoids(view);
  const left = out.length > 0 && SEATS.some((s) => s !== YOU && !voids[s]!.has(trump));
  // Trump out of play that everyone has shown they don't have: true, but a harder thing to learn first.
  if (!left && out.length > 0) return null;
  const theirs = out.filter((c) => opponentsOf(view).some((s) => mayHold(view, s, c)));
  return { seed, state, left, played, mine, out, theirs, best: out.length === 0 || power(mine[0]!) > power(out[0]!) };
}

/** The next question from `seed` on, "yes" and "no" about as often as each other. */
export function nextCount(seed: number): CountPuzzle {
  const want = ((seed * 0x9e3779b1) >>> 16) % 2 === 0;
  let other: CountPuzzle | null = null;
  for (let i = 1; i < 20000; i++) {
    const found = countPuzzle((seed + i) >>> 0);
    if (found?.left === want) return found;
    other ??= found;
  }
  return other!;
}
