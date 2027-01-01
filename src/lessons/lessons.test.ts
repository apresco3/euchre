import { describe, expect, it } from "vitest";
import { type Card, type Suit, SUITS, cardEquals, cardKey, effectiveSuit, parseCard, sameColorSuit } from "../engine/cards";
import { type Action, type HandState, type Seat, SEATS, applyAction, isLegal } from "../engine/hand";
import { createRng, mixSeed } from "../engine/rng";
import { handWith } from "../engine/testing";
import { observe } from "../engine/view";
import { countPuzzle } from "../puzzles/count";
import { countSteps } from "../puzzles/countRun";
import { couldHold } from "./known";
import { ROUND_ORDER, TRICKS, askAbout, lessonQuestion, memoryRound, openingOf, scoreRound, watchHand } from "./lessons";
import { draftsOf } from "./questions";
import { leftAfterOneTrick, suitCards } from "./suitCards";
import { everyDeal, otherDeal } from "./testing";
import { type Asked, type AskType, LESSONS, LEVELS, type Level, type Option, type Question } from "./types";
import { LESSON_INTROS, LESSON_NAMES, RIGHT, ROUND_INTRO, ROUND_NAME, WRONG, afterOneTrickText, explanation, openingText, optionText, playLabel, questionText, roundScoreText, suitText } from "./words";

const keys = (cards: readonly Card[]) => cards.map(cardKey).join(" ");
const answer = (q: Asked): Option => q.options[q.right]!;
const same = (a: Option, b: Option) => JSON.stringify(a) === JSON.stringify(b);
const say = (a: Option) => ("seat" in a ? `${a.type} ${a.seat}` : a.type === "card" ? a.card.rank : a.type);

/** `n` hands with something to watch, `tricks` of them played. */
function hands(n: number, tricks: number, salt: number, wanted: (s: HandState) => boolean = () => true): HandState[] {
  const out: HandState[] = [];
  for (let i = 0; out.length < n && i < 200_000; i++) {
    const state = watchHand(mixSeed(salt, i), tricks);
    if (state && wanted(state)) out.push(state);
  }
  expect(out.length).toBe(n);
  return out;
}

/** Every question that can be asked of a hand. */
const allOf = (state: HandState, level: Level): Asked[] =>
  LESSONS.flatMap((lesson) => draftsOf(observe(state, 0), lesson, level).map((d) => ({ lesson, ask: d.ask, proof: d.proof, ...d.build(createRng(7)) })));

/** Which cards each of the others could be holding: from every deal there is, or from some. */
type Could = (seat: Seat, card: (c: Card) => boolean) => boolean;
function couldFrom(state: HandState, only?: number): Could {
  const at = new Map<Seat, Map<string, Card>>(SEATS.map((s) => [s, new Map()]));
  const note = (held: readonly Card[], seat: Seat) => held.forEach((c) => at.get(seat)!.set(cardKey(c), c));
  if (only === undefined) {
    everyDeal(state, (held, places) => places.forEach((p, i) => typeof p.at === "number" && note(held[i]!, p.at)));
  } else {
    const rng = createRng(99);
    for (let i = 0; i < only; i++) otherDeal(state, rng).hands.forEach((h, s) => s > 0 && note(h, s as Seat));
  }
  return (seat, card) => [...at.get(seat)!.values()].some(card);
}

