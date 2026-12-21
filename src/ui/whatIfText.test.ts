import { describe, expect, it } from "vitest";
import { handWith } from "../engine/testing";
import { applyAction } from "../engine/hand";
import { parseCard } from "../engine/cards";
import { type Figures, evenNote, figuresNote, momentOf, signedPoints } from "./whatIfText";

const figures = (now: number, was: number, deals: number | null = 160): Figures => ({ now, was, best: Math.max(now, was), nowIsBest: now >= was, wasIsBest: was > now, deals });

describe("what a playout is said to show", () => {
  it("never takes a result that came out well for proof of the move", () => {
    // Rated worse by the review, came out better on these cards: the result is put down to the cards.
    const lucky = figuresNote(figures(-0.2, 0.3), +3);
    expect(lucky).toContain("rates this move worse, by 0.50");
    expect(lucky).toContain("because of how these cards lay, not because the move is better");
    // Rated better and came out better: still one example, not the proof.
    const both = figuresNote(figures(0.44, 0.08), +1);
    expect(both).toContain("rates this move better, by 0.36");
    expect(both).toContain("not the proof of it");
    // Rated better and came out worse: the figure stands.
    const unlucky = figuresNote(figures(0.44, 0.08), -3);
    expect(unlucky).toContain("rates this move better, by 0.36");
    expect(unlucky).toContain("one of the deals where it doesn't pay");
    // No sentence calls a move right, proven or shown by the playout.
    for (const came of [-4, -1, 0, 1, 4]) {
      for (const [now, was] of [[0.5, 0], [0, 0.5], [0.2, 0.21]] as const) {
        const text = figuresNote(figures(now, was), came);
        expect(text).not.toMatch(/\bproves?\b|\bproved\b|was right|shows that/i);
        expect(text.startsWith("Over 160 ways the unseen cards could lie")).toBe(true);
      }
    }
  });

  it("calls two moves the review rates alike alike, whatever happened", () => {
    for (const came of [-3, 0, 3]) expect(figuresNote(figures(0.2, 0.21), came)).toContain("about the same: how this one came out is how these cards lay");
    expect(figuresNote(figures(0.5, 0, null), 0)).toMatch(/^Over many deals/);
  });

  it("says under every comparison that one playout is not the grade", () => {
    expect(evenNote("yours")).toContain("One playout is one way the cards could fall");
    expect(evenNote("yours")).toContain("not the grade");
    expect(evenNote("yours")).toContain("no proof");
    expect(evenNote("same")).toContain("not the grade");
    // Bots that weren't the game's: the two results aren't laid side by side as cause and effect.
    expect(evenNote("bots")).toContain("not as what would have happened in that game");
  });
});

describe("the words for a moment and for points", () => {
  it("name where in the hand a playout starts", () => {
    let hand = handWith({ dealer: 3, hands: ["9S 10S JS QS KS", "9H 10H JH QH KH", "9C 10C JC QC KC", "9D 10D JD QD AS"], upcard: "AH", kitty: "AC AD KD" });
    expect(momentOf(hand)).toBe("Bidding, round 1");
    for (let i = 0; i < 4; i++) hand = applyAction(hand, { type: "pass" });
    expect(momentOf(hand)).toBe("Bidding, round 2");
    hand = applyAction(hand, { type: "callTrump", suit: "spades", alone: false });
    expect(momentOf(hand)).toBe("The lead to trick 1");
    hand = applyAction(hand, { type: "play", card: parseCard("9S") });
    expect(momentOf(hand)).toBe("Trick 1");
  });

  it("write points with their sign", () => {
    expect([2, -1, 0, -4].map(signedPoints)).toEqual(["+2", "−1", "0", "−4"]);
  });
});
