import { afterEach, describe, expect, it, vi } from "vitest";
import { type Action, legalActions } from "../engine/hand";
import { type MatchState, applyMatchAction, createMatch, nextHand } from "../engine/match";
import { decodeMatch } from "../engine/record";
import { gameNote } from "../ui/share";
import { isFirstVisit } from "../ui/settings";
import { browserFamily, isIosSafari } from "./device";
import { MAX_MESSAGE, cleanText, newKey, sendFeedback } from "./feedback";
import { tipFor } from "./install";
import { moveRef, moveWords, refSpot } from "./reviewRef";
import type { Backend } from "./rpc";

const WEBKIT = "AppleWebKit/605.1.15 (KHTML, like Gecko)";
const UA = {
  iphone: `Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) ${WEBKIT} Version/18.6 Mobile/15E148 Safari/604.1`,
  mac: `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ${WEBKIT} Version/18.6 Safari/605.1.15`,
  iphoneChrome: `Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) ${WEBKIT} CriOS/140.0.0.0 Mobile/15E148 Safari/604.1`,
  inApp: `Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) ${WEBKIT} Mobile/15E148`,
  chrome: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
  edge: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0",
  samsung: "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/28.0 Chrome/130.0.0.0 Mobile Safari/537.36",
  opera: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 OPR/120.0.0.0",
  firefox: "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0",
};
const facts = (userAgent: string, maxTouchPoints = 0) => ({ userAgent, maxTouchPoints });

describe("the browser", () => {
  it("is told by family only", () => {
    expect(Object.values(UA).map((ua) => browserFamily(facts(ua)))).toEqual(["Safari", "Safari", "Chrome", "Other", "Chrome", "Edge", "Samsung Internet", "Opera", "Firefox"]);
  });
  it("is Safari on an iPhone or iPad, not a Mac's, another browser's or a page inside an app", () => {
    expect(isIosSafari(facts(UA.iphone, 5))).toBe(true);
    expect(isIosSafari(facts(UA.mac, 5))).toBe(true); // an iPad says it is a Mac
    for (const ua of [UA.mac, UA.iphoneChrome, UA.inApp, UA.chrome]) expect(isIosSafari(facts(ua))).toBe(false);
  });
});

describe("the tip about the Home Screen", () => {
  const due = { way: "ios", firstVisit: false, played: true, dismissed: false } as const;
  it("is due from the second visit on, once something was played", () => {
    expect(tipFor(due)).toBe("ios");
    expect(tipFor({ ...due, way: "button" })).toBe("button");
    expect(tipFor({ ...due, firstVisit: true })).toBeNull();
    expect(tipFor({ ...due, played: false })).toBeNull();
  });
  it("is not shown once dismissed, in the app itself, or where there is nothing to say", () => {
    expect(tipFor({ ...due, dismissed: true })).toBeNull();
    expect(tipFor({ ...due, way: "installed" })).toBeNull();
    expect(tipFor({ ...due, way: "menu" })).toBeNull();
  });
});

describe("the welcome", () => {
  afterEach(() => void vi.unstubAllGlobals());
  const store = (keys: string[]) => vi.stubGlobal("localStorage", { length: keys.length, key: (i: number) => keys[i] ?? null });
  it("still comes up when only a visit was counted", () => {
    store(["euchre.launch.visits"]);
    expect(isFirstVisit()).toBe(true);
    store(["euchre.launch.visits", "euchre.seenHelp"]);
    expect(isFirstVisit()).toBe(false);
  });
});

