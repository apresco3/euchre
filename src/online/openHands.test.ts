import { beforeEach, describe, expect, it, vi } from "vitest";
import { cardKey } from "../engine/cards";
import { type Seat, SEATS, legalActions } from "../engine/hand";
import { type MatchState, applyMatchAction, createMatch, deckFor, nextHand, sealDeals } from "../engine/match";
import { decodeMatch, encodeMatch } from "../engine/record";
import { chachaBlock, createRng } from "../engine/rng";
import { matchHands, replayHand } from "../engine/timeline";
import { deserializeMatch, serializeMatch } from "../game/save";
import { type OpenPacket, OpenQueue, holdFor, newestToShow, packHand, unpackHand } from "./openHands";
import { OpenTable } from "./openTable";
import { TableGame, frameOfMatch, localMatch, toLocal } from "./protocol";

/** Supabase stood in for by a channel that keeps what is sent, as the text that would go over the wire. */
class Channel {
  sent: { event: string; text: string }[] = [];
  handlers = new Map<string, (m: { payload: unknown }) => void>();
  on(kind: string, filter: { event: string }, handler: (m: { payload: unknown }) => void) {
    this.handlers.set(`${kind}:${filter.event}`, handler);
    return this;
  }
  subscribe(status: (s: string) => void) {
    this.up = () => status("SUBSCRIBED");
    this.up();
    return this;
  }
  up = () => {};
  track() {}
  presenceState() {
    return {};
  }
  send(m: { event: string; payload: unknown }) {
    this.sent.push({ event: m.event, text: JSON.stringify(m.payload) });
  }
  hear(event: string, payload: unknown) {
    this.handlers.get(`broadcast:${event}`)?.({ payload });
  }
}
let channel = new Channel();
vi.mock("./client", () => ({ supabase: { channel: () => channel, removeChannel: () => {} } }));
vi.stubGlobal("window", globalThis);
const { LiveShare, watchLive } = await import("./live");

const NAMES = ["Ann", "Bo", "Cy", "Di"];
const RULES = [{ stickTheDealer: true, pointsToWin: 10 }, { stickTheDealer: false, pointsToWin: 5 }, { stickTheDealer: true, pointsToWin: 3 }];

/** Plays a match at random, sealed when hand `sealAt` is in play, telling `each` of every position. */
function play(seed: number, sealAt: number, each: (match: MatchState) => void): MatchState {
  const rng = createRng(seed ^ 0x5eed);
  let match = createMatch({ seed, rules: RULES[seed % 3]! });
  for (;;) {
    if (match.handNumber >= sealAt) match = sealDeals(match);
    each(match);
    if (match.winner !== null) return match;
    if (match.hand.phase === "done") match = nextHand(match);
    else {
      const legal = legalActions(match.hand);
      // Passing often enough that hands are thrown in too, where the rules let them be.
      const pass = seed % 3 === 1 && rng() < 0.7 ? legal.find((a) => a.type === "pass") : undefined;
      match = applyMatchAction(match, pass ?? legal[Math.floor(rng() * legal.length)]!);
    }
  }
}

const HAND_KEYS = ["deal", "dealer", "match", "moves", "n", "names", "rules", "scores", "v"];

beforeEach(() => {
  channel = new Channel();
});

