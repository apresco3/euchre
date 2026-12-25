import { describe, expect, it } from "vitest";
import { CALLING, COURSE as LEARN } from "./course";
import { fieldsOf, lessonFields, reworded } from "./edit";

const COURSE = [...LEARN, CALLING];

describe("new words for the lessons", () => {
  it("leaves everything as it is when there are none", () => {
    expect(reworded(COURSE, new Map())).toEqual(COURSE);
  });

  it("reaches every sentence, and changes only sentences", () => {
    const all = COURSE.flatMap((l) => [...lessonFields(l), ...l.steps.flatMap(fieldsOf)]).map((f) => f.text);
    const words = new Map(all.map((t) => [t, `<${t}>`]));
    const out = reworded(COURSE, words);
    for (const [i, lesson] of out.entries()) {
      expect(lesson.name).toBe(i < LEARN.length ? `${i + 1}. <${COURSE[i]!.name.slice(3)}>` : `<${CALLING.name}>`);
      for (const [j, step] of lesson.steps.entries()) {
        const old = COURSE[i]!.steps[j]!;
        expect(fieldsOf(step).map((f) => f.text)).toEqual(fieldsOf(old).map((f) => `<${f.text}>`));
        // What is dealt, played and asked for stays.
        if (step.kind === "table" && old.kind === "table") {
          expect(step.deal).toEqual(old.deal);
          expect(step.moves.map((m) => m.do)).toEqual(old.moves.map((m) => m.do));
        }
        if (step.kind === "choose" && old.kind === "choose") expect([step.cards, step.answer]).toEqual([old.cards, old.answer]);
        if (step.kind === "board" && old.kind === "board") expect([step.trump, step.lit, step.tap?.card]).toEqual([old.trump, old.lit, old.tap?.card]);
      }
      // Nothing that is read on a screen has been left out: every string with a space in it is a sentence that can be changed.
      const text = JSON.stringify(COURSE[i]!.steps, (k, v: unknown) => (k === "deal" ? undefined : v));
      for (const [, s] of text.matchAll(/"((?:[^"\\]|\\.)* (?:[^"\\]|\\.)*)"/g)) expect(all).toContain(JSON.parse(`"${s}"`));
    }
  });
});
