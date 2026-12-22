import {
  type Card,
  type Suit,
  RANKS,
  SUITS,
  cardStrength,
  sameColorSuit,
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
  return valueWithout(cards, trump, null);
}

const SUIT_BIT: Record<Suit, number> = { spades: 1, hearts: 2, clubs: 4, diamonds: 8 };
/** Suits in a set of SUIT_BITs. */
const SUIT_COUNT = [0, 1, 1, 2, 1, 2, 2, 3, 1, 2, 2, 3, 2, 3, 3, 4];

/** handValue of the cards other than `skip`. */
function valueWithout(cards: readonly Card[], trump: Suit, skip: Card | null): number {
  let total = 0;
  let trumps = 0;
  let offSuits = 0;
  for (const card of cards) {
    if (card === skip) continue;
    total += cardValue(card, trump);
    const suit = effectiveSuit(card, trump);
    if (suit === trump) trumps++;
    else offSuits |= SUIT_BIT[suit];
  }
  if (trumps >= 2) total += 0.5 * (3 - SUIT_COUNT[offSuits]!);
  return total;
}

/** The card a dealer holding six cards should throw away. */
export function bestDiscard(cards: readonly Card[], trump: Suit): Card {
  return discardChoice(cards, trump).card;
}

/** That card, and what the hand is worth without it. */
function discardChoice(cards: readonly Card[], trump: Suit): { card: Card; value: number } {
  let best = cards[0]!;
  let bestValue = -Infinity;
  for (const card of cards) {
    const value = valueWithout(cards, trump, card);
    if (value > bestValue) {
      bestValue = value;
      best = card;
    }
  }
  return { card: best, value: bestValue };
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
    return discardChoice([...hand, ctx.upcard], trump).value;
  }
  const upcard = 0.5 * cardValue(ctx.upcard, trump);
  return handValue(hand, trump) + (partnerOf(ctx.seat) === ctx.dealer ? upcard : -upcard);
}

export const CALL_ROUND_1 = 7;
export const CALL_ROUND_2 = 6.5;
export const GO_ALONE = 10.5;

/** Where a seat bids relative to the dealer: 0 is first to speak (left of the dealer), 3 is the dealer. */
export const bidPosition = (seat: Seat, dealer: Seat): number => (seat - dealer + 3) % 4;

/**
 * How the table's search bots bid, summed up as hand-strength cut-offs by
 * round and position. They call lighter than the plain rule-based player
 * above (who waits for 7 whatever the seat): the dealer picks up on 5.5,
 * and in round 2 most hands with anything in a suit get named. Fitted to the bots' own bids by `RUN=bid-model npm run arena`:
 * `call` is the strength at which a bot is as likely to call as to pass,
 * `soft` how gradual the switch is, and `floor` the strength under which a
 * bot practically never calls.
 */
export const BOT_BIDDING = {
  round1: [
    { call: 7.0, soft: 0.7, floor: 3.9 },
    { call: 6.0, soft: 0.6, floor: 3.7 },
    { call: 6.2, soft: 0.4, floor: 4.5 },
    { call: 5.5, soft: 0.5, floor: 4.0 },
  ],
  round2: [
    { call: 3.8, soft: 1.3, floor: 1.5 },
    { call: 4.0, soft: 1.2, floor: 2.4 },
    { call: 4.5, soft: 1.2, floor: 2.5 },
    // The dealer in round 2 is usually stuck; these apply when stick the dealer is off.
    { call: 4.5, soft: 1.0, floor: 2.5 },
  ],
  alone: 8.2,
  aloneSoft: 0.6,
} as const;

/**
 * Round 2 again, with the suit taken into account. The bots have found the
 * old rule for themselves: against the dealer (first and third to speak)
 * they name "next", the suit of the turned-down card's colour, on much
 * less, since the dealer's side passing says they lack its bowers; the
 * dealer's partner names next only on much more and prefers the other
 * colour. `next` is added to the strength of the next suit before the
 * cut-off applies. With it the model says who is likely to hold what after
 * a passed-out round far better (see `RUN=bid-model npm run arena`). The
 * review and the Expert bots deal the hidden cards with it; the Strong bots
 * keep the plain summary above.
 */