/** The options that are true, worked out from all the deals there could be and what was done in the open. */
function trueOptions(state: HandState, q: Asked, could: Could): Option[] {
  const trump = state.trump!;
  const suited = (suit: Suit) => (c: Card) => effectiveSuit(c, trump) === suit;
  const active = SEATS.filter((s) => s !== 0 && s !== state.sittingOut);
  const { ask } = q;
  return q.options.filter((o) => {
    switch (ask.type) {
      case "trumpLeft": {
        const left = active.some((s) => could(s, suited(trump)));
        return o.type === (left ? "yes" : "no");
      }
      case "ledYet":
        return o.type === (state.tricks.some((t) => suited(ask.suit)(t.plays[0]!.card)) ? "yes" : "no");
      case "whoIsOut":
        return o.type === "seat" ? !could(o.seat, suited(ask.suit)) : active.every((s) => could(s, suited(ask.suit)));
      case "highest": {
        if (o.type !== "card") return false;
        const live = suitCards(ask.suit, trump).filter((c) => state.hands[0]!.some((x) => cardEquals(x, c)) || active.some((s) => could(s, (x) => cardEquals(x, c))));
        return !!live[0] && cardEquals(live[0], o.card);
      }
      case "whichTurned":
        return o.type === "card" && cardEquals(o.card, state.upcard);
      case "whatHappened": {
        const called = state.log.find((e) => e.action.type === "orderUp" || e.action.type === "callTrump")!;
        return called.action.type === "orderUp" ? o.type === "pickedUp" && o.seat === state.dealer : o.type === "turnedDown";
      }
    }
  });
}

function checkAnswers(state: HandState, level: Level, could: Could): number {
  const questions = allOf(state, level);
  for (const q of questions) {
    expect(trueOptions(state, q, could).map((o) => optionText(o)), `${JSON.stringify(q.ask)} ${keys(state.hands[0]!)}`).toEqual([optionText(answer(q))]);
  }
  return questions.length;
}

describe("answers", () => {
  it("are right, and the only right ones, in every deal there could be: four tricks", () => {
    const some = hands(250, 4, 1);
    let n = 0;
    for (const state of some) {
      const could = couldFrom(state);
      n += checkAnswers(state, 3, could);
      for (const seat of SEATS.slice(1)) for (const suit of SUITS) expect(couldHold(observe(state, 0), seat, suit)).toBe(could(seat, (c) => effectiveSuit(c, state.trump) === suit));
    }
    expect(n).toBeGreaterThan(1000);
  });

  it("are right in every deal there could be: three tricks", () => {
    for (const state of hands(150, 3, 2)) {
      const could = couldFrom(state);
      checkAnswers(state, 2, could);
      for (const seat of SEATS.slice(1)) for (const suit of SUITS) expect(couldHold(observe(state, 0), seat, suit)).toBe(could(seat, (c) => effectiveSuit(c, state.trump) === suit));
    }
  });

  it("are right after two tricks: every deal of a few hands, many deals of many", () => {
    const small = (s: HandState) => s.dealer === 0 || !observe(s, 0).pickedUp;
    for (const state of hands(12, 2, 3, small)) checkAnswers(state, 1, couldFrom(state));
    for (const state of hands(150, 2, 4)) checkAnswers(state, 1, couldFrom(state, 400));
  });

  it("are right for the questions given out, and marked by the option's place", () => {
    for (const lesson of LESSONS) {
      for (let seed = 0; seed < 60; seed++) {
        const q = lessonQuestion({ lesson, level: 3, seed });
        expect(trueOptions(q.hand.state, q, couldFrom(q.hand.state)).map((o) => same(o, answer(q)))).toEqual([true]);
      }
    }
  });

  it("offer options that are all different", () => {
    for (const lesson of LESSONS) for (const level of LEVELS) {
      for (let seed = 0; seed < 100; seed++) {
        const q = lessonQuestion({ lesson, level, seed });
        expect(new Set(q.options.map(optionText)).size).toBe(q.options.length);
        expect(q.options.length).toBe({ trumpLeft: 2, ledYet: 2, whoIsOut: q.hand.state.sittingOut === null ? 4 : 3, highest: level === 1 ? 3 : 4, whichTurned: 4, whatHappened: 4 }[q.ask.type]);
      }
    }
  });
});

