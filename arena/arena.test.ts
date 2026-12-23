import { describe, expect, it } from "vitest";
import { heuristicAction } from "../src/ai/heuristic";
import { type Card, cardKey, createDeck, parseCard } from "../src/engine/cards";
import { type Action, type HandState, type Seat, applyAction, dealHand, isLegal, legalActions, partnerOf } from "../src/engine/hand";
import { deckFor } from "../src/engine/match";
import { createRng } from "../src/engine/rng";
import { observe } from "../src/engine/view";
import { type ArenaRules, type Decision, ProtocolError, cardAt, cardCode, cardId, readBinary, readCompact, readJson, writeBinary, writeCompact, writeJson } from "./protocol";
import { Recorder } from "./record";
import { Session } from "./session";
import { type Asked, askBinary, askCompact, askJson } from "./testing";
import { legalFor, think } from "./think";

const RULES: ArenaRules = { target: 10, fixedHands: 0, stick: true, canadian: false };

/** Every decision of some hands played half by rule and half at random, so that all sorts of spots come up. */
function decisions(seeds: number): Asked[] {
  const out: Asked[] = [];
  for (let seed = 1; seed <= seeds; seed++) {
    const rng = createRng(seed);
    let s: HandState = dealHand(deckFor(seed, 77), (seed % 4) as Seat);
    const scores = [seed % 10, (seed * 7) % 10] as const;
    while (s.phase !== "done") {
      out.push({ state: s, scores, handNumber: (seed % 20) + 1, game: (seed * 0x01234567 >>> 0).toString(16).padStart(8, "0"), id: `req_${out.length}` });
      const legal = legalActions(s);
      s = applyAction(s, rng() < 0.4 ? legal[Math.floor(rng() * legal.length)]! : heuristicAction(observe(s, s.turn)));
    }
  }
  return out;
}
const all = decisions(120);
/** What our own table would show the seat, but for the marks only our own games carry. */
const shown = (a: Asked) => {
  const v = observe(a.state, a.state.turn);
  return { ...v, trick: v.trick ? { ...v.trick, winner: null } : null };
};

