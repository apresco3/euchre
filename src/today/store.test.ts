import { beforeEach, describe, expect, it } from "vitest";
import { dayKey } from "../puzzles/daily";
import { playSet, setMatch, setMoves, todaySeed } from "./deal";
import { leaveToday, setTodayActive, todayActive, todayOnTable, todayStatus } from "./index";
import { type TodayLog, clearPlay, loadPlay, loadToday, mergeToday, parseToday, recordBot, recordToday, savePlay, storeToday, todayStored } from "./store";
import { legalActions } from "../engine/hand";

// A stand-in for the browser's storage.
const memory = new Map<string, string>();
(globalThis as { localStorage?: unknown }).localStorage = {
  getItem: (key: string) => memory.get(key) ?? null,
  setItem: (key: string, value: string) => void memory.set(key, value),
  removeItem: (key: string) => void memory.delete(key),
};

const NOW = new Date(2026, 11, 21, 15, 0, 0);
const KEY = "2026-12-21";

beforeEach(() => {
  memory.clear();
  setTodayActive(false);
});

describe("the log of days", () => {
  it("keeps the first result of a day and takes the bot's score once", () => {
    expect(recordToday(KEY, { at: 100, you: [1, -1, 2, 1], moves: "abc" }).first).toBe(true);
    expect(recordToday(KEY, { at: 200, you: [4, 4, 4, 4] }).first).toBe(false);
    expect(loadToday()[KEY]!.you).toEqual([1, -1, 2, 1]);
    recordBot(KEY, [1, 1, 1, 1], "xyz");
    recordBot(KEY, [2, 2, 2, 2], "zzz");
    expect(loadToday()[KEY]).toEqual({ at: 100, you: [1, -1, 2, 1], bot: [1, 1, 1, 1], moves: "abc", botMoves: "xyz" });
    // Nothing to add the bot's score to on a day not played.
    recordBot("2026-12-22", [1, 1, 1, 1], "xyz");
    expect(loadToday()["2026-12-22"]).toBeUndefined();
  });

  it("drops what isn't a result when it is read", () => {
    const days = {
      [KEY]: { at: 5, you: [1, 2, -4, -1], bot: [1, 1, 1, 1], moves: "ab-_9", botMoves: "cd" },
      "2026-12-20": { at: 5, you: [1, 2, 3, 1] },
      "2026-12-19": { at: 5, you: [1, 2, 1] },
      "2026-12-18": { at: 0, you: [1, 2, 1, 1] },
      "bad-key": { at: 5, you: [1, 2, 1, 1] },
      "2026-12-17": { at: 5, you: [1, 2, 1, 1], bot: [9, 9, 9, 9], moves: "not moves!", botMoves: "ab" },
    };
    const log = parseToday(JSON.stringify({ v: 1, days }));
    expect(Object.keys(log).sort()).toEqual(["2026-12-17", KEY]);
    expect(log[KEY]).toEqual(days[KEY]);
    expect(log["2026-12-17"]).toEqual({ at: 5, you: [1, 2, 1, 1] });
    expect(parseToday("nonsense")).toEqual({});
    expect(parseToday(JSON.stringify({ v: 2, days }))).toEqual({});
  });

  it("keeps the moves of recent days only", () => {
    const log: TodayLog = {};
    for (let d = 1; d <= 20; d++) log[`2026-11-${String(d).padStart(2, "0")}`] = { at: d, you: [1, 1, 1, 1], bot: [1, 1, 1, 1], moves: "ab", botMoves: "cd" };
    const kept = todayStored(log).days;
    expect(Object.keys(kept)).toHaveLength(20);
    expect(kept["2026-11-20"]!.moves).toBe("ab");
    expect(kept["2026-11-07"]!.moves).toBe("ab");
    expect(kept["2026-11-06"]).toEqual({ at: 6, you: [1, 1, 1, 1], bot: [1, 1, 1, 1] });
  });

  it("merges two devices: every day, the earlier result of a day, the bot's score from either", () => {
    const local: TodayLog = {
      [KEY]: { at: 300, you: [1, 1, 1, 1], bot: [2, 2, 2, 2], moves: "aa", botMoves: "bb" },
      "2026-12-20": { at: 50, you: [2, 2, 2, 2], moves: "cc" },
      "2026-12-19": { at: 70, you: [-1, -1, -1, -1] },
    };
    const remote: TodayLog = {
      [KEY]: { at: 200, you: [-2, -2, -2, -2], moves: "dd" },
      "2026-12-20": { at: 90, you: [4, 4, 4, 4], bot: [1, 1, 1, 1], botMoves: "ee" },
      "2026-12-18": { at: 10, you: [1, 2, 1, 2] },
    };
    const merged = mergeToday(local, remote);
    expect(merged[KEY]).toEqual({ at: 200, you: [-2, -2, -2, -2], moves: "dd", bot: [2, 2, 2, 2], botMoves: "bb" });
    expect(merged["2026-12-20"]).toEqual({ at: 50, you: [2, 2, 2, 2], moves: "cc", bot: [1, 1, 1, 1], botMoves: "ee" });
    expect(merged["2026-12-19"]).toEqual(local["2026-12-19"]);
    expect(merged["2026-12-18"]).toEqual(remote["2026-12-18"]);
    // Either device ends up with the same log, whichever way round it merges.
    expect(mergeToday(remote, local)).toEqual(merged);
    expect(mergeToday(merged, remote)).toEqual(merged);
    // With nothing to tell two results apart, the account's stands.
    expect(mergeToday({ [KEY]: { at: 5, you: [1, 1, 1, 1] } }, { [KEY]: { at: 5, you: [2, 2, 2, 2] } })[KEY]!.you).toEqual([2, 2, 2, 2]);
  });
});

