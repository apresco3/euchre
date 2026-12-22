import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { COUNTS_OFF_KEY, VISITS_KEY, asksNotToTrack, countVisit, countedHost, daysUsed, mayCount, parseVisits, setCounts, sinceFirst, visitOf, withDay } from "./counts";
import type { Backend } from "./rpc";

const SAFARI = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1";

describe("the ranges a visit is told in", () => {
  it("days since the first", () => {
    expect([-3, 0, 1, 2, 6, 7, 13, 14, 29, 30, 400].map(sinceFirst)).toEqual(["0", "0", "1", "2-6", "2-6", "7-13", "7-13", "14-29", "14-29", "30+", "30+"]);
  });
  it("different days used", () => {
    expect([1, 2, 3, 5, 6, 10, 11, 90].map(daysUsed)).toEqual(["1", "2", "3-5", "3-5", "6-10", "6-10", "11+", "11+"]);
  });
});

describe("once a day for each page", () => {
  it("counts the first look of a day at a page and no more", () => {
    const first = visitOf(null, "2026-12-30", "main", false);
    expect(first.visit).toEqual({ p_day: "2026-12-30", p_page: "main", p_installed: false, p_since_first: "0", p_days_used: "1" });
    expect(visitOf(first.log, "2026-12-30", "main", false).visit).toBeNull();
    // The other page the same day is a visit of its own, and not another day.
    const simple = visitOf(first.log, "2026-12-30", "simple", true);
    expect(simple.visit).toMatchObject({ p_page: "simple", p_installed: true, p_days_used: "1" });
    expect(visitOf(simple.log, "2026-12-30", "main", false).visit).toBeNull();
    // Over the end of a year.
    const later = visitOf(simple.log, "2027-01-02", "main", false);
    expect(later.visit).toMatchObject({ p_since_first: "2-6", p_days_used: "2" });
    expect(later.log).toEqual({ first: "2026-12-30", last: "2027-01-02", days: 2, sent: { main: "2027-01-02", simple: "2026-12-30" } });
  });
  it("counts days, not looks", () => {
    let log = withDay(null, "2026-12-01");
    for (const day of ["2026-12-01", "2026-12-02", "2026-12-02", "2026-12-09"]) log = withDay(log, day);
    expect(log.days).toBe(3);
  });
  it("reads back what it kept and starts again from anything else", () => {
    const { log } = visitOf(null, "2026-12-22", "main", false);
    expect(parseVisits(JSON.stringify(log))).toEqual(log);
    for (const bad of [null, "", "{", "[]", "null", '{"first":"x","last":"2026-12-22","days":1}', '{"first":"2026-12-22","last":"2026-12-22","days":0}']) expect(parseVisits(bad)).toBeNull();
    expect(parseVisits('{"first":"2026-12-22","last":"2026-12-22","days":1,"sent":{"main":5}}')?.sent).toEqual({});
  });
});

describe("who is not counted", () => {
  it("a developer's machine and previews", () => {
    expect(["euchre-room.vercel.app", "euchreroom.com", "www.euchreroom.com"].map(countedHost)).toEqual([true, true, true]);
    for (const host of ["localhost", "127.0.0.1", "192.168.1.20", "[::1]", "::1", "", "app.localhost", "mac.local", "x.test", "euchre-room-git-feat-launch-someone.vercel.app", "euchre-room-abc123.vercel.app"]) expect(countedHost(host), host).toBe(false);
  });
  it("whoever asks not to be, whoever switched it off, and machines", () => {
    const host = "euchre-room.vercel.app";
    expect(mayCount(host, { userAgent: SAFARI }, false)).toBe(true);
    expect(mayCount(host, { userAgent: SAFARI }, true)).toBe(false);
    expect(mayCount(host, { userAgent: SAFARI, doNotTrack: "1" }, false)).toBe(false);
    expect(mayCount(host, { userAgent: SAFARI, globalPrivacyControl: true }, false)).toBe(false);
    expect(mayCount(host, { userAgent: SAFARI, webdriver: true }, false)).toBe(false);
    expect(mayCount(host, { userAgent: "Mozilla/5.0 (compatible; Googlebot/2.1)" }, false)).toBe(false);
    expect(mayCount(host, { userAgent: SAFARI.replace("Version", "HeadlessChrome") }, false)).toBe(false);
    // "0", "unspecified" and nothing at all are not a request.
    expect([null, undefined, "0", "unspecified"].map((doNotTrack) => asksNotToTrack({ userAgent: SAFARI, doNotTrack }))).toEqual([false, false, false, false]);
  });
});