describe("the arena's protocol", () => {
  it("numbers the cards as the arena does", () => {
    // From the table in the specification.
    for (const [id, code] of [[0, "9s"], [3, "9d"], [6, "Tc"], [9, "Jh"], [11, "Jd"], [16, "Ks"], [21, "Ah"], [23, "Ad"]] as const) {
      expect(cardCode(cardAt(id))).toBe(code);
      expect(cardId(cardAt(id))).toBe(id);
    }
    expect(createDeck().map(cardId).sort((a, b) => a - b)).toEqual(Array.from({ length: 24 }, (_, i) => i));
  });

  it("reads a decision to just what our own table shows that seat, in all three spellings", () => {
    const kinds = new Set<string>();
    const compact = readCompact(askCompact(all, RULES));
    const binary = readBinary(askBinary(all, RULES));
    all.forEach((a, i) => {
      kinds.add(`${a.state.phase}${a.state.alone ? " alone" : ""}`);
      const want = shown(a);
      for (const d of [readJson(askJson(a, RULES)), compact[i]!, binary[i]!]) {
        expect(d.view).toEqual(want);
        expect(d.scores).toEqual(a.scores);
        expect(d.game).toBe(`g_${a.game}`);
        expect(d.handNumber).toBe(a.handNumber);
      }
      expect(compact[i]!.id).toBe(a.id);
      expect(binary[i]!.id).toBe(i);
    });
    expect(kinds).toEqual(new Set(["bid1", "bid2", "discard", "play", "play alone", "discard alone"]));
  });

  it("reads the example in the specification", () => {
    const d = readCompact({ v: "1.0", bid: "batch_77", r: [10, 1, 0, 0], d: [{ id: "req_1a_9f2b1c", gid: "g_9f3a1c2e", hn: 3, dt: 3, s: 2, d: 3, sc: [3, 2], h: [9, 21, 16, 2], u: 13, od: -1, t: 1, mk: 0, ga: 0, so: -1, bh: [[0, 1, 1, -1, 0]], ct: [[0, 0, [[0, 11], [1, 1], [2, 5], [3, 13]]]], tr: [0, 0, [[0, 20], [1, 0]]], la: [[4, 16]], tb: 1000 }] })[0]!;
    expect(d.view.hand.map(cardKey)).toEqual(["JH", "AH", "KS", "9C"]);
    expect(d.view.trump).toBe("hearts");
    expect(legalFor(d.view)).toEqual([{ type: "play", card: parseCard("KS") }]);
    expect(writeCompact(think(d, 1))).toEqual([4, 16]);
  });

  it("plays fixed-hand games for points, and only games to 10 for the win", () => {
    const some = all.slice(0, 3);
    expect(readBinary(askBinary(some, { ...RULES, fixedHands: 8 }))[0]!.scores).toBeNull();
    expect(readCompact(askCompact(some, RULES), 8)[0]!.scores).toBeNull();
    expect(readBinary(askBinary(some, { ...RULES, target: 5 }))[0]!.scores).toBeNull();
  });

  it("writes the answers", () => {
    const card: Card = { suit: "spades", rank: "K" };
    const moves: Action[] = [{ type: "pass" }, { type: "orderUp", alone: true }, { type: "callTrump", suit: "diamonds", alone: true }, { type: "discard", card }, { type: "play", card }];
    expect(moves.map(writeJson)).toEqual([{ type: "PASS" }, { type: "ORDER_UP", alone: true }, { type: "CALL_TRUMP", suit: "d", alone: true }, { type: "DISCARD", card: "Ks" }, { type: "PLAY_CARD", card: "Ks" }]);
    expect(moves.map(writeCompact)).toEqual([[0], [1, 1], [2, 3, 1], [3, 16], [4, 16]]);
    expect([...writeBinary(moves.map((action, id) => ({ id: id + 300, action })))]).toEqual([0x45, 0x52, 1, 0, 0, 5, 1, 44, 0, 0, 1, 45, 0b00110000, 0, 1, 46, 0b01011100, 0, 1, 47, 0b01100000, 16, 1, 48, 0b10000000, 16]);
  });

  it("turns down nonsense as a bad message, never with another error", () => {
    const good = askBinary(all.slice(200, 230), RULES);
    for (let n = 0; n < good.length; n += 7) expect(() => readBinary(good.slice(0, n))).toThrow(ProtocolError);
    const rng = createRng(5);
    for (let k = 0; k < 3000; k++) {
      const b = good.slice();
      for (let j = 0; j < 4; j++) b[Math.floor(rng() * b.length)] = Math.floor(rng() * 256);
      try {
        readBinary(b);
      } catch (e) {
        expect(e).toBeInstanceOf(ProtocolError);
      }
    }
  });
});

