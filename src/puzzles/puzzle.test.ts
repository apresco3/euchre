import { describe, expect, it } from "vitest";
import { THRESHOLDS, interchangeable } from "../analysis/analyze";
import { scoreScale } from "../analysis/scoreScale";
import { type Action, actionEquals, legalActions } from "../engine/hand";
import { insightFor } from "../analysis/reasons";
import { observe } from "../engine/view";
import { CATEGORIES, type PuzzleData, actionToken, categorize, parseAction, puzzleDecision, puzzleState } from "./puzzle";
import packText from "./pack.json?raw";

const PACK = JSON.parse(packText) as PuzzleData[];

describe("puzzle moves", () => {
  it("writes every kind of move and reads it back", () => {
    const moves: Action[] = [
      { type: "pass" },
      { type: "orderUp", alone: false },
      { type: "orderUp", alone: true },
      { type: "callTrump", suit: "clubs", alone: false },
      { type: "callTrump", suit: "diamonds", alone: true },
      { type: "discard", card: { suit: "hearts", rank: "10" } },
      { type: "play", card: { suit: "spades", rank: "J" } },
    ];
    for (const move of moves) expect(actionEquals(parseAction(actionToken(move)), move)).toBe(true);
    expect(new Set(moves.map(actionToken)).size).toBe(moves.length);
  });

  it("rebuilds a position by replaying the moves before it", () => {
    const dealt = puzzleState({ seed: 5, hand: 1, dealer: 3, acts: "" });
    expect(dealt.phase).toBe("bid1");
    expect(dealt.turn).toBe(0);
    const later = puzzleState({ seed: 5, hand: 1, dealer: 3, acts: "P P" });
    expect(later.log).toHaveLength(2);
    expect(later.turn).toBe(2);
    // A move that isn't legal there is refused, not skipped.
    expect(() => puzzleState({ seed: 5, hand: 1, dealer: 3, acts: "CS" })).toThrow();
  });

  it("sorts decisions into kinds", () => {
    const bid = puzzleState({ seed: 5, hand: 1, dealer: 3, acts: "" });
    expect(categorize(bid, { type: "orderUp", alone: false }, { type: "pass" })).toBe("bidding");
    expect(categorize(bid, { type: "orderUp", alone: true }, { type: "pass" })).toBe("loners");
    expect(categorize(bid, { type: "pass" }, { type: "orderUp", alone: true })).toBe("loners");
  });
});

describe("the practice pack", () => {
  it("has the right answer for 0–0, the score it is shown at", () => {
    // What each way the hand can end is worth, in the order the pack keeps them.
    const points = [-2, 1, 2, 4, 2, -1, -2, -4];
    for (const p of PACK) {
      const { before } = puzzleDecision(p);
      const scale = scoreScale(before.rules, [0, 0], before.dealer, 0)!;
      const win = (token: string) => p.opts.find((o) => o.a === token)!.o!.reduce((sum, share, i) => sum + share * scale.win(points[i]!), 0);
      const top = Math.max(...p.opts.map((o) => win(o.a)));
      expect(top - win(p.best), p.id).toBeLessThan(0.002);
      expect(win(p.best), p.id).toBeGreaterThan(win(p.obvious));
    }
  });

  it("has enough puzzles, each with its own id", () => {
    expect(PACK.length).toBeGreaterThanOrEqual(40);
    expect(new Set(PACK.map((p) => p.id)).size).toBe(PACK.length);
  });

  it("covers every kind of decision and every level", () => {
    for (const c of CATEGORIES) expect(PACK.filter((p) => p.cat === c).length, c).toBeGreaterThan(0);
    for (const level of [1, 2, 3]) expect(PACK.filter((p) => p.level === level).length, `level ${level}`).toBeGreaterThan(0);
  });

  it.each(PACK.map((p) => [p.id, p] as const))("%s is a sound puzzle", (_id, p) => {
    const d = puzzleDecision(p);
    const s = d.before;
    expect(s.turn).toBe(0);
    // Every legal move has a value, and nothing else does.
    const legal = legalActions(s);
    expect(d.values).toHaveLength(legal.length);
    for (const move of legal) expect(d.values.some((v) => actionEquals(v.action, move))).toBe(true);
    // The best move is the top one and clearly beats the routine one, on enough deals to say so.
    expect(d.bestValue).toBeGreaterThanOrEqual(Math.max(...d.values.map((v) => v.value)) - THRESHOLDS.best);
    expect(actionEquals(d.best, d.chosen)).toBe(false);
    expect(p.loss).toBeGreaterThanOrEqual(THRESHOLDS.inaccuracy);
    expect(p.loss - 2 * p.err).toBeGreaterThanOrEqual(0.2);
    expect(p.deals).toBeGreaterThanOrEqual(240);
    // One answer: any other option is the same move in all but name, as good as the best, or clearly behind.
    const same = interchangeable(observe(s, 0), d.values.map((v) => v.action));
    const best = d.values.findIndex((v) => actionEquals(v.action, d.best));
    d.values.forEach((v, i) => {
      const gap = d.bestValue - v.value;
      if (same[i] !== same[best]) expect(gap < THRESHOLDS.best || gap >= THRESHOLDS.good, `${v.action.type} is ${gap.toFixed(3)} behind`).toBe(true);
    });
    expect(p.cat).toBe(categorize(s, d.best, d.chosen));
  });
});

describe("why a call was wrong", () => {
  it("calls a hand too thin only when it is euchred often", () => {
    let strong = 0;
    for (const p of PACK) {
      const d = puzzleDecision(p);
      for (const v of d.values) {
        const text = insightFor(observe(d.before, d.seat), v.action, d.best, d.values);
        if (d.best.type !== "pass" || !text || !v.outcomes) continue;
        expect(text.includes("too thin"), `${p.id}: ${text}`).toBe(v.outcomes.euchred >= 0.25);
        if (!text.includes("too thin")) strong++;
      }
    }
    expect(strong).toBeGreaterThan(0);
  });
});
