import { describe, expect, it } from "vitest";
import { heuristicAction } from "../ai/heuristic";
import { effectiveSuit, parseCard } from "../engine/cards";
import { type Action, type HandState, type Seat, applyAction } from "../engine/hand";
import { createMatch } from "../engine/match";
import { handWith } from "../engine/testing";
import { observe } from "../engine/view";
import { countPuzzle, nextCount } from "../puzzles/count";
import { lessonQuestion, memoryRound } from "./lessons";
import { broken, sensibleAction } from "./sound";
import { LESSONS, LEVELS, type WatchedHand } from "./types";

const pass: Action = { type: "pass" };
const order: Action = { type: "orderUp", alone: false };
const play = (key: string): Action => ({ type: "play", card: parseCard(key) });
const run = (start: HandState, ...actions: Action[]): HandState => actions.reduce(applyAction, start);
const wrong = (state: HandState, action: Action) => broken(observe(state, state.turn), action);

/** You deal; the jack of hearts, or another card, is turned up. The others hold nothing in hearts to speak of. */
const deal = (upcard: string, you: string, left = "9S 10S QS KC 9C", partner = "9D 10D QD KD 10C", right = "KS AS QC AC AD") =>
  handWith({ dealer: 0, hands: [you, left, partner, right], upcard, kitty: "9H 10H JS" });

describe("bids that are plainly wrong", () => {
  const toDealer = (s: HandState) => run(s, pass, pass, pass);

  it("turning down the right bower with another trump", () => {
    expect(wrong(toDealer(deal("JH", "QH JC 9S 9C 9D", "KH 10S QS KC AH")), pass)).toContain("rightTurnedDown");
    // The left bower is a trump too.
    expect(wrong(toDealer(deal("JH", "JD JC 9S 9C 9D", "KH 10S QS KC AH")), pass)).toContain("rightTurnedDown");
    expect(wrong(toDealer(deal("JH", "JC 9S 9C 9D KD", "KH 10S QS KC AH")), pass)).toEqual([]);
    expect(wrong(toDealer(deal("JH", "QH JC 9S 9C 9D", "KH 10S QS KC AH")), order)).toEqual([]);
  });

  it("passing three good trump, for the side that gets the card and the side that does not", () => {
    expect(wrong(toDealer(deal("QH", "AH KH 9S 9C 9D")), pass)).toEqual(["passedByDealersSide"]);
    expect(wrong(toDealer(deal("QH", "KH JC 9S 9C 9D")), pass)).toEqual([]);
    expect(wrong(run(deal("QH", "JC 9S 9C 9D JS", undefined, "AH KH 9H 10C 10D"), pass), pass)).toEqual(["passedByDealersSide"]);
    expect(wrong(deal("QH", "9S JC 9C 9D JS", "JH KH 10H KC 9C"), pass)).toEqual(["passedByOthers"]);
    expect(wrong(deal("QH", "9S JC 9C 9D JS", "JH JD 10S KC 9C"), pass)).toEqual(["passedByOthers"]);
    // An ace alone, or giving the dealer the right bower: anyone might.
    expect(wrong(deal("QH", "9S JC 9C 9D JS", "AH KH 10H KC 9C"), pass)).toEqual([]);
    expect(wrong(deal("JH", "9S JC 9C 9D JS", "JD KH 10H KC 9C"), pass)).toEqual([]);
  });

  it("passing three good cards of another suit the second time", () => {
    const second = (left: string) => run(deal("QH", "9D JC 9C 10D KD", left), pass, pass, pass, pass);
    expect(wrong(second("AS KS 10S KC 9H"), pass)).toEqual(["passedSecondTime"]);
    expect(wrong(second("KS QS 10S KC 9H"), pass)).toEqual([]);
    // Hearts were turned down and can't be named.
    expect(wrong(second("AH KH 10H KC 9S"), pass)).toEqual([]);
  });

  it("calling on nothing, unless there is no choice", () => {
    const call: Action = { type: "callTrump", suit: "spades", alone: false };
    const second = run(deal("QH", "9D JC 9C 10D KD", "KS 10D 10C KC 9H"), pass, pass, pass, pass);
    expect(wrong(second, call)).toEqual(["calledOnNothing"]);
    expect(wrong(run(deal("QH", "KS JD 9C 10D KD", "9S 10D 10C KC 9H"), pass, pass, pass, pass, pass, pass, pass), call)).toEqual([]);
  });
});

