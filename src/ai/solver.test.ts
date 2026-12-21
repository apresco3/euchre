import { describe, expect, it } from "vitest";
import { type HandState, applyAction, legalActions, teamOf } from "../engine/hand";
import { deckFor } from "../engine/match";
import { dealHand } from "../engine/hand";
import { createRng } from "../engine/rng";
import { handWith } from "../engine/testing";
import { DoubleDummy, cardIndex, makerTricksSoFar, positionOf } from "./solver";

/** Plain minimax over the real engine: slow but obviously right. */
function bruteForce(state: HandState): number {
  if (state.phase === "done") return makerTricksSoFar(state);
  const makers = teamOf(state.maker!);
  const values = legalActions(state).map((a) => bruteForce(applyAction(state, a)));
  return teamOf(state.turn) === makers ? Math.max(...values) : Math.min(...values);
}

/** A random hand played randomly until `tricksLeft` tricks (plus some of a trick) remain. */
function randomPosition(seed: number, tricksLeft: number): HandState {
  const rng = createRng(seed);
  let s = dealHand(deckFor(seed, 1), (seed % 4) as 0 | 1 | 2 | 3);
  const pick = <T>(xs: T[]) => xs[Math.floor(rng() * xs.length)]!;
  while (s.phase !== "play") s = applyAction(s, pick(legalActions(s)));
  while (s.tricks.length < 5 - tricksLeft) s = applyAction(s, pick(legalActions(s)));
  const extra = Math.floor(rng() * 3);
  for (let i = 0; i < extra; i++) s = applyAction(s, pick(legalActions(s)));
  return s;
}

const solverFor = (s: HandState) => new DoubleDummy(s.trump!, s.sittingOut, teamOf(s.maker!));

describe("DoubleDummy", () => {
  it("matches brute force on 300 random endgames", () => {
    for (let seed = 1; seed <= 300; seed++) {
      const s = randomPosition(seed, 1 + (seed % 3));
      expect(makerTricksSoFar(s) + solverFor(s).solve(positionOf(s)), `seed ${seed}`).toBe(bruteForce(s));
    }
  });

  it("values every legal card like brute force does", () => {
    for (let seed = 1; seed <= 100; seed++) {
      const s = randomPosition(seed * 7, 3);
      const moves = solverFor(s).evaluateMoves(positionOf(s));
      for (const action of legalActions(s)) {
        if (action.type !== "play") throw new Error("not play");
        const expected = bruteForce(applyAction(s, action));
        expect(makerTricksSoFar(s) + moves.get(cardIndex(action.card))!, `seed ${seed * 7}`).toBe(expected);
      }
    }
  });

  it("answers the same whatever it solved before: other deals, other solvers, the same deal further on", () => {
    // One solver per trump, maker and lone hand, fed position after position, as a playout does when options change the deal.
    const shared = new Map<string, DoubleDummy>();
    const used = (s: HandState) => {
      const key = `${s.trump}/${s.maker}/${s.sittingOut}`;
      if (!shared.has(key)) shared.set(key, solverFor(s));
      return shared.get(key)!;
    };
    for (let seed = 1; seed <= 400; seed++) {
      let s = randomPosition(seed, 3 + (seed % 3));
      // The same deal a card or two later, then on to another deal.
      for (let step = 0; step < 3 && s.phase === "play"; step++) {
        const fresh = solverFor(s);
        expect(used(s).solve(positionOf(s)), `seed ${seed}`).toBe(fresh.solve(positionOf(s)));
        expect([...used(s).evaluateMoves(positionOf(s))], `seed ${seed}`).toEqual([...solverFor(s).evaluateMoves(positionOf(s))]);
        s = applyAction(s, legalActions(s)[seed % legalActions(s).length]!);
      }
    }
    expect(shared.size).toBeGreaterThan(8);
  });

  it("matches brute force from the fourth trick back, lone hands included", () => {
    let alone = 0;
    for (let seed = 301; seed <= 420; seed++) {
      const s = randomPosition(seed, 2 + (seed % 2));
      if (s.alone) alone++;
      expect(makerTricksSoFar(s) + solverFor(s).solve(positionOf(s)), `seed ${seed}`).toBe(bruteForce(s));
    }
    expect(alone).toBeGreaterThan(5);
  });

  it("gives all five tricks to a hand holding the top five trumps", () => {
    let s = handWith({
      dealer: 3,
      hands: ["JH JD AH KH QH", "AS KS QS JS 10S", "AC KC QC JC 10C", "AD KD QD 10D 9D"],
      upcard: "9S",
      kitty: "9C 10H 9H",
    });
    s = [{ type: "pass" }, { type: "pass" }, { type: "pass" }, { type: "pass" }, { type: "callTrump", suit: "hearts", alone: true }].reduce(
      (st, a) => applyAction(st, a as never),
      s,
    );
    expect(solverFor(s).solve(positionOf(s))).toBe(5);
  });

  it("solves a full hand from the first lead quickly", () => {
    const start = performance.now();
    let positions = 0;
    for (let seed = 1; seed <= 50; seed++) {
      const s = randomPosition(seed * 13, 5);
      if (s.tricks.length === 0 && s.trick!.plays.length === 0) {
        solverFor(s).solve(positionOf(s));
        positions++;
      }
    }
    const perSolve = (performance.now() - start) / Math.max(positions, 1);
    expect(positions).toBeGreaterThan(5);
    expect(perSolve).toBeLessThan(50);
  });
});
