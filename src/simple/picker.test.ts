import { describe, expect, it } from "vitest";
import { cardEquals } from "../engine/cards";
import { type PickQuestion, practiceQuestion } from "../lessons/picks";
import { Picker } from "./picker";

const all = Array.from({ length: 200 }, (_, seed) => [practiceQuestion({ lesson: "suits", level: 2, seed }), practiceQuestion({ lesson: "turned", level: 3, seed })]).flat().filter((q): q is PickQuestion => "pick" in q);

describe("the picker", () => {
  it("puts a card together from one suit and one value, and changes its mind", () => {
    for (const q of all) {
      if (q.pick.type !== "card") continue;
      const { card } = q.pick;
      const p = new Picker(q);
      const buttons = p.buttons(() => undefined);
      expect(buttons.map((b) => b.suit ?? b.text)).toEqual(["spades", "hearts", "clubs", "diamonds", "A", "K", "Q", "J", "10", "9"]);
      const at = buttons.findIndex((b) => b.suit === card.suit);
      expect(p.ready).toBe(false);
      p.pick((at + 1) % 4);
      expect(p.ready).toBe(false);
      p.pick(buttons.findIndex((b) => b.text === card.rank));
      expect(p.ready).toBe(true);
      expect(p.mark().right).toBe(false);
      p.pick(at);
      expect(p.mark().right).toBe(true);
      expect(p.mark().shown.map((s) => cardEquals(s.card, card))).toEqual([true]);
    }
  });

  it("takes any number of suits but none, and marks the cards of those missed", () => {
    for (const q of all) {
      if (q.pick.type !== "suits") continue;
      const p = new Picker(q);
      const buttons = p.buttons(() => undefined);
      expect(buttons).toHaveLength(4);
      p.pick(0);
      p.pick(0);
      expect(p.ready).toBe(false);
      const around = new Set(q.pick.starts.map((s) => s.suit));
      buttons.forEach((b, i) => around.has(b.suit!) && p.pick(i));
      expect(p.mark().right).toBe(true);
      expect(p.mark().shown.map((s) => !!s.mark)).toEqual(q.pick.starts.map(() => false));
      const first = q.pick.starts[0]!.suit;
      p.pick(buttons.findIndex((b) => b.suit === first));
      if (!p.ready) continue;
      expect(p.mark().right).toBe(false);
      expect(p.mark().shown.map((s) => !!s.mark)).toEqual(q.pick.starts.map((s) => s.suit === first));
    }
  });
});