export const BOT_BIDDING_BY_SUIT = [
  { call: 5.1, soft: 1.1, next: 1.75 },
  { call: 3.5, soft: 1.1, next: -1.5 },
  { call: 3.9, soft: 1.8, next: 1.75 },
  // The dealer in round 2 is usually stuck; unfitted.
  { call: 4.5, soft: 1.0, next: 0 },
] as const;

/**
 * Whose bidding a bid is read as: the Expert bots' (the default), the
 * Strong bots' (the same lines, a little less sharply kept, since they bid
 * on fewer deals) or the Casual bots', who count their hand their own way
 * (casualStrength) and call at a line that is the same in every seat.
 */
export type BidStyle = "expert" | "strong" | "casual";

/**
 * How much more gradual the Strong bots' switch from pass to call is than
 * the Experts'. Fitted with `RUN=bid-model WHO=strong` (8,000 deals): the
 * Strong bots call at the Experts' lines to within 0.1 in round 1 (7.0,
 * 5.9, 6.2, 5.4 by position) with `soft` 0.8, 0.6, 0.5, 0.6 against the
 * 0.7, 0.6, 0.4, 0.5 above.
 */
const STRONG_SOFTER = 1.1;

/**
 * The Casual bots' bidding. They count their hand the way people who play
 * by feel do, and call when the count reaches a line that moves up or down
 * by up to `jitter` from one bid to the next (some hands they fancy, some
 * they don't). The count (casualStrength) has the usual faults: an ace or
 * king outside trump is taken for more than it is worth (`ace`, `king`
 * are added to each), so they call on two small trumps and "two sure
 * aces"; and unless they are the dealer they count only their own five
 * cards, forgetting that ordering up hands the turned-up card to the
 * dealer (`upcard` is the share of its worth they do count: 0 is none of
 * it, 1 what the rule-based player counts). They go alone only on a monster.
 */
export const CASUAL_BIDDING = { round1: 6.0, round2: 5.0, alone: 10, jitter: 1, ace: 0.4, king: 0.2, upcard: 0 };

/** A hand's strength with `trump` as a Casual bot counts it. */
export function casualStrength(hand: readonly Card[], trump: Suit, ctx: BidContext): number {
  let side = 0;
  const cards = ctx.round === 1 && ctx.seat === ctx.dealer ? keptAfterDiscard([...hand, ctx.upcard], trump) : hand;
  for (const card of cards) {
    if (effectiveSuit(card, trump) === trump) continue;
    if (card.rank === "A") side += CASUAL_BIDDING.ace;
    else if (card.rank === "K") side += CASUAL_BIDDING.king;
  }
  if (ctx.round === 2 || ctx.seat === ctx.dealer) return bidStrength(hand, trump, ctx) + side;
  const upcard = 0.5 * cardValue(ctx.upcard, trump) * CASUAL_BIDDING.upcard;
  return handValue(hand, trump) + side + (partnerOf(ctx.seat) === ctx.dealer ? upcard : -upcard);
}

function keptAfterDiscard(cards: readonly Card[], trump: Suit): Card[] {
  const thrown = bestDiscard(cards, trump);
  return cards.filter((c) => c !== thrown);
}

/** A Casual bot's bid; `rng` moves its calling line for this bid. */
export function casualBid(view: PlayerView, rng: () => number): Action {
  const shift = (2 * rng() - 1) * CASUAL_BIDDING.jitter;
  if (view.phase !== "bid1" && view.phase !== "bid2") return heuristicAction(view);
  return ruleBid(view, CASUAL_BIDDING.round1 + shift, CASUAL_BIDDING.round2 + shift, CASUAL_BIDDING.alone, casualStrength);
}

/** The suit of the same colour as `suit`: the one whose jack is its left bower. */
export const nextSuit = (suit: Suit): Suit => sameColorSuit(suit);

