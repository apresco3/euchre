import { describe, expect, it, vi } from "vitest";
import { cardEquals, cardKey, isLeftBower } from "../engine/cards";
import { type CountPuzzle, countPuzzle, nextCount } from "./count";
import { type Words, countSteps, leftBower, lessonText, loadBestRun, parseBest, pickedUpBy, recordRun, whereText } from "./countRun";

const NAMES = ["You", "West", "Partner", "East"];
const some: CountPuzzle[] = Array.from({ length: 80 }, (_, i) => nextCount(i * 7919));
const text = (words: Words) => words.map((w) => (typeof w === "string" ? w : cardKey(w))).join("");

describe("the tricks before the question", () => {
  it("go card by card from the first lead to the question", () => {
    for (const p of some) {
      const steps = countSteps(p);
      expect(steps.length).toBe(4 * p.state.tricks.length + 1);
      expect(steps[0]!.tricks.length + steps[0]!.trick!.plays.length).toBe(0);
      expect(steps.every((s) => s.phase === "play")).toBe(true);
      expect(steps.at(-1)).toEqual(p.state);
    }
  });
});

describe("the answer in words", () => {
  it("says it is all gone, or which trump is out, without claiming to know where", () => {
    for (const p of some) {
      const [where, lesson] = [text(whereText(p, NAMES)), text(lessonText(p))];
      if (!p.left) {
        expect(where).toContain("All seven");
        expect(lesson).toContain("Nobody can trump");
        continue;
      }
      const dealer = pickedUpBy(p.state);
      const taken = dealer !== null && p.out.some((c) => cardEquals(c, p.state.upcard));
      if (taken) expect(where).toContain(`${NAMES[dealer]} picked up the ${cardKey(p.state.upcard)} and hasn't played it.`);
      else expect(where).not.toContain("picked up");
      if (!taken || p.out.length > 1) expect(where).toContain("in someone's hand or out of play");
      // (Of the one Partner picked up, below.)
      if (taken && dealer === 2) continue;
      if (p.best) expect(lesson).toContain(`beats your ${cardKey(p.mine[0]!)}`);
      else expect(lesson).toContain(`The ${cardKey(p.out[0]!)} beats your best trump`);
    }
  });

  it("never makes a danger, or a trump to pull out, of the one Partner picked up", () => {
    // Hands you called with Partner dealing. The jack of hearts went to Partner, and you have the other red jack.
    expect(text(lessonText(countPuzzle(3223041)!))).toBe("The JH beats your JD, but the other side can't have it, so leading trump can still pull theirs out.");
    // The ace of diamonds is the one trump out, and Partner has it.
    expect(text(lessonText(countPuzzle(673121)!))).toBe("Only your partner could still have trump, so the other side can't trump your cards.");
  });

  it("finds the left bower wherever it is", () => {
    for (const p of some) expect(isLeftBower(leftBower(p), p.state.trump!)).toBe(true);
  });
});

describe("the best run", () => {
  it("reads only what is well formed", () => {
    expect(parseBest(JSON.stringify({ v: 1, best: 6 }))).toBe(6);
    for (const bad of [null, "", "{", "7", "null", '{"v":2,"best":6}', '{"v":1,"best":-1}', '{"v":1,"best":"6"}', '{"v":1,"best":1.5}', '{"v":1}']) expect(parseBest(bad)).toBe(0);
  });

  it("goes up and never down, and does without storage", () => {
    const data = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) });
    try {
      expect(loadBestRun()).toBe(0);
      expect(recordRun(0)).toBe(0);
      expect(data.size).toBe(0);
      expect(recordRun(3)).toBe(3);
      expect(recordRun(1)).toBe(3);
      expect(loadBestRun()).toBe(3);
      expect([...data.keys()]).toEqual(["euchre.count"]);
      const refuse = () => {
        throw new Error("denied");
      };
      vi.stubGlobal("localStorage", { getItem: refuse, setItem: refuse });
      expect(loadBestRun()).toBe(0);
      expect(recordRun(2)).toBe(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
