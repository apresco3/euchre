import { afterEach, describe, expect, it, vi } from "vitest";
import { LEVELS } from "../lessons/types";
import { practiceQuestion } from "../lessons/picks";
import { explanation } from "../lessons/words";
import { EXPLAINERS, answerLesson, fateText, newLesson, newMemory, partsText } from "../simple/lesson";
import { Built, TABLE_LESSONS, aboutTurned, atTable, calledText, loadLessons, nextLesson, parseLessons, saveLessons } from "./lessonModel";

const NAMES = ["You", "West", "Partner", "East"];
const questions = LEVELS.flatMap((level) => (["suits", "boss", "turned"] as const).flatMap((lesson) => Array.from({ length: 12 }, (_, i) => practiceQuestion({ lesson, level, seed: 900 + i }))));

describe("the lessons at the table", () => {
  it("call the opponents what the table calls them", () => {
    expect(atTable("Left played the ace, so only one club is left. That's right, Right is void.", NAMES)).toBe("West played the ace, so only one club is left. That's right, East is void.");
    for (const q of questions) {
      const { opening } = q.hand;
      const all = [calledText(opening, NAMES), atTable(fateText(opening), NAMES), "pick" in q ? "" : atTable(explanation(q), NAMES)].join(" ");
      expect(all).not.toMatch(/\bLeft\b|\bRight\b/);
    }
    for (const l of TABLE_LESSONS) for (const step of EXPLAINERS[l].steps) expect(atTable(partsText(step), NAMES)).not.toMatch(/\bLeft\b|\bRight\b/);
  });
  it("mark an answer that is put together", () => {
    const seen = new Set<string>();
    for (const q of questions) {
      if (!("pick" in q)) continue;
      seen.add(q.pick.type);
      expect(aboutTurned(q)).toBe(q.pick.type === "card");
      const built = new Built(q);
      expect(built.ready).toBe(false);
      const { pick } = q;
      for (const c of built.choices) if (pick.type === "card" ? ("rank" in c ? c.rank === pick.card.rank : c.suit === pick.card.suit) : "suit" in c && pick.starts.some((s) => s.suit === c.suit)) built.pick(c);
      expect(built.ready).toBe(true);
      expect(built.mark().right).toBe(true);
      // Another suit instead, or one more or fewer, is wrong.
      built.pick(built.choices.find((c) => "suit" in c && !built.has(c)) ?? built.choices[0]!);
      expect(built.mark().right).toBe(false);
    }
    expect([...seen].sort()).toEqual(["card", "suits"]);
  });
});

describe("what is kept of them", () => {
  afterEach(() => void vi.unstubAllGlobals());
  it("reads back what it kept, and starts again from anything else", () => {
    const kept = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) });
    expect(loadLessons()).toEqual({ seen: [], at: {}, memory: null });
    const at = nextLesson(answerLesson(newLesson(7), true));
    expect(at).toMatchObject({ seed: 8, answered: false, row: 1 });
    saveLessons({ at: { boss: at } });
    saveLessons({ seen: ["boss"], memory: newMemory(3) });
    expect(loadLessons()).toEqual({ seen: ["boss"], at: { boss: at }, memory: newMemory(3) });
    for (const bad of [null, "", "{", "[]", "4", '{"v":2}', '{"v":1,"seen":"boss","at":5,"memory":{"level":9}}', '{"v":1,"seen":["x"],"at":{"boss":{"level":7}}}']) expect(parseLessons(bad)).toEqual({ seen: [], at: {}, memory: null });
  });
});