const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));

/** Round-2 suits this seat may name. */
const round2Suits = (upcard: Card) => SUITS.filter((s) => s !== upcard.suit);

const cutoffs = (ctx: BidContext) => (ctx.round === 1 ? BOT_BIDDING.round1 : BOT_BIDDING.round2)[bidPosition(ctx.seat, ctx.dealer)]!;

/**
 * How likely a table bot would be to make this bid with this hand.
 * Used to weight sampled hidden hands: a hand that would have ordered up is
 * an unlikely fit for a player who passed. `bySuit` reads round 2 with
 * BOT_BIDDING_BY_SUIT.
 */
export function bidLikelihood(hand: readonly Card[], entry: LoggedAction, ctx: BidContext & { stuck: boolean; bySuit?: boolean; style?: BidStyle; holding?: HoldingTable }): number {
  const { action } = entry;
  const position = bidPosition(ctx.seat, ctx.dealer);
  const casual = ctx.style === "casual";
  const strength = casual ? casualStrength : bidStrength;
  const bySuit = ctx.round === 2 && ctx.bySuit && !casual ? BOT_BIDDING_BY_SUIT[position]! : null;
  const { call: threshold, soft } = bySuit ?? cutoffs(ctx);
  const wide = ctx.style === "strong" ? STRONG_SOFTER : 1;
  // The Casual bots call when a count of the hand reaches a line that wanders evenly within `jitter` of its usual place.
  const casualLine = ctx.round === 1 ? CASUAL_BIDDING.round1 : CASUAL_BIDDING.round2;
  const call = (s: number) => (casual ? Math.min(1, Math.max(0, (s - casualLine + CASUAL_BIDDING.jitter) / (2 * CASUAL_BIDDING.jitter))) : sigmoid((s - threshold) / (soft * wide)));
  const aloneFactor = (s: number, alone: boolean) => {
    const p = casual ? sigmoid((s - CASUAL_BIDDING.alone) / 0.3) : sigmoid((s - BOT_BIDDING.alone) / BOT_BIDDING.aloneSoft);
    return alone ? p : 1 - p;
  };

  if (ctx.round === 1) {
    if (action.type !== "pass" && action.type !== "orderUp") return 1;
    const s = strength(hand, ctx.upcard.suit, ctx);
    // What the seat holds in the turned-up suit says more than the one number does (see HoldingTable).
    const fit = casual ? undefined : ctx.holding?.[position]?.[holdingKey(hand, ctx.upcard)];
    if (!fit) return action.type === "pass" ? 1 - call(s) : call(s) * aloneFactor(s, action.alone);
    // A holding seen often speaks for itself: its own pass rate, with the corrected cut-offs counting for HOLDING_PRIOR hands.
    const [passFactor, orderFactor, passRate, hands] = fit as [number, number, number, number];
    const blend = (rate: number, model: number) => (hands * rate + HOLDING_PRIOR * Math.min(1, model)) / (hands + HOLDING_PRIOR);
    if (action.type === "pass") return blend(passRate, (1 - call(s)) * passFactor);
    return blend(1 - passRate, call(s) * orderFactor) * aloneFactor(s, action.alone);
  }
  if (action.type !== "pass" && action.type !== "callTrump") return 1;

  const next = nextSuit(ctx.upcard.suit);
  // `s` is what the decision to call goes by; going alone goes by the cards themselves (`raw`).
  let top = -Infinity;
  let total = 0;
  let named = 0;
  let namedRaw = 0;
  for (const suit of SUITS) {
    if (suit === ctx.upcard.suit) continue;
    const raw = strength(hand, suit, ctx);
    const s = raw + (bySuit && suit === next ? bySuit.next : 0);
    if (action.type === "pass") {
      if (s > top) top = s;
      continue;
    }
    total += Math.exp(s / SUIT_SOFTNESS);
    if (suit === action.suit) {
      named = s;
      namedRaw = raw;
    }
  }
  // A bot passes when even its best suit isn't worth a call.
  if (action.type === "pass") return 1 - call(top);
  // Of the suits it could name, a bot nearly always names its strongest.
  const suitShare = Math.exp(named / SUIT_SOFTNESS) / total;
  return (ctx.stuck ? 1 : call(named)) * suitShare * aloneFactor(namedRaw, action.alone);
}