describe("nothing hidden", () => {
  it("is used: the same questions, or none, however the cards not seen lie", () => {
    const rng = createRng(5);
    for (const level of LEVELS) {
      let moved = 0;
      for (const state of hands(120, TRICKS[level], 10 + level)) {
        for (let i = 0; i < 4; i++) {
          const other = otherDeal(state, rng);
          // A deal of the same 24 cards, in which everything that was done could have been done.
          const all = (s: HandState) => [...s.hands.flat(), ...s.kitty, ...s.tricks.flatMap((t) => t.plays.map((p) => p.card)), ...(s.discarded ? [s.discarded] : []), ...(observe(s, 0).pickedUp ? [] : [s.upcard])].map(cardKey).sort();
          expect(all(other)).toEqual(all(state));
          if (keys(other.hands[1]!) !== keys(state.hands[1]!)) moved++;
          for (const lesson of LESSONS) expect(askAbout(other, { lesson, level }, createRng(i))).toEqual(askAbout(state, { lesson, level }, createRng(i)));
          expect(allOf(other, level)).toEqual(allOf(state, level));
          expect(openingOf(observe(other, 0))).toEqual(openingOf(observe(state, 0)));
        }
      }
      expect(moved).toBeGreaterThan(200);
    }
  });

  it("is said: the words are the same too", () => {
    const rng = createRng(6);
    for (const lesson of LESSONS) {
      for (let seed = 0; seed < 40; seed++) {
        const q = lessonQuestion({ lesson, level: 2, seed });
        const other: Question = { ...q, hand: { ...q.hand, state: otherDeal(q.hand.state, rng) } };
        expect(explanation(other)).toBe(explanation(q));
      }
    }
  });
});

describe("proofs", () => {
  it("point at cards that were played and things that were seen, and are enough for the answer", () => {
    for (const level of LEVELS) {
      for (const state of hands(150, TRICKS[level], 20 + level)) {
        const trump = state.trump!;
        const is = (suit: Suit) => (c: Card) => effectiveSuit(c, trump) === suit;
        for (const q of allOf(state, level)) {
          const { plays, facts } = q.proof;
          for (const p of plays) expect(state.tricks[p.trick]!.plays).toContainEqual({ seat: p.seat, card: p.card });
          for (const f of facts) {
            if (f.type === "turnedUp" || f.type === "pickedUp" || f.type === "turnedDown") expect(f.card).toEqual(state.upcard);
            if (f.type === "pickedUp") expect(f.seat).toBe(state.dealer);
            if (f.type === "yourDiscard") expect([state.dealer, f.card]).toEqual([0, state.discarded]);
            if (f.type === "yourCards") for (const c of f.cards) expect(state.hands[0]).toContainEqual(c);
          }
          const a = answer(q);
          const mine = facts.flatMap((f) => (f.type === "yourCards" ? f.cards : []));
          if (q.ask.type === "trumpLeft") expect(plays.length + mine.length === 7).toBe(a.type === "no");
          if (q.ask.type === "ledYet") {
            expect(plays.every((p) => state.tricks[p.trick]!.leader === p.seat)).toBe(true);
            expect(plays.length).toBe(a.type === "yes" ? 1 : state.tricks.length);
            expect(is(q.ask.suit)(plays[0]!.card)).toBe(a.type === "yes");
          }
          if (q.ask.type === "whoIsOut" && a.type === "seat") {
            const [lead, miss] = plays;
            expect(plays.length).toBe(2);
            expect(lead!.trick).toBe(miss!.trick);
            expect(miss!.seat).toBe(a.seat);
            expect([is(q.ask.suit)(lead!.card), is(q.ask.suit)(miss!.card)]).toEqual([true, false]);
          }
          if (q.ask.type === "highest" && a.type === "card") {
            const all = suitCards(q.ask.suit, trump);
            const higher = all.slice(0, all.findIndex((c) => cardEquals(c, a.card)));
            const gone = [...plays.map((p) => p.card), ...facts.flatMap((f) => (f.type === "yourDiscard" || f.type === "turnedDown" ? [f.card] : []))];
            if (higher.length > 0) expect(gone.map(cardKey).sort()).toEqual(higher.map(cardKey).sort());
            else expect(gone.length).toBeGreaterThan(0);
          }
        }
      }
    }
  });
});

