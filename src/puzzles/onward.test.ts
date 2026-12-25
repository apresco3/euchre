import { describe, expect, it } from "vitest";
import { applyAction } from "../engine/hand";
import { matchHands } from "../engine/timeline";
import { deserializeMatch, serializeMatch } from "../game/save";
import { onward } from "./onward";
import packText from "./pack.json?raw";
import { type PuzzleData, parseAction, puzzleDecision } from "./puzzle";

const pack = JSON.parse(packText) as PuzzleData[];

describe("from a puzzle into a game", () => {
  it("opens on the puzzle's own hand, with nothing in it the player didn't do", () => {
    let [here, deal] = [0, 0];
    for (const p of pack) {
      const { before } = puzzleDecision(p);
      for (const { a } of p.opts) {
        const on = onward(p, parseAction(a))!;
        const { hand } = on.match;
        expect([on.match.handNumber, on.match.scores, on.match.winner]).toEqual([1, [0, 0], null]);
        expect(hand.dealer).toBe(p.dealer);
        if (on.here) {
          here++;
          expect(on.before!.hand.log).toEqual(before.log);
          expect(hand.log.slice(0, -1)).toEqual(before.log);
          expect(hand.log.at(-1)).toEqual({ seat: 0, action: parseAction(a) });
          expect(before.log.every((e) => e.seat !== 0 || e.action.type === "pass")).toBe(true);
          expect(hand.phase).not.toBe("done");
        } else {
          deal++;
          expect(hand.log).toEqual([]);
          expect(before.log.some((e) => e.seat === 0 && e.action.type !== "pass")).toBe(true);
        }
        // The cards are the ones that were asked about.
        expect(hand.upcard).toEqual(before.upcard);
        if (on.here) expect(hand.hands).toEqual(applyAction(before, parseAction(a)).hands);
      }
    }
    expect(here).toBeGreaterThan(100);
    expect(deal).toBeGreaterThan(100);
  });

  it("asks the question again of somebody who was shown the answer", () => {
    for (const p of pack) {
      const { before } = puzzleDecision(p);
      const on = onward(p, null)!;
      expect(on.before).toBeUndefined();
      expect(on.match.hand.log).toEqual(on.here ? before.log : []);
      expect(on.here).toBe(onward(p, parseAction(p.best))!.here);
      if (on.here) expect(on.match.hand.turn).toBe(0);
    }
  });

  it("is a game like any other: kept, and picked up again as it was", () => {
    for (const p of pack.slice(0, 40)) {
      const { match } = onward(p, parseAction(p.best))!;
      const again = deserializeMatch(serializeMatch(match, "strong"))!;
      expect(matchHands(again)).toEqual(matchHands(match));
      expect(again.rules).toEqual(match.rules);
    }
  });

  it("goes on from the answer for the bidding hands that were posted", () => {
    for (const id of ["g4bvr-0", "g4cmz-3"]) {
      const p = pack.find((q) => q.id === id || q.was === id)!;
      expect(onward(p, parseAction(p.best))!.here).toBe(true);
      expect(onward(p, parseAction(p.obvious))!.here).toBe(true);
    }
  });

  it("is not offered for a hand that can't open a game", () => {
    const p = pack[0]!;
    expect(onward({ ...p, hand: 2 }, parseAction(p.best))).toBeNull();
    expect(onward({ ...p, acts: "O O" }, parseAction(p.best))).toBeNull();
    expect(onward(p, { type: "play", card: { suit: "spades", rank: "A" } })).toBeNull();
  });
});
