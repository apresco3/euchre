import { describe, expect, it } from "vitest";
import { cardKey } from "../../engine/cards";
import { type Seat, legalActions } from "../../engine/hand";
import { actionCode } from "../../engine/record";
import { AWAY_MS, RESULT_MS, type TableCall } from "../calls";
import { stepsIn } from "../protocol";
import { type Store, fromRow, handleTable, readCall, toRow } from "./handle";
import { type StoredTable, load, publicOf, runCall } from "./run";

const [A, B, C] = ["aaaaaaaa-0000-4000-8000-000000000001", "bbbbbbbb-0000-4000-8000-000000000002", "cccccccc-0000-4000-8000-000000000003"] as const;
const ID = "11111111-2222-4333-8444-555555555555";
const T0 = 1_700_000_000_000;
const table = (over: Partial<StoredTable> = {}): StoredTable => ({
  host: A,
  status: "lobby",
  level: "casual",
  turnSeconds: 0,
  seats: [
    { seat: 0, user: A, name: "Ann", seen: T0 },
    { seat: 1, user: B, name: "Ben", seen: T0 },
  ],
  match: null,
  open: null,
  ...over,
});

/** A table with its storing: what is kept goes through letters and back, as in the database. */
class Room {
  now = T0;
  constructor(public t: StoredTable = table()) {}
  do(user: string, call: TableCall) {
    const { answer, next } = runCall(this.t, user, call, this.now);
    if (next) {
      const { data, hands: _h, state: _s, ...rest } = toRow(next);
      this.t = fromRow(JSON.parse(JSON.stringify({ host: next.host, seats: next.seats, rev: 1, data, ...rest })))!.table;
    } else this.t = { ...this.t, seats: this.t.seats.map((s) => (s.user === user ? { ...s, seen: this.now } : s)) };
    return answer;
  }
  get game() {
    return load(this.t.match!)!;
  }
  /** Every player is heard from. */
  here() {
    this.t = { ...this.t, seats: this.t.seats.map((s) => ({ ...s, seen: this.now })) };
  }
  /** The next thing that happens, whoever has to do it. */
  step(players: readonly string[] = this.t.seats.map((s) => s.user)) {
    this.now += 6000;
    for (const u of players) this.t = { ...this.t, seats: this.t.seats.map((s) => (s.user === u ? { ...s, seen: this.now } : s)) };
    const g = this.game;
    if (g.turn === null) {
      for (const u of players) this.do(u, { do: "ready", hand: g.match.handNumber });
      return this.do(players[0]!, { do: "tick", v: g.v });
    }
    const who = this.t.seats.find((s) => s.seat === g.turn && players.includes(s.user))?.user;
    if (!who) return this.do(players[0]!, { do: "tick", v: g.v });
    const legal = legalActions(g.match.hand);
    return this.do(who, { do: "move", hand: g.match.handNumber, step: g.match.hand.log.length, action: actionCode(legal[g.v % legal.length]!) });
  }
}