/** Plays a hand set up by hand: actions in order, a card for a play or discard. */
function run(start: HandState, ...steps: (Action | string)[]): HandState {
  return steps.reduce<HandState>((s, step) => {
    const cards = typeof step === "string" ? step.split(" ") : [step];
    return cards.reduce<HandState>((t, c) => {
      const action: Action = typeof c !== "string" ? c : { type: t.phase === "discard" ? "discard" : "play", card: parseCard(c) };
      expect(isLegal(t, action)).toBe(true);
      return applyAction(t, action);
    }, s);
  }, start);
}
const pass: Action = { type: "pass" };
const passes = [pass, pass, pass, pass];
const ask = (state: HandState, level: Level, type: AskType, suit?: Suit) => allOf(state, level).find((q) => q.ask.type === type && (!suit || ("suit" in q.ask && q.ask.suit === suit)));
const asQuestion = (state: HandState, level: Level, q: Asked): Question => ({ ...q, level, hand: { seed: 0, state, opening: openingOf(observe(state, 0)) } });

describe("special hands", () => {
  // Spades are trump; the jack of clubs is the left bower.
  const bowers = () =>
    run(
      handWith({ dealer: 3, hands: ["JC AC 9H 10D 9D", "9S KD QD 10H JD", "10S KC AH QH KH", "QC 9C QS JH AD"], upcard: "10C", kitty: "AS JS KS" }),
      ...passes,
      { type: "callTrump", suit: "spades", alone: false },
      "JC 9S 10S QS",
    );

  it("knows a left bower for a trump when it starts a trick", () => {
    const state = run(bowers(), "9H 10H AH JH");
    const later = run(state, "QH AD AC KD");
    // It looks like a trick that clubs started, so it is not asked before level 3.
    expect(ask(later, 2, "ledYet", "clubs")).toBeUndefined();
    const hard = ask(later, 3, "ledYet", "clubs")!;
    expect(answer(hard).type).toBe("no");
    expect(explanation(asQuestion(later, 3, hard))).toBe("You started the first trick with the jack of clubs, but that jack counts as one of the spades because spades are trump.");
  });

  it("shows who is out by a left bower played, from level 3 and with the reason", () => {
    const state = run(
      handWith({ dealer: 0, hands: ["9C 9S 9H 10H 9D", "AC KC AH KH AD", "JC JS 10D QD QH", "QC AS KS KD JH"], upcard: "10S", kitty: "10C QS JD" }),
      { type: "pass" }, { type: "orderUp", alone: false },
      "9D",
      "AC JC QC 9C",
      "JS KS 9S KC",
    );
    for (const level of [1, 2] as const) expect(ask(state, level, "whoIsOut", "clubs")).toBeUndefined();
    const q = ask(state, 3, "whoIsOut", "clubs")!;
    expect(answer(q)).toEqual({ type: "seat", seat: 2 });
    expect(explanation(asQuestion(state, 3, q))).toBe("The first trick started with clubs and Partner played the jack of clubs, which counts as trump, so Partner is void in clubs.");
  });

  // You deal, pick up the ace of hearts and throw a high club away.
  const discard = (thrown: string) =>
    run(
      handWith({ dealer: 0, hands: ["JH JD KC 9C 9S", "QC AS 9H 9D 10D", "AC 10S KS QD JS", "10C QS KD AD JC"], upcard: "AH", kitty: "10H QH KH" }),
      ...[pass, pass, pass], { type: "orderUp", alone: false },
      thrown,
    );

  it("counts the player's own discard out, and the picked-up card as theirs", () => {
    const state = run(discard("KC"), "QC AC 10C 9C", "10S QS 9S AS");
    const q = ask(state, 2, "highest", "clubs")!;
    expect(answer(q)).toEqual({ type: "card", card: parseCard("JC") });
    expect(explanation(asQuestion(state, 2, q))).toBe("Partner played the ace, you threw away the king and Left played the queen, so the jack is the highest club now.");
    expect(q.proof.facts).toEqual([{ type: "yourDiscard", card: parseCard("KC") }]);
    expect(answer(ask(state, 2, "whatHappened")!)).toEqual({ type: "pickedUp", seat: 0 });
    // The turned-up card is still in hand: which it was can be read off.
    expect(ask(state, 2, "whichTurned")).toBeUndefined();
    expect(openingText(openingOf(observe(state, 0)))).toBe("The ace of hearts was turned up. You called hearts and picked it up. You threw away the king of clubs.");
  });

  it("tells who called trump from who picked the card up", () => {
    // From a player's note: Left ordered it up to Partner, who was dealing.
    const state = hands(1, 2, 35, (s) => s.dealer === 2 && s.maker === 1 && !s.alone && observe(s, 0).pickedUp)[0]!;
    const q = ask(state, 2, "whatHappened")!;
    expect(answer(q)).toEqual({ type: "pickedUp", seat: 2 });
    expect(questionText(q)).toBe("Who picked up the card that was turned up? It may not be who called trump.");
    expect(explanation(asQuestion(state, 2, q))).toMatch(/^Left called (\w+), but the \w+ of \1 went to the dealer, and that was Partner\.$/);
  });

  it("does not count another dealer's discard out: it was not seen", () => {
    let seen = 0;
    for (const state of hands(400, 3, 31, (s) => s.dealer !== 0 && s.discarded !== null && effectiveSuit(s.discarded, s.trump) !== s.trump)) {
      const suit = state.discarded!.suit;
      const q = ask(state, 3, "highest", suit);
      if (!q || state.tricks.some((t) => t.plays.some((p) => cardEquals(p.card, state.discarded!)))) continue;
      const a = answer(q);
      if (a.type === "card" && cardEquals(a.card, state.discarded!)) seen++;
      expect(q.proof.facts.some((f) => f.type === "yourDiscard")).toBe(false);
    }
    expect(seen).toBeGreaterThan(0);
  });

  it("counts a turned-down card out", () => {
    const turnedDown = hands(1, 3, 32, (s) => {
      const q = !observe(s, 0).pickedUp && s.upcard.rank === "A" ? ask(s, 3, "highest", s.upcard.suit) : undefined;
      return !!q && q.proof.facts.some((f) => f.type === "turnedDown");
    })[0]!;
    const q = ask(turnedDown, 3, "highest", turnedDown.upcard.suit)!;
    expect(answer(q)).not.toEqual({ type: "card", card: turnedDown.upcard });
    expect(explanation(asQuestion(turnedDown, 3, q))).toMatch(/^The ace was turned down/);
  });

  it("does not ask who is out when two are", () => {
    let two = 0;
    for (const state of hands(300, 4, 33)) {
      for (const suit of SUITS.filter((s) => s !== state.trump)) {
        const out = [1, 2, 3].filter((s) => state.tricks.some((t) => effectiveSuit(t.plays[0]!.card, state.trump) === suit && t.plays.some((p) => p.seat === s && effectiveSuit(p.card, state.trump) !== suit)));
        if (out.length < 2) continue;
        two++;
        expect(ask(state, 3, "whoIsOut", suit)).toBeUndefined();
      }
    }
    expect(two).toBeGreaterThan(20);
  });

  it("leaves a partner who sits out of the answers, and a hand the player sits out alone", () => {
    for (const state of hands(25, 3, 34, (s) => s.maker === 0 && s.alone)) {
      for (const q of allOf(state, 3)) if (q.ask.type === "whoIsOut") expect(q.options.map(optionText)).toEqual(["Left", "Right", "Nobody we know of"]);
      checkAnswers(state, 3, couldFrom(state));
      expect(openingText(openingOf(observe(state, 0)))).toContain("are going alone");
    }
    for (let i = 0; i < 3000; i++) expect(watchHand(i, 2)?.sittingOut).not.toBe(0);
  });

  it("does not ask what happened to a card ordered up by the dealer's partner alone", () => {
    // Left deals, Right goes alone: Left sits out and the king of hearts stays where it is.
    const state = run(
      handWith({ dealer: 1, hands: ["9C 10C 9D 10D 9S", "AC KC AD KD 10S", "QC JC QD KS QS", "JH JD AH QH AS"], upcard: "KH", kitty: "9H 10H JS" }),
      pass, { type: "orderUp", alone: true },
      "QC AH 9C", "AS 9S KS",
    );
    expect(state.sittingOut).toBe(1);
    expect(ask(state, 2, "whatHappened")).toBeUndefined();
    const q = ask(state, 2, "whichTurned")!;
    expect(answer(q)).toEqual({ type: "card", card: state.upcard });
    expect(explanation(asQuestion(state, 2, q))).toBe("The king of hearts was turned up, and it stayed there because Left is sitting out.");
    expect(openingText(openingOf(observe(state, 0)))).toBe("The king of hearts was turned up. Right called hearts and is going alone, so nobody picked it up.");
    checkAnswers(state, 3, couldFrom(state));
  });

  it("asks about side suits alone, and no jack of trump's color among the cards of its suit", () => {
    for (let seed = 0; seed < 150; seed++) {
      for (const lesson of ["suits", "boss"] as const) for (const level of LEVELS) {
        const q = lessonQuestion({ lesson, level, seed });
        const trump = q.hand.opening.trump;
        if (!("suit" in q.ask)) throw new Error("no suit");
        expect(q.ask.suit).not.toBe(trump);
        if (lesson === "boss" && level === 1) expect(q.ask.suit).not.toBe(sameColorSuit(trump));
        for (const o of q.options) if (o.type === "card") expect(effectiveSuit(o.card, trump)).toBe(q.ask.suit);
      }
    }
  });
});

