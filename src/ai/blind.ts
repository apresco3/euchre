import { type Card, type Suit, SUITS, cardStrength, effectiveSuit } from "../engine/cards";
import { type HandState, type Seat, nextSeat, teamOf } from "../engine/hand";
import { cardIndex } from "./solver";

/**
 * A hand played out quickly by players who can't see each other's cards.
 *
 * The solver (solver.ts) has defenders who always know which card to keep,
 * so to it a loser led first and a loser led last come to the same. At a
 * table they don't: nobody knows what the caller has left, and after three
 * rounds of trump and an ace the last card is often one nobody kept a
 * better one for. Here the caller leads trump from the top, then side cards
 * from the top, and everyone else follows the usual rules: win a trick as
 * cheaply as possible unless partner has it, else give up the lowest card,
 * a side card before a trump.
 */

interface Tables {
  /** Effective suit of each card (cardIndex). */
  readonly suit: Int8Array;
  readonly trump: number;
  /** Trump above everything, then by rank. */
  readonly power: Int16Array;
}
const cache = new Map<Suit, Tables>();
function tablesFor(trump: Suit): Tables {
  let t = cache.get(trump);
  if (t) return t;
  const suit = new Int8Array(24);
  const power = new Int16Array(24);
  for (const s of SUITS)
    for (const rank of ["9", "10", "J", "Q", "K", "A"] as const) {
      const card: Card = { suit: s, rank };
      const own = effectiveSuit(card, trump);
      suit[cardIndex(card)] = SUITS.indexOf(own);
      power[cardIndex(card)] = cardStrength(card, trump, own);
    }
  t = { suit, power, trump: SUITS.indexOf(trump) };
  cache.set(trump, t);
  return t;
}

/** Tricks the makers have at the end if `card` is played now and the rest goes by the rules above. */
export function blindTricks(s: HandState, card: Card): number {
  const { suit, power, trump } = tablesFor(s.trump!);
  const hands = s.hands.map((h) => h.map(cardIndex));
  const makers = teamOf(s.maker!);
  let tricks = s.tricks.reduce((n, t) => n + (teamOf(t.winner!) === makers ? 1 : 0), 0);
  let left = 5 - s.tricks.length;
  const players = s.sittingOut === null ? 4 : 3;
  let seat = s.turn;
  let played = 0;
  let led = -1;
  let best = -1;
  let winner: Seat = s.trick!.leader;
  const put = (who: Seat, c: number) => {
    if (played === 0) led = suit[c]!;
    const worth = suit[c] === led || suit[c] === trump ? power[c]! : -1;
    if (worth > best) {
      best = worth;
      winner = who;
    }
    played++;
  };
  for (const p of s.trick!.plays) put(p.seat, cardIndex(p.card));
  let first = cardIndex(card);
  while (left > 0) {
    const hand = hands[seat]!;
    let at = 0;
    if (first >= 0) {
      at = hand.indexOf(first);
      first = -1;
    } else if (played === 0) {
      // Leading: the makers from the top; the defenders their best side card.
      const making = teamOf(seat) === makers;
      const rate = (c: number) => (making || suit[c] !== trump ? power[c]! : -power[c]!);
      for (let i = 1; i < hand.length; i++) if (rate(hand[i]!) > rate(hand[at]!)) at = i;
    } else {
      const follows = hand.some((c) => suit[c] === led);
      const partner = teamOf(winner) === teamOf(seat);
      let low = -1;
      let win = -1;
      for (let i = 0; i < hand.length; i++) {
        const c = hand[i]!;
        if (follows && suit[c] !== led) continue;
        if (low < 0 || power[c]! < power[hand[low]!]!) low = i;
        if ((suit[c] === led || suit[c] === trump) && power[c]! > best && (win < 0 || power[c]! < power[hand[win]!]!)) win = i;
      }
      at = win >= 0 && !partner ? win : low;
    }
    const c = hand[at]!;
    hand[at] = hand[hand.length - 1]!;
    hand.pop();
    put(seat, c);
    if (played === players) {
      if (teamOf(winner) === makers) tricks++;
      left--;
      seat = winner;
      played = 0;
      best = -1;
    } else {
      seat = nextSeat(seat);
      if (seat === s.sittingOut) seat = nextSeat(seat);
    }
  }
  return tricks;
}
