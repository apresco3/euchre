import { describe, expect, it } from "vitest";
import { GRADING } from "../analysis/grading";
import { LEVEL_RATINGS, START_RATING, emptyProgress, expectedScore, gameKey, nextPuzzle, overall, parseStored, scannedKey, solvedCount, withResult } from "./store";
import type { PuzzleData } from "./types";

const puzzle = (id: string, level: 1 | 2 | 3 = 2, cat: PuzzleData["cat"] = "bidding"): PuzzleData => ({ id, seed: 1, hand: 1, dealer: 0, acts: "", opts: [], best: "P", obvious: "O", loss: 0.4, err: 0.05, deals: 400, cat, level });
/** One of the player's own mistakes, found with the grading in use now. */
const own = (id: string): PuzzleData => ({ ...puzzle(id), at: 5, g: GRADING });

describe("practice progress", () => {
  it("starts level with a medium puzzle a little above it", () => {
    expect(expectedScore(LEVEL_RATINGS[2], 2)).toBeCloseTo(0.5);
    expect(expectedScore(START_RATING, 1)).toBeGreaterThan(0.5);
    expect(expectedScore(START_RATING, 3)).toBeLessThan(0.5);
  });

  it("moves the rating more for a hard puzzle solved than an easy one", () => {
    const start = emptyProgress();
    const easy = withResult(start, puzzle("a", 1), true).rating - start.rating;
    const hard = withResult(start, puzzle("b", 3), true).rating - start.rating;
    expect(easy).toBeGreaterThan(0);
    expect(hard).toBeGreaterThan(easy);
    expect(withResult(start, puzzle("a", 1), false).rating).toBeLessThan(start.rating);
  });

  it("keeps the streak, the best streak and the tallies by kind", () => {
    let p = emptyProgress();
    p = withResult(p, puzzle("a"), true);
    p = withResult(p, puzzle("b", 2, "leads"), true);
    expect(p.streak).toBe(2);
    p = withResult(p, puzzle("c"), false);
    expect(p.streak).toBe(0);
    expect(p.bestStreak).toBe(2);
    expect(p.cats.bidding).toEqual({ tried: 2, solved: 1 });
    expect(p.cats.leads).toEqual({ tried: 1, solved: 1 });
    expect(overall(p)).toEqual({ tried: 3, solved: 2 });
    expect(solvedCount(p)).toBe(2);
    // Solved later: it counts as solved from then on, and the latest go is remembered.
    p = withResult(p, puzzle("c"), true);
    expect(p.done.c).toEqual({ n: 2, solved: true, last: true });
    expect(solvedCount(p)).toBe(3);
    p = withResult(p, puzzle("c"), false);
    expect(p.done.c).toEqual({ n: 3, solved: true, last: false });
  });

  it("never lets the rating fall through the floor", () => {
    let p = emptyProgress();
    for (let i = 0; i < 400; i++) p = withResult(p, puzzle("a", 1), false);
    expect(p.rating).toBeGreaterThanOrEqual(400);
  });

  it("reads back what it stored and shrugs off anything else", () => {
    const p = withResult(emptyProgress(), puzzle("a"), true);
    const text = JSON.stringify({ v: 1, progress: p, mine: [own("m1"), { nonsense: true }], scanned: [scannedKey("k"), 3] });
    const back = parseStored(text);
    expect(back.progress).toEqual(p);
    expect(back.mine.map((m) => m.id)).toEqual(["m1"]);
    // A mistake stored before the match score was kept has none; one that doesn't read is dropped, the puzzle kept.
    expect(back.mine[0]!.score).toBeUndefined();
    const scored = JSON.stringify({ v: 1, mine: [{ ...own("m2"), score: [7, 9] }, { ...own("m3"), score: [1, "x"] }, { ...own("m4"), score: 5 }] });
    expect(parseStored(scored).mine.map((m) => m.score)).toEqual([[7, 9], undefined, undefined]);
    expect(back.scanned).toEqual([scannedKey("k")]);
    for (const bad of [null, "", "{", "[]", '{"v":2}', '{"v":1,"progress":{"rating":"high","cats":{"bidding":{"tried":1,"solved":5}}}}']) {
      expect(parseStored(bad).progress).toEqual(emptyProgress());
    }
  });

  it("names a game by its record", () => {
    expect(gameKey("abc")).toBe(gameKey("abc"));
    expect(gameKey("abc")).not.toBe(gameKey("abd"));
  });
});

