import { type Card, RANKS, SUITS, type Suit } from "../engine/cards";
import type { Action } from "../engine/hand";
import type { BotLevel } from "../ai/search";
import { type BidLooseness, type FullPosition, type LabPosition, type Place, PositionError, type SeatModel, requirePosition } from "./position";

/**
 * A lab position and its seed as a short piece of text for a link.
 *
 * The same code always gives the same position and, with the seed, the same
 * deals, so a result can be passed on and run again. A typical bidding
 * position is about 25 characters, one in the middle of a hand 30 to 45.
 *
 * Layout, one character from a 64-letter URL-safe alphabet unless said:
 *   version · place (2 bits) and stick the dealer (1) · which optional parts follow
 *   upcard · hand (4, one bit per card) · your score · their score
 *   number of bids, then one each · [discard] · number of cards played, then one each
 *   [known cards: 4 per other player] · [known voids: 2] · [table: 2]
 *   seed (6) · check (2)
 * A code is only accepted if it is exactly as long as its parts say, its
 * check matches and the position it gives passes `validatePosition`.
 */

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const VERSION = 1;
const LEVELS: readonly BotLevel[] = ["expert", "strong", "casual"];
const LOOSENESS: readonly BidLooseness[] = ["standard", "loose", "tight"];

export class LabCodeError extends Error {}

const cardCode = (c: Card) => SUITS.indexOf(c.suit) * 6 + RANKS.indexOf(c.rank);
const codeCard = (n: number): Card => ({ suit: SUITS[Math.floor(n / 6)]!, rank: RANKS[n % 6]! });
const maskOf = (cards: readonly Card[]) => cards.reduce((m, c) => m | (1 << cardCode(c)), 0);
const cardsOf = (mask: number): Card[] => Array.from({ length: 24 }, (_, i) => i).filter((i) => mask & (1 << i)).map(codeCard);

// Bids: 0 pass, 1 order up, 2 order up alone, 3–6 a suit, 7–10 a suit alone.
function bidCode(a: Action): number {
  if (a.type === "pass") return 0;
  if (a.type === "orderUp") return a.alone ? 2 : 1;
  if (a.type === "callTrump") return (a.alone ? 7 : 3) + SUITS.indexOf(a.suit);
  throw new LabCodeError("Not a bid");
}
function codeBid(n: number): Action {
  if (n === 0) return { type: "pass" };
  if (n === 1 || n === 2) return { type: "orderUp", alone: n === 2 };
  if (n <= 10) return { type: "callTrump", suit: SUITS[(n - 3) % 4]!, alone: n >= 7 };
  throw new LabCodeError("Unknown bid");
}

/** A 12-bit check over the text before it (FNV-1a, folded), so that a mistyped code is refused rather than read as another position. */
function check(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return (h ^ (h >>> 12) ^ (h >>> 24)) & 0xfff;
}

/** The code for a position and seed. Throws PositionError if the position isn't legal. */
export function encodePosition(position: LabPosition, seed: number): string {
  const p: FullPosition = requirePosition(position).position;
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) throw new LabCodeError("The seed has to be a whole number from 0 to 4294967295");
  const out: number[] = [];
  const put = (n: number, chars = 1) => {
    for (let i = chars - 1; i >= 0; i--) out.push(Math.floor(n / 64 ** i) % 64);
  };
  const others = ([1, 2, 3, 4] as Place[]).filter((place) => place !== p.position);
  const flags = (p.discard ? 1 : 0) | (p.holds ? 2 : 0) | (p.voids ? 4 : 0) | (p.table ? 8 : 0);
  put(VERSION);
  put((p.position - 1) | (p.stickTheDealer ? 4 : 0));
  put(flags);
  put(cardCode(p.upcard));
  put(maskOf(p.hand), 4);
  put(p.score[0]);
  put(p.score[1]);
  put(p.bids.length);
  for (const bid of p.bids) put(bidCode(bid));
  if (p.discard) put(cardCode(p.discard));
  const played = p.tricks.flat();
  put(played.length);
  for (const card of played) put(cardCode(card));
  if (p.holds) for (const place of others) put(maskOf(p.holds[place - 1] ?? []), 4);
  if (p.voids) put(others.reduce((bits, place, i) => bits | ((p.voids![place - 1] ?? []).reduce((b, suit) => b | (1 << SUITS.indexOf(suit)), 0) << (4 * i)), 0), 2);
  if (p.table) put(others.reduce((bits, place, i) => bits | ((LEVELS.indexOf(p.table![place - 1]?.level ?? "expert") | (LOOSENESS.indexOf(p.table![place - 1]?.bidding ?? "standard") << 2)) << (4 * i)), 0), 2);
  put(seed, 6);
  const body = out.map((n) => ALPHABET[n]!).join("");
  const sum = check(body);
  return body + ALPHABET[sum >> 6]! + ALPHABET[sum & 63]!;
}

