import { describe, expect, it } from "vitest";
import packText from "../puzzles/pack.json?raw";
import { type PuzzleData, puzzleDecision } from "../puzzles/puzzle";

/** Hands that were posted with a link to them (#puzzle=ID): the pack must keep them, and their answers. */
describe("hands posted with a link", () => {
  const pack = JSON.parse(packText) as PuzzleData[];
  it.each([["g4bvr-0", "P"], ["g4cmz-3", "O"], ["g25xo-9", "JC"]])("%s is there with its answer", (id, best) => {
    const p = pack.find((q) => q.id === id || q.was === id)!;
    expect(p.best).toBe(best);
    expect(() => puzzleDecision(p)).not.toThrow();
  });
});
