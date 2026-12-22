import { describe, expect, it } from "vitest";
import { SUITS, RANKS, cardEquals, effectiveSuit, isLeftBower } from "../engine/cards";
import { observe } from "../engine/view";
import { createRng } from "../engine/rng";
import { lessonQuestion } from "./lessons";
import { type PickQuestion, markCard, markSuits, pickText, practiceQuestion, startsOf, startsText } from "./picks";
import { broken } from "./sound";
import { otherDeal } from "./testing";
import { LEVELS } from "./types";
import { parseCard } from "../engine/cards";
import { createMatch } from "../engine/match";
import { applyAction } from "../engine/hand";

const N = 400;
const picks = (lesson: "suits" | "turned", level: 1 | 2 | 3) => Array.from({ length: N }, (_, seed) => practiceQuestion({ lesson, level, seed }));
const isPick = (q: object): q is PickQuestion => "pick" in q;
const all = LEVELS.flatMap((level) => (["suits", "turned"] as const).map((lesson) => ({ level, lesson, questions: picks(lesson, level) })));

describe("questions answered by picking", () => {
  it("come where they should: the card turned down one time in four, the suits and the card turned up from level 2", () => {
    for (const { level, lesson, questions } of all) {
      const of = (f: (q: PickQuestion) => boolean) => questions.filter((q) => isPick(q) && f(q)).length / N;
      const down = of((q) => q.pick.type === "card" && q.pick.down);
      const up = of((q) => q.pick.type === "card" && !q.pick.down);
      const around = of((q) => q.pick.type === "suits");
      const plain = (type: string) => questions.some((q) => !isPick(q) && q.ask.type === type);
      if (lesson === "suits") {
        expect(down).toBeGreaterThan(0.18);
        expect(down).toBeLessThan(0.32);
        expect(up).toBe(0);
        expect(plain("ledYet")).toBe(level === 1);
        expect(around > 0.1).toBe(level > 1);
        expect(plain("whoIsOut")).toBe(true);
      } else {
        expect([down, around]).toEqual([0, 0]);
        expect(up > 0.35).toBe(level > 1);
        expect(plain("whichTurned")).toBe(level === 1);
      }
    }
    for (const level of LEVELS) for (let seed = 0; seed < 50; seed++) expect(practiceQuestion({ lesson: "boss", level, seed })).toEqual(lessonQuestion({ lesson: "boss", level, seed }));
    expect(picks("suits", 2).slice(0, 40)).toEqual(all.find((a) => a.lesson === "suits" && a.level === 2)!.questions.slice(0, 40));
  });

  it("have one right answer, from what was seen, in hands played sensibly", () => {
    const rng = createRng(3);
    for (const { questions } of all) for (const q of questions.filter(isPick)) {
      const { hand, pick } = q;
      let at = createMatch({ seed: hand.seed }).hand;
      for (const { action } of hand.state.log) {
        expect(broken(observe(at, at.turn), action)).toEqual([]);
        at = applyAction(at, action);
      }
      expect(at).toEqual(hand.state);
      if (pick.type === "card") {
        expect(pick.card).toEqual(hand.state.upcard);
        // Not there to be read off the player's own hand.
        expect(hand.state.hands[0]!.some((c) => cardEquals(c, pick.card))).toBe(false);
        const called = hand.state.log.some((e) => e.action.type === "orderUp");
        if (pick.down) expect(called).toBe(false);
        const right = SUITS.flatMap((suit) => RANKS.map((rank) => ({ suit, rank }))).filter((c) => markCard(q, c).right);
        expect(right).toEqual([pick.card]);
      } else {
        expect(startsOf(otherDeal(hand.state, rng))).toEqual(pick.starts);
        const around = SUITS.filter((s) => hand.state.tricks.some((t) => effectiveSuit(t.plays[0]!.card, hand.state.trump) === s));
        const right = Array.from({ length: 15 }, (_, i) => SUITS.filter((_, j) => (i + 1) & (1 << j))).filter((s) => markSuits(q, s).right);
        expect(right).toEqual([around]);
      }
    }
  });

  it("do not always have the same number of suits, and at times a left bower that started a trick", () => {
    const suits = all.flatMap((a) => a.questions).flatMap((q) => (isPick(q) && q.pick.type === "suits" ? [{ q, starts: q.pick.starts }] : []));
    const counts = [2, 3, 4].map((n) => suits.filter((s) => new Set(s.starts.map((x) => x.suit)).size === n).length / suits.length);
    expect(Math.max(...counts)).toBeLessThan(0.55);
    expect(Math.min(...counts)).toBeGreaterThan(0.1);
    const left = suits.filter((s) => s.starts.some((x) => isLeftBower(x.card, s.q.hand.state.trump!)));
    expect(left.length).toBeGreaterThan(0);
    for (const { q } of left) expect(markSuits(q, []).text).toContain(`is trump, so it counts as ${q.hand.state.trump}.`);
  });

  it("say what was right and what was missed", () => {
    const base = all.flatMap((a) => a.questions).filter(isPick);
    const down = base.find((q) => q.pick.type === "card" && q.pick.down && q.hand.opening.dealer !== 0)!;
    const card = parseCard("QC");
    const q: PickQuestion = { ...down, pick: { type: "card", card, down: true } };
    const out = " It's out of play, and the dealer is probably short in that suit.";
    expect(pickText(q)).toBe("What card was turned down?");
    expect(markCard(q, card)).toEqual({ right: true, text: `It was the queen of clubs.${out}` });
    expect(markCard(q, parseCard("KC"))).toEqual({ right: false, text: `The suit was right. It was the queen of clubs.${out}` });
    expect(markCard(q, parseCard("QS")).text).toBe(`The value was right. It was the queen of clubs.${out}`);
    expect(markCard(q, parseCard("KS")).text).toBe(`It was the queen of clubs.${out}`);
    const up = base.find((x) => x.pick.type === "card" && !x.pick.down && x.hand.opening.pickedUpBy !== null)!;
    expect(markCard(up, { ...up.hand.state.upcard }).text).not.toContain("out of play");

    const starts = (keys: string, trump: "spades" | "hearts") => keys.split(" ").map((k, trick) => ({ trick, card: parseCard(k), suit: effectiveSuit(parseCard(k), trump) }));
    expect(startsText(starts("AC 9H", "spades"), "spades")).toBe("Clubs went around in the first trick, hearts in the second.");
    expect(startsText(starts("AC 9H KC", "spades"), "spades")).toBe("Clubs went around in the first and third tricks, hearts in the second.");
    expect(startsText(starts("JC 9H", "spades"), "spades")).toBe("Spades went around in the first trick, hearts in the second. The jack of clubs is trump, so it counts as spades.");
    const some = base.find((x) => x.pick.type === "suits")!;
    const two: PickQuestion = { ...some, hand: { ...some.hand, opening: { ...some.hand.opening, trump: "spades" } }, pick: { type: "suits", starts: starts("AC 9H", "spades") } };
    expect(markSuits(two, ["clubs", "diamonds"]).text).toBe("You missed hearts. Diamonds didn't go around. Clubs went around in the first trick, hearts in the second.");
    for (const x of base) {
      const text = x.pick.type === "card" ? markCard(x, parseCard("9S")).text : markSuits(x, ["spades"]).text;
      expect(text).toMatch(/^[A-Z][A-Za-z ,.']*\.$/);
      expect(text).not.toMatch(/undefined|  /);
    }
  });
});
