import { describe, expect, it } from "vitest";
import { cardKey, createDeck, effectiveSuit } from "../engine/cards";
import { applyAction, legalActions, actionEquals, playableCards } from "../engine/hand";
import { nameSeats, seatName } from "./words";
import { CALLING, COURSE, boardRows, dealt } from "./course";

const steps = [...COURSE, CALLING].flatMap((l) => l.steps.map((step, i) => ({ step, at: `${l.name} ${i + 1}` })));

describe("learning to play", () => {
  it("has hands that are whole, and moves the rules allow", () => {
    for (const { step, at } of steps) {
      if (step.kind !== "table") continue;
      const { start, before } = dealt(step.deal);
      const all = [...start.hands.flat(), start.upcard, ...start.kitty].map(cardKey);
      expect(new Set(all).size, at).toBe(24);
      let s = start;
      for (const a of before) {
        expect(legalActions(s).some((x) => actionEquals(x, a)), at).toBe(true);
        s = applyAction(s, a);
      }
      // Nothing at a table moves before the player has looked at it and said to start.
      expect(step.moves[0]!.first, at).toBeTruthy();
      for (const move of step.moves) {
        const said = `${at}: ${move.say}`;
        expect(legalActions(s).some((x) => actionEquals(x, move.do)), said).toBe(true);
        expect(move.say, said).toBeTruthy();
        // Something is said for a wrong tap wherever there is one to make.
        if (s.turn === 0 && legalActions(s).length > 1) expect(move.not, said).toBeTruthy();
        const tricks = s.tricks.length;
        s = applyAction(s, move.do);
        expect(s.tricks.length === tricks || !!move.then, said).toBe(true);
      }
    }
  });

  it("says what is so on the table", () => {
    const table = (title: string) => steps.find(({ step }) => step.kind === "table" && step.title === title)!.step as Extract<(typeof steps)[number]["step"], { kind: "table" }>;
    const end = (title: string) => {
      const { start, before } = dealt(table(title).deal);
      return [...before, ...table(title).moves.map((m) => m.do)].reduce(applyAction, start);
    };
    expect(end("Your first trick").tricks.map((t) => t.winner)).toEqual([2, 1, 0]);
    // Nobody lets on that there is such a thing as trump.
    expect(end("Your first trick").tricks.flatMap((t) => t.plays).some((p) => effectiveSuit(p.card, "clubs") === "clubs")).toBe(false);
    expect(end("Trumping In").tricks.map((t) => t.winner)).toEqual([0]);
    expect(end("Which trump?").tricks.map((t) => t.winner)).toEqual([0]);
    const hand = end("Your first hand");
    expect(hand.tricks.map((t) => t.winner)).toEqual([0, 0, 3, 0, 2]);
    expect(hand.result).toMatchObject({ makerTricks: 4, points: 1, scoringTeam: 0 });
  });

  it("calls the opponents by where they sit from the dealer", () => {
    for (const { step, at } of steps) {
      if (step.kind !== "table") continue;
      nameSeats(step.deal.dealer);
      const { start, before } = dealt(step.deal);
      let s = before.reduce(applyAction, start);
      for (const move of step.moves) {
        const said = `${at}: ${move.say}`;
        // Whoever is spoken of first is the one whose turn it is.
        const first = /^(So does )?(S\d|Partner)\b/.exec(move.say ?? "")?.[2];
        if (first) expect(first, said).toBe(seatName(s.turn));
        s = applyAction(s, move.do);
        const won = /^(S\d|Partner) (won|wins|had)\b/.exec(move.then ?? "")?.[1];
        if (won) expect(won, said).toBe(seatName(s.tricks.at(-1)!.winner!));
      }
    }
    nameSeats(null);
    expect([seatName(1), seatName(3)]).toEqual(["Left", "Right"]);
  });

  it("asks for a card only when it is the one card that will do, or says why another is not", () => {
    for (const { step, at } of steps) {
      if (step.kind !== "table") continue;
      const { start, before } = dealt(step.deal);
      let s = before.reduce(applyAction, start);
      for (const move of step.moves) {
        if (s.turn === 0 && s.phase === "play" && move.do.type === "play") {
          const could = playableCards(s.hands[0]!, s.trick!, s.trump!);
          const named = Object.keys(move.not ?? {}).filter((k) => k !== "else");
          for (const key of named) expect(could.map(cardKey), at).toContain(key);
        }
        s = applyAction(s, move.do);
      }
    }
  });

  it("lays out the pack, and moves the jacks to the top of trump", () => {
    const keys = (r: ReturnType<typeof boardRows>) => r.flatMap((x) => x.cards.map(cardKey));
    for (const jacks of [0, 1, 2] as const) expect(keys(boardRows("hearts", jacks)).sort()).toEqual(createDeck().map(cardKey).sort());
    const hearts = boardRows("hearts", 2).find((r) => r.suit === "hearts")!.cards.map(cardKey);
    expect(hearts).toEqual(["9H", "10H", "QH", "KH", "AH", "JD", "JH"]);
    expect(boardRows("spades", 1).find((r) => r.suit === "spades")!.cards.map(cardKey).at(-1)).toBe("JS");
  });

  it("shows hands of five, or six with a card to throw away, and no card twice", () => {
    for (const { step, at } of steps) {
      if (step.kind !== "choose") continue;
      const seen = [...(step.shown ?? []).map((s) => cardKey(s.card)), ...(step.cards ?? [])];
      expect(new Set(seen).size, `${at}: ${step.text}`).toBe(seen.length);
      if (step.words && step.shown && step.shown.length > 3) expect(step.shown.filter((s) => !s.mark), at).toHaveLength(5);
    }
  });

  it("has questions with an answer among the choices", () => {
    for (const { step, at } of steps) if (step.kind === "choose") expect((step.cards ?? step.words)!.length, at).toBeGreaterThan(step.answer);
  });
});