const SUIT_SOFTNESS = 0.8;
const HOLDING_PRIOR = 40;

/**
 * A correction to the round-1 reading, by what a seat holds in the
 * turned-up suit. The strength cut-offs above sum a hand up in one number,
 * and that is too soft about the cards that decide a round-1 bid: a dealer
 * who turns a suit down very often holds none of it, and a dealer's partner
 * who passes seldom holds its jack. For each place in the bidding (0 first
 * to act … 3 the dealer) and each holding (holdingKey), the table gives,
 * counted from the Expert bots' own bids: how much more or less often than
 * the cut-offs say such a hand passes, and orders up; the share of such
 * hands that passed; and how many were seen. A holding seen hundreds of
 * times is read by its own pass rate, a rare one by the corrected cut-offs
 * (inside a holding the cut-offs can point the wrong way: a dealer with the
 * left bower alone turns the suit down nine times in ten whatever aces
 * come with it). It is
 * handed in by whoever deals the hidden cards (BidTrust.holding); left out,
 * the cut-offs stand alone. src/ai/holding.ts holds the fitted table and
 * scripts/lab/reading.ts makes it.
 */
export type HoldingTable = readonly Readonly<Record<string, readonly number[]>>[];

/**
 * What a hand holds in the turned-up suit, as a key: J when a jack is
 * turned up and H for an ace or king (what goes to the dealer matters as
 * much as what is held), then how many cards of the suit (its left bower counted, 3
 * for three or more), then R, L, A for its right bower, left bower and ace.
 */
export function holdingKey(hand: readonly Card[], upcard: Card): string {
  const trump = upcard.suit;
  let count = 0;
  let marks = 0;
  for (const card of hand) {
    if (effectiveSuit(card, trump) !== trump) continue;
    count++;
    if (card.rank === "J") marks |= card.suit === trump ? 1 : 2;
    else if (card.rank === "A") marks |= 4;
  }
  return (upcard.rank === "J" ? "J" : upcard.rank === "A" || upcard.rank === "K" ? "H" : "") + Math.min(count, 3) + (marks & 1 ? "R" : "") + (marks & 2 ? "L" : "") + (marks & 4 ? "A" : "");
}

/**
 * True when the hand is so far from a call that a table bot passes without
 * thinking: lets playouts skip a search for the many hopeless hands.
 */
export function quickPass(view: PlayerView): boolean {
  const { hand, seat, dealer, upcard } = view;
  if (view.phase === "bid1") {
    const ctx = { seat, dealer, upcard, round: 1 } as const;
    return bidStrength(hand, upcard.suit, ctx) < cutoffs(ctx).floor;
  }
  if (view.phase !== "bid2" || (view.rules.stickTheDealer && seat === dealer)) return false;
  const ctx = { seat, dealer, upcard, round: 2 } as const;
  return round2Suits(upcard).every((suit) => bidStrength(hand, suit, ctx) < cutoffs(ctx).floor);
}

/**
 * Bids a table bot could plausibly make with this hand: lets playouts score
 * only those. Leaves out going alone on hands far too weak for it and, in
 * round 2, suits well behind the hand's best.
 */
