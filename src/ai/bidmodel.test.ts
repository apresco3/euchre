import { describe, expect, it } from "vitest";
import { parseCard } from "../engine/cards";
import { type HandState, type Seat, applyAction, dealHand } from "../engine/hand";
import { deckFor } from "../engine/match";
import { handWith } from "../engine/testing";
import { observe } from "../engine/view";
import { requirePosition } from "../lab/position";
import { honestResult, modelBid, modelLikelihood, sureTricks } from "./bidmodel";
import { heuristicAction } from "./heuristic";
import { BOT_LEVELS, chooseAction, evaluateActions } from "./search";
import { DoubleDummy, positionOf } from "./solver";

const cards = (text: string) => text.split(" ").map(parseCard);
const PASS = { type: "pass" } as const;
const ORDER = { type: "orderUp", alone: false } as const;
const spot = (position: 1 | 2 | 3 | 4, hand: string, up: string) => requirePosition({ position, upcard: parseCard(up), hand: cards(hand), score: [0, 0], stickTheDealer: true, bids: new Array(position - 1).fill(PASS) }).view;

describe("bids the bots used to pass", () => {
  // Played out by the bots, calling is ahead by 0.4 to 0.9 points in each; the Experts used to pass a third to three quarters of the time.
  const calls = [
    ["four trump with the right against a dealer who gets the ace", spot(1, "9C QS 10C QC JC", "AC")],
    ["both bowers and the ten, king and queen of another suit", spot(1, "KD KH JS JC 10S", "KS")],
    ["a dealer with the left, two trump and an ace", spot(4, "9C 10H JD AS JC", "9H")],
    ["a dealer who turned up the right with one more trump", spot(4, "9S KH QH 10D KC", "JS")],
  ] as const;
  it.each(calls)("%s", (_, view) => {
    // On many deals the call is clearly ahead, so no luck of the few a bot looks at decides it.
    const values = evaluateActions(view, { ...BOT_LEVELS.expert, samples: 2000, seed: 1 });
    const pass = values.find((v) => v.action.type === "pass")!.value;
    expect(Math.max(...values.filter((v) => v.action.type !== "pass").map((v) => v.value))).toBeGreaterThan(pass + 0.12);
    let called = 0;
    for (let seed = 1; seed <= 20; seed++) if (chooseAction(view, { ...BOT_LEVELS.expert, seed }).action.type !== "pass") called++;
    expect(called).toBeGreaterThanOrEqual(18);
  });

  it("still passes a hand with nothing", () => {
    for (const level of ["expert", "strong"] as const) for (let seed = 1; seed <= 10; seed++) expect(chooseAction(spot(1, "9S 10S QD 9D 10H", "KC"), { ...BOT_LEVELS[level], seed }).action).toEqual(PASS);
  });

  it("has the rule-based dealer pick up the right with one more trump, and nobody else", () => {
    expect(heuristicAction(spot(4, "9S KH QH 10D KC", "JS"))).toEqual(ORDER);
    expect(heuristicAction(spot(4, "9H KH QH 10D KC", "JS"))).toEqual(PASS);
    expect(heuristicAction(spot(2, "9S KH QH 10D KC", "JS"))).toEqual(PASS);
    // The left bower is a trump too.
    expect(heuristicAction(spot(4, "JC KH QH 10D KD", "JS"))).toEqual(ORDER);
  });
});

describe("how the bots bid, card by card", () => {
  it("gives every bid a chance, and all of them together 1", () => {
    for (const place of [1, 2, 3, 4] as const) {
      const view = spot(place, "9C QS 10C QC JD", "AC");
      const ctx = { seat: view.seat, dealer: view.dealer, upcard: view.upcard, round: 1 as const, stuck: false };
      const all = [PASS, ORDER, { type: "orderUp", alone: true } as const].map((a) => modelLikelihood(view.hand, a, ctx));
      expect(all.reduce((a, b) => a + b, 0)).toBeCloseTo(1);
      for (const p of all) expect(p).toBeGreaterThan(0);
    }
  });

  it("has the dealer pick up the right with one more trump, and pass with none", () => {
    expect(modelBid(spot(4, "9S KH QH 10D KC", "JS")).type).toBe("orderUp");
    expect(modelBid(spot(4, "9H KH QH 10D KC", "JS")).type).toBe("pass");
  });

  it("names a suit for a stuck dealer", () => {
    let s: HandState = dealHand(deckFor(3, 1), 3);
    for (let i = 0; i < 7; i++) s = applyAction(s, PASS);
    expect(modelBid(observe(s, s.turn)).type).toBe("callTrump");
  });
});

describe("what a face-up result comes to in play", () => {
  const start = (hands: [string, string, string, string], dealer: Seat = 3) => {
    let s = handWith({ dealer, hands, upcard: "9H", kitty: "9S 10S 9C" });
    s = applyAction(s, { type: "orderUp", alone: false });
    return applyAction(s, heuristicAction(observe(s, s.turn)));
  };

  it("counts the tricks trump makes sure of", () => {
    // South has the right, the ace and the king, East the left, the queen and the picked-up nine: two sure for South, one of the first two may fall to the left.
    const s = start(["JH AH KH 9D 10D", "AS KS QS JS KC", "AC QC JC 10C QD", "JD QH AD KD 10H"]);
    expect(sureTricks(s)).toEqual({ making: 2, defending: 1 });
    expect(honestResult(s, 5)[2]).toBe(0);
    const top = start(["JH JD AH 9D 10D", "AS KS QS JS KC", "AC QC JC 10C QD", "KH QH AD KD 10H"]);
    // East's four trump outlast South's three.
    expect(sureTricks(top)).toEqual({ making: 3, defending: 1 });
    expect(honestResult(top, 3)[0]).toBe(0);
  });

  it("never contradicts the solver on what trump makes sure of", () => {
    for (let seed = 1; seed <= 300; seed++) {
      let s = dealHand(deckFor(seed, 9), (seed % 4) as Seat);
      s = applyAction(s, { type: "orderUp", alone: seed % 3 === 0 });
      if (s.phase === "discard") s = applyAction(s, heuristicAction(observe(s, s.turn)));
      const tricks = new DoubleDummy(s.trump!, s.sittingOut, (s.maker! % 2) as 0 | 1).solve(positionOf(s));
      const { making, defending } = sureTricks(s);
      expect(tricks).toBeGreaterThanOrEqual(making);
      expect(tricks).toBeLessThanOrEqual(5 - defending);
      const odds = honestResult(s, tricks);
      expect(odds[0] + odds[1] + odds[2]).toBeCloseTo(1);
    }
  });

  it("marks down the side with the opening lead", () => {
    // Averaged over many deals: calling from the dealer's left, who leads, is worth less than it looks, and calling as dealer more.
    const gap = { left: 0, dealer: 0 };
    for (let seed = 1; seed <= 400; seed++) {
      for (const who of ["left", "dealer"] as const) {
        let s = dealHand(deckFor(seed, 11), 3);
        if (who === "dealer") for (let i = 0; i < 3; i++) s = applyAction(s, PASS);
        s = applyAction(s, ORDER);
        if (s.phase === "discard") s = applyAction(s, heuristicAction(observe(s, s.turn)));
        const tricks = new DoubleDummy(s.trump!, null, (s.maker! % 2) as 0 | 1).solve(positionOf(s));
        const [e, m, a] = honestResult(s, tricks);
        gap[who] += (-2 * e + m + 2 * a - (tricks < 3 ? -2 : tricks === 5 ? 2 : 1)) / 400;
      }
    }
    expect(gap.left).toBeLessThan(gap.dealer - 0.2);
  });
});
