import { describe, expect, it } from "vitest";
import { addDays, dailyPuzzle, dailyShareText, dailyStreak, dayKey, dayNumber, dayOf, parseDaily } from "./daily";
import type { PuzzleData } from "./types";

const pack = Array.from({ length: 7 }, (_, i) => ({ id: `p${i}` }) as PuzzleData);
const start = { y: 2026, m: 12, d: 21 };

describe("the daily puzzle", () => {
  it("is the same puzzle all day and for everyone", () => {
    expect(dailyPuzzle(pack, start)).toBe(dailyPuzzle(pack, dayOf(new Date(2026, 11, 21, 23, 59))));
    expect(dayKey(dayOf(new Date(2026, 0, 5, 0, 0)))).toBe("2026-01-05");
  });

  it("goes through the whole pack before any puzzle comes back", () => {
    const first = addDays(start, -(dayNumber(start) % pack.length));
    for (const run of [0, 1, 2]) {
      const ids = pack.map((_, i) => dailyPuzzle(pack, addDays(first, run * pack.length + i))!.id);
      expect(new Set(ids).size).toBe(pack.length);
    }
    const a = pack.map((_, i) => dailyPuzzle(pack, addDays(first, i))!.id);
    const b = pack.map((_, i) => dailyPuzzle(pack, addDays(first, pack.length + i))!.id);
    expect(a).not.toEqual(b);
  });

  it("counts days across months, years and clock changes", () => {
    expect(dayNumber({ y: 2026, m: 1, d: 1 })).toBe(0);
    expect(dayNumber({ y: 2027, m: 1, d: 1 })).toBe(365);
    expect(addDays({ y: 2026, m: 12, d: 31 }, 1)).toEqual({ y: 2027, m: 1, d: 1 });
    expect(dayNumber({ y: 2025, m: 12, d: 31 })).toBe(-1);
    expect(dailyPuzzle(pack, { y: 2025, m: 6, d: 1 })).not.toBeNull();
    expect(dailyPuzzle([], start)).toBeNull();
  });

  it("keeps a streak of days solved, which a missed or unsolved day ends", () => {
    const log = { "2026-12-19": { id: "a", solved: true }, "2026-12-20": { id: "b", solved: true } };
    // Today not played yet: yesterday's streak still stands.
    expect(dailyStreak(log, start)).toBe(2);
    expect(dailyStreak({ ...log, "2026-12-21": { id: "c", solved: true } }, start)).toBe(3);
    expect(dailyStreak({ ...log, "2026-12-21": { id: "c", solved: false } }, start)).toBe(0);
    expect(dailyStreak(log, addDays(start, 1))).toBe(0);
    expect(dailyStreak({}, start)).toBe(0);
  });

  it("reads back only well-formed days and words the result", () => {
    const text = JSON.stringify({ v: 1, days: { "2026-12-21": { id: "a", solved: true }, nonsense: { id: "b", solved: true }, "2026-12-20": { id: 4 } } });
    expect(parseDaily(text)).toEqual({ "2026-12-21": { id: "a", solved: true } });
    expect(parseDaily("{")).toEqual({});
    expect(dailyShareText(start, { id: "a", solved: true }, 3)).toBe("Euchre Room daily · Dec 21 · solved first try 🔥 3");
    expect(dailyShareText(start, { id: "a", solved: false }, 0)).toBe("Euchre Room daily · Dec 21 · missed");
  });
});
