import {
  type Card,
  type Suit,
  RANKS,
  SUITS,
  cardStrength,
  effectiveSuit,
  isLeftBower,
  isRightBower,
} from "../engine/cards";
import { type Action, type LoggedAction, type Seat, partnerOf, playableCards, teamOf, trickWinner } from "../engine/hand";
import type { PlayerView } from "../engine/view";

/**
 * A simple rule-based player. The search bot uses it to guess how the other
 * players bid (both to predict their remaining bids and to judge which hidden
 * hands fit the bids already made); it is also a weak opponent on its own.
 */

const TRUMP_VALUES: Record<string, number> = { A: 2, K: 1.6, Q: 1.4, "10": 1.2, "9": 1.1 };

/** Rough worth of one card toward taking tricks with the given trump. */
export function cardValue(card: Card, trump: Suit): number {
  if (isRightBower(card, trump)) return 3;
  if (isLeftBower(card, trump)) return 2.5;
  if (card.suit === trump) return TRUMP_VALUES[card.rank]!;
  if (card.rank === "A") return 0.9;
  if (card.rank === "K") return 0.3;
  return 0;
}

/** Rough trick-taking strength of a hand with the given trump. */
export function handValue(cards: readonly Card[], trump: Suit): number {
  let total = 0;
  let trumps = 0;
  const offSuits = new Set<Suit>();
  for (const card of cards) {
    total += cardValue(card, trump);
    const suit = effectiveSuit(card, trump);
    if (suit === trump) trumps++;
    else offSuits.add(suit);
  }
  if (trumps >= 2) total += 0.5 * (3 - offSuits.size);
  return total;
}

/** The card a dealer holding six cards should throw away. */
export function bestDiscard(cards: readonly Card[], trump: Suit): Card {
  let best = cards[0]!;
  let bestValue = -Infinity;
  for (const card of cards) {
    const rest = cards.filter((c) => c !== card);
    const value = handValue(rest, trump);
    if (value > bestValue) {
      bestValue = value;
      best = card;
    }
  }
  return best;
}

export interface BidContext {
  readonly seat: Seat;
  readonly dealer: Seat;
  readonly upcard: Card;
  readonly round: 1 | 2;
}

/** Strength of calling `trump` from this seat, counting who gets the upcard in round 1. */
export function bidStrength(hand: readonly Card[], trump: Suit, ctx: BidContext): number {
  if (ctx.round === 2) return handValue(hand, trump);
  if (ctx.seat === ctx.dealer) {
    const six = [...hand, ctx.upcard];
    const discard = bestDiscard(six, trump);
    return handValue(
      six.filter((c) => c !== discard),
      trump,
    );
  }
  const upcard = 0.5 * cardValue(ctx.upcard, trump);
  return handValue(hand, trump) + (partnerOf(ctx.seat) === ctx.dealer ? upcard : -upcard);
}

export const CALL_ROUND_1 = 7;
export const CALL_ROUND_2 = 6.5;
export const GO_ALONE = 10.5;
const SOFTNESS = 0.8;

const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));

/** Round-2 suits this seat may name. */
const round2Suits = (upcard: Card) => SUITS.filter((s) => s !== upcard.suit);

/**
 * How likely the rule-based player would be to make this bid with this hand.
 * Used to weight sampled hidden hands: a hand that would have ordered up is
 * an unlikely fit for a player who passed.
 */