describe("what leaves the sharer's browser", () => {
  it("is only whole finished hands, with no seed and nothing to find a later hand with", () => {
    const seen = { alone: 0, euchred: 0, thrownIn: 0, last: 0, hands: 0 };
    for (let i = 0; i < 90; i++) {
      channel = new Channel();
      const share = new LiveShare("token", 0, "open");
      const seed = (i * 2654435761 + 12345) >>> 0;
      const me = (i % 4) as Seat;
      const sealAt = 1 + (i % 3);
      const known = new Set<number>();
      let before = channel.sent.length;
      const end = play(seed, sealAt, (match) => {
        const n = newestToShow(match);
        if (n !== null) share.pushHand(packHand(match, n, "abc", NAMES, me));
        const fresh = channel.sent.slice(before);
        before = channel.sent.length;
        const over = match.hand.phase === "done" ? match.handNumber : match.handNumber - 1;
        for (const { event, text } of fresh) {
          if (event === "frame") {
            // The word that this is how the game is shared: the same whatever is going on.
            expect(text).toBe('{"frame":null,"delay":0,"open":true}');
            continue;
          }
          const packet = JSON.parse(text) as OpenPacket;
          expect(Object.keys(packet).sort()).toEqual(HAND_KEYS);
          expect(packet.n).toBeLessThanOrEqual(over);
          known.add(packet.n);
          // Sent when the hand ends, or later: never in a hand's place while that hand is on.
          const hand = matchHands(match)[packet.n - 1]!;
          expect(hand.phase).toBe("done");
          expect(packet.moves.length).toBe(hand.log.length);
          expect(text).not.toContain(String(seed));
          expect(text).not.toContain(encodeMatch({ ...match, winner: 0 }).slice(0, 9));
          if (match.key) expect(text).not.toContain(match.key.secret);
          // Someone who found the seed from this deal still can't deal what isn't over.
          if (match.winner === null) {
            const secret = over + 1;
            expect(match.key!.from).toBeLessThanOrEqual(secret);
            const real = match.hand.phase === "done" ? nextHand(match).hand : matchHands(match)[secret - 1]!;
            const guess = deckFor(seed, secret).map(cardKey).join();
            const dealt = deckFor(seed, secret, match.key).map(cardKey).join();
            expect(guess).not.toBe(dealt);
            if (real.log.length === 0) expect(real.hands[(real.dealer + 1) % 4]!.map(cardKey).join()).toBe(dealt.split(",").slice(0, 5).join());
          }
        }
        // Someone arriving in the middle of a hand is told exactly what someone arriving at its start is.
        if (i % 9 === 0) {
          channel.hear("hello", {});
          const answer = channel.sent.slice(before).map((s) => s.text).join();
          before = channel.sent.length;
          if (known.size > 0) expect(answer).toContain(`"n":${Math.max(...known)},`);
          else expect(answer).toBe('{"frame":null,"delay":0,"open":true}');
        }
      });
      // Every hand from the first that may be shown was sent, the last one too.
      const hands = matchHands(end);
      expect(known.has(hands.length)).toBe(true);
      for (let n = sealAt; n <= hands.length; n++) expect(known.has(n)).toBe(true);
      for (const [h, hand] of hands.entries()) {
        const back = unpackHand(JSON.parse(JSON.stringify(packHand(end, h + 1, "abc", NAMES, me))))!;
        const truth = replayHand(end, h + 1, hand);
        expect(back.states).toHaveLength(truth.length);
        truth.forEach((state, step) => {
          for (const seat of SEATS) expect(back.states[step]!.hands[toLocal(seat, me)]!.map(cardKey).sort()).toEqual(state.hands[seat]!.map(cardKey).sort());
          expect(back.states[step]!.log.map((e) => e.action)).toEqual(state.log.map((e) => e.action));
        });
        expect(back.names).toEqual(SEATS.map((_, k) => NAMES[(k + me) % 4]));
        expect(back.winner === null).toBe(h + 1 < hands.length);
        seen.hands++;
        if (hand.alone) seen.alone++;
        if (hand.result?.kind === "thrownIn") seen.thrownIn++;
        else if (hand.result!.scoringTeam !== hand.result!.makers) seen.euchred++;
      }
      const last = unpackHand(packHand(end, hands.length, "abc", NAMES, me))!;
      expect(last.endScores).toEqual(me % 2 === 0 ? end.scores : [end.scores[1], end.scores[0]]);
      seen.last++;
    }
    // The random games did meet the cases that matter.
    expect(Math.min(seen.alone, seen.euchred, seen.thrownIn)).toBeGreaterThan(10);
  });

  it("holds every hand back while the one being played still comes from the seed", () => {
    play(77, 99, (match) => {
      if (match.winner === null) expect(newestToShow(match)).toBeNull();
      else expect(newestToShow(match)).toBe(match.handNumber);
    });
  });

  it("shows nothing from before it was agreed to", () => {
    play(8, 1, (match) => {
      const n = newestToShow(match, 3);
      if (n !== null) expect(n).toBeGreaterThanOrEqual(3);
      expect(() => packHand(match, match.handNumber + (match.hand.phase === "done" ? 1 : 0), "x", NAMES)).toThrow();
    });
  });

  it("carries nothing over when what watchers see is changed", () => {
    vi.useFakeTimers();
    const share = new LiveShare("token", 30, "mine");
    const match = createMatch({ seed: 5 });
    share.push(frameOfMatch(match, NAMES));
    share.setView("open");
    share.push(frameOfMatch(match, NAMES));
    vi.advanceTimersByTime(60_000);
    // An older watcher hears a goodbye and an empty frame, both of which it knows; no position ever comes.
    expect(channel.sent.map((s) => s.event)).toEqual(["frame", "bye", "frame"]);
    expect(channel.sent.every((s) => !s.text.includes("rank"))).toBe(true);
    vi.useRealTimers();
  });
});