describe("plays that are plainly wrong", () => {
  it("first leading the suit that was turned down, with another to lead", () => {
    const called = (left: string) => run(deal("QH", "AS KS JS 9D 9C", left), pass, pass, pass, pass, pass, pass, pass, { type: "callTrump", suit: "spades", alone: false });
    expect(wrong(called("AH 9S 10S KC 9D"), play("AH"))).toEqual(["ledTurnedDown"]);
    expect(wrong(called("AH 9S 10S KC 9D"), play("KC"))).toEqual([]);
    expect(wrong(called("AH 9S 10S KH QS"), play("AH"))).toEqual([]);
    // Picked up, it is trump and nobody turned it down.
    expect(wrong(run(deal("QH", "AH KH 9S 9C 9D"), pass, pass, pass, order, { type: "discard", card: parseCard("9C") }), play("KC"))).toEqual([]);
  });

  it("holding back the ace of the suit led with someone still to play", () => {
    const at = (left: string, partner: string) => run(deal("QH", "AH KH 9S JC JD", left, partner), pass, pass, pass, order, { type: "discard", card: parseCard("9S") });
    const second = run(at("9C 10S QS KS 9D", "AC 10C QD KD 10D"), play("9C"));
    expect(wrong(second, play("10C"))).toEqual(["heldBackTheAce"]);
    expect(wrong(second, play("AC"))).toEqual([]);
    // Partner's king has it already.
    const third = run(handWith({ dealer: 0, hands: ["AH KH 9S JC JD", "KC 10S QS KS 9D", "9C 10D QD KD 10H", "AC 10C QC AS AD"], upcard: "QH", kitty: "9H JS JH" }), pass, pass, pass, order, { type: "discard", card: parseCard("9S") }, play("KC"), play("9C"));
    expect(wrong(third, play("10C"))).toEqual([]);
  });

  // Left leads; Right, across from Left, called hearts and you picked up the queen.
  const toRight = (left: string) => run(deal("QH", "9S JC KS QC AC", left, "9C 10D QD KD 10C", "KH AH AS AD 9D"), pass, pass, order, { type: "discard", card: parseCard("9S") });

  it("not leading trump to partner's call", () => {
    const state = toRight("10H 9H 10S QS KC");
    expect([state.maker, state.turn]).toEqual([3, 1]);
    expect(wrong(state, play("KC"))).toEqual(["keptTrumpFromPartner"]);
    expect(wrong(state, play("10H"))).toEqual(["wrongTrumpToPartner"]);
    expect(wrong(state, play("9H"))).toEqual([]);
    // Nothing to lead partner.
    expect(wrong(toRight("JS QS 10S KC 10D"), play("KC"))).toEqual([]);
  });

  it("leading partner a lower trump with a bower in hand", () => {
    expect(wrong(toRight("JD 9H 10S QS KC"), play("9H"))).toEqual(["wrongTrumpToPartner"]);
    expect(wrong(toRight("JD 9H 10S QS KC"), play("JD"))).toEqual([]);
    expect(wrong(toRight("JD JH 10S QS KC"), play("JD"))).toEqual([]);
    expect(sensibleAction(observe(toRight("JD JH 10S QS KC"), 1))).toEqual(play("JH"));
    expect(sensibleAction(observe(toRight("10H 9H 10S QS KC"), 1))).toEqual(play("9H"));
  });

  it("a caller alone giving the lead away", () => {
    const state = run(deal("QH", "AH KH JH 9C AD", undefined, undefined), pass, pass, pass, { type: "orderUp", alone: true }, { type: "discard", card: parseCard("AD") }, play("9S"), play("KS"), play("KH"));
    expect(state.turn).toBe(0);
    expect(wrong(state, play("9C"))).toEqual(["aloneLedLow"]);
    expect(wrong(state, play("JH"))).toEqual([]);
  });
});

