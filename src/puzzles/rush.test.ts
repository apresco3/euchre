import { describe, expect, it, vi } from "vitest";
import { MAX_STRIKES, answered, finish, rng, rushOrder, rushShareText, startRun } from "./rush";
import { loadBests, parseBests, recordRush } from "./rushStore";
import type { PuzzleData } from "./types";

const make = (id: string, level: 1 | 2 | 3, loss: number) => ({ id, level, loss }) as PuzzleData;
const pack = [make("h1", 3, 0.3), make("e1", 1, 0.9), make("m1", 2, 0.6), make("e2", 1, 1.4), make("h2", 3, 0.4), make("m2", 2, 0.5), make("e3", 1, 1.1)];

describe("rush order", () => {
  it("goes by level, then by loss within a band", () => {
    const order = rushOrder(pack, rng(1));
    expect(order.map((p) => p.level)).toEqual([1, 1, 1, 2, 2, 3, 3]);
    expect(order).toHaveLength(pack.length);
  });
  it("is easy-first on a big pack: levels never go back and early bands hold the biggest margins", () => {
    const big = Array.from({ length: 60 }, (_, i) => make(`p${i}`, ((i % 3) + 1) as 1 | 2 | 3, 1 + i / 100));
    const order = rushOrder(big, rng(7));
    for (let i = 1; i < order.length; i++) expect(order[i]!.level).toBeGreaterThanOrEqual(order[i - 1]!.level);
    const firstLevel = order.filter((p) => p.level === 1);
    // The first band of six is the six biggest losses of the level, shuffled.
    expect(new Set(firstLevel.slice(0, 6).map((p) => p.id))).toEqual(new Set(big.filter((p) => p.level === 1).sort((a, b) => b.loss - a.loss).slice(0, 6).map((p) => p.id)));
  });
  it("is the same for the same seed and differs for another", () => {
    const big = Array.from({ length: 40 }, (_, i) => make(`p${i}`, 1, 1 + i / 100));
    expect(rushOrder(big, rng(3)).map((p) => p.id)).toEqual(rushOrder(big, rng(3)).map((p) => p.id));
    expect(rushOrder(big, rng(3)).map((p) => p.id)).not.toEqual(rushOrder(big, rng(4)).map((p) => p.id));
  });
});

describe("rush scoring", () => {
  it("scores right answers and ends on the third strike", () => {
    let run = startRun("survival");
    run = answered(run, "a", true);
    run = answered(run, "b", true);
    run = answered(run, "c", false);
    run = answered(run, "d", false);
    expect(run).toMatchObject({ score: 2, strikes: 2, over: false, missed: ["c", "d"] });
    run = answered(run, "e", true);
    run = answered(run, "f", false);
    expect(run).toMatchObject({ score: 3, strikes: MAX_STRIKES, over: true, reason: "strikes" });
    // Nothing counts after the end.
    expect(answered(run, "g", true)).toBe(run);
  });
  it("keeps the first reason an ended run had", () => {
    const run = finish(startRun("timed"), "time");
    expect(run.reason).toBe("time");
    expect(finish(run, "cleared").reason).toBe("time");
  });
  it("words the share text", () => {
    expect(rushShareText({ mode: "timed", score: 14 })).toBe("Euchre Room Puzzle Rush: 14 🔥");
    expect(rushShareText({ mode: "survival", score: 0 })).toBe("Euchre Room Puzzle Survival: 0");
  });
});

describe("rush bests", () => {
  it("reads what is well formed and nothing else", () => {
    expect(parseBests(JSON.stringify({ v: 1, best: { timed: 9, survival: -2 } }))).toEqual({ timed: 9, survival: 0 });
    expect(parseBests("nonsense")).toEqual({ timed: 0, survival: 0 });
    expect(parseBests(null)).toEqual({ timed: 0, survival: 0 });
  });
});

describe("rush bests kept with the progress", () => {
  it("brings the earlier store's bests over once, then records runs with the progress", () => {
    const data = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
      removeItem: (k: string) => void data.delete(k),
    });
    try {
      data.set("euchre.rush", JSON.stringify({ v: 1, best: { timed: 9, survival: 4 } }));
      expect(loadBests()).toEqual({ timed: 9, survival: 4 });
      // The old store is gone, and what it held is in the progress (which follows the account).
      expect(data.has("euchre.rush")).toBe(false);
      expect(JSON.parse(data.get("euchre.progress")!).rush).toEqual({ timed: { best: 9, runs: 1 }, survival: { best: 4, runs: 1 } });
      expect(recordRush("timed", 7)).toEqual({ best: 9, record: false });
      expect(recordRush("timed", 11)).toEqual({ best: 11, record: true });
      expect(loadBests()).toEqual({ timed: 11, survival: 4 });
      // A stale copy turning up again never lowers a best.
      data.set("euchre.rush", JSON.stringify({ v: 1, best: { timed: 2, survival: 4 } }));
      expect(loadBests()).toEqual({ timed: 11, survival: 4 });
      expect(JSON.parse(data.get("euchre.progress")!).rush.survival.runs).toBe(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
