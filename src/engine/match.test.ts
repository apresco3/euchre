import { describe, expect, it } from "vitest";
import { cardKey, createDeck } from "./cards";
import { type Action, type HandState, legalActions } from "./hand";
import { type MatchState, applyMatchAction, createMatch, deckFor, firstDealerFor, nextHand } from "./match";
import { createRng } from "./rng";

/** Plays a whole match choosing uniformly random legal actions. */
function randomMatch(seed: number, checkHand?: (hand: HandState) => void): MatchState {
  const rng = createRng(seed ^ 0xabcdef);
  let match = createMatch({ seed });
  for (let steps = 0; steps < 10_000; steps++) {
    if (match.hand.phase === "done") {
      checkHand?.(match.hand);
      if (match.winner !== null) return match;
      match = nextHand(match);
      continue;
    }
    const actions = legalActions(match.hand);
    const action: Action = actions[Math.floor(rng() * actions.length)]!;
    match = applyMatchAction(match, action);
  }
  throw new Error("Match did not finish");
}

describe("seeded deals", () => {
  it("are reproducible and differ between hands", () => {
    expect(deckFor(7, 1).map(cardKey)).toEqual(deckFor(7, 1).map(cardKey));
    expect(deckFor(7, 1).map(cardKey)).not.toEqual(deckFor(7, 2).map(cardKey));
    expect(deckFor(7, 1).map(cardKey)).not.toEqual(deckFor(8, 1).map(cardKey));
    expect(new Set(deckFor(7, 1).map(cardKey))).toEqual(new Set(createDeck().map(cardKey)));
  });

  it("replay a whole match identically", () => {
    expect(randomMatch(42)).toEqual(randomMatch(42));
  });
});

describe("match flow", () => {
  it("rotates the deal to the left each hand", () => {
    let match = createMatch({ seed: 1, firstDealer: 3 });
    const pass: Action = { type: "pass" };
    // Stick the dealer: 7 passes, then the dealer calls.
    for (let i = 0; i < 7; i++) match = applyMatchAction(match, pass);
    const call = legalActions(match.hand).find((a) => a.type === "callTrump")!;
    match = applyMatchAction(match, call);
    while (match.hand.phase !== "done") match = applyMatchAction(match, legalActions(match.hand)[0]!);
    expect(match.scores[0] + match.scores[1]).toBeGreaterThan(0);
    match = nextHand(match);
    expect(match.hand.dealer).toBe(0);
    expect(match.handNumber).toBe(2);
    expect(match.history).toHaveLength(1);
  });

  it("refuses to deal before the hand ends", () => {
    expect(() => nextHand(createMatch({ seed: 1 }))).toThrow();
  });
});

describe("random full matches", () => {
  it("keep every rule invariant across 300 matches", () => {
    for (let seed = 1; seed <= 300; seed++) {
      const match = randomMatch(seed, (hand) => {
        const result = hand.result!;
        expect(result.kind).toBe("played"); // stick the dealer: never thrown in
        if (result.kind !== "played") return;
        expect(hand.tricks).toHaveLength(5);
        const players = hand.sittingOut === null ? 4 : 3;
        for (const trick of hand.tricks) {
          expect(trick.plays).toHaveLength(players);
          expect(trick.plays.some((p) => p.seat === hand.sittingOut)).toBe(false);
        }
        // Every card is accounted for exactly once.
        const seen = [
          ...hand.tricks.flatMap((t) => t.plays.map((p) => p.card)),
          ...hand.hands.flat(),
          ...hand.kitty,
          ...(hand.discarded ? [hand.discarded] : []),
          ...(hand.sittingOut === hand.dealer || hand.discarded === null ? [hand.upcard] : []),
        ].map(cardKey);
        expect(seen).toHaveLength(24);
        expect(new Set(seen).size).toBe(24);
        // Only the sitting-out player still holds cards.
        hand.hands.forEach((h, seat) => expect(h.length).toBe(seat === hand.sittingOut ? 5 : 0));
      });
      expect(match.winner).not.toBeNull();
      expect(Math.max(...match.scores)).toBeGreaterThanOrEqual(10);
      expect(match.scores[match.winner!]).toBe(Math.max(...match.scores));
    }
  });
});

describe("first dealer", () => {
  it("comes from the seed, so every seat deals first in some matches", () => {
    const dealers = new Set(Array.from({ length: 40 }, (_, seed) => createMatch({ seed }).hand.dealer));
    expect([...dealers].sort()).toEqual([0, 1, 2, 3]);
    expect(createMatch({ seed: 12 }).hand.dealer).toBe(firstDealerFor(12));
    expect(createMatch({ seed: 12 }).hand.dealer).toBe(createMatch({ seed: 12 }).hand.dealer);
  });

  it("can still be named", () => {
    for (const firstDealer of [0, 1, 2, 3] as const) expect(createMatch({ seed: 12, firstDealer }).hand.dealer).toBe(firstDealer);
  });
});