/** Every rule broken in a hand, from the deal to where it stops. */
function brokenIn({ seed, state }: Pick<WatchedHand, "seed" | "state">): string[] {
  let at = createMatch({ seed }).hand;
  return state.log.flatMap(({ action }) => {
    const found = wrong(at, action);
    at = applyAction(at, action);
    return found;
  });
}

describe("the player of lesson hands", () => {
  it("puts right what the bot does wrong, always with a move that is allowed", () => {
    let fixed = 0;
    let hands = 0;
    for (let seed = 0; seed < 3000; seed++) {
      let state = createMatch({ seed }).hand;
      let clean = true;
      while (state.phase !== "done") {
        const view = observe(state, state.turn);
        const action = sensibleAction(view);
        if (JSON.stringify(action) !== JSON.stringify(heuristicAction(view))) fixed++;
        if (broken(view, action).length > 0) clean = false;
        state = applyAction(state, action);
      }
      if (clean) hands++;
    }
    expect(fixed).toBeGreaterThan(1000);
    // The rest are hands to go alone on, which are dropped and not put right.
    expect(hands).toBeGreaterThan(2200);
  });
});

describe("the hands given out", () => {
  const some: Pick<WatchedHand, "seed" | "state">[] = [
    ...LESSONS.flatMap((lesson) => LEVELS.flatMap((level) => Array.from({ length: 150 }, (_, seed) => lessonQuestion({ lesson, level, seed }).hand))),
    ...LEVELS.flatMap((level) => Array.from({ length: 60 }, (_, n) => memoryRound({ level, run: 41, n }).hand)),
    ...Array.from({ length: 150 }, (_, i) => nextCount(i * 104729)),
  ];

  it("have nothing plainly wrong in them", () => {
    for (const hand of some) expect(brokenIn(hand)).toEqual([]);
  });

  it("never have a dealer who turned down the right bower with a trump, nor the suit turned down led first by choice", () => {
    let down = 0;
    for (const { seed, state } of some) {
      const { hands, upcard, dealer } = createMatch({ seed }).hand;
      if (state.log.some((e) => e.action.type === "orderUp")) continue;
      down++;
      const { suit } = upcard;
      if (upcard.rank === "J") expect(hands[dealer]!.filter((c) => effectiveSuit(c, suit) === suit)).toEqual([]);
      const lead = state.tricks[0]!.plays[0]!;
      const sides = hands[lead.seat as Seat]!.map((c) => effectiveSuit(c, state.trump)).filter((s) => s !== state.trump);
      if (effectiveSuit(lead.card, state.trump) === suit) expect(new Set(sides).size).toBe(1);
    }
    expect(down).toBeGreaterThan(200);
  });
});

describe("a hand to go alone on", () => {
  it("is never given out as a call with partner", () => {
    for (let seed = 0; seed < 400; seed++) {
      const { hand } = lessonQuestion({ lesson: LESSONS[seed % LESSONS.length]!, level: LEVELS[seed % 3]!, seed });
      const { state } = hand;
      if (state.alone) continue;
      const trump = state.trump!;
      const mine = [...createMatch({ seed: hand.seed }).hand.hands[state.maker!]!];
      if (state.maker === state.dealer && trump === state.upcard.suit) mine.push(state.upcard);
      const held = mine.filter((c) => effectiveSuit(c, trump) === trump);
      expect(held.length >= 4 && held.some((c) => c.rank === "J")).toBe(false);
      expect(held.filter((c) => c.rank === "J").length === 2 && held.length >= 3 && mine.some((c) => c.rank === "A" && c.suit !== trump)).toBe(false);
    }
  });
});

describe("seeds kept from before", () => {
  it("give a hand still, or lead on to one", () => {
    const seeds = [0, 1, 2 ** 31, 2 ** 32 - 1, ...Array.from({ length: 100 }, (_, i) => (i * 2654435761) >>> 0)];
    for (const seed of seeds) {
      const puzzle = countPuzzle(seed) ?? nextCount(seed);
      expect(countPuzzle(puzzle.seed)).toEqual(puzzle);
      for (const lesson of LESSONS) expect(lessonQuestion({ lesson, level: 2, seed }).options.length).toBeGreaterThan(1);
      expect(memoryRound({ level: 2, run: seed, n: 7 }).questions.length).toBe(4);
    }
  });
});
