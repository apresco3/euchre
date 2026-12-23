import { type Card, type Suit, SUITS, effectiveSuit, sameColorSuit } from "../engine/cards";
import { type Action, type HandState, SEATS, type Seat, nextSeat, partnerOf, teamOf } from "../engine/hand";
import type { PlayerView } from "../engine/view";
import { ALONE_FROM_FACE_UP, BID_WEIGHTS, FROM_FACE_UP, type HonestWeights } from "./bidWeights";
import { bestDiscard, bidPosition, handValue } from "./heuristic";

/**
 * Two quick models the search leans on when it scores a bid, both fitted by
 * scripts/lab/bidfit.ts (the numbers are in bidWeights.ts):
 *
 * - `modelBid`: how the table bots bid, card by card. The search uses it for
 *   the bids still to come after the one being scored.
 * - `honestResult`: what a hand solved face up really comes to when nobody
 *   sees the other hands.
 */

const RANK_SLOT: Record<string, number> = { A: 3, K: 4, Q: 5, "10": 6, "9": 6 };
/** How many numbers describe a hand with a suit as trump (bidFeatures). */
export const BID_FEATURES = 18;

/**
 * A hand with `trump` as trump, as numbers: 0 always 1; 1 to 6 the right,
 * the left, the ace, king, queen (1 where held), and how many of the ten and
 * nine; 7 and 8 off-suit aces and kings; 9 and 10 whether it has a third and a fourth
 * trump; 11 side suits it is out of, with two trump or more; 12 one trump or
 * none. Round 1: 13 to 16 whether a jack, ace, king or queen is turned up (it
 * goes to the dealer). Round 2: 13 whether this is the turned-down suit's
 * colour ("next"), 14 the same with a jack turned down, 15 and 16 unused.
 * 17 off-suit aces with three trump or more.
 */
export function bidFeatures(cards: readonly Card[], trump: Suit, upcard: Card, round: 1 | 2, out: Float64Array): void {
  out.fill(0);
  out[0] = 1;
  let trumps = 0;
  let aces = 0;
  let held = 0;
  for (const card of cards) {
    const suit = effectiveSuit(card, trump);
    if (suit === trump) {
      trumps++;
      if (card.rank === "J") out[card.suit === trump ? 1 : 2] = 1;
      else out[RANK_SLOT[card.rank]!]!++;
      continue;
    }
    held |= 1 << SUITS.indexOf(suit);
    if (card.rank === "A") aces++;
    else if (card.rank === "K") out[8]!++;
  }
  out[7] = aces;
  if (trumps >= 3) out[9] = 1;
  if (trumps >= 4) out[10] = 1;
  if (trumps >= 2) for (const s of SUITS) if (s !== trump && !(held & (1 << SUITS.indexOf(s)))) out[11]!++;
  if (trumps <= 1) out[12] = 1;
  if (round === 1) {
    const slot = upcard.rank === "J" ? 13 : upcard.rank === "A" ? 14 : upcard.rank === "K" ? 15 : upcard.rank === "Q" ? 16 : 0;
    if (slot) out[slot] = 1;
  } else if (trump === sameColorSuit(upcard.suit)) {
    out[13] = 1;
    if (upcard.rank === "J") out[14] = 1;
  }
  if (trumps >= 3) out[17] = aces;
}

const scratch = new Float64Array(BID_FEATURES);
const dot = (w: readonly number[], x: Float64Array) => {
  let sum = 0;
  for (let i = 0; i < BID_FEATURES; i++) sum += w[i]! * x[i]!;
  return sum;
};

/** The five cards a seat would play the hand with, if `trump` were named now. */
export const playingHand = (hand: readonly Card[], seat: Seat, dealer: Seat, upcard: Card, round: 1 | 2): readonly Card[] => {
  if (round === 2 || seat !== dealer) return hand;
  const six = [...hand, upcard];
  const thrown = bestDiscard(six, upcard.suit);
  return six.filter((c) => c !== thrown);
};

/**
 * How a table of other players bids where it is not as our own bots do: for each round and place in the bidding
 * (round 1 first, 0 left of the dealer), what to add to the log-odds of a call with partner and of one alone, and
 * how much the hand counts (1 as with ours, less where their calls say less about it). Fitted by scripts/lab/field.ts.
 */
