import { describe as suite, expect, it } from "vitest";
import { type HandOdds, equityTable, leafValues, solveEquity, tableFor, winAfter, winProbability, winProbabilityError } from "./equity";

suite("match equity", () => {
  it("solves a game whose answer is known", () => {
    // Every hand is one point to either side, a coin toss: the chance from a–b is that of a random walk.
    const coin: HandOdds = { dealer: [0.5, 0, 0], other: [0.5, 0, 0] };
    const v = solveEquity(() => coin, 10);
    expect(v[0]).toBeCloseTo(0.5, 12);
    expect(v[9 * 10 + 9]).toBeCloseTo(0.5, 12);
    expect(v[9 * 10 + 8]).toBeCloseTo(0.75, 12);
    expect(v[8 * 10 + 9]).toBeCloseTo(0.25, 12);
    // The dealing side always scores one: it wins exactly when it needs no more hands than it gets first.
    const sure = solveEquity(() => ({ dealer: [1, 0, 0], other: [0, 0, 0] }), 10);
    expect(sure[5 * 10 + 5]).toBe(1);
    expect(sure[5 * 10 + 6]).toBe(0);
    // Four points at a time, always to the dealer: from 0–0 the dealer needs three deals, the other side gets two.
    expect(solveEquity(() => ({ dealer: [0, 0, 1], other: [0, 0, 0] }), 10)[0]).toBe(1);
  });

  it("passes the deal on a hand thrown in", () => {
    // Half the hands are thrown in; otherwise the dealer scores a point. At 9–9 the dealer wins if the first hand to count is theirs.
    const odds: HandOdds = { dealer: [0.5, 0, 0], other: [0, 0, 0], thrown: 0.5 };
    const v = solveEquity(() => odds, 10);
    // V = 0.5 + 0.5·(1 − V)  →  V = 2/3.
    expect(v[99]).toBeCloseTo(2 / 3, 12);
    const uneven = solveEquity((x) => (x === 9 ? odds : { dealer: [0.25, 0, 0], other: [0.25, 0, 0], thrown: 0.5 }), 10);
    for (const value of uneven) expect(value).toBeGreaterThanOrEqual(0);
    for (const value of uneven) expect(value).toBeLessThanOrEqual(1);
  });

  it("has a table for each set of rules, and it behaves", () => {
    for (const table of [equityTable("blind"), equityTable("noStick")]) {
      expect(table.dealing).toHaveLength(100);
      for (let us = 0; us < 10; us++) {
        for (let them = 0; them < 10; them++) {
          for (const weDeal of [true, false]) {
            const w = winProbability(table, us, them, weDeal);
            expect(w).toBeGreaterThan(0);
            expect(w).toBeLessThan(1);
            // The two sides' chances add up to one.
            expect(w + winProbability(table, them, us, !weDeal)).toBeCloseTo(1, 12);
            // A point more is never worse, a point more for them never better.
            expect(winProbability(table, us + 1, them, weDeal)).toBeGreaterThan(w);
            expect(winProbability(table, us, them + 1, weDeal)).toBeLessThan(w);
            // A table from enough hands is good to a few tenths of a point; a stand-in says that it is one.
            expect(winProbabilityError(table, us, them, weDeal)).toBeLessThan(table.provisional ? 0.04 : 0.006);
          }
          // Dealing is an advantage at every score.
          expect(winProbability(table, us, them, true)).toBeGreaterThan(winProbability(table, us, them, false));
        }
      }
      expect(winProbability(table, 10, 3, false)).toBe(1);
      expect(winProbability(table, 3, 12, true)).toBe(0);
      expect(winAfter(table, 9, 9, 1, true)).toBe(1);
      expect(winAfter(table, 9, 9, -2, true)).toBe(0);
      expect(winAfter(table, 4, 4, 0, true)).toBe(winProbability(table, 4, 4, true));
    }
    expect(equityTable("blind").provisional).toBe(false);
    expect(equityTable("blind").hands).toBeGreaterThanOrEqual(24000);
    expect(tableFor({ stickTheDealer: true, pointsToWin: 10 }).name).toBe("blind");
    expect(tableFor({ stickTheDealer: false, pointsToWin: 10 }).name).toBe("noStick");
    expect(() => tableFor({ stickTheDealer: true, pointsToWin: 7 })).toThrow(/games to 10/);
  });

  it("puts the score into what a hand is worth, on the scale of points", () => {
    const table = equityTable("blind");
    // codes: euchred, one, march, loner, oppEuchred, oppOne, oppMarch, oppLoner, thrown in.
    const level = leafValues(table, [0, 0], 3);
    for (const team of [0, 1]) {
      expect(level[team]![1]).toBeCloseTo(1, 12);
      expect(level[team]![5]).toBeCloseTo(-1, 12);
      // Early in a game the scale is close to plain points.
      expect(level[team]![2]!).toBeGreaterThan(1.6);
      expect(level[team]![2]!).toBeLessThan(2.4);
      expect(level[team]![0]!).toBeLessThan(-1.6);
      expect(level[team]![3]!).toBeGreaterThan(3);
    }
    // At 9 points a march or a lone sweep is worth exactly what one point is: the game.
    const nine = leafValues(table, [9, 6], 0)[0]!;
    expect(nine[2]).toBeCloseTo(1, 12);
    expect(nine[3]).toBeCloseTo(1, 12);
    expect(nine[4]).toBeCloseTo(1, 12);
    // For the side at 6, a lone sweep is the game too: worth far more than four times a point.
    const six = leafValues(table, [9, 6], 0)[1]!;
    expect(six[3]!).toBeGreaterThan(4.5);
    // At 9–9 every way of losing the hand is the same, and so is every way of winning it.
    const all = leafValues(table, [9, 9], 1)[1]!;
    expect(all.slice(0, 8).map((x) => Math.round(x))).toEqual([-1, 1, 1, 1, 1, -1, -1, -1]);
  });
});
