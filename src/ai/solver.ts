import { type Card, type Suit, RANKS, SUITS, effectiveSuit, isLeftBower, isRightBower } from "../engine/cards";
import type { HandState, Seat, Team } from "../engine/hand";

/**
 * Exact card-play solver for one deal with every hand known ("double dummy").
 * The makers try to take as many tricks as possible and the defenders as few.
 * Cards are numbered 0-23 and each hand is a bitmask.
 */

export const cardIndex = (card: Card): number => SUITS.indexOf(card.suit) * 6 + RANKS.indexOf(card.rank);
export const cardFromIndex = (i: number): Card => ({ suit: SUITS[(i / 6) | 0]!, rank: RANKS[i % 6]! });

interface TrumpTables {
  readonly trump: number;
  /** Effective suit index of each card. */
  readonly eff: Int8Array;
  /** Trump cards 100+ (bowers 199-200); other cards their rank 0-5. */
  readonly power: Int16Array;
  /** Cards of each effective suit. */
  readonly suitMask: readonly number[];
  /** Cards of each effective suit, strongest first. */
  readonly order: readonly (readonly number[])[];
}

const tableCache = new Map<Suit, TrumpTables>();

function tablesFor(trump: Suit): TrumpTables {
  let t = tableCache.get(trump);
  if (t) return t;
  const eff = new Int8Array(24);
  const power = new Int16Array(24);
  const suitMask = [0, 0, 0, 0];
  for (let i = 0; i < 24; i++) {
    const card = cardFromIndex(i);
    const suit = SUITS.indexOf(effectiveSuit(card, trump));
    eff[i] = suit;
    suitMask[suit]! |= 1 << i;
    if (isRightBower(card, trump)) power[i] = 200;
    else if (isLeftBower(card, trump)) power[i] = 199;
    else if (card.suit === trump) power[i] = 100 + (i % 6);
    else power[i] = i % 6;
  }
  const order = [0, 1, 2, 3].map((s) =>
    Array.from({ length: 24 }, (_, i) => i)
      .filter((i) => eff[i] === s)
      .sort((a, b) => power[b]! - power[a]!),
  );
  t = { trump: SUITS.indexOf(trump), eff, power, suitMask, order };
  tableCache.set(trump, t);
  return t;
}