describe("a table on the server", () => {
  it("plays whole games, and never tells anyone a card they can't know", { timeout: 120_000 }, () => {
    for (let n = 0; n < 4; n++) {
      const room = new Room();
      expect(room.do(B, { do: "begin" }).ok).toBe(false);
      expect(room.do(A, { do: "begin" })).toMatchObject({ ok: true, status: "playing" });
      let steps = 0;
      while (!room.game.over) {
        if (++steps > 2000) throw new Error("no end");
        room.step();
        const g = room.game;
        const hand = g.match.hand;
        for (const [user, seat] of [[A, 0], [B, 1]] as const) {
          const said = room.do(user, { do: "tick", v: -1 as number });
          if (g.over) break;
          const text = JSON.stringify(said);
          expect(text).not.toContain(String(g.seed));
          expect(text).not.toMatch(/"(key|seed|final|kitty|hands)"/);
          // Every card named anywhere in the answer is one of theirs, or has been on the table.
          const known = new Set([
            ...g.privateHand(seat).cards.map(cardKey),
            cardKey(hand.upcard),
            ...(hand.dealer === seat && hand.discarded ? [cardKey(hand.discarded)] : []),
            ...[...hand.tricks, ...(hand.trick ? [hand.trick] : [])].flatMap((t) => t.plays.map((p) => cardKey(p.card))),
          ]);
          for (const [, one, two] of text.matchAll(/\{"(?:suit|rank)":"(\w+)","(?:suit|rank)":"(\w+)"\}/g)) {
            const card = /^(spades|hearts|clubs|diamonds)$/.test(one!) ? { suit: one, rank: two } : { suit: two, rank: one };
            expect(known.has(cardKey(card as never)), `${JSON.stringify(card)} to seat ${seat}`).toBe(true);
          }
        }
      }
      const end = room.do(B, { do: "tick", v: 0 });
      expect(end.status).toBe("done");
      expect(end.state!.final!.actions).toBe(room.game.actions);
    }
  });

  it("takes a move only from whose turn it is, once, and only a legal one", () => {
    const room = new Room();
    room.do(A, { do: "begin" });
    while (![0, 1].includes(room.game.turn ?? -1)) room.step();
    const g = room.game;
    const [mover, other] = g.turn === 0 ? [A, B] : [B, A];
    const move = { do: "move", hand: g.match.handNumber, step: g.match.hand.log.length, action: actionCode(legalActions(g.match.hand)[0]!) } as const;
    expect(room.do(other, move).ok).toBe(false);
    expect(room.do(C, move)).toMatchObject({ ok: false, why: "You aren't at this table" });
    expect(room.game.v).toBe(g.v);
    expect(room.do(mover, move).ok).toBe(true);
    expect(room.do(mover, move).ok).toBe(false);
    expect(room.game.v).toBe(g.v + 1);
  });

  it("doesn't hurry anyone: a tick before its time does nothing, and nobody is played for while they are here", () => {
    const room = new Room();
    room.do(A, { do: "begin" });
    const early = room.do(A, { do: "tick", v: room.game.v });
    expect(early.wait).toBeGreaterThan(0);
    while (room.game.turn !== 1) room.step();
    const v = room.game.v;
    for (let i = 0; i < 20; i++) {
      room.now += 10_000;
      room.here();
      room.do(A, { do: "tick", v });
    }
    expect(room.game.v).toBe(v);
  });

  it("goes on without a player who has gone, the host too, and says a bot did it", () => {
    const room = new Room();
    room.do(A, { do: "begin" });
    while (room.game.turn !== 0) room.step();
    const v = room.game.v;
    room.now += AWAY_MS + 1000;
    // Ann, the host, has closed her browser. Ben's is enough.
    expect(room.do(B, { do: "tick", v }).ok).toBe(true);
    expect(room.game.v).toBe(v + 1);
    expect(publicOf(room.t)!.covered).toEqual([v - (room.game.match.handNumber - 1)]);
    let steps = 0;
    while (!room.game.over && ++steps < 2000) room.step([B]);
    expect(room.game.over).toBe(true);
  });

  it("keeps to the time for a move where there is one", () => {
    const room = new Room(table({ turnSeconds: 30 }));
    room.do(A, { do: "begin" });
    while (room.game.turn !== 1) room.step();
    const v = room.game.v;
    room.now += 29_000;
    room.here();
    room.do(A, { do: "tick", v });
    expect(room.game.v).toBe(v);
    room.now += 4_000;
    room.here();
    room.do(A, { do: "tick", v });
    expect(room.game.v).toBe(v + 1);
  });

  it("deals the next hand once everyone here has seen the last, or after a while", () => {
    for (const both of [true, false]) {
      const room = new Room();
      room.do(A, { do: "begin" });
      while (room.game.match.hand.phase !== "done") room.step();
      const { v } = room.game;
      const hand = room.game.match.handNumber;
      room.do(A, { do: "ready", hand });
      if (both) room.do(B, { do: "ready", hand });
      room.now += 2000;
      room.here();
      room.do(A, { do: "tick", v });
      expect(room.game.match.handNumber).toBe(both ? hand + 1 : hand);
      room.now += RESULT_MS;
      room.here();
      room.do(A, { do: "tick", v });
      expect(room.game.match.handNumber).toBe(hand + 1);
      // Dealt and nothing played yet: still so after it has been stored.
      expect(room.game.match.hand.log).toHaveLength(0);
    }
  });

  it("shows everyone's cards only of hands that are over, and only once everyone has said yes", () => {
    const room = new Room();
    room.do(A, { do: "begin" });
    const finish = () => {
      while (room.game.match.hand.phase !== "done") room.step();
    };
    expect(room.do(B, { do: "open", want: true }).ok).toBe(false);
    expect(room.do(A, { do: "open", want: true, watching: 2 }).state!.open).toMatchObject({ on: false, watching: 0 });
    finish();
    expect(room.do(A, { do: "shown" })).toMatchObject({ shown: null, unanswered: ["Ben"] });
    expect(room.do(B, { do: "answer", yes: true }).state!.open).toMatchObject({ on: true, watching: 2 });
    // The hand that was over before the yes stays unseen.
    expect(room.do(A, { do: "shown" }).shown).toBeNull();
    const n = room.game.match.handNumber;
    while (room.game.match.handNumber === n) room.step();
    expect(room.do(A, { do: "shown" }).shown).toBeNull();
    finish();
    if (!room.game.over) expect(room.do(A, { do: "shown" }).shown).toMatchObject({ n: n + 1 });
    expect(room.do(B, { do: "shown" }).ok).toBe(false);
    room.do(B, { do: "answer", yes: false });
    expect(room.do(A, { do: "shown" })).toMatchObject({ shown: null, refused: ["Ben"] });
    expect(publicOf(room.t)!.open).toBeUndefined();
  });

  it("asks whoever sits down later too, and needs nobody's word with only bots at the table", () => {
    const room = new Room(table({ seats: [{ seat: 0, user: A, name: "Ann", seen: T0 }] }));
    room.do(A, { do: "begin" });
    expect(room.do(A, { do: "open", want: true }).state!.open).toMatchObject({ on: true });
    while (room.game.match.hand.phase !== "done") room.step();
    expect(room.do(A, { do: "shown" }).shown).toMatchObject({ n: 1 });
    room.t = { ...room.t, seats: [...room.t.seats, { seat: 2, user: C, name: "Cy", seen: room.now }] };
    expect(room.do(A, { do: "shown" })).toMatchObject({ shown: null, unanswered: ["Cy"] });
  });

  it("sets the table up for another game with nothing of the last one left", () => {
    const room = new Room();
    room.do(A, { do: "begin" });
    expect(room.do(A, { do: "again" }).status).toBe("playing");
    while (!room.game.over) room.step();
    const seed = room.game.seed;
    expect(room.do(B, { do: "again" }).ok).toBe(false);
    expect(room.do(A, { do: "again" })).toMatchObject({ status: "lobby", state: null, hand: null });
    room.do(A, { do: "begin" });
    expect(room.game.seed).not.toBe(seed);
  });

  it("deals the last game's cards again when somebody asks for them, and only then", () => {
    const room = new Room();
    const dealt = () => room.t.seats.map((s) => room.game.privateHand(s.seat).cards.map(cardKey).join());
    expect(room.do(A, { do: "cards", same: true }).ok).toBe(false);
    room.do(A, { do: "begin" });
    const first = dealt();
    const { seed, firstDealer } = room.game;
    expect(room.do(B, { do: "cards", same: true }).ok).toBe(false);
    while (!room.game.over) room.step();
    room.do(A, { do: "again" });
    // Nothing of what the cards are dealt from is told to anyone.
    const said = room.do(B, { do: "cards", same: true });
    expect(said).toMatchObject({ ok: true, status: "lobby", state: null, hand: null });
    expect(JSON.stringify(said)).not.toContain(String(seed));
    room.do(A, { do: "begin" });
    expect(room.game).toMatchObject({ seed, firstDealer });
    expect(room.game.actions).toBe("");
    expect(dealt()).toEqual(first);
    expect(room.t.last).toBeNull();
    // A third time is asked for again, and can be taken back.
    while (!room.game.over) room.step();
    room.do(A, { do: "again" });
    room.do(B, { do: "cards", same: true });
    room.do(A, { do: "cards", same: false });
    room.do(A, { do: "begin" });
    expect(room.game.seed).not.toBe(seed);
  });
});