describe("questions", () => {
  it("come of the seed alone", () => {
    for (const lesson of LESSONS) for (const level of LEVELS) for (let seed = 0; seed < 10; seed++) {
      expect(lessonQuestion({ lesson, level, seed })).toEqual(lessonQuestion({ lesson, level, seed }));
    }
    expect(memoryRound({ level: 2, run: 9, n: 3 })).toEqual(memoryRound({ level: 2, run: 9, n: 3 }));
    expect(new Set(Array.from({ length: 200 }, (_, seed) => lessonQuestion({ lesson: "suits", level: 2, seed }).hand.seed)).size).toBe(200);
  });

  it("are about a hand that its seed deals again, stopped between tricks", () => {
    for (const lesson of LESSONS) for (const level of LEVELS) for (let seed = 0; seed < 20; seed++) {
      const { hand } = lessonQuestion({ lesson, level, seed });
      expect(hand.state.trick!.plays).toEqual([]);
      expect(hand.state.tricks.length).toBe(lesson === "count" ? (level === 1 ? 2 : 3) : TRICKS[level]);
      const steps = countSteps(hand);
      expect(steps.at(-1)).toEqual(hand.state);
      expect(steps[0]!.tricks).toEqual([]);
    }
  });

  it("of trump are those of puzzles/count.ts", () => {
    for (const level of LEVELS) for (let seed = 0; seed < 60; seed++) {
      const q = lessonQuestion({ lesson: "count", level, seed });
      const puzzle = countPuzzle(q.hand.seed)!;
      expect(q.hand.state).toEqual(puzzle.state);
      expect(answer(q).type).toBe(puzzle.left ? "yes" : "no");
      expect(q.proof.plays.map((p) => p.card)).toEqual(puzzle.played);
      if (level === 3) expect(puzzle.out.length).toBeLessThanOrEqual(1);
    }
  });

  it("can be asked for by name", () => {
    for (const type of ["whoIsOut", "ledYet"] as const) for (let seed = 0; seed < 20; seed++) expect(lessonQuestion({ lesson: "suits", level: 1, seed, ask: type }).ask.type).toBe(type);
  });

  it("have every answer right about as often as the others", () => {
    const N = 600;
    const tally = (lesson: Asked["lesson"], level: Level, type: AskType) => {
      const answers = new Map<string, number>();
      const places = new Map<number, number>();
      for (let seed = 0; seed < N; seed++) {
        const q = lessonQuestion({ lesson, level, seed: seed * 7919, ask: type });
        const a = say(answer(q));
        answers.set(a, (answers.get(a) ?? 0) + 1);
        places.set(q.right, (places.get(q.right) ?? 0) + 1);
      }
      return { answers, places };
    };
    const within = (counts: Iterable<number>, low: number, high: number, what: string) => {
      for (const n of counts) {
        expect(n / N, what).toBeGreaterThan(low);
        expect(n / N, what).toBeLessThan(high);
      }
    };
    for (const level of LEVELS) {
      within(tally("count", level, "trumpLeft").answers.values(), 0.43, 0.57, "trump left");
      within(tally("suits", level, "ledYet").answers.values(), 0.43, 0.57, "led yet");
      within(tally("suits", level, "whoIsOut").answers.values(), 0.19, 0.31, "who is out");
      const boss = tally("boss", level, "highest");
      for (const rank of ["A", "K", "Q"]) within([boss.answers.get(rank)!], 0.19, 0.39, `highest ${rank}`);
      within(boss.places.values(), 0.19, 0.4, "place of the highest");
      within(tally("turned", level, "whichTurned").places.values(), 0.19, 0.31, "place of the turned-up card");
      const fate = tally("turned", level, "whatHappened");
      within(fate.answers.values(), 0.13, 0.31, "what happened");
      within(fate.places.values(), 0.13, 0.35, "place of what happened");
    }
  });

  it("do not give the highest card away by where it stands among those offered", () => {
    const N = 600;
    for (const level of LEVELS) {
      const standing = [0, 0, 0, 0];
      for (let seed = 0; seed < N; seed++) {
        const q = lessonQuestion({ lesson: "boss", level, seed });
        const all = ["A", "K", "Q", "J", "10", "9"];
        const ranks = q.options.map((o) => (o.type === "card" ? all.indexOf(o.card.rank) : -1)).sort((a, b) => a - b);
        const a = answer(q);
        standing[ranks.indexOf(a.type === "card" ? all.indexOf(a.card.rank) : -1)]!++;
      }
      expect(Math.max(...standing) / N).toBeLessThan(0.6);
    }
  });

  it("are quick to make", () => {
    const from = performance.now();
    let n = 0;
    for (const lesson of LESSONS) for (const level of LEVELS) for (let seed = 0; seed < 40; seed++, n++) lessonQuestion({ lesson, level, seed: 5000 + seed });
    expect((performance.now() - from) / n).toBeLessThan(25);
    const then = performance.now();
    for (let i = 0; i < 40; i++) memoryRound({ level: ((i % 3) + 1) as Level, run: 77, n: i });
    // Four questions each.
    expect((performance.now() - then) / 160).toBeLessThan(25);
  });
});