describe("counting a visit", () => {
  let kept: Map<string, string>;
  let calls: { url: string; init: RequestInit }[];
  let answer: () => Promise<Response>;
  const to: Backend = {
    url: "https://db.example/",
    key: "public-key",
    fetch: ((url: string, init: RequestInit) => {
      calls.push({ url, init });
      return answer();
    }) as unknown as typeof fetch,
  };
  const browser = (over: Record<string, unknown> = {}) => {
    vi.stubGlobal("navigator", { userAgent: SAFARI, maxTouchPoints: 5, onLine: true, ...over });
    vi.stubGlobal("location", { hostname: "euchre-room.vercel.app" });
    vi.stubGlobal("window", { matchMedia: () => ({ matches: false }) });
  };
  beforeEach(() => {
    kept = new Map();
    calls = [];
    answer = async () => new Response(null, { status: 204 });
    vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) });
    browser();
  });
  afterEach(() => void vi.unstubAllGlobals());

  it("sends one small request with five values and the public key, and no more that day", async () => {
    await countVisit("main", to);
    await countVisit("main", to);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://db.example/rest/v1/rpc/count_visit");
    expect(Object.keys(JSON.parse(String(calls[0]!.init.body))).sort()).toEqual(["p_day", "p_days_used", "p_installed", "p_page", "p_since_first"]);
    expect(calls[0]!.init.headers).toEqual({ apikey: "public-key", "Content-Type": "application/json" });
    expect(calls[0]!.init.credentials).toBe("omit");
    await countVisit("simple", to);
    expect(calls).toHaveLength(2);
  });
  it("says nothing of a request that fails, and doesn't send another", async () => {
    answer = async () => Promise.reject(new TypeError("Failed to fetch"));
    await expect(countVisit("main", to)).resolves.toBeUndefined();
    await countVisit("main", to);
    expect(calls).toHaveLength(1);
  });
  it("sends nothing and keeps nothing when it is off or asked not to", async () => {
    setCounts(false);
    await countVisit("main", to);
    setCounts(true);
    for (const over of [{ doNotTrack: "1" }, { globalPrivacyControl: true }, { webdriver: true }]) {
      browser(over);
      await countVisit("main", to);
    }
    expect(calls).toHaveLength(0);
    expect(kept.size).toBe(0);
  });
  it("waits for another time without a connection", async () => {
    browser({ onLine: false });
    await countVisit("main", to);
    expect([calls.length, kept.size]).toEqual([0, 0]);
    browser();
    await countVisit("main", to);
    expect(calls).toHaveLength(1);
  });
  it("switched off, forgets the days; without storage, counts nothing", async () => {
    await countVisit("main", to);
    setCounts(false);
    expect([...kept.keys()]).toEqual([COUNTS_OFF_KEY]);
    expect(kept.has(VISITS_KEY)).toBe(false);
    vi.stubGlobal("localStorage", {
      getItem: () => null,
      setItem: () => {
        throw new Error("full");
      },
    });
    await countVisit("main", to);
    expect(calls).toHaveLength(1);
  });
  it("is nothing on a site built without the online part", async () => {
    vi.stubGlobal("fetch", () => {
      throw new Error("asked");
    });
    await countVisit("main");
    expect(kept.size).toBe(0);
  });
});