export type BidShift = readonly (readonly [partner: number, alone: number, scale: number])[];
const AS_OURS = [0, 0, 1] as const;

/** The bid a table bot most likely makes with this hand. */
export function modelBid(view: PlayerView, shift?: BidShift): Action {
  const { hand, seat, dealer, upcard } = view;
  const round = view.phase === "bid1" ? 1 : 2;
  const place = bidPosition(seat, dealer);
  const weights = BID_WEIGHTS[round === 1 ? "round1" : "round2"][place]!;
  const [more, moreAlone, scale] = shift?.[(round - 1) * 4 + place] ?? AS_OURS;
  const stuck = round === 2 && view.rules.stickTheDealer && seat === dealer;
  let best!: Action;
  let top = -Infinity;
  let calls = 0;
  const cards = playingHand(hand, seat, dealer, upcard, round);
  for (const suit of round === 1 ? [upcard.suit] : SUITS) {
    if (round === 2 && suit === upcard.suit) continue;
    bidFeatures(cards, suit, upcard, round, scratch);
    const partner = more + scale * dot(weights.partner, scratch);
    const alone = moreAlone + scale * dot(weights.alone, scratch);
    const call = Math.exp(partner) + Math.exp(alone);
    calls += call;
    if (call > top) {
      top = call;
      best = round === 1 ? { type: "orderUp", alone: alone > partner } : { type: "callTrump", suit, alone: alone > partner };
    }
  }
  // Passing weighs 1 against all the calls together.
  return calls > 1 || stuck ? best : { type: "pass" };
}

/** What a bid was made with, apart from the hand. */
export interface BidMoment {
  readonly seat: Seat;
  readonly dealer: Seat;
  readonly upcard: Card;
  readonly round: 1 | 2;
  readonly stuck: boolean;
}

/** How likely a table bot is to make this bid with this hand . */
export function modelLikelihood(hand: readonly Card[], action: Action, ctx: BidMoment, shift?: BidShift): number {
  const { seat, dealer, upcard, round, stuck } = ctx;
  const place = bidPosition(seat, dealer);
  const weights = BID_WEIGHTS[round === 1 ? "round1" : "round2"][place]!;
  const [more, moreAlone, scale] = shift?.[(round - 1) * 4 + place] ?? AS_OURS;
  const cards = playingHand(hand, seat, dealer, upcard, round);
  let sum = stuck ? 0 : 1;
  let mine = action.type === "pass" ? sum : 0;
  for (const suit of round === 1 ? [upcard.suit] : SUITS) {
    if (round === 2 && suit === upcard.suit) continue;
    bidFeatures(cards, suit, upcard, round, scratch);
    const partner = Math.exp(more + scale * dot(weights.partner, scratch));
    const alone = Math.exp(moreAlone + scale * dot(weights.alone, scratch));
    sum += partner + alone;
    if (action.type === "orderUp" || (action.type === "callTrump" && action.suit === suit)) mine = action.alone ? alone : partner;
  }
  return mine / sum;
}

/** How many numbers go into honestResult's reading of a hand (honestFeatures). */
export const HONEST_FEATURES = 17;

/**
 * What honestResult goes by: 0 always 1; 1 and 2 whether the makers are
 * euchred or take all five face up; 3 to 5 the same three again where the
 * makers have the opening lead; 6 the caller's hand, 7 the partner's, 8 and 9
 * the hands on the caller's left and right (handValue, about their averages);
 * 10 whether trump was named in round 2, and 11 that by the side with the
 * lead; 12 how much better than 8 the caller's hand is, 13 how much
 * worse than 4; 14 its off-suit aces; 15 its trump beyond
 * three, 16 its trump short of two.
 */
