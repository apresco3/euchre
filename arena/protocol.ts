import { type Card, type Rank, type Suit, SUITS } from "../src/engine/cards";
import { type Action, type LoggedAction, type Seat, type Trick, SEATS } from "../src/engine/hand";
import type { PlayerView } from "../src/engine/view";

/**
 * What NextSuit Arena (nextsuit.org/arena) and a bot say to each other, version 1.0 of its protocol:
 * https://github.com/NextSuit-Labs/euchre-game-notation/blob/main/schemas/bot-arena/nextsuit-arena-bot-protocol-spec.md
 *
 * A decision comes in one of three spellings (JSON, compact JSON, binary) and is read into the same thing: what
 * the seat to move can see, as our own bots get it at the table. Seats are N, E, S, W, clockwise, 0 to 3 here;
 * partners sit two apart and North-South are team 0, as in the engine.
 */

export interface Decision {
  /** Given back with the answer: a request id, or its number in a binary batch. */
  readonly id: string | number;
  readonly game: string;
  readonly handNumber: number;
  readonly view: PlayerView;
  /** The match score by team (North-South first), or null when the hands are played for their points. */
  readonly scores: readonly [number, number] | null;
  /** Under the Canadian rule a dealer's partner who orders must play alone. */
  readonly canadian: boolean;
}

export class ProtocolError extends Error {}

const SEAT_LETTERS = "NESW";
const SUIT_LETTERS = "shcd"; // SUITS' own order
const RANK_LETTERS = "9TJQKA";
const RANK_NAMES: readonly Rank[] = ["9", "10", "J", "Q", "K", "A"];

const fail = (what: string): never => {
  throw new ProtocolError(`Bad ${what}`);
};
const at = <T>(list: ArrayLike<T>, i: number, what: string): T => (Number.isInteger(i) && i >= 0 && i < list.length ? list[i]! : fail(what));

const seatAt = (i: number): Seat => at(SEATS, i, "seat");
const suitAt = (i: number): Suit => at(SUITS, i, "suit");
/** Cards are numbered by rank, then suit. */
export const cardAt = (id: number): Card => ({ rank: at(RANK_NAMES, id >> 2, "card"), suit: suitAt(id & 3) });
export const cardId = (c: Card): number => RANK_NAMES.indexOf(c.rank) * 4 + SUITS.indexOf(c.suit);
export const cardCode = (c: Card): string => RANK_LETTERS[RANK_NAMES.indexOf(c.rank)]! + SUIT_LETTERS[SUITS.indexOf(c.suit)]!;
const seatOf = (s: unknown): Seat => seatAt(typeof s === "string" && s.length === 1 ? SEAT_LETTERS.indexOf(s) : -1);
const suitOf = (s: unknown): Suit => suitAt(typeof s === "string" && s.length === 1 ? SUIT_LETTERS.indexOf(s) : -1);
const cardOf = (s: unknown): Card => (typeof s === "string" && s.length === 2 ? { rank: at(RANK_NAMES, RANK_LETTERS.indexOf(s[0]!), "card"), suit: suitOf(s[1]) } : fail("card"));

/** A decision with its numbers read, whichever way it was spelled. */
interface Parts {
  readonly id: string | number;
  readonly game: string;
  readonly handNumber: number;
  /** 0 bidding round 1, 1 round 2, 2 the discard, 3 a card. */
  readonly kind: number;
  readonly seat: Seat;
  readonly dealer: Seat;
  readonly scores: readonly [number, number];
  readonly hand: readonly Card[];
  readonly upcard: Card;
  readonly discard: Card | null;
  readonly trump: Suit | null;
  readonly maker: Seat | null;
  readonly alone: boolean;
  readonly sittingOut: Seat | null;
  readonly bids: readonly LoggedAction[];
  readonly tricks: readonly Trick[];
  readonly trick: Omit<Trick, "winner">;
  readonly rules: ArenaRules;
}

export interface ArenaRules {
  readonly target: number;
  /** A fixed number of hands, played for points; 0 for a game to `target`. */
  readonly fixedHands: number;
  readonly stick: boolean;
  readonly canadian: boolean;
}

