import { type Card, cardEquals, isLeftBower, isRightBower } from "../engine/cards";
import type { HandState } from "../engine/hand";
import { observe } from "../engine/view";
import { hiddenCards } from "../lessons/known";
import type { Shown } from "./lesson";
import { YOU, capital, cardName, list, number, sevenTrump } from "./words";

/**
 * Taking stock: before the first trick of "Count trump", which of the seven could someone else have? What the
 * player can't see is worked out as it is for the lessons (hiddenCards), from their own seat and nothing else.
 */

export const STOCK_QUESTION = "Which trump could still be out there?";
export const STOCK_HINT = "Tap each one that could be out there.";

export interface Stock {
  /** All seven, strongest first. */
  readonly seven: readonly Card[];
  readonly out: readonly Card[];
  readonly mine: readonly Card[];
  /** Out of play, and the player knows it: what they threw away, or a card nobody took. */
  readonly gone: readonly Card[];
  readonly name: (card: Card) => string;
}

const has = (cards: readonly Card[], card: Card): boolean => cards.some((c) => cardEquals(c, card));

/** Where the trump stand in a hand that has been called, before its first card is played. */
export function stockOf(state: HandState): Stock {
  const trump = state.trump!;
  const view = observe(state, YOU);
  const hidden = hiddenCards(view);
  const seven = sevenTrump(trump);
  const out = seven.filter((c) => has(hidden, c));
  const mine = seven.filter((c) => has(view.hand, c));
  const name = (c: Card) => (isRightBower(c, trump) ? "right bower" : isLeftBower(c, trump) ? "left bower" : c.rank === "10" || c.rank === "9" ? c.rank : cardName(c).split(" ")[0]!);
  return { seven, out, mine, gone: seven.filter((c) => !has(out, c) && !has(mine, c)), name };
}

export interface Checked {
  readonly right: boolean;
  readonly text: string;
  /** All seven again, by where they are. */
  readonly shown: readonly Shown[];
}

/** From this many on, those missed are counted and not named: they are there to be seen. */
const MANY = 4;

export function checkStock({ out, mine, gone, name }: Stock, picked: readonly Card[]): Checked {
  const missed = out.filter((c) => !has(picked, c));
  const found = out.filter((c) => has(picked, c));
  const [held, thrown] = [mine, gone].map((cards) => cards.filter((c) => has(picked, c))) as [Card[], Card[]];
  const the = (cards: readonly Card[]) => list(cards.map((c) => `the ${name(c)}`));
  const right = missed.length + held.length + thrown.length === 0;
  const wrong = [
    ...(missed.length > 0 ? [`You missed ${missed.length >= MANY ? `${number(missed.length)} of them` : the(missed)}.`] : []),
    ...(held.length > 0 ? [`${capital(held.length >= MANY ? `${number(held.length)} of those` : the(held))} ${held.length === 1 ? "is" : "are"} in your own hand.`] : []),
    ...(thrown.length > 0 ? [`${capital(the(thrown))} ${thrown.length === 1 ? "is" : "are"} out of play.`] : []),
  ];
  const all = mine.length + gone.length === 0 ? "You have none, so all seven are out there." : `${capital(number(out.length))} ${out.length === 1 ? "is" : "are"} out there: ${list(out.map(name))}.`;
  const group = (cards: readonly Card[], caption: string, more: Partial<Shown> = {}): Shown[] => (cards.length > 0 ? [{ card: cards[0]!, beside: cards.slice(1), caption, ...more }] : []);
  return { right, text: right ? all : wrong.join(" "), shown: [...group(missed, "Missed", { mark: true }), ...group(found, "Out there"), ...group(mine, "Yours"), ...group(gone, "Gone", { dim: true })] };
}
