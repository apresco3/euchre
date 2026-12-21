import { describe, expect, it } from "vitest";
import type { HistoryEntry, Tally } from "../game/history";
import { type Progress, type Stored, emptyProgress, withResult } from "../puzzles/store";
import type { PuzzleData } from "../puzzles/types";
import type { Settings } from "../ui/settings";
import { mergeHistory, mergePractice, mergeProgress, mergeSettings } from "./merge";

const TALLY: Tally = { hands: 8, yourCalls: 2, yourCallsMade: 1, teamCalls: 4, teamCallsMade: 3, euchresFor: 1, euchresAgainst: 1, lonersTried: 0, lonersMade: 0 };
const game = (code: string, at: number, accuracy?: number): HistoryEntry => ({ at, code, level: "strong", scores: [10, 6], won: true, tally: TALLY, ...(accuracy === undefined ? {} : { accuracy }) });

describe("merging the history", () => {
  it("keeps every game from both sides once, newest first", () => {
    const { entries, upload } = mergeHistory([game("a", 30), game("b", 10)], [game("c", 20), game("b", 10)]);
    expect(entries.map((e) => e.code)).toEqual(["a", "c", "b"]);
    expect(upload.map((e) => e.code)).toEqual(["a"]);
  });

  it("keeps the better review of a game and sends it up only when the account's differs", () => {
    const { entries, upload } = mergeHistory([game("a", 5, 91.2), game("b", 4)], [game("a", 5, 88), game("b", 4, 70)]);
    expect(entries.find((e) => e.code === "a")!.accuracy).toBe(91.2);
    expect(entries.find((e) => e.code === "b")!.accuracy).toBe(70);
    expect(upload.map((e) => e.code)).toEqual(["a"]);
  });

  it("lets a review made with a later grading stand over an earlier one, whichever is higher", () => {
    // The account's 95 was graded on points alone; this device has reviewed the game again with the score counted.
    const mine = { ...game("a", 5, 88), grading: 2 };
    const one = mergeHistory([mine], [game("a", 5, 95)]);
    expect(one.entries[0]).toMatchObject({ accuracy: 88, grading: 2 });
    expect(one.upload.map((e) => e.code)).toEqual(["a"]);
    const other = mergeHistory([game("a", 5, 95)], [mine]);
    expect(other.entries).toEqual(one.entries);
    expect(other.upload).toEqual([]);
    // Two reviews with the same grading: the better, as ever, and its mark with it.
    expect(mergeHistory([{ ...game("a", 5, 88), grading: 2 }], [{ ...game("a", 5, 90), grading: 2 }]).entries[0]).toMatchObject({ accuracy: 90, grading: 2 });
    // A mark with no accuracy means nothing.
    expect(mergeHistory([game("a", 5)], [game("a", 5, 70)]).entries[0]!.accuracy).toBe(70);
  });

  it("is the same whichever device goes first, and settles", () => {
    const a = [game("a", 5, 80), game("x", 9)];
    const b = [game("a", 5, 85), game("y", 7)];
    const ab = mergeHistory(a, b).entries;
    const ba = mergeHistory(b, a).entries;
    expect(ab).toEqual(ba);
    const again = mergeHistory(ab, ba);
    expect(again.entries).toEqual(ab);
    expect(again.upload).toEqual([]);
  });

  it("leaves cleared games gone and keeps to the limit", () => {
    const { entries, upload } = mergeHistory([game("old", 10), game("new", 50)], [game("older", 5), game("mid", 40)], 20, 2);
    expect(entries.map((e) => e.code)).toEqual(["new", "mid"]);
    expect(upload.map((e) => e.code)).toEqual(["new"]);
  });
});

const puzzle = (id: string, cat: PuzzleData["cat"] = "bidding"): Pick<PuzzleData, "id" | "cat" | "level"> => ({ id, cat, level: 2 });
const stored = (progress: Progress, mine: string[] = [], scanned: string[] = []): Stored => ({
  progress,
  mine: mine.map((id, i) => ({ id, acts: "", opts: [], at: 100 - i }) as unknown as PuzzleData),
  scanned,
});