describe("where the player stands with today", () => {
  const someMoves = async (n: number) => {
    const seed = todaySeed({ y: 2026, m: 12, d: 21 });
    const done = (await playSet(setMatch(seed), (match) => legalActions(match.hand)[0]!))!;
    return setMoves(done).slice(0, n);
  };

  it("is new, then playing, then done with a score", async () => {
    expect(todayStatus(NOW)).toEqual({ state: "new", day: { y: 2026, m: 12, d: 21 } });
    expect(dayKey(todayStatus(NOW).day)).toBe(KEY);
    // Dealt and not a move made yet: still to be played.
    savePlay({ day: KEY, moves: "", counted: true, open: true });
    expect(todayStatus(NOW).state).toBe("new");
    const all = await someMoves(1000);
    savePlay({ day: KEY, moves: all.slice(0, 3), counted: true, open: true });
    expect(todayStatus(NOW)).toMatchObject({ state: "playing", hand: 1 });
    // A set played again for fun, or one left over from another day, isn't the day's.
    savePlay({ day: KEY, moves: all.slice(0, 3), counted: false, open: true });
    expect(todayStatus(NOW).state).toBe("new");
    savePlay({ day: "2026-12-20", moves: all.slice(0, 3), counted: true, open: true });
    expect(todayStatus(NOW).state).toBe("new");

    recordToday(KEY, { at: 1, you: [1, -2, 2, 1] });
    expect(todayStatus(NOW)).toEqual({ state: "done", day: { y: 2026, m: 12, d: 21 }, score: 2, hands: [1, -2, 2, 1], bot: null, botHands: null });
    recordBot(KEY, [1, 1, -1, 1], "ab");
    expect(todayStatus(NOW)).toMatchObject({ state: "done", score: 2, bot: 2, botHands: [1, 1, -1, 1] });
    // The next day starts afresh.
    expect(todayStatus(new Date(2026, 11, 22, 0, 0, 1)).state).toBe("new");
  });

  it("remembers whether the set has the table, and what leaving does to it", () => {
    savePlay({ day: KEY, moves: "ww", counted: true, open: false });
    setTodayActive(true);
    expect(todayActive()).toBe(true);
    expect(loadPlay()!.open).toBe(true);
    expect(todayOnTable()).toBe("counted");
    // The day's own set waits where it was left.
    leaveToday();
    expect(todayActive()).toBe(false);
    expect(loadPlay()).toEqual({ day: KEY, moves: "ww", counted: true, open: false });
    // One played again for fun is dropped.
    savePlay({ day: KEY, moves: "ww", counted: false, open: true });
    setTodayActive(true);
    expect(todayOnTable()).toBe("again");
    leaveToday();
    expect(loadPlay()).toBeNull();
    clearPlay();
    expect(storeToday({})).toBe(true);
  });
});
