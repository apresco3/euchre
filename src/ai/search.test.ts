import { describe, expect, it } from "vitest";
import { type HandState, applyAction, dealHand, legalActions } from "../engine/hand";
import { deckFor } from "../engine/match";
import { createRng } from "../engine/rng";
import { handWith } from "../engine/testing";
import { observe } from "../engine/view";
import { parseCard } from "../engine/cards";
import { type ActionValue, BOT_LEVELS, CALL_MARGIN, chooseAction, evaluateActions, pickIndex } from "./search";

const opts = { samples: 48, seed: 9 };

describe("search bot", () => {
  it("goes alone with the five best trumps", () => {
    const s = handWith({
      dealer: 3,
      hands: ["JH JD AH KH QH", "AS KS QS JS 10S", "AC KC QC JC 10C", "AD KD QD 10D 9D"],
      upcard: "9H",
      kitty: "9C 10H 9S",
    });
    expect(chooseAction(observe(s, 0), opts).action).toEqual({ type: "orderUp", alone: true });
    const values = evaluateActions(observe(s, 0), opts);
    expect(values.find((v) => v.action.type === "orderUp" && v.action.alone)!.value).toBeCloseTo(4);
  });

  it("decides from the player's view only, not the hidden cards", () => {
    // Two deals where South's cards, the upcard and the dealer are the same but everyone else's differ.
    const a = handWith({ dealer: 3, hands: ["JH JD AH KS 9C", "AS QS 10S 9S KD", "AC KC QC 10C AD", "QH 10H 9H KH QD"], upcard: "JS", kitty: "JC 10D 9D" });
    const b = handWith({ dealer: 3, hands: ["JH JD AH KS 9C", "AC KC QC 10C AD", "QH 10H 9H KH QD", "AS QS 10S 9S KD"], upcard: "JS", kitty: "9D 10D JC" });
    expect(evaluateActions(observe(a, 0), opts)).toEqual(evaluateActions(observe(b, 0), opts));
  });

  it("returns a value for every legal action, all within hand-point range", () => {
    for (let seed = 1; seed <= 30; seed++) {
      const rng = createRng(seed);
      let s: HandState = dealHand(deckFor(seed, 1), 2);
      const steps = Math.floor(rng() * 20);
      for (let i = 0; i < steps && s.phase !== "done"; i++) {
        const legal = legalActions(s);
        s = applyAction(s, legal[Math.floor(rng() * legal.length)]!);
      }
      if (s.phase === "done") continue;
      const values = evaluateActions(observe(s, s.turn), { samples: 8, seed });
      expect(values.map((v) => v.action)).toEqual(legalActions(s));
      for (const v of values) expect(Math.abs(v.value)).toBeLessThanOrEqual(4);
    }
  });

  it("passes unless calling beats it by the call margin", () => {
    const s = dealHand(deckFor(4, 1), 2);
    const view = observe(s, s.turn);
    const bids = (edge: number): ActionValue[] => [
      { action: { type: "pass" }, value: 0 },
      { action: { type: "orderUp", alone: false }, value: edge },
      { action: { type: "orderUp", alone: true }, value: edge - 1 },
    ];
    expect(pickIndex(bids(CALL_MARGIN - 0.05), view)).toBe(0);
    expect(pickIndex(bids(CALL_MARGIN + 0.05), view)).toBe(1);
    expect(pickIndex(bids(0.05), view, BOT_LEVELS.casual)).toBe(1);
  });

  it("gives up the cheapest card when several are worth the same", () => {
    let s = handWith({
      dealer: 0,
      hands: ["AS 9C KC 9D AD", "JH JD AH KH QH", "KS QS JS 10S 9S", "AC QC JC 10C 10D"],
      upcard: "9H",
      kitty: "10H KD QD",
    });
    s = applyAction(s, { type: "orderUp", alone: false });
    s = applyAction(s, { type: "discard", card: parseCard("9H") });
    // West leads the right bower; South, last to play, has no trump and can throw anything.
    s = applyAction(s, { type: "play", card: parseCard("JH") });
    s = applyAction(s, { type: "play", card: parseCard("9S") });
    s = applyAction(s, { type: "play", card: parseCard("10D") });
    const view = observe(s, 0);
    const values: ActionValue[] = legalActions(s).map((action) => ({ action, value: -1 }));
    const picked = values[pickIndex(values, view)]!.action;
    expect(picked.type === "play" && picked.card.rank).toBe("9");
  });
});