describe("feedback", () => {
  const at = { screen: "home", version: "2026-12-22", viewport: "390x664", browser: "Safari" };
  const server = (answer: () => Promise<Response>) => {
    const sent: Record<string, unknown>[] = [];
    const to: Backend = {
      url: "https://db.example",
      key: "public-key",
      fetch: ((_url: string, init: RequestInit) => {
        sent.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        return answer();
      }) as unknown as typeof fetch,
    };
    return { sent, to };
  };
  const draft = { message: "  Too fast\r\nfor me \u0000\u001b[31m ", contact: " ", key: newKey() };

  it("sends the text, tidied, and the four facts, and nothing else", async () => {
    const { sent, to } = server(async () => new Response(null, { status: 204 }));
    expect(await sendFeedback(draft, at, to)).toBe("sent");
    expect(sent).toEqual([{ p_key: draft.key, p_message: "Too fast\nfor me [31m", p_contact: null, p_screen: "home", p_version: "2026-12-22", p_viewport: "390x664", p_browser: "Safari" }]);
  });
  it("tells a flood, a failure and no connection apart", async () => {
    expect(await sendFeedback(draft, at, server(async () => new Response("{}", { status: 429 })).to)).toBe("busy");
    expect(await sendFeedback(draft, at, server(async () => new Response("{}", { status: 500 })).to)).toBe("failed");
    expect(await sendFeedback(draft, at, server(async () => Promise.reject(new TypeError("Failed to fetch"))).to)).toBe("offline");
  });
  it("keeps to the length the database takes", () => {
    expect(cleanText("x".repeat(1500), MAX_MESSAGE)).toHaveLength(1000);
    expect(cleanText("\u0007 \n ", MAX_MESSAGE)).toBe("");
  });
  it("makes a new key for each message", () => {
    expect(newKey()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(newKey()).not.toBe(newKey());
  });
});

describe("the move a message is about", () => {
  const at = (phase: "bid1" | "bid2" | "discard" | "play", tricks = 0) => ({ phase, tricks: Array.from({ length: tricks }, () => []) as never });
  it("is told by hand, trick or bid, and seat, in the letters the database takes", () => {
    const refs = [moveRef(8, 0, at("play", 1)), moveRef(1, 3, at("bid1")), moveRef(19, 2, at("bid2")), moveRef(2, 1, at("discard"))];
    expect(refs).toEqual(["h8-t2-s0", "h1-b1-s3", "h19-b2-s2", "h2-d-s1"]);
    for (const ref of refs) expect(`review:${ref}`).toMatch(/^[a-z0-9:-]{1,60}$/);
  });
  it("reads as words on the sheet", () => {
    expect(moveWords(8, "your", { type: "orderUp", alone: false }, at("bid1"))).toBe("hand 8, your order-up");
    expect(moveWords(8, "West's", { type: "callTrump", suit: "hearts", alone: true }, at("bid2"))).toBe("hand 8, West's call alone");
    expect(moveWords(2, "your", { type: "pass" }, at("bid2"))).toBe("hand 2, your pass in round 2");
    expect(moveWords(2, "your", { type: "play", card: { rank: "A", suit: "hearts" } }, at("play", 2))).toBe("hand 2, your card in trick 3");
  });
});

/** A game played with any legal move, and the reference and place of every one of them. */
function anyGame(seed: number, key?: MatchState["key"]) {
  let match = createMatch({ seed, key });
  let r = seed;
  const refs: { ref: string; handNumber: number; step: number }[] = [];
  while (match.winner === null) {
    if (match.hand.phase === "done") match = nextHand(match);
    const options = legalActions(match.hand);
    r = (r * 1103515245 + 12345) % 2147483648;
    const action = (options.find((a: Action) => a.type === "pass" && r % 3 > 0) ?? options[r % options.length])!;
    const [handNumber, before] = [match.handNumber, match.hand];
    match = applyMatchAction(match, action);
    const step = before.log.length;
    const seat = (match.handNumber === handNumber ? match.hand : before).log[step]!.seat;
    refs.push({ ref: moveRef(handNumber, seat, before), handNumber, step });
  }
  return { match, refs };
}

describe("a game sent with a message", () => {
  it("is the level and the record of a game link, and reads back as that game", () => {
    for (let seed = 1; seed < 40; seed++) {
      const { match, refs } = anyGame(seed);
      const note = gameNote(match, "strong")!;
      // The database's own check (20261222040000_feedback_game.sql).
      expect(note).toMatch(/^[cse][.][A-Za-z0-9_-]+$/);
      expect(note.length).toBeLessThanOrEqual(800);
      const back = decodeMatch(note.slice(2));
      expect(back.scores).toEqual(match.scores);
      // Every move of it is found again from its reference, lone hands included.
      for (const { ref, handNumber, step } of refs) expect(refSpot(back, ref), ref).toEqual({ handNumber, step });
    }
  });
  it("is not offered for a game that isn't over or one with a deal key, as every friends' table has", () => {
    expect(gameNote(createMatch({ seed: 3 }), "strong")).toBeNull();
    expect(gameNote(anyGame(3, { secret: "A".repeat(22), from: 1 }).match, "strong")).toBeNull();
  });
  it("is looked at from the start where the move isn't in it", () => {
    const { match } = anyGame(5);
    for (const ref of [null, "", "h99-t1-s0", "h0-t1-s0", "h1-t9-s0", "h1-b2-s7", "h1-t1-s0 ", "<h1-t1-s0>"]) expect(refSpot(match, ref), String(ref)).toBeNull();
  });
  it("goes in a value of its own, which a message without one doesn't mention", async () => {
    const bodies: Record<string, unknown>[] = [];
    const to = { url: "https://db.example", key: "k", fetch: (async (_: string, init: RequestInit) => (bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>), new Response(null, { status: 204 }))) as unknown as typeof fetch };
    const facts = { screen: "review:h1-t1-s0", version: "", viewport: "1x1", browser: "Other" };
    await sendFeedback({ message: "x", contact: "", key: newKey(), game: "s.AAAAAAAAAA" }, facts, to);
    await sendFeedback({ message: "x", contact: "", key: newKey(), game: null }, facts, to);
    expect(bodies.map((b) => b.p_game)).toEqual(["s.AAAAAAAAAA", undefined]);
    expect("p_game" in bodies[1]!).toBe(false);
  });
});
