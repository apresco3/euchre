import { SUITS } from "../src/engine/cards";
import type { HandState, Seat } from "../src/engine/hand";
import { type ArenaRules, cardCode, cardId } from "./protocol";

/** The arena's side, for trying the bot without it: a seat's decision written in each of the three spellings. */

export interface Asked {
  readonly state: HandState;
  readonly scores: readonly [number, number];
  readonly handNumber: number;
  /** Eight hex digits. */
  readonly game: string;
  readonly id: string;
}
const SEATS = "NESW";
const LETTERS = "shcd";
const kind = (s: HandState) => ["bid1", "bid2", "discard", "play"].indexOf(s.phase);
const suitNo = (s: HandState) => (s.trump ? SUITS.indexOf(s.trump) : -1);
const bids = (s: HandState) => {
  let round = 1;
  return s.log.flatMap(({ seat, action: a }) => {
    if (a.type !== "pass" && a.type !== "orderUp" && a.type !== "callTrump") return [];
    const row = { seat, round, act: a.type === "pass" ? 0 : a.type === "orderUp" ? 1 : 2, suit: a.type === "callTrump" ? SUITS.indexOf(a.suit) : -1, alone: "alone" in a && a.alone };
    if (seat === s.dealer) round = 2;
    return [row];
  });
};
const thrown = (s: HandState) => (s.turn === s.dealer ? s.discarded : null);
const leader = (s: HandState): Seat => s.trick?.leader ?? (((s.dealer + 1) % 4) as Seat);
const led = (s: HandState) => {
  const c = s.trick?.plays[0]?.card;
  if (!c || !s.trump) return -1;
  const left = c.rank === "J" && SUITS.indexOf(c.suit) % 2 === suitNo(s) % 2;
  return left ? suitNo(s) : SUITS.indexOf(c.suit);
};

export function askJson({ state: s, scores, handNumber, game, id }: Asked, rules: ArenaRules): Record<string, unknown> {
  const plays = (list: readonly { seat: Seat; card: { suit: any; rank: any } }[]) => list.map((p) => ({ seat: SEATS[p.seat], card: cardCode(p.card) }));
  return {
    protocolVersion: "1.0",
    requestId: id,
    gameId: `g_${game}`,
    handNumber,
    decisionType: ["BID_ROUND_1", "BID_ROUND_2", "DISCARD", "PLAY_CARD"][kind(s)],
    rules: { targetScore: rules.target, ...(rules.fixedHands ? { fixedHands: rules.fixedHands } : {}), stickTheDealer: rules.stick, canadianLoner: rules.canadian, defendAlone: false },
    seat: SEATS[s.turn],
    dealer: SEATS[s.dealer],
    scores: { NS: scores[0], EW: scores[1] },
    hand: s.hands[s.turn]!.map(cardCode),
    upcard: cardCode(s.upcard),
    ownDiscard: thrown(s) ? cardCode(thrown(s)!) : null,
    trump: s.trump ? LETTERS[suitNo(s)] : null,
    maker: s.maker === null ? null : SEATS[s.maker],
    goingAlone: s.alone,
    sittingOutSeat: s.sittingOut === null ? null : SEATS[s.sittingOut],
    bidHistory: bids(s).map((b) => ({ seat: SEATS[b.seat], round: b.round, action: ["PASS", "ORDER_UP", "CALL_TRUMP"][b.act], ...(b.suit >= 0 ? { suit: LETTERS[b.suit] } : {}), ...(b.act ? { alone: b.alone } : {}) })),
    completedTricks: s.tricks.map((t) => ({ leader: SEATS[t.leader], winner: SEATS[t.winner!], plays: plays(t.plays) })),
    currentTrick: { leader: SEATS[leader(s)], leadSuit: led(s) < 0 ? null : LETTERS[led(s)], plays: plays(s.trick?.plays ?? []) },
    timeBudgetMs: 1000,
  };
}

export function askCompact(asked: readonly Asked[], rules: ArenaRules): Record<string, unknown> {
  const plays = (list: readonly { seat: Seat; card: any }[]) => list.map((p) => [p.seat, cardId(p.card)]);
  return {
    v: "1.0",
    bid: "batch_1",
    r: [rules.target, rules.stick ? 1 : 0, rules.canadian ? 1 : 0, 0],
    d: asked.map(({ state: s, scores, handNumber, game, id }) => ({
      id, gid: `g_${game}`, hn: handNumber, dt: kind(s), s: s.turn, d: s.dealer, sc: scores, h: s.hands[s.turn]!.map(cardId), u: cardId(s.upcard), od: thrown(s) ? cardId(thrown(s)!) : -1,
      t: suitNo(s), mk: s.maker ?? -1, ga: s.alone ? 1 : 0, so: s.sittingOut ?? -1,
      bh: bids(s).map((b) => [b.seat, b.round, b.act, b.suit, b.alone ? 1 : 0]),
      ct: s.tricks.map((t) => [t.leader, t.winner, plays(t.plays)]),
      tr: [leader(s), led(s), plays(s.trick?.plays ?? [])],
      tb: 1000,
    })),
  };
}

export function askBinary(asked: readonly Asked[], rules: ArenaRules): Uint8Array {
  const out: number[] = [0x45, 0x42, 1, (rules.stick ? 1 : 0) | (rules.canadian ? 2 : 0), rules.target, rules.fixedHands, asked.length >> 8, asked.length & 255];
  const plays = (list: readonly { seat: Seat; card: any }[]) => list.map((p) => (p.seat << 6) | cardId(p.card));
  asked.forEach(({ state: s, scores, handNumber, game }, i) => {
    out.push(i >> 8, i & 255, ...[0, 2, 4, 6].map((n) => parseInt(game.slice(n, n + 2), 16)), handNumber, thrown(s) ? cardId(thrown(s)!) : 0xff);
    out.push((kind(s) << 6) | (s.turn << 4) | (s.dealer << 2) | (s.alone ? 2 : 0) | (s.trump ? 1 : 0), scores[0], scores[1], cardId(s.upcard));
    out.push((Math.max(0, suitNo(s)) << 6) | ((s.maker ?? 4) << 3) | (s.sittingOut ?? 4), 1000 >> 8, 1000 & 255);
    const hand = s.hands[s.turn]!;
    out.push(hand.length, ...hand.map(cardId));
    const b = bids(s);
    out.push(b.length, ...b.map((x) => (x.seat << 6) | ((x.round - 1) << 5) | (x.act << 3) | (Math.max(0, x.suit) << 1) | (x.alone ? 1 : 0)));
    out.push(s.tricks.length);
    for (const t of s.tricks) out.push((t.leader << 6) | (t.winner! << 4) | t.plays.length, ...plays(t.plays));
    const now = s.trick?.plays ?? [];
    out.push((leader(s) << 6) | ((led(s) < 0 ? 4 : led(s)) << 3) | now.length, ...plays(now));
  });
  return new Uint8Array(out);
}