/**
 * Reads a code back. Throws LabCodeError for anything that isn't a code this
 * version wrote (wrong characters, wrong length, a failed check, an unknown
 * version) and for a code whose position breaks the rules of the game.
 */
export function decodePosition(code: unknown): { position: FullPosition; seed: number } {
  if (typeof code !== "string") throw new LabCodeError("Not a position code");
  if (code.length < 20 || code.length > 120) throw new LabCodeError("Not a position code: the wrong length");
  const values: number[] = [];
  for (const char of code) {
    const n = ALPHABET.indexOf(char);
    if (n < 0) throw new LabCodeError("Not a position code: unexpected characters");
    values.push(n);
  }
  const body = code.slice(0, -2);
  if (check(body) !== values[values.length - 2]! * 64 + values[values.length - 1]!) throw new LabCodeError("This position code is damaged or mistyped");
  const end = values.length - 2;
  let at = 0;
  const take = (chars = 1): number => {
    let n = 0;
    for (let i = 0; i < chars; i++) {
      if (at >= end) throw new LabCodeError("This position code is cut short");
      n = n * 64 + values[at++]!;
    }
    return n;
  };
  if (take() !== VERSION) throw new LabCodeError("This position code was made by a different version");
  const head = take();
  const place = ((head & 3) + 1) as Place;
  const stickTheDealer = (head & 4) !== 0;
  if (head > 7) throw new LabCodeError("This position code has an unknown header");
  const flags = take();
  if (flags > 15) throw new LabCodeError("This position code has an unknown header");
  const card = (): Card => {
    const n = take();
    if (n > 23) throw new LabCodeError("This position code names a card that doesn't exist");
    return codeCard(n);
  };
  const mask = (): Card[] => {
    const m = take(4);
    if (m >= 2 ** 24) throw new LabCodeError("This position code names a card that doesn't exist");
    return cardsOf(m);
  };
  const upcard = card();
  const hand = mask();
  const score: [number, number] = [take(), take()];
  const bidCount = take();
  if (bidCount > 8) throw new LabCodeError("This position code has too many bids");
  const bids = Array.from({ length: bidCount }, () => codeBid(take()));
  const discard = flags & 1 ? card() : undefined;
  const playedCount = take();
  if (playedCount > 19) throw new LabCodeError("This position code has too many cards played");
  const played = Array.from({ length: playedCount }, card);
  const others = ([1, 2, 3, 4] as Place[]).filter((x) => x !== place);
  const byPlace = <T>(values3: readonly T[]): (T | null)[] => [1, 2, 3, 4].map((x) => (x === place ? null : values3[others.indexOf(x as Place)]!));
  const holds = flags & 2 ? byPlace(others.map(() => mask())) : undefined;
  let voids: (Suit[] | null)[] | undefined;
  if (flags & 4) {
    const bits = take(2);
    voids = byPlace(others.map((_, i) => SUITS.filter((_s, k) => (bits >> (4 * i)) & (1 << k))));
  }
  let table: (SeatModel | null)[] | undefined;
  if (flags & 8) {
    const bits = take(2);
    table = byPlace(
      others.map((_, i) => {
        const four = (bits >> (4 * i)) & 15;
        const level = LEVELS[four & 3];
        const bidding = LOOSENESS[four >> 2];
        if (!level || !bidding) throw new LabCodeError("This position code names a kind of player that doesn't exist");
        return { level, bidding };
      }),
    );
  }
  const seed = take(6);
  if (at !== end) throw new LabCodeError("This position code is the wrong length for what it says it holds");
  if (seed > 0xffffffff) throw new LabCodeError("This position code has a seed out of range");

  // Who played each card follows from the bidding; the number in each trick is all that has to be worked out.
  const alone = bids.some((b) => (b.type === "orderUp" || b.type === "callTrump") && b.alone);
  const players = alone ? 3 : 4;
  const tricks: Card[][] = [];
  for (let i = 0; i < played.length; i += players) tricks.push(played.slice(i, i + players));
  const described: LabPosition = { position: place, upcard, hand, bids, tricks, score, stickTheDealer, ...(discard ? { discard } : {}), ...(holds ? { holds } : {}), ...(voids ? { voids } : {}), ...(table ? { table } : {}) };
  try {
    const position = requirePosition(described).position;
    // A code has one spelling: anything that would be written differently was not written by encodePosition.
    if (encodePosition(position, seed) !== code) throw new LabCodeError("This position code is not in its standard form");
    return { position, seed };
  } catch (error) {
    if (error instanceof PositionError) throw new LabCodeError(`This position code describes a position that can't happen: ${error.message}`);
    throw error;
  }
}