describe("the bot there", () => {
  it("knows the legal moves", () => {
    const key = (a: Action) => JSON.stringify(a);
    for (const a of all) expect(legalFor(shown(a)).map(key).sort()).toEqual(legalActions(a.state).map(key).sort());
  });

  it("always makes a legal move, thinking or not", () => {
    const list = readBinary(askBinary(all, RULES));
    list.forEach((d, i) => {
      expect(isLegal(all[i]!.state, think(d, 0))).toBe(true);
      if (i % 4 === 0) expect(isLegal(all[i]!.state, think(d, 0.2))).toBe(true);
    });
  });

  it("orders its partner up alone where that is the rule", () => {
    let seen = 0;
    for (const d of readBinary(askBinary(all, { ...RULES, canadian: true }))) {
      const a = think(d, 0);
      if (a.type === "orderUp" && d.view.seat === partnerOf(d.view.dealer) && ++seen) expect(a.alone).toBe(true);
    }
    expect(seen).toBeGreaterThan(0);
  });

  const session = () => new Session({ name: "Test", version: "1", author: "Test" }, async (ds: readonly Decision[]) => ds.map((d) => think(d, 0)));

  it("answers the whole conversation", async () => {
    const s = session();
    const ask = async (m: Record<string, unknown>) => JSON.parse(await s.text(JSON.stringify({ corrId: 7, timeoutMs: 1000, ...m })));
    expect((await ask({ op: "health" })).payload.capabilities.encodings).toContain("binary");
    const start = (rules: object) => ({ op: "tournament_start", payload: { runId: "run_1", rules: { targetScore: 10, fixedHands: 8, stickTheDealer: true, canadianLoner: false, defendAlone: false, ...rules } } });
    expect(await ask(start({}))).toMatchObject({ corrId: 7, statusCode: 200, ok: true, payload: { accepted: true } });
    expect((await ask(start({ defendAlone: true }))).statusCode).toBe(403);
    const one = all[40]!;
    const single = await ask({ op: "decide", encoding: "json", payload: askJson(one, RULES) });
    expect(single.payload.requestId).toBe(one.id);
    const some = all.slice(100, 140);
    const batch = await ask({ op: "decide_batch", encoding: "compact-json", runId: "run_1", payload: askCompact(some, RULES) });
    expect(batch.payload.bid).toBe("batch_1");
    expect(batch.payload.res.map((r: unknown[]) => r[0])).toEqual(some.map((a) => a.id));
    const plain = await ask({ op: "decide_batch", encoding: "json", payload: { batchId: "b", rules: askJson(one, RULES).rules, decisions: some.map((a) => ({ ...askJson(a, RULES), rules: undefined })) } });
    expect(plain.payload.responses).toHaveLength(40);
    expect(await ask({ op: "decide", payload: {} })).toMatchObject({ corrId: 7, statusCode: 400, ok: false });
    expect(await ask({ op: "dance" })).toMatchObject({ statusCode: 400 });
    expect(JSON.parse(await s.text("{"))).toMatchObject({ statusCode: 400 });
    // Binary: the frame's number, how long there is, then the batch.
    const frame = new Uint8Array([0, 0, 1, 44, 3, 232, ...askBinary(some, RULES)]);
    const reply = await s.binary(frame);
    expect([...reply.slice(0, 12)]).toEqual([0, 0, 1, 44, 0, 200, 0x45, 0x52, 1, 0, 0, 40]);
    expect([...(await s.binary(frame.slice(0, 50))).slice(0, 6)]).toEqual([0, 0, 1, 44, 1, 144]);
  });

  it("records what it was asked and did, and plays on when the disk fails", async () => {
    let kept = "";
    const recorder = new Recorder((_, text) => void (kept += text));
    const asked = all.slice(0, 40);
    const session = new Session({ name: "x", version: "1", author: "x" }, async (ds) => ds.map((d) => think(d, 0)), recorder);
    const answer = JSON.parse(await session.text(JSON.stringify({ corrId: 1, op: "decide_batch", encoding: "compact-json", timeoutMs: 1000, payload: askCompact(asked, RULES) })));
    await session.text(JSON.stringify({ corrId: 2, op: "game_end", payload: { gameId: "g_1" } }));
    expect(kept).toBe("");
    recorder.flush();
    recorder.flush();
    const lines = kept.trimEnd().split("\n").map((l) => JSON.parse(l));
    expect(lines).toHaveLength(41);
    expect(lines[40]).toMatchObject({ what: "game_end", payload: { gameId: "g_1" } });
    asked.forEach((a, i) => {
      expect(lines[i]).toMatchObject({ what: "move", game: `g_${a.game}`, hand: a.handNumber, scores: a.scores });
      expect(lines[i].view.hand).toEqual(observe(a.state, a.state.turn).hand.map(cardCode));
    });
    expect(answer.payload.res).toHaveLength(40);

    let problems = 0;
    const broken = new Recorder(() => { throw new Error("full"); }, () => problems++);
    broken.said("a", 1);
    broken.flush();
    broken.said("b", 2);
    broken.flush();
    expect(problems).toBe(1);
  });
});