export function bidLikelihood(hand: readonly Card[], entry: LoggedAction, ctx: BidContext & { stuck: boolean }): number {
  const { action } = entry;
  const call = (s: number, threshold: number) => sigmoid((s - threshold) / SOFTNESS);
  const aloneFactor = (s: number, alone: boolean) => {
    const p = sigmoid((s - GO_ALONE) / SOFTNESS);
    return alone ? p : 1 - p;
  };

  if (ctx.round === 1) {
    const s = bidStrength(hand, ctx.upcard.suit, ctx);
    if (action.type === "pass") return 1 - call(s, CALL_ROUND_1);
    if (action.type === "orderUp") return call(s, CALL_ROUND_1) * aloneFactor(s, action.alone);
    return 1;
  }

  const strengths = round2Suits(ctx.upcard).map((suit) => ({ suit, s: bidStrength(hand, suit, ctx) }));
  if (action.type === "pass") {
    return strengths.reduce((p, { s }) => p * (1 - call(s, CALL_ROUND_2)), 1);
  }
  if (action.type === "callTrump") {
    const s = strengths.find((x) => x.suit === action.suit)!.s;
    if (ctx.stuck) {
      const total = strengths.reduce((sum, x) => sum + Math.exp(x.s / SOFTNESS), 0);
      return (Math.exp(s / SOFTNESS) / total) * aloneFactor(s, action.alone);
    }
    return call(s, CALL_ROUND_2) * aloneFactor(s, action.alone);
  }
  return 1;
}

/** Comparable power of a card when nothing in particular is led: trump high, then rank. */
function looseStrength(card: Card, trump: Suit): number {
  return cardStrength(card, trump, effectiveSuit(card, trump));
}

const lowest = (cards: Card[], trump: Suit) =>
  cards.reduce((a, b) => (looseStrength(b, trump) < looseStrength(a, trump) ? b : a));

/** The rule-based player's choice for the seat to move. */
export function heuristicAction(view: PlayerView): Action {
  const { hand, seat, dealer, upcard } = view;
  switch (view.phase) {
    case "bid1": {
      const s = bidStrength(hand, upcard.suit, { seat, dealer, upcard, round: 1 });
      if (s < CALL_ROUND_1) return { type: "pass" };
      return { type: "orderUp", alone: s >= GO_ALONE };
    }
    case "bid2": {
      let best: { suit: Suit; s: number } | null = null;
      for (const suit of round2Suits(upcard)) {
        const s = bidStrength(hand, suit, { seat, dealer, upcard, round: 2 });
        if (best === null || s > best.s) best = { suit, s };
      }
      const stuck = view.rules.stickTheDealer && seat === dealer;
      if (best!.s < CALL_ROUND_2 && !stuck) return { type: "pass" };
      return { type: "callTrump", suit: best!.suit, alone: best!.s >= GO_ALONE };
    }
    case "discard":
      return { type: "discard", card: bestDiscard(hand, view.trump!) };
    case "play":
      return { type: "play", card: heuristicPlay(view) };
    case "done":
      throw new Error("The hand is over");
  }
}

function heuristicPlay(view: PlayerView): Card {
  const trump = view.trump!;
  const trick = view.trick!;
  const legal = playableCards(view.hand, trick, trump);
  const myTeam = teamOf(view.seat);

  if (trick.plays.length === 0) {
    const right = legal.find((c) => isRightBower(c, trump));
    if (right && teamOf(view.maker!) === myTeam) return right;
    const ace = legal.find((c) => c.rank === "A" && effectiveSuit(c, trump) !== trump);
    if (ace) return ace;
    return lowest(legal, trump);
  }

  const led = effectiveSuit(trick.plays[0]!.card, trump);
  const winner = trickWinner(trick.plays, trump);
  const winning = trick.plays.find((p) => p.seat === winner)!.card;
  const playersInHand = view.sittingOut === null ? 4 : 3;
  const last = trick.plays.length === playersInHand - 1;
  const partnerWinning = teamOf(winner) === myTeam;
  const partnerSafe = partnerWinning && (last || looseStrength(winning, trump) >= 100 + RANKS.indexOf("A") || winning.rank === "A");

  if (partnerSafe) return lowest(legal, trump);
  const beaters = legal.filter((c) => cardStrength(c, trump, led) > cardStrength(winning, trump, led));
  if (beaters.length > 0 && !partnerWinning) return lowest(beaters, trump);
  return lowest(legal, trump);
}