export function plausibleBid(view: PlayerView): (action: Action) => boolean {
  const { hand, seat, dealer, upcard } = view;
  const round = view.phase === "bid1" ? 1 : 2;
  const ctx = { seat, dealer, upcard, round } as const;
  const strength = new Map<Suit, number>();
  for (const suit of round === 1 ? [upcard.suit] : round2Suits(upcard)) strength.set(suit, bidStrength(hand, suit, ctx));
  const top = Math.max(...strength.values());
  return (action) => {
    if (action.type !== "orderUp" && action.type !== "callTrump") return true;
    const s = strength.get(action.type === "orderUp" ? upcard.suit : action.suit)!;
    if (action.alone && s < ALONE_FLOOR) return false;
    return s >= top - SUIT_WINDOW;
  };
}
/** No bot went alone below this strength in the fitting data. */
const ALONE_FLOOR = 5.7;
/** Bots named a suit this far behind their strongest only a handful of times. */
const SUIT_WINDOW = 1.5;

/** Comparable power of a card when nothing in particular is led: trump high, then rank. */
function looseStrength(card: Card, trump: Suit): number {
  return cardStrength(card, trump, effectiveSuit(card, trump));
}

const lowest = (cards: Card[], trump: Suit) =>
  cards.reduce((a, b) => (looseStrength(b, trump) < looseStrength(a, trump) ? b : a));

/** The rule-based player's choice for the seat to move. */
export function heuristicAction(view: PlayerView): Action {
  return ruleAction(view, CALL_ROUND_1, CALL_ROUND_2, GO_ALONE);
}

/**
 * A fast guess at a table bot's move: the rule-based player, but bidding at
 * the bots' own cut-offs. The search uses it to fill in bids still to come.
 */
export function botLikeAction(view: PlayerView): Action {
  if (view.phase !== "bid1" && view.phase !== "bid2") return heuristicAction(view);
  const position = bidPosition(view.seat, view.dealer);
  return ruleAction(view, BOT_BIDDING.round1[position]!.call, BOT_BIDDING.round2[position]!.call, BOT_BIDDING.alone);
}

/** The same, with round 2 bid suit by suit (BOT_BIDDING_BY_SUIT): "next" named on less against the dealer, on more by the dealer's partner. */
export function botLikeActionBySuit(view: PlayerView): Action {
  if (view.phase !== "bid2") return botLikeAction(view);
  const { hand, seat, dealer, upcard } = view;
  const model = BOT_BIDDING_BY_SUIT[bidPosition(seat, dealer)]!;
  const next = nextSuit(upcard.suit);
  let best: { suit: Suit; s: number; raw: number } | null = null;
  for (const suit of round2Suits(upcard)) {
    const raw = bidStrength(hand, suit, { seat, dealer, upcard, round: 2 });
    const s = raw + (suit === next ? model.next : 0);
    if (best === null || s > best.s) best = { suit, s, raw };
  }
  const stuck = view.rules.stickTheDealer && seat === dealer;
  if (best!.s < model.call && !stuck) return { type: "pass" };
  return { type: "callTrump", suit: best!.suit, alone: best!.raw >= BOT_BIDDING.alone };
}

type Strength = (hand: readonly Card[], trump: Suit, ctx: BidContext) => number;

/** A bid by counting the hand against a line. */
function ruleBid(view: PlayerView, callRound1: number, callRound2: number, goAlone: number, strength: Strength = bidStrength): Action {
  const { hand, seat, dealer, upcard } = view;
  if (view.phase === "bid1") {
    const s = strength(hand, upcard.suit, { seat, dealer, upcard, round: 1 });
    if (s < callRound1) return { type: "pass" };
    return { type: "orderUp", alone: s >= goAlone };
  }
  let best: { suit: Suit; s: number } | null = null;
  for (const suit of round2Suits(upcard)) {
    const s = strength(hand, suit, { seat, dealer, upcard, round: 2 });
    if (best === null || s > best.s) best = { suit, s };
  }
  const stuck = view.rules.stickTheDealer && seat === dealer;
  if (best!.s < callRound2 && !stuck) return { type: "pass" };
  return { type: "callTrump", suit: best!.suit, alone: best!.s >= goAlone };
}

function ruleAction(view: PlayerView, callRound1: number, callRound2: number, goAlone: number): Action {
  const { hand } = view;
  switch (view.phase) {
    case "bid1":
    case "bid2":
      return ruleBid(view, callRound1, callRound2, goAlone);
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