describe("matches with a deal key", () => {
  it("uses the ChaCha20 block function (RFC 8439, 2.3.2)", () => {
    const key = [0x03020100, 0x07060504, 0x0b0a0908, 0x0f0e0d0c, 0x13121110, 0x17161514, 0x1b1a1918, 0x1f1e1d1c];
    const block = chachaBlock(key, 1, [0x09000000, 0x4a000000, 0]);
    expect(block.slice(0, 4)).toEqual([0xe4e7f110, 0x15593bd1, 0x1fdd0f50, 0xc47120a3]);
    expect(block[15]).toBe(0x4e3c50a2);
  });

  it("are packed, saved and handed out whole, and other matches as before", () => {
    const plain = play(12, 999, () => {});
    expect(encodeMatch(plain)[0]).toBe("A");
    expect(decodeMatch(encodeMatch(plain))).toEqual(plain);
    const keyed = play(12, 2, (match) => {
      // (Between hands, a save holds the hand just over: the next is dealt again when it is picked up.)
      if (match.winner === null && match.hand.log.length > 0) expect(deserializeMatch(serializeMatch(match))).toEqual(match);
    });
    expect(keyed.key!.from).toBe(3);
    expect(decodeMatch(encodeMatch(keyed))).toEqual(keyed);
    const actions = encodeMatch(keyed).slice(33);
    const game = TableGame.restore(keyed.seed, matchHands(keyed)[0]!.dealer, actions, keyed.rules, keyed.key)!;
    expect(game.match.key).toEqual(keyed.key);
    const final = { seed: keyed.seed, key: keyed.key!, firstDealer: matchHands(keyed)[0]!.dealer, rules: keyed.rules, actions };
    expect(localMatch(final, 0)).toEqual(keyed);
    expect(localMatch(final, 1)!.scores).toEqual([keyed.scores[1], keyed.scores[0]]);
  });
});