describe("a memory round", () => {
  const rounds = LEVELS.flatMap((level) => Array.from({ length: 120 }, (_, i) => memoryRound({ level, run: 500 + Math.floor(i / 12), n: i % 12 })));

  it("asks one of each kind about one hand, easiest first, with two suits", () => {
    for (const { level, hand, questions } of rounds) {
      expect(questions.map((q) => q.lesson)).toEqual(ROUND_ORDER);
      expect(hand.state.tricks.length).toBe(TRICKS[level]);
      for (const q of questions) expect([q.hand, q.level]).toEqual([hand, level]);
      const suits = questions.flatMap((q) => ("suit" in q.ask ? [q.ask.suit] : []));
      expect(new Set(suits).size).toBe(2);
    }
  });

  it("has right answers", () => {
    for (const { hand, questions, level } of rounds.filter((_, i) => i % 3 === 0 || i >= 240)) {
      const could = couldFrom(hand.state, level === 3 ? undefined : 200);
      for (const q of questions) expect(trueOptions(hand.state, q, could)).toEqual([answer(q)]);
    }
  });

  it("is not like the last one", () => {
    for (let i = 0; i < rounds.length; i += 12) {
      const run = rounds.slice(i, i + 12);
      expect(new Set(run.map((r) => r.hand.seed)).size).toBe(12);
      run.slice(1).forEach((r, j) => expect(r.hand.opening.caller).not.toBe(run[j]!.hand.opening.caller));
      for (let k = 0; k < 12; k += 4) {
        const four = run.slice(k, k + 4);
        expect(new Set(four.map((r) => r.hand.opening.caller)).size).toBe(4);
        expect(new Set(four.map((r) => r.questions.slice(0, 2).map((q) => q.ask.type).join())).size).toBe(4);
      }
    }
  });

  it("mixes its answers", () => {
    const count = (type: AskType, a: string) => {
      const of = rounds.flatMap((r) => r.questions).filter((q) => q.ask.type === type);
      return of.filter((q) => say(answer(q)) === a).length / of.length;
    };
    expect(count("ledYet", "yes")).toBeGreaterThan(0.38);
    expect(count("ledYet", "yes")).toBeLessThan(0.62);
    // All seven trump known after two tricks is rare, so "no" comes up less at level 1.
    expect(count("trumpLeft", "no")).toBeGreaterThan(0.2);
    for (const a of ["A", "K", "Q"]) expect(count("highest", a)).toBeLessThan(0.45);
    expect(count("whatHappened", "turnedDown")).toBeLessThan(0.4);
    for (const a of ["seat 1", "seat 2", "seat 3", "nobody"]) expect(count("whoIsOut", a)).toBeGreaterThan(0.12);
  });

  it("is scored by the options picked", () => {
    const round = rounds[0]!;
    const right = round.questions.map((q) => q.right);
    expect(scoreRound(round, right)).toEqual({ right: 4, of: 4, marks: [true, true, true, true] });
    expect(scoreRound(round, [right[0]!, null, right[2]! + 1])).toEqual({ right: 1, of: 4, marks: [true, false, false, false] });
    expect(roundScoreText(scoreRound(round, right))).toBe("You got all four right.");
    expect(roundScoreText(scoreRound(round, []))).toBe("You got none right this time.");
  });
});

