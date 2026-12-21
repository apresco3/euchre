import { type Card, type Suit, RANKS, SUITS, effectiveSuit, isLeftBower, isRightBower } from "../engine/cards";
import type { HandState, Seat, Team } from "../engine/hand";

/**
 * Exact card-play solver for one deal with every hand known ("double dummy").
 * The makers try to take as many tricks as possible and the defenders as few.
 * Cards are numbered 0-23 and each hand is a bitmask.
 */

export const cardIndex = (card: Card): number => SUITS.indexOf(card.suit) * 6 + RANKS.indexOf(card.rank);
export const cardFromIndex = (i: number): Card => ({ suit: SUITS[(i / 6) | 0]!, rank: RANKS[i % 6]! });

/**
 * Inside the solver cards are renumbered for the trump suit in play: each
 * effective suit's cards sit side by side, weakest first, so "the cards
 * between these two" is a run of bits and a stronger card is a higher bit.
 */
interface TrumpTables {
  readonly trump: number;
  /** Solver number of each card (by cardIndex). */
  readonly inner: Int8Array;
  /** Effective suit index of each card, by solver number. */
  readonly eff: Int8Array;
  /** Trump cards 100+ (bowers 199-200); other cards their rank 0-5. By solver number. */
  readonly power: Int16Array;
  /** Cards of each effective suit, as solver bits. */
  readonly suitMask: readonly number[];
}

const tableCache = new Map<Suit, TrumpTables>();