function decision(p: Parts): Decision {
  const phase = (["bid1", "bid2", "discard", "play"] as const)[p.kind] ?? fail("decision type");
  const size = phase === "discard" ? 6 : 0;
  if (p.hand.length === 0 || (size && p.hand.length !== size)) fail("hand");
  const played = [0, 0, 0, 0];
  for (const t of [...p.tricks, p.trick]) for (const c of t.plays) played[c.seat]!++;
  const orderedUp = p.bids.some((b) => b.action.type === "orderUp");
  return {
    id: p.id,
    game: p.game,
    handNumber: p.handNumber,
    canadian: p.rules.canadian,
    scores: p.rules.fixedHands === 0 && p.rules.target === 10 && p.scores.every((s) => s < 10) ? p.scores : null,
    view: {
      seat: p.seat,
      rules: { stickTheDealer: p.rules.stick, pointsToWin: p.rules.target },
      dealer: p.dealer,
      phase,
      turn: p.seat,
      upcard: p.upcard,
      trump: p.trump,
      maker: p.maker,
      alone: p.alone,
      sittingOut: p.sittingOut,
      hand: p.hand,
      handSizes: SEATS.map((s) => (phase === "discard" && s === p.dealer ? 6 : 5) - played[s]!),
      pickedUp: orderedUp && p.sittingOut !== p.dealer,
      discarded: p.seat === p.dealer ? p.discard : null,
      bids: p.bids,
      tricks: p.tricks,
      trick: phase === "play" ? { ...p.trick, winner: null } : null,
    },
  };
}

const bid = (seat: Seat, kind: number, suit: () => Suit, alone: boolean): LoggedAction => ({
  seat,
  action: kind === 0 ? { type: "pass" } : kind === 1 ? { type: "orderUp", alone } : kind === 2 ? { type: "callTrump", suit: suit(), alone } : fail("bid"),
});

// Standard JSON

type Bag = Record<string, any>;
const KINDS = ["BID_ROUND_1", "BID_ROUND_2", "DISCARD", "PLAY_CARD"];
const BIDS = ["PASS", "ORDER_UP", "CALL_TRUMP"];
const orNull = <T>(x: unknown, read: (x: unknown) => T): T | null => (x === null || x === undefined ? null : read(x));

export const readRules = (r: Bag): ArenaRules => ({ target: Number(r?.targetScore ?? 10), fixedHands: Number(r?.fixedHands ?? 0) || 0, stick: r?.stickTheDealer !== false, canadian: r?.canadianLoner === true });

const plays = (list: Bag[]) => (list ?? []).map((p) => ({ seat: seatOf(p.seat), card: cardOf(p.card) }));

export function readJson(d: Bag, rules: ArenaRules = readRules(d.rules)): Decision {
  return decision({
    id: String(d.requestId),
    game: String(d.gameId),
    handNumber: Number(d.handNumber),
    kind: KINDS.indexOf(d.decisionType),
    seat: seatOf(d.seat),
    dealer: seatOf(d.dealer),
    scores: [Number(d.scores?.NS ?? 0), Number(d.scores?.EW ?? 0)],
    hand: (d.hand ?? []).map(cardOf),
    upcard: cardOf(d.upcard),
    discard: orNull(d.ownDiscard, cardOf),
    trump: orNull(d.trump, suitOf),
    maker: orNull(d.maker, seatOf),
    alone: d.goingAlone === true,
    sittingOut: orNull(d.sittingOutSeat, seatOf),
    bids: (d.bidHistory ?? []).map((b: Bag) => bid(seatOf(b.seat), BIDS.indexOf(b.action), () => suitOf(b.suit), b.alone === true)),
    tricks: (d.completedTricks ?? []).map((t: Bag) => ({ leader: seatOf(t.leader), winner: seatOf(t.winner), plays: plays(t.plays) })),
    // Before the first card nobody leads; the seat is not looked at then.
    trick: { leader: orNull(d.currentTrick?.leader, seatOf) ?? 0, plays: plays(d.currentTrick?.plays) },
    rules,
  });
}

export function writeJson(a: Action): Bag {
  switch (a.type) {
    case "pass":
      return { type: "PASS" };
    case "orderUp":
      return { type: "ORDER_UP", alone: a.alone };
    case "callTrump":
      return { type: "CALL_TRUMP", suit: SUIT_LETTERS[SUITS.indexOf(a.suit)], alone: a.alone };
    case "discard":
      return { type: "DISCARD", card: cardCode(a.card) };
    case "play":
      return { type: "PLAY_CARD", card: cardCode(a.card) };
  }
}

// Compact JSON

const compactPlays = (list: number[][]) => (list ?? []).map(([s, c]) => ({ seat: seatAt(s!), card: cardAt(c!) }));

