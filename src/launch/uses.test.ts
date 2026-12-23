import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sql from "../../supabase/migrations/20261223010000_use_linked.sql?raw";
import { COUNTS_OFF_KEY, USES_KEY, setCounts } from "./counts";
import type { Backend } from "./rpc";
import { PARTS, countUse, usesOn } from "./uses";

describe("the parts of the game people use", () => {
  let kept: Map<string, string>;
  let sent: { url: string; body: unknown }[];
  const to: Backend = {
    url: "https://db.example",
    key: "public-key",
    fetch: (async (url: string, init: RequestInit) => {
      sent.push({ url, body: JSON.parse(String(init.body)) });
      return new Response(null, { status: 204 });
    }) as unknown as typeof fetch,
  };
  const browser = (over: Record<string, unknown> = {}) => {
    vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 (iPhone) Safari/604.1", onLine: true, ...over });
    vi.stubGlobal("location", { hostname: "euchre-room.vercel.app" });
  };
  beforeEach(() => {
    kept = new Map();
    sent = [];
    vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) });
    browser();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("sends the day and the part, once a day for each", async () => {
    vi.useFakeTimers({ now: new Date(2026, 11, 23, 12) });
    for (const part of ["game", "game", "review", "game", "review"] as const) await countUse(part, to);
    expect(sent.map((s) => s.body)).toEqual([{ p_day: "2026-12-23", p_part: "game" }, { p_day: "2026-12-23", p_part: "review" }]);
    expect(sent[0]!.url).toBe("https://db.example/rest/v1/rpc/count_use");
    vi.setSystemTime(new Date(2026, 11, 24, 0, 1));
    await countUse("game", to);
    expect(sent.at(-1)!.body).toEqual({ p_day: "2026-12-24", p_part: "game" });
    expect(sent).toHaveLength(3);
  });
  it("sends nothing, and keeps nothing, for whoever asks not to be counted", async () => {
    await countUse("game", to);
    setCounts(false);
    await countUse("review", to);
    expect([...kept.keys()]).toEqual([COUNTS_OFF_KEY]);
    setCounts(true);
    for (const over of [{ doNotTrack: "1" }, { globalPrivacyControl: true }, { webdriver: true }, { onLine: false }]) {
      browser(over);
      await countUse("review", to);
    }
    expect(sent).toHaveLength(1);
    expect(kept.size).toBe(0);
  });
  it("starts over from anything it can't read", () => {
    for (const bad of [null, "", "{", "[]", "5", '{"day":"2026-12-22","parts":["game"]}', '{"day":"2026-12-23","parts":"game"}']) expect(usesOn(bad, "2026-12-23")).toEqual({ day: "2026-12-23", parts: [] });
    expect(usesOn('{"day":"2026-12-23","parts":["review","nonsense","game"]}', "2026-12-23").parts).toEqual(["game", "review"]);
  });
  it("is quiet without storage", async () => {
    vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => { throw new Error("full"); } });
    await expect(countUse("game", to)).resolves.toBeUndefined();
    expect(sent).toHaveLength(0);
  });
  it("knows the same parts as the database", () => {
    const lists = [...sql.matchAll(/part in \(([^)]*)\)/g)].map((m) => [...m[1]!.matchAll(/'(\w+)'/g)].map((x) => x[1]));
    expect(lists).toEqual([[...PARTS], [...PARTS]]);
    expect(USES_KEY).toMatch(/^euchre\.launch\./);
  });
});