function tablesFor(trump: Suit): TrumpTables {
  let t = tableCache.get(trump);
  if (t) return t;
  const suitOf = (i: number) => SUITS.indexOf(effectiveSuit(cardFromIndex(i), trump));
  const powerOf = (i: number) => {
    const card = cardFromIndex(i);
    if (isRightBower(card, trump)) return 200;
    if (isLeftBower(card, trump)) return 199;
    return card.suit === trump ? 100 + (i % 6) : i % 6;
  };
  const sorted = Array.from({ length: 24 }, (_, i) => i).sort((a, b) => suitOf(a) - suitOf(b) || powerOf(a) - powerOf(b));
  const inner = new Int8Array(24);
  const eff = new Int8Array(24);
  const power = new Int16Array(24);
  const suitMask = [0, 0, 0, 0];
  sorted.forEach((card, n) => {
    inner[card] = n;
    eff[n] = suitOf(card);
    power[n] = powerOf(card);
    suitMask[eff[n]!]! |= 1 << n;
  });
  t = { trump: SUITS.indexOf(trump), inner, eff, power, suitMask };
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

/**
 * Bounds already worked out for positions at a trick boundary, shared by
 * every solver: one fixed table, so a solve allocates nothing. While a
 * solver works on one deal each card has one owner, so the cards still held
 * (24 bits) and the leader say exactly where things stand; each deal a
 * solver takes on gets a stamp of its own, which keeps deals and solvers
 * apart. A slot is simply overwritten when another position lands on it:
 * losing a bound costs a little time, never the answer.
 */
const MEMO_BITS = 16;
const MEMO_SIZE = 1 << MEMO_BITS;
const memoKeys = new Int32Array(MEMO_SIZE);
const memoStamps = new Int32Array(MEMO_SIZE);
const memoBounds = new Uint8Array(MEMO_SIZE);
let lastStamp = 0;

/** Most cards a player can choose between, and the deepest a search goes (20 cards). */
const MAX_MOVES = 8;
const MAX_PLY = 24;

export class DoubleDummy {
  private readonly t: TrumpTables;
  private readonly hands: number[];
  private readonly makers: number;
  private readonly sittingOut: number;
  private readonly players: number;
  /** Every card each seat has held in the deal being solved, and the deal's stamp in the shared memo. */
  private readonly owned: number[] = [0, 0, 0, 0];
  private stamp = 0;
  /** The moves to try at each depth, best guesses first. */
  private readonly moves = new Int8Array(MAX_PLY * MAX_MOVES);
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
    for (let card = 0; card < 24; card++) {
      const c = this.t.inner[card]!;
      if (!(legal & (1 << c))) continue;
      results.set(card, this.playCard(root.seat, root.k, root.led, root.bestSeat, root.bestPower, root.trickMask, c, -1, 6, 0));
    }
    return results;
  }

  /** Tricks the makers take from the current trick on, with best play by everyone. */
  solve(pos: Position): number {
    const root = this.load(pos);
    return this.rec(root.seat, root.k, root.led, root.bestSeat, root.bestPower, root.trickMask, -1, 6, 0);
  }

  private load(pos: Position) {
    const t = this.t;
    if (tablesFor(pos.trump) !== t) throw new Error("Position trump doesn't match the solver");
    for (let s = 0; s < 4; s++) {
      let mask = 0;
      // The player sitting out takes no part: their cards are as good as gone.
      if (s !== this.sittingOut) for (let m = pos.hands[s]!; m; m &= m - 1) mask |= 1 << t.inner[31 - Math.clz32(m & -m)]!;
      this.hands[s] = mask;
    }
    let moved = this.stamp === 0;
    for (let s = 0; s < 4; s++) for (let o = 0; o < 4; o++) if (o !== s && this.hands[s]! & this.owned[o]!) moved = true;
    // A card in another hand than before means another deal: what was remembered no longer applies.
    if (moved) {
      this.stamp = ++lastStamp;
      for (let s = 0; s < 4; s++) this.owned[s] = this.hands[s]!;
    } else {
      for (let s = 0; s < 4; s++) this.owned[s]! |= this.hands[s]!;
    }
    let seat: number = pos.leader;
    let led = -1;
    let bestSeat = -1;
    let bestPower = -1;
    let trickMask = 0;
    pos.trickCards.forEach((card, k) => {
      const c = t.inner[card]!;
      if (k === 0) led = t.eff[c]!;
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
  private boundary(leader: number, alpha: number, beta: number, ply: number): number {
    const t = this.t;
    const h = this.hands;
    const remaining = popcount(h[leader]!);
    if (remaining === 0) return 0;
    // The last trick plays itself.
    if (remaining === 1) return this.lastTrick(leader);
    const key = (h[0]! | h[1]! | h[2]! | h[3]!) + leader * 0x1000000;
    const stamp = this.stamp;
    const slot = (Math.imul(key, 0x9e3779b1) ^ Math.imul(stamp, 0x85ebca6b)) >>> (32 - MEMO_BITS);
    let lo = 0;
    let hi = remaining;
    if (memoStamps[slot] === stamp && memoKeys[slot] === key) {
      const entry = memoBounds[slot]!;
      lo = entry >> 4;
      hi = entry & 15;
    }
    else {
      // The leader's top trumps, with none higher left, are tricks for the taking.
      const trumps = t.suitMask[t.trump]!;
      const mine = h[leader]! & trumps;
      if (mine) {
        const others = (key & 0xffffff & ~h[leader]!) & trumps;
        const sure = others ? popcount(mine & ~((1 << (32 - Math.clz32(others))) - 1)) : popcount(mine);
        if ((leader & 1) === this.makers) lo = sure;
        else hi = remaining - sure;
      }
    }
    if (lo === hi || lo >= beta) return lo;
    if (hi <= alpha) return hi;
    const a = Math.max(alpha, lo);
    const b = Math.min(beta, hi);
    const v = this.rec(leader, 0, -1, -1, -1, 0, a, b, ply);
    if (v <= a) hi = Math.min(hi, v);
    else if (v >= b) lo = Math.max(lo, v);
    else lo = hi = v;
    memoKeys[slot] = key;
    memoStamps[slot] = stamp;
    memoBounds[slot] = (lo << 4) | hi;
    return v;
  }

  /** Who takes the last trick, each player having one card: 1 if the makers do. */
  private lastTrick(leader: number): number {
    const t = this.t;
    let seat = leader;
    let bestSeat = leader;
    let bestPower = -1;
    let led = -1;
    for (let k = 0; k < this.players; k++) {
      const c = 31 - Math.clz32(this.hands[seat]!);
      const e = t.eff[c]!;
      if (k === 0) led = e;
      const p = e === t.trump || e === led ? t.power[c]! : -1;
      if (p > bestPower) {
        bestPower = p;
        bestSeat = seat;
      }
      seat = this.next(seat);
    }
    return (bestSeat & 1) === this.makers ? 1 : 0;
  }

  /** Alpha-beta search inside a trick; returns makers' tricks from this trick on. */
  private rec(seat: number, k: number, led: number, bestSeat: number, bestPower: number, trickMask: number, alpha: number, beta: number, ply: number): number {
    this.nodes++;
    const t = this.t;
    const h = this.hands;
    const hand = h[seat]!;
    let legal = hand;
    if (k > 0) {
      const follow = hand & t.suitMask[led]!;
      if (follow) legal = follow;
    }
    // Cards that separate two of this player's: in another hand or on the table.
    const between = ((h[0]! | h[1]! | h[2]! | h[3]!) & ~hand) | trickMask;

    // The moves worth trying. Cards with nothing between them except cards already gone are interchangeable: one is tried.
    const moves = this.moves;
    const base = ply * MAX_MOVES;
    let count = 0;
    for (let rest = legal; rest; ) {
      const c = 31 - Math.clz32(rest);
      const upTo = (1 << c) | ((1 << c) - 1);
      const suit = t.suitMask[t.eff[c]!]!;
      // The run of this suit from `c` down to the nearest card that separates.
      const blockers = between & suit & upTo;
      const run = blockers ? upTo & ~((1 << (31 - Math.clz32(blockers))) | ((1 << (31 - Math.clz32(blockers))) - 1)) : upTo & suit;
      rest &= ~run;
      moves[base + count++] = c;
    }
    if (k > 0 && count > 1) this.order(base, count, led, bestPower, ((bestSeat ^ seat) & 1) === 0);

    const maximizing = (seat & 1) === this.makers;
    let best = maximizing ? -1 : 99;
    for (let i = 0; i < count; i++) {
      const v = this.playCard(seat, k, led, bestSeat, bestPower, trickMask, moves[base + i]!, alpha, beta, ply);
      if (maximizing) {
        if (v > best) best = v;
        if (best > alpha) alpha = best;
      } else {
        if (v < best) best = v;
        if (best < beta) beta = best;
      }
      if (alpha >= beta) return best;
    }
    return best;
  }

  /**
   * Puts the likeliest best move first, which is what lets the search skip
   * the rest: with partner winning, the cheapest card; otherwise the
   * cheapest card that takes the trick, then the cheapest that doesn't.
   */
  private order(base: number, count: number, led: number, bestPower: number, partnerHolds: boolean): void {
    const t = this.t;
    const moves = this.moves;
    const cost = (c: number) => {
      const e = t.eff[c]!;
      const p = t.power[c]!;
      const wins = (e === t.trump || e === led ? p : -1) > bestPower;
      return wins && !partnerHolds ? p : 1000 + p;
    };
    for (let i = 1; i < count; i++) {
      const c = moves[base + i]!;
      const key = cost(c);
      let j = i - 1;
      while (j >= 0 && cost(moves[base + j]!) > key) {
        moves[base + j + 1] = moves[base + j]!;
        j--;
      }
      moves[base + j + 1] = c;
    }
  }

  private playCard(seat: number, k: number, led: number, bestSeat: number, bestPower: number, trickMask: number, c: number, alpha: number, beta: number, ply: number): number {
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
      v = win + this.boundary(bestSeat, alpha - win, beta - win, ply + 1);
    } else {
      v = this.rec(this.next(seat), k + 1, newLed, bestSeat, bestPower, trickMask | bit, alpha, beta, ply + 1);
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
