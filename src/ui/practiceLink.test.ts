import { describe, expect, it } from "vitest";
import packText from "../puzzles/pack.json?raw";
import { type PuzzleData, leadUp, nothingMissed, puzzleDecision } from "../puzzles/puzzle";

/** Hands that were posted with a link to them (#puzzle=ID): the pack must keep them, and their answers. */
describe("hands posted with a link", () => {
  const pack = JSON.parse(packText) as PuzzleData[];
  it.each([["g4bvr-0", "P"], ["g4cmz-3", "O"], ["g25xo-9", "JC"]])("%s is there with its answer", (id, best) => {
    const p = pack.find((q) => q.id === id || q.was === id)!;
    expect(p.best).toBe(best);
    expect(() => puzzleDecision(p)).not.toThrow();
  });
});

/** Nobody can be asked to know what they were not shown (Practice plays the earlier tricks out; a Rush leaves such hands alone). */
describe("the tricks before a puzzle", () => {
  const pack = JSON.parse(packText) as PuzzleData[];
  it("are shown card by card, from the first lead to the question", () => {
    let mid = 0;
    for (const p of pack) {
      const { before } = puzzleDecision(p);
      const steps = leadUp(p);
      expect(nothingMissed(p)).toBe(before.phase !== "play" || before.tricks.length === 0);
      if (steps.length === 0) continue;
      mid++;
      expect(steps[0]!.tricks.length + steps[0]!.trick!.plays.length).toBe(0);
      expect(steps.at(-1)).toEqual(before);
      steps.slice(1).forEach((s, i) => expect(s.log.length).toBe(steps[i]!.log.length + 1));
    }
    expect(mid).toBeGreaterThan(50);
    // Enough are left for a three-minute Rush.
    expect(pack.length - mid).toBeGreaterThan(60);
  });
});