/** `fixedHands` isn't said here: it comes from the run's announcement. */
export function readCompact(batch: Bag, fixedHands = 0): Decision[] {
  const [target = 10, stick = 1, canadian = 0] = batch.r ?? [];
  const rules: ArenaRules = { target, fixedHands, stick: stick === 1, canadian: canadian === 1 };
  return (batch.d as Bag[]).map((d) =>
    decision({
      id: String(d.id),
      game: String(d.gid),
      handNumber: Number(d.hn),
      kind: d.dt,
      seat: seatAt(d.s),
      dealer: seatAt(d.d),
      scores: [d.sc[0], d.sc[1]],
      hand: d.h.map(cardAt),
      upcard: cardAt(d.u),
      discard: d.od >= 0 ? cardAt(d.od) : null,
      trump: d.t >= 0 ? suitAt(d.t) : null,
      maker: d.mk >= 0 ? seatAt(d.mk) : null,
      alone: d.ga === 1,
      sittingOut: d.so >= 0 ? seatAt(d.so) : null,
      bids: (d.bh ?? []).map(([s, , kind, suit, alone]: number[]) => bid(seatAt(s!), kind!, () => suitAt(suit!), alone === 1)),
      tricks: (d.ct ?? []).map(([leader, winner, cards]: [number, number, number[][]]) => ({ leader: seatAt(leader), winner: seatAt(winner), plays: compactPlays(cards) })),
      trick: { leader: d.tr?.[0] >= 0 ? seatAt(d.tr[0]) : 0, plays: compactPlays(d.tr?.[2]) },
      rules,
    }),
  );
}

export function writeCompact(a: Action): number[] {
  switch (a.type) {
    case "pass":
      return [0];
    case "orderUp":
      return [1, a.alone ? 1 : 0];
    case "callTrump":
      return [2, SUITS.indexOf(a.suit), a.alone ? 1 : 0];
    case "discard":
      return [3, cardId(a.card)];
    case "play":
      return [4, cardId(a.card)];
  }
}

// Binary: "EB" asks, "ER" answers

export function readBinary(bytes: Uint8Array): Decision[] {
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let i = 0;
  const byte = () => (i < bytes.length ? bytes[i++]! : fail("length"));
  const word = () => (byte() << 8) | byte();
  if (byte() !== 0x45 || byte() !== 0x42) fail("magic");
  // Version 2 differs by what is said after each record of the hand before, which we don't ask for.
  if (byte() !== 1) fail("wire version");
  const flags = byte();
  const rules: ArenaRules = { stick: (flags & 1) !== 0, canadian: (flags & 2) !== 0, target: byte(), fixedHands: byte() };
  const count = word();
  const seatCard = () => {
    const b = byte();
    return { seat: seatAt(b >> 6), card: cardAt(b & 63) };
  };
  const cards = (n: number) => Array.from({ length: n }, seatCard);
  return Array.from({ length: count }, () => {
    const id = word();
    if (i + 4 > bytes.length) fail("length");
    const game = `g_${data.getUint32(i).toString(16).padStart(8, "0")}`;
    i += 4;
    const handNumber = byte();
    const thrown = byte();
    const meta = byte();
    const scores = [byte(), byte()] as const;
    const upcard = cardAt(byte());
    const who = byte();
    word(); // The time for this one: the frame says when the whole batch is due.
    const [maker, sittingOut] = [(who >> 3) & 7, who & 7];
    const hand = Array.from({ length: byte() }, () => cardAt(byte()));
    const bids = Array.from({ length: byte() }, () => {
      const b = byte();
      return bid(seatAt(b >> 6), (b >> 3) & 3, () => suitAt((b >> 1) & 3), (b & 1) === 1);
    });
    const tricks = Array.from({ length: byte() }, () => {
      const b = byte();
      return { leader: seatAt(b >> 6), winner: seatAt((b >> 4) & 3), plays: cards(b & 15) };
    });
    const now = byte();
    return decision({
      id,
      game,
      handNumber,
      kind: meta >> 6,
      seat: seatAt((meta >> 4) & 3),
      dealer: seatAt((meta >> 2) & 3),
      scores,
      hand,
      upcard,
      discard: thrown === 0xff ? null : cardAt(thrown),
      trump: meta & 1 ? suitAt(who >> 6) : null,
      maker: maker === 4 ? null : seatAt(maker),
      alone: (meta & 2) !== 0,
      sittingOut: sittingOut === 4 ? null : seatAt(sittingOut),
      bids,
      tricks,
      trick: { leader: seatAt(now >> 6), plays: cards(now & 7) },
      rules,
    });
  });
}

export function writeBinary(answers: readonly { readonly id: number; readonly action: Action }[]): Uint8Array {
  const out = new Uint8Array(6 + 4 * answers.length);
  out.set([0x45, 0x52, 1, 0, answers.length >> 8, answers.length & 255]);
  answers.forEach(({ id, action }, n) => {
    const [kind, ...rest] = writeCompact(action) as [number, ...number[]];
    const alone = "alone" in action && action.alone ? 1 : 0;
    const suit = action.type === "callTrump" ? rest[0]! : 0;
    const card = action.type === "discard" || action.type === "play" ? rest[0]! : 0;
    out.set([id >> 8, id & 255, (kind << 5) | (alone << 4) | (suit << 2), card], 6 + 4 * n);
  });
  return out;
}