describe("the next puzzle", () => {
  const set = [puzzle("a"), puzzle("b"), puzzle("c")];

  it("goes through the set in order, never repeating the one just shown", () => {
    let p = emptyProgress();
    expect(nextPuzzle(set, p, null)?.id).toBe("a");
    p = withResult(p, set[0]!, false);
    expect(nextPuzzle(set, p, "a")?.id).toBe("b");
    p = withResult(p, set[1]!, true);
    expect(nextPuzzle(set, p, "b")?.id).toBe("c");
    p = withResult(p, set[2]!, true);
    // All answered: the one last got wrong comes back first.
    expect(nextPuzzle(set, p, "c")?.id).toBe("a");
    p = withResult(p, set[0]!, true);
    // All solved: round again, the least practised first.
    expect(nextPuzzle(set, p, "a")?.id).toBe("b");
  });

  it("goes on through the set when puzzles are skipped, then starts over", () => {
    const four = ["a", "b", "c", "d"].map((id) => puzzle(id));
    const skipping = (p: ReturnType<typeof emptyProgress>, times: number) => {
      let shown: string[] = [];
      const ids: string[] = [];
      for (let i = 0; i < times; i++) {
        const next = nextPuzzle(four, p, shown.at(-1) ?? null, shown)!.id;
        shown = [...shown.filter((id) => id !== next), next];
        ids.push(next);
      }
      return ids.join("");
    };
    expect(skipping(emptyProgress(), 9)).toBe("abcdabcda");
    // Solved ones are left out while others are open; one got wrong comes after those never answered.
    const some = withResult(withResult(emptyProgress(), four[0]!, false), four[2]!, true);
    expect(skipping(some, 6)).toBe("bdabda");
    // With everything solved it goes round them all.
    expect(skipping(four.reduce((p, x) => withResult(p, x, true), emptyProgress()), 8)).toBe("abcdabcd");
  });

  it("copes with a set of one or none", () => {
    expect(nextPuzzle([], emptyProgress(), null)).toBeNull();
    expect(nextPuzzle([set[0]!], emptyProgress(), "a")?.id).toBe("a");
  });

  it("leaves out mistakes found with an earlier grading, and the list of games looked through with it", () => {
    // Kept before the match score counted: no mark on the puzzle, a bare key in the list. The games are looked through again.
    const old = JSON.stringify({ v: 1, progress: withResult(emptyProgress(), puzzle("m0"), true), mine: [{ ...puzzle("m0"), at: 5, score: [9, 6] }, { ...own("m1"), g: GRADING - 1 }, own("m2")], scanned: ["k0", `k1:${GRADING - 1}`, scannedKey("k2")] });
    const back = parseStored(old);
    expect(back.mine.map((m) => m.id)).toEqual(["m2"]);
    expect(back.scanned).toEqual([scannedKey("k2")]);
    // How the puzzle went is kept: if the game still shows the mistake, it comes back with its record.
    expect(back.progress.done.m0?.solved).toBe(true);
  });

  it("keeps the well-formed parts of a reset: progress empty, own puzzles untouched", () => {
    const mine = [own("m1")];
    const stored = parseStored(JSON.stringify({ v: 1, progress: withResult(emptyProgress(), puzzle("a"), true), mine, scanned: [scannedKey("k")] }));
    expect(stored.progress.done.a?.solved).toBe(true);
    // What resetProgress writes back: the same record with fresh progress.
    const after = parseStored(JSON.stringify({ v: 1, ...stored, progress: emptyProgress() }));
    expect(after.progress).toEqual(emptyProgress());
    expect(after.mine.map((m) => m.id)).toEqual(["m1"]);
    expect(after.scanned).toEqual([scannedKey("k")]);
  });
});
