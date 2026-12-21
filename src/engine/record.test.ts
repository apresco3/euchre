import { describe, expect, it } from "vitest";
import { legalActions } from "./hand";
import { type MatchState, applyMatchAction, createMatch, nextHand } from "./match";
import { decodeMatch, encodeMatch } from "./record";
import { createRng } from "./rng";

function randomMatch(seed: number, rules?: { stickTheDealer: boolean; pointsToWin: number }): MatchState {
  const rng = createRng(seed ^ 77);
  let match = createMatch({ seed, rules, firstDealer: (seed % 4) as 0 | 1 | 2 | 3 });
  while (true) {
    if (match.hand.phase === "done") {
      if (match.winner !== null) return match;
      match = nextHand(match);
      continue;
    }
    const legal = legalActions(match.hand);
    match = applyMatchAction(match, legal[Math.floor(rng() * legal.length)]!);
  }
}

describe("match records", () => {
  it("round-trip exactly", () => {
    for (let i = 0; i < 100; i++) {
      const seed = (i * 2654435761) >>> 0;
      const match = randomMatch(seed);
      const code = encodeMatch(match);
      expect(code).toMatch(/^[A-Za-z0-9_-]+$/);
      expect(decodeMatch(code)).toEqual(match);
    }
  });

  it("keep the rules", () => {
    const match = randomMatch(5, { stickTheDealer: false, pointsToWin: 5 });
    expect(decodeMatch(encodeMatch(match))).toEqual(match);
  });

  it("are short enough for a link", () => {
    const lengths = Array.from({ length: 30 }, (_, i) => encodeMatch(randomMatch(i + 1)).length);
    expect(Math.max(...lengths)).toBeLessThan(600);
  });

  it("reject damaged or unfinished records", () => {
    const code = encodeMatch(randomMatch(42));
    expect(() => decodeMatch(code.slice(0, -3))).toThrow();
    expect(() => decodeMatch(code + "A")).toThrow();
    expect(() => decodeMatch("hello")).toThrow();
    expect(() => decodeMatch(code.slice(0, 20) + "*" + code.slice(21))).toThrow();
    // Swapping in a different move somewhere makes it illegal or changes the game.
    const tampered = code.slice(0, 12) + (code[12] === "w" ? "x" : "w") + code.slice(13);
    expect(() => decodeMatch(tampered)).toThrow();
  });

  it("refuse to encode a match in progress", () => {
    expect(() => encodeMatch(createMatch({ seed: 1 }))).toThrow();
  });
});
