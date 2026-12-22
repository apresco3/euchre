import { describe, expect, it } from "vitest";
import { effectiveSuit } from "../engine/cards";
import { teamOf } from "../engine/hand";
import { TRUMP_IN_ALL, countPuzzle, nextCount } from "./count";

describe("count trump", () => {
  const some = Array.from({ length: 60 }, (_, i) => nextCount(i * 7919));

  it("asks about a hand you called and lead in, after two or three tricks", () => {
    for (const { state, played, mine, out } of some) {
      expect(state.maker).toBe(0);
      expect(state.turn).toBe(0);
      expect([2, 3]).toContain(state.tricks.length);
      expect(state.trick?.plays ?? []).toEqual([]);
      expect(teamOf(state.maker!)).toBe(0);
      expect(played.length + mine.length + out.length).toBe(TRUMP_IN_ALL);
      expect(mine.length).toBeGreaterThan(0);
      expect(mine.length).toBeLessThan(state.hands[0]!.length);
    }
  });

  it("answers from what can be known, and never says gone while someone has one", () => {
    for (const { state, left, out } of some) {
      expect(left).toBe(out.length > 0);
      const held = [1, 2, 3].some((s) => state.hands[s]!.some((c) => effectiveSuit(c, state.trump) === state.trump));
      if (held) expect(left).toBe(true);
    }
  });

  it("mixes the answers, and gives the same question for the same seed", () => {
    const yes = some.filter((p) => p.left).length;
    expect(yes).toBeGreaterThan(18);
    expect(yes).toBeLessThan(42);
    expect(countPuzzle(some[0]!.seed)).toEqual(some[0]);
  });
});