describe("a watcher", () => {
  const match = play(30, 1, () => {});
  const packets = matchHands(match).map((_, h) => packHand(match, h + 1, "m1", NAMES));

  it("refuses anything that isn't one whole legal hand", () => {
    const good = packets[0]!;
    expect(unpackHand(good)).not.toBeNull();
    const bad: unknown[] = [
      null,
      7,
      "x",
      [],
      {},
      { ...good, v: 2 },
      { ...good, match: "x".repeat(33) },
      { ...good, match: "<b>" },
      { ...good, n: 0 },
      { ...good, n: 1.5 },
      { ...good, n: 1e9 },
      { ...good, dealer: 4 },
      { ...good, dealer: ((good.dealer + 1) % 4) as Seat },
      { ...good, rules: null },
      { ...good, rules: { stickTheDealer: true, pointsToWin: 1e6 } },
      { ...good, scores: [0] },
      { ...good, scores: [-1, 0] },
      { ...good, scores: [99, 0] },
      { ...good, names: ["a", "b", "c"] },
      { ...good, names: ["a", "b", "c", "x".repeat(41)] },
      { ...good, names: ["a", "b", "c", { toString: () => "d" }] },
      { ...good, deal: good.deal.slice(1) },
      { ...good, deal: good.deal[1]! + good.deal.slice(1) },
      { ...good, deal: "_" + good.deal.slice(1) },
      { ...good, deal: good.deal.repeat(1000) },
      { ...good, moves: good.moves.slice(0, -1) },
      { ...good, moves: good.moves + good.moves.at(-1)! },
      { ...good, moves: "w".repeat(5000) },
      { ...good, moves: "!!!!!!!!!!!!" },
    ];
    for (const packet of bad) expect(unpackHand(packet), JSON.stringify(packet)?.slice(0, 80)).toBeNull();
  });

  it("is given only sound hands by the channel, and hears when the game is shared the other way", () => {
    const got: string[] = [];
    watchLive("token", { onFrame: () => got.push("frame"), onHand: (h) => got.push(`hand ${h.handNumber}`), onWaiting: (why) => got.push(why) });
    channel.hear("frame", { frame: null, delay: 0, open: true });
    channel.hear("hand", { ...packets[0]!, moves: "" });
    channel.hear("hand", packets[0]!);
    channel.hear("frame", { frame: null, delay: 0, open: true, idle: true });
    channel.hear("frame", { frame: null, delay: 30 });
    channel.hear("frame", { frame: frameOfMatch(createMatch({ seed: 5 }), NAMES), delay: 0 });
    channel.hear("bye", { open: true });
    channel.hear("bye", {});
    expect(got).toEqual(["connecting", "open", "hand 1", "idle", "delayed", "frame", "stopped"]);
  });

  it("sees the hands in order, once each, and is taken forward when far behind", () => {
    const hands = packets.map((p) => unpackHand(p)!);
    const queue = new OpenQueue();
    expect(queue.next()).toBeNull();
    expect(queue.add(hands[0]!)).toBe(true);
    // Sent again for someone else who has just arrived.
    expect(queue.add(hands[0]!)).toBe(false);
    expect(queue.next()).toEqual({ hand: hands[0], skipped: 0 });
    expect(queue.tempo).toBe(1);
    // The sharer's page was reloaded: the same hand under another name.
    expect(queue.add({ ...hands[0]!, match: "m2" })).toBe(false);
    expect(queue.add({ ...hands[1]!, match: "m2" })).toBe(true);
    const slower = queue.tempo;
    expect(slower).toBeLessThan(1);
    queue.add({ ...hands[2]!, match: "m2" });
    expect(queue.tempo).toBeLessThan(slower);
    expect(queue.next()!.hand.handNumber).toBe(2);
    for (const hand of hands.slice(3)) queue.add({ ...hand, match: "m2" });
    expect(queue.waiting).toBeLessThanOrEqual(4);
    const next = queue.next()!;
    expect(next.hand.handNumber).toBe(hands.length);
    expect(next.skipped).toBe(hands.length - 3);
    expect(queue.next()).toBeNull();
    // Another match starts from its first hand again.
    expect(queue.add({ ...hands[0]!, match: "m3" })).toBe(true);
  });

  it("holds every moment of a hand for a while", () => {
    const hand = unpackHand(packets[0]!)!;
    const total = hand.states.reduce((ms, s) => ms + holdFor(s), 0);
    expect(hand.states.every((s) => holdFor(s) >= 400)).toBe(true);
    expect(total).toBeGreaterThan(12_000);
    expect(total).toBeLessThan(40_000);
  });
});

describe("asking the table", () => {
  const gwen = { user_id: "g", name: "Gwen" };
  const hal = { user_id: "h", name: "Hal" };
  it("shows nothing until everyone seated has said yes, and stops at any no", () => {
    const table = new OpenTable();
    expect(table.notice).toBeNull();
    table.seat([gwen, hal]);
    table.want(true);
    expect(table.on).toBe(false);
    expect(table.notice).toMatchObject({ on: false, watching: 0 });
    table.answer("g", true);
    expect(table.unanswered).toEqual(["Hal"]);
    expect(table.on).toBe(false);
    table.answer("h", true);
    table.watch(2);
    expect(table.notice).toMatchObject({ on: true, watching: 2 });
    // Someone new sits down: they are asked too.
    table.seat([gwen, hal, { user_id: "i", name: "Ida" }]);
    expect(table.on).toBe(false);
    table.seat([gwen, hal]);
    expect(table.on).toBe(true);
    table.answer("h", false);
    expect(table.on).toBe(false);
    expect(table.refused).toEqual(["Hal"]);
    expect(table.notice).toBeNull();
    const before = JSON.stringify(table);
    table.want(true);
    expect(JSON.stringify(table)).toBe(before);
    table.want(true, true);
    expect(table.notice).toMatchObject({ again: true, on: false });
    table.answer("h", true);
    expect(table.on).toBe(true);
    table.want(false);
    expect(table.on).toBe(false);
  });

  it("needs nobody's word with only bots at the table", () => {
    const table = new OpenTable();
    table.want(true);
    expect(table.on).toBe(true);
  });
});