describe("a request to it", () => {
  const stored = (t: StoredTable, rev = 0) => ({ host: t.host, status: t.status, level: t.level, turnSeconds: t.turnSeconds, seats: t.seats, rev, data: {} });
  const db = (over: Partial<Store> = {}): Store => ({ who: async (t) => (t === "good" ? A : t === "c" ? C : null), load: async () => stored(table()), store: async () => true, ...over });
  const begin = { table: ID, do: "begin" };

  it("is refused without a sign-in, from outside the table, and when it makes no sense", async () => {
    expect((await handleTable(null, begin, db())).status).toBe(401);
    expect((await handleTable("bad", begin, db())).status).toBe(401);
    expect((await handleTable("c", begin, db())).status).toBe(404);
    expect((await handleTable("good", begin, db({ load: async () => null }))).status).toBe(404);
    for (const bad of [null, {}, { table: ID }, { table: "x", do: "begin" }, { table: ID, do: "move", hand: 1, step: -1, action: 3 }, { table: ID, do: "options", level: "god", turnSeconds: 5 }]) expect((await handleTable("good", bad, db())).status).toBe(400);
    expect(readCall({ do: "tick", v: 3, user: B })).toEqual({ do: "tick", v: 3 });
  });

  it("is made again when another came first, and gives up in the end", async () => {
    let tries = 0;
    expect((await handleTable("good", begin, db({ store: async () => ++tries === 3 }))).answer.ok).toBe(true);
    expect(tries).toBe(3);
    expect((await handleTable("good", begin, db({ store: async () => false }))).status).toBe(409);
  });

  it("stores each player's cards apart, and no secret in what everyone reads", async () => {
    let kept: Record<string, unknown> = {};
    await handleTable("good", begin, db({ store: async (_t, _r, next) => ((kept = next), true) }));
    const hands = kept.hands as { user: string; hand: { cards: unknown[] } }[];
    expect(hands.map((h) => h.user)).toEqual([A, B]);
    expect(hands.every((h) => h.hand.cards.length === 5)).toBe(true);
    expect(JSON.stringify(kept.state)).not.toMatch(/seed|"key"/);
    expect((kept.state as { view: { hand: unknown[] } }).view.hand).toEqual([]);
    expect(stepsIn((kept.state as { view: never }).view)).toBe(0);
    const seats: Seat[] = [0, 1];
    expect(seats).toHaveLength(2);
  });
});
