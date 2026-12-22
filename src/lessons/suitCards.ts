import { type Card, type Suit, cardStrength, createDeck, effectiveSuit } from "../engine/cards";

/** For the screens that explain a lesson: what a suit is made of once trump is named. */

/** The cards of a suit, best first: six, five in the suit of trump's color (its jack is trump), seven in trump. */
export function suitCards(suit: Suit, trump: Suit): Card[] {
  return createDeck()
    .filter((c) => effectiveSuit(c, trump) === suit)
    .sort((a, b) => cardStrength(b, trump, suit) - cardStrength(a, trump, suit));
}

/** How many cards of a suit are left once a trick has started with it and everyone has followed: two, one in the suit of trump's color. */
export const leftAfterOneTrick = (suit: Suit, trump: Suit, players: 3 | 4 = 4): number => suitCards(suit, trump).length - players;