function popcount(x: number): number {
  x -= (x >>> 1) & 0x55555555;
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

export interface Position {
  readonly trump: Suit;
  /** Card masks indexed by seat. */
  readonly hands: readonly number[];
  readonly leader: Seat;
  /** Cards played so far in the current trick, in order from the leader. */
  readonly trickCards: readonly number[];
  readonly sittingOut: Seat | null;
  readonly makers: Team;
}

export class DoubleDummy {
  private readonly t: TrumpTables;
  private readonly hands: number[];
  private readonly makers: number;
  private readonly sittingOut: number;
  private readonly players: number;
  /** Bounds for positions at a trick boundary, keyed by two numbers that pack the four hands and the leader. */
  private readonly memo = new Map<number, Map<number, number>>();
  /** Search nodes visited, for benchmarking. */
  nodes = 0;

  constructor(trump: Suit, sittingOut: Seat | null, makers: Team) {
    this.t = tablesFor(trump);
    this.hands = [0, 0, 0, 0];
    this.makers = makers;
    this.sittingOut = sittingOut ?? -1;
    this.players = sittingOut === null ? 4 : 3;
  }

  /**
   * Tricks the makers take from the current trick to the end of the hand,
   * for each card the player to move could play. Equal cards get equal values.
   */
  evaluateMoves(pos: Position): Map<number, number> {
    const root = this.load(pos);
    const results = new Map<number, number>();
    const hand = this.hands[root.seat]!;
    let legal = hand;
    if (root.k > 0) {
      const follow = hand & this.t.suitMask[root.led]!;
      if (follow) legal = follow;
    }
    for (let c = 0; c < 24; c++) {
      if (!(legal & (1 << c))) continue;
      results.set(c, this.playCard(root.seat, root.k, root.led, root.bestSeat, root.bestPower, root.trickMask, c, -1, 6));
    }
    return results;
  }

  /** Tricks the makers take from the current trick on, with best play by everyone. */
  solve(pos: Position): number {
    const root = this.load(pos);
    return this.rec(root.seat, root.k, root.led, root.bestSeat, root.bestPower, root.trickMask, -1, 6);
  }

  private load(pos: Position) {
    if (tablesFor(pos.trump) !== this.t) throw new Error("Position trump doesn't match the solver");
    for (let s = 0; s < 4; s++) this.hands[s] = pos.hands[s]!;
    let seat: number = pos.leader;
    let led = -1;
    let bestSeat = -1;
    let bestPower = -1;
    let trickMask = 0;
    pos.trickCards.forEach((c, k) => {
      if (k === 0) led = this.t.eff[c]!;
      const p = this.strength(c, led);
      if (k === 0 || p > bestPower) {
        bestSeat = seat;
        bestPower = p;
      }
      trickMask |= 1 << c;
      seat = this.next(seat);
    });
    return { seat, k: pos.trickCards.length, led, bestSeat, bestPower, trickMask };
  }

  private next(seat: number): number {
    const n = (seat + 1) & 3;
    return n === this.sittingOut ? (n + 1) & 3 : n;
  }

  private strength(c: number, led: number): number {
    const e = this.t.eff[c]!;
    return e === this.t.trump || e === led ? this.t.power[c]! : -1;
  }

  /** Searches from a trick boundary, remembering results for positions seen before. */
  private boundary(leader: number, alpha: number, beta: number): number {
    const remaining = popcount(this.hands[leader]!);
    if (remaining === 0) return 0;
    const h = this.hands;
    // Each hand is a 24-bit mask, so two hands (and the leader) fit exactly in one number.
    const keyA = h[0]! + h[1]! * 0x1000000;
    const keyB = h[2]! + h[3]! * 0x1000000 + leader * 0x1000000000000;
    let inner = this.memo.get(keyA);
    if (!inner) this.memo.set(keyA, (inner = new Map()));
    let lo = 0;
    let hi = remaining;
    const entry = inner.get(keyB);
    if (entry !== undefined) {
      lo = entry >> 4;
      hi = entry & 15;
    }
    if (lo === hi || lo >= beta) return lo;
    if (hi <= alpha) return hi;
    const a = Math.max(alpha, lo);
    const b = Math.min(beta, hi);
    const v = this.rec(leader, 0, -1, -1, -1, 0, a, b);
    if (v <= a) hi = Math.min(hi, v);
    else if (v >= b) lo = Math.max(lo, v);
    else lo = hi = v;
    inner.set(keyB, (lo << 4) | hi);
    return v;
  }

  /** Alpha-beta search inside a trick; returns makers' tricks from this trick on. */
  private rec(seat: number, k: number, led: number, bestSeat: number, bestPower: number, trickMask: number, alpha: number, beta: number): number {
    this.nodes++;
    const t = this.t;
    const hand = this.hands[seat]!;
    let legal = hand;
    if (k > 0) {
      const follow = hand & t.suitMask[led]!;
      if (follow) legal = follow;
    }
    let others = 0;
    for (let s = 0; s < 4; s++) if (s !== seat && s !== this.sittingOut) others |= this.hands[s]!;

    const maximizing = (seat & 1) === this.makers;
    let best = maximizing ? -1 : 99;
    for (let suit = 0; suit < 4; suit++) {
      if (!(legal & t.suitMask[suit]!)) continue;
      // Cards with nothing between them except cards already gone are interchangeable: try one.
      let prevMine = false;
      for (const c of t.order[suit]!) {
        const bit = 1 << c;
        if (legal & bit) {
          if (prevMine) continue;
          prevMine = true;
          const v = this.playCard(seat, k, led, bestSeat, bestPower, trickMask, c, alpha, beta);
          if (maximizing) {
            if (v > best) best = v;
            if (best > alpha) alpha = best;
          } else {
            if (v < best) best = v;
            if (best < beta) beta = best;
          }
          if (alpha >= beta) return best;
        } else if (others & bit || trickMask & bit) {
          prevMine = false;
        }
      }
    }
    return best;
  }

  private playCard(seat: number, k: number, led: number, bestSeat: number, bestPower: number, trickMask: number, c: number, alpha: number, beta: number): number {
    const bit = 1 << c;
    this.hands[seat]! ^= bit;
    const newLed = k === 0 ? this.t.eff[c]! : led;
    const p = this.strength(c, newLed);
    if (k === 0 || p > bestPower) {
      bestSeat = seat;
      bestPower = p;
    }
    let v: number;
    if (k + 1 === this.players) {
      const win = (bestSeat & 1) === this.makers ? 1 : 0;
      v = win + this.boundary(bestSeat, alpha - win, beta - win);
    } else {
      v = this.rec(this.next(seat), k + 1, newLed, bestSeat, bestPower, trickMask | bit, alpha, beta);
    }
    this.hands[seat]! |= bit;
    return v;
  }
}

/** The solver's view of a hand in the play phase. */
export function positionOf(state: HandState): Position {
  if (state.phase !== "play") throw new Error("Positions exist only during play");
  return {
    trump: state.trump!,
    hands: state.hands.map((h) => h.reduce((m, c) => m | (1 << cardIndex(c)), 0)),
    leader: state.trick!.leader,
    trickCards: state.trick!.plays.map((p) => cardIndex(p.card)),
    sittingOut: state.sittingOut,
    makers: (state.maker! % 2) as Team,
  };
}

/** Tricks the makers have already won this hand. */
export function makerTricksSoFar(state: HandState): number {
  const makers = state.maker! % 2;
  return state.tricks.filter((t) => t.winner! % 2 === makers).length;
}

/** Hand points from one team's point of view, given the makers' final trick count. */
export function teamPoints(makerTricks: number, alone: boolean, makers: Team, team: Team): number {
  const points = makerTricks < 3 ? -2 : makerTricks < 5 ? 1 : alone ? 4 : 2;
  return makers === team ? points : -points;
}
