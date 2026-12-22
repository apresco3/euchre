import type { Card, Suit } from "../engine/cards";
import type { HandState, Seat } from "../engine/hand";

/** The player's own seat: every lesson is watched from here. */
export const YOU: Seat = 0;

/** What a lesson is about. A round of all four, one hand for all of them, is `memoryRound` (lessons.ts). */
export const LESSONS = ["count", "suits", "boss", "turned"] as const;
export type Lesson = (typeof LESSONS)[number];

/** The higher, the more tricks there are to remember and the closer the wrong answers. */
export type Level = 1 | 2 | 3;
export const LEVELS: readonly Level[] = [1, 2, 3];

/** The question itself, without its words (words.ts). `suit` is always a side suit. */
export type Ask =
  /** Could anyone else still have trump? Yes or no, as in puzzles/count.ts. */
  | { readonly type: "trumpLeft" }
  /** Has a trick started with this suit? The left bower counts as trump, so it does not start its own suit. */
  | { readonly type: "ledYet"; readonly suit: Suit }
  /** Which of the others has shown they have none of this suit? */
  | { readonly type: "whoIsOut"; readonly suit: Suit }
  /**
   * The highest card of the suit that could still be played, as far as the player can tell. Gone are the
   * cards played, the turned-up card when it was turned down, and the player's own discard. Everything else
   * could still be played, the player's own cards too: a card they have not seen may in truth be out of play
   * (in the kitty, or thrown away by another dealer), but they can't know that. Left out are hands where
   * the card is one that nobody in the hand could have, because all who play have shown they are out.
   * The jack of trump's color is trump and no card of its own suit.
   */
  | { readonly type: "highest"; readonly suit: Suit }
  /** Which card was turned up at the start? */
  | { readonly type: "whichTurned" }
  /** Who picked it up, or was it turned down? */
  | { readonly type: "whatHappened" };
export type AskType = Ask["type"];

export type Option =
  | { readonly type: "yes" }
  | { readonly type: "no" }
  | { readonly type: "seat"; readonly seat: Seat }
  | { readonly type: "nobody" }
  | { readonly type: "card"; readonly card: Card }
  | { readonly type: "pickedUp"; readonly seat: Seat }
  | { readonly type: "turnedDown" };

/** A card that was played: `state.tricks[trick]`, from 0, and who played it. */
export interface PlayRef {
  readonly trick: number;
  readonly seat: Seat;
  readonly card: Card;
}

/** Something seen that was not a card played. */
export type Fact =
  | { readonly type: "turnedUp"; readonly card: Card }
  | { readonly type: "pickedUp"; readonly card: Card; readonly seat: Seat }
  | { readonly type: "turnedDown"; readonly card: Card }
  | { readonly type: "yourDiscard"; readonly card: Card }
  /** Cards in the player's hand when the question is asked. */
  | { readonly type: "yourCards"; readonly cards: readonly Card[] };

/** What shows the answer, for a screen to light up once it has been given. */
export interface Proof {
  /** In the order they were played. */
  readonly plays: readonly PlayRef[];
  readonly facts: readonly Fact[];
}

/**
 * What there was to see before the first trick. A screen has to show all of it: questions are asked about
 * the turned-up card, and the player's own discard can matter to the answer.
 */
export interface Opening {
  readonly dealer: Seat;
  readonly upcard: Card;
  /**
   * Who took the turned-up card, or null. It was then turned down, unless `leftLying`: ordered up by a
   * dealer's partner going alone, when the dealer sits out and the card is not picked up at all.
   */
  readonly pickedUpBy: Seat | null;
  readonly leftLying: boolean;
  /** What the player threw away, when they dealt and picked up. */
  readonly yourDiscard: Card | null;
  readonly caller: Seat;
  readonly trump: Suit;
  readonly alone: boolean;
  readonly sittingOut: Seat | null;
}

/** A hand to watch: `state.tricks` one by one, then the question. */
export interface WatchedHand {
  /** What it was dealt from: `createMatch({ seed })`, as in puzzles/count.ts. */
  readonly seed: number;
  /** Where to stop: the tricks to have been watched are finished and the next has not begun. Any seat may be about to lead. */
  readonly state: HandState;
  readonly opening: Opening;
}

/** A question about a hand, answered from what the player saw. */
export interface Asked {
  readonly lesson: Lesson;
  readonly ask: Ask;
  readonly options: readonly Option[];
  /** Which of `options` is right. Exactly one is. */
  readonly right: number;
  readonly proof: Proof;
}

export interface Question extends Asked {
  readonly level: Level;
  readonly hand: WatchedHand;
}