describe("merging practice", () => {
  const cat = Object.keys(emptyProgress().cats)[0] as PuzzleData["cat"];

  it("adds up what two devices did since they last agreed", () => {
    const base = withResult(emptyProgress(), puzzle("p1", cat), true);
    const phone = withResult(withResult(base, puzzle("p2", cat), true), puzzle("p3", cat), false);
    const laptop = withResult(base, puzzle("p4", cat), true);
    const merged = mergeProgress(phone, laptop, base);
    expect(merged.cats[cat]).toEqual({ tried: 4, solved: 3 });
    expect(Object.keys(merged.done).sort()).toEqual(["p1", "p2", "p3", "p4"]);
    expect(merged.rating).toBeCloseTo(base.rating + (phone.rating - base.rating) + (laptop.rating - base.rating), 6);
    // The same puzzle answered on both: the tries add.
    const both = mergeProgress(withResult(base, puzzle("p1", cat), false), withResult(base, puzzle("p1", cat), true), base);
    expect(both.done["p1"]!.n).toBe(3);
    expect(both.done["p1"]!.solved).toBe(true);
    expect(both.cats[cat].tried).toBe(3);
  });

  it("changes nothing when neither side has moved, and takes the side that did", () => {
    const base = withResult(emptyProgress(), puzzle("p1", cat), true);
    expect(mergeProgress(base, base, base)).toEqual(base);
    const moved = withResult(base, puzzle("p2", cat), false);
    expect(mergeProgress(base, moved, base)).toEqual(moved);
    expect(mergeProgress(moved, base, base)).toEqual(moved);
  });

  it("carries a reset to the other devices", () => {
    const base = withResult(withResult(emptyProgress(), puzzle("p1", cat), true), puzzle("p2", cat), true);
    const merged = mergeProgress(emptyProgress(), base, base);
    expect(merged).toEqual(emptyProgress());
  });

  it("with nothing in common, keeps the fuller side of each count", () => {
    const phone = withResult(withResult(emptyProgress(), puzzle("p1", cat), true), puzzle("p2", cat), true);
    const laptop = withResult(emptyProgress(), puzzle("p1", cat), false);
    const merged = mergeProgress(laptop, phone, null);
    expect(merged.cats[cat]).toEqual({ tried: 2, solved: 2 });
    expect(merged.rating).toBe(phone.rating);
    expect(merged.done["p1"]).toEqual({ n: 1, solved: true, last: false });
    expect(mergeProgress(phone, laptop, null).rating).toBe(phone.rating);
  });

  it("joins your own puzzles and the games looked through, and leaves a device alone when the account is empty", () => {
    const local = stored(emptyProgress(), ["m1", "m2"], ["g1"]);
    const remote = stored(emptyProgress(), ["m2", "m3"], ["g2", "g1"]);
    const merged = mergePractice(local, remote, null);
    expect(merged.mine.map((m) => m.id).sort()).toEqual(["m1", "m2", "m3"]);
    expect(merged.scanned).toEqual(["g1", "g2"]);
    expect(mergePractice(local, null, null)).toBe(local);
  });
});

describe("merging settings", () => {
  const base: Settings = { speed: "normal", pauseAfterTrick: false, autoPlayLast: true, sound: false, fourColor: false, botLevel: "expert" };

  it("keeps what changed here, follows the account for the rest", () => {
    const local: Settings = { ...base, sound: true };
    const remote: Settings = { ...base, fourColor: true, speed: "fast" };
    expect(mergeSettings(local, remote, base)).toEqual({ ...base, sound: true, fourColor: true, speed: "fast" });
  });

  it("keeps a new setting chosen on this device, and takes one chosen on another", () => {
    const { seatNumbers: _, ...older } = base;
    const usual = { seatNumbers: true };
    expect(mergeSettings({ ...base, seatNumbers: false }, { ...base, seatNumbers: true }, older, usual).seatNumbers).toBe(false);
    expect(mergeSettings({ ...base, seatNumbers: true }, { ...base, seatNumbers: false }, older, usual).seatNumbers).toBe(false);
  });

  it("takes the account's settings on a device that has never synced, and ignores junk", () => {
    expect(mergeSettings(base, { ...base, speed: "slow" }, null).speed).toBe("slow");
    expect(mergeSettings(base, { speed: 3 as unknown as Settings["speed"] }, null)).toEqual(base);
    expect(mergeSettings(base, null, null)).toEqual(base);
  });
});