export function honestFeatures(s: HandState, faceUpTricks: number, x: Float64Array): void {
  const trump = s.trump!;
  const maker = s.maker!;
  const lead = teamOf(s.trick!.leader) === teamOf(maker) ? 1 : 0;
  x[0] = 1;
  x[1] = faceUpTricks < 3 ? 1 : 0;
  x[2] = faceUpTricks === 5 ? 1 : 0;
  x[3] = lead;
  x[4] = lead * x[1]!;
  x[5] = lead * x[2]!;
  x[6] = handValue(s.hands[maker]!, trump) - 6;
  x[7] = s.alone ? 0 : handValue(s.hands[partnerOf(maker)]!, trump) - 3;
  x[8] = handValue(s.hands[nextSeat(maker)]!, trump) - 3;
  x[9] = handValue(s.hands[nextSeat(partnerOf(maker))]!, trump) - 3;
  x[10] = trump === s.upcard.suit ? 0 : 1;
  x[11] = lead * x[10]!;
  x[12] = Math.max(0, x[6]! - 2);
  x[13] = Math.max(0, -2 - x[6]!);
  x[14] = 0;
  let trumps = 0;
  for (const card of s.hands[maker]!) {
    if (effectiveSuit(card, trump) === trump) trumps++;
    else if (card.rank === "A") x[14]!++;
  }
  x[15] = Math.max(0, trumps - 3);
  x[16] = Math.max(0, 2 - trumps);
}

const TRUMP_ORDER = ["A", "K", "Q", "10", "9"];
const owners = new Int8Array(7);
/**
 * The tricks trump alone makes sure of, however the cards are played. A trump loses
 * only to a higher one, and each higher one the other side holds can beat it
 * once; so a player's best j trump take at least j less the higher trump
 * against them. Three sure tricks for the makers and they can't be euchred,
 * one for a defender and there is no sweep, three and it is a euchre.
 * Gives the most sure tricks any one player has on each side.
 */
export function sureTricks(s: HandState): { making: number; defending: number } {
  const trump = s.trump!;
  owners.fill(-1);
  for (const seat of SEATS) {
    if (seat === s.sittingOut) continue;
    for (const card of s.hands[seat]!) {
      if (card.rank === "J") {
        if (card.suit === trump) owners[0] = seat;
        else if (effectiveSuit(card, trump) === trump) owners[1] = seat;
      } else if (card.suit === trump) owners[2 + TRUMP_ORDER.indexOf(card.rank)] = seat;
    }
  }
  let making = 0;
  let defending = 0;
  for (const seat of SEATS) {
    let mine = 0;
    let against = 0;
    let sure = 0;
    for (const owner of owners) {
      if (owner < 0) continue;
      if (owner === seat) sure = Math.max(sure, ++mine - against);
      else if (teamOf(owner as Seat) !== teamOf(seat)) against++;
    }
    if (teamOf(seat) === teamOf(s.maker!)) making = Math.max(making, sure);
    else defending = Math.max(defending, sure);
  }
  return { making, defending };
}

const honest = new Float64Array(HONEST_FEATURES);

/**
 * How likely the makers really are to be euchred, to take three or four, and
 * to take all five, given the tricks they take with every card face up.
 *
 * Face-up play is no fair stand-in: whoever has the opening lead always
 * finds the right one, so the side left of the dealer looks better than it
 * is, calling or defending, and the dealer's side worse. Fitted to hands the
 * bots played with only their own cards in sight.
 */
export function honestResult(s: HandState, faceUpTricks: number): readonly [euchred: number, some: number, all: number] {
  const { making, defending } = sureTricks(s);
  if (defending >= 3) return [1, 0, 0];
  honestFeatures(s, faceUpTricks, honest);
  const [e, a] = shares(s.alone ? ALONE_FROM_FACE_UP : FROM_FACE_UP, making >= 3, defending >= 1);
  if (!s.alone || making >= 3) return [e, 1 - e - a, a];
  // The two sets of numbers come from different hands, so a lone hand is held to what is sure: without partner it is euchred no less often.
  honest[7] = handValue(s.hands[partnerOf(s.maker!)]!, s.trump!) - 3;
  const least = shares(FROM_FACE_UP, false, defending >= 1)[0];
  return least <= e ? [e, 1 - e - a, a] : [least, ((1 - least) * (1 - e - a)) / (1 - e), ((1 - least) * a) / (1 - e)];
}

/** The chances of a euchre and of all five for the hand in `honest`. */
function shares(w: HonestWeights, noEuchre: boolean, noSweep: boolean): readonly [euchred: number, all: number] {
  let e = 0;
  let a = 0;
  for (let i = 0; i < HONEST_FEATURES; i++) {
    e += w.euchred[i]! * honest[i]!;
    a += w.all[i]! * honest[i]!;
  }
  e = noEuchre ? 0 : Math.exp(e);
  a = noSweep ? 0 : Math.exp(a);
  return [e / (1 + e + a), a / (1 + e + a)];
}
