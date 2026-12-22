import { describe, expect, it } from "vitest";
import type { GameReview, HandReview } from "../analysis/analyze";
import { coveredNote, withoutCovered } from "./covered";

const hand = (handNumber: number, steps: readonly number[]) => ({ handNumber, decisions: steps.map((step) => ({ step, loss: 0.5 })), pointsLost: steps.length / 2 }) as unknown as HandReview;

describe("moves a bot made for you", () => {
  it("are not among your decisions, and nothing is counted for them", () => {
    const review = { seat: 0, hands: [hand(1, [0, 5, 9]), hand(2, [5])], pending: true } as unknown as GameReview;
    let counted: HandReview[] = [];
    const own = withoutCovered(review, [{ hand: 1, step: 5 }], (seat, hands) => {
      counted = hands;
      return { seat, hands } as unknown as GameReview;
    });
    expect(counted.map((h) => h.decisions.map((d) => d.step))).toEqual([[0, 9], [5]]);
    expect(counted.map((h) => h.pointsLost)).toEqual([1, 0.5]);
    expect(own.pending).toBe(true);
    expect(withoutCovered(review, [], () => review)).toBe(review);
  });

  it("are said in the singular and the plural", () => {
    expect(coveredNote([{ hand: 1, step: 0 }])).toContain("1 of your moves. The review doesn't grade it");
    expect(coveredNote([{ hand: 1, step: 0 }, { hand: 2, step: 0 }])).toContain("grade them");
  });
});