describe("the cards of a suit", () => {
  it("are six, five beside trump and seven in trump, best first", () => {
    expect(keys(suitCards("hearts", "spades"))).toBe("AH KH QH JH 10H 9H");
    expect(keys(suitCards("clubs", "spades"))).toBe("AC KC QC 10C 9C");
    expect(keys(suitCards("spades", "spades"))).toBe("JS JC AS KS QS 10S 9S");
    expect([leftAfterOneTrick("hearts", "spades"), leftAfterOneTrick("clubs", "spades"), leftAfterOneTrick("spades", "spades"), leftAfterOneTrick("clubs", "spades", 3)]).toEqual([2, 1, 3, 2]);
    expect(suitText("clubs", "spades")).toBe("There are only five clubs, because the jack of clubs is trump.");
    expect(suitText("spades", "spades")).toBe("There are seven trump: all six spades, and the jack of clubs.");
    expect(afterOneTrickText("clubs", "spades")).toBe("If a trick starts with clubs and everyone plays a club, only one club is left.");
    expect(afterOneTrickText("hearts", "spades")).toBe("If a trick starts with hearts and everyone plays a heart, only two hearts are left.");
  });
});

describe("words", () => {
  it("are plain, whole and short", () => {
    const texts = new Set<string>([...Object.values(LESSON_NAMES), ...Object.values(LESSON_INTROS), ROUND_NAME, ROUND_INTRO, RIGHT, WRONG]);
    for (const a of SUITS) for (const b of SUITS) texts.add(suitText(a, b)).add(afterOneTrickText(a, b));
    const sentences = new Set<string>();
    for (const lesson of LESSONS) for (const level of LEVELS) for (let seed = 0; seed < 250; seed++) {
      const q = lessonQuestion({ lesson, level, seed: 90_000 + seed });
      texts.add(questionText(q)).add(openingText(q.hand.opening));
      for (const o of q.options) texts.add(optionText(o));
      for (const p of q.proof.plays) texts.add(playLabel(p));
      sentences.add(explanation(q));
    }
    for (const t of [...texts, ...sentences]) {
      expect(t).toMatch(/^[A-Z][A-Za-z0-9 ,.?:()'-]*$/);
      expect(t).not.toMatch(/undefined|null|\bled\b|  /);
    }
    for (const s of sentences) {
      expect(s).toMatch(/^[^.]*\.$/);
      expect(s.split(" ").length, s).toBeLessThan(36);
    }
  });
});
