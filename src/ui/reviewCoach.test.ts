import { describe, expect, it } from "vitest";
import type { Grade } from "../analysis/analyze";
import type { Action } from "../engine/hand";
import { type CoachReview, bestStreak, coachFor } from "./reviewCoach";

type D = { grade: Grade; loss?: number; action?: Action; phase?: string };
type H = { decisions: D[]; result?: "euchred" | "euchre" | "loner" | "made" | "thrownIn" };

const you = { name: null };

function review(hands: H[], accuracy = 85): CoachReview {
  const counts = { great: 0, best: 0, good: 0, inaccuracy: 0, mistake: 0, blunder: 0, forced: 0 } as Record<Grade, number>;
  const built = hands.map((h, i) => {
    for (const d of h.decisions) counts[d.grade]++;
    const result =
      h.result === "thrownIn"
        ? ({ kind: "thrownIn" } as const)
        : h.result === "euchred"
          ? ({ kind: "played", makers: 0, makerTricks: 2, alone: false, scoringTeam: 1, points: 2 } as const)
          : h.result === "euchre"
            ? ({ kind: "played", makers: 1, makerTricks: 2, alone: false, scoringTeam: 0, points: 2 } as const)
            : h.result === "loner"
              ? ({ kind: "played", makers: 0, makerTricks: 5, alone: true, scoringTeam: 0, points: 4 } as const)
              : ({ kind: "played", makers: 0, makerTricks: 3, alone: false, scoringTeam: 0, points: 1 } as const);
    return {
      handNumber: i + 1,
      end: { result },
      decisions: h.decisions.map((d) => ({
        grade: d.grade,
        loss: d.loss ?? 0,
        chosen: d.action ?? ({ type: "play", card: { suit: "spades", rank: "A" } } as Action),
        before: { phase: d.phase ?? "play", tricks: [] },
      })),
    };
  });
  return { seat: 0, accuracy, counts, hands: built };
}

const g = (grade: Grade, extra: Partial<D> = {}): D => ({ grade, ...extra });

describe("bestStreak", () => {
  it("counts the longest run of best or great moves, skipping forced ones", () => {
    const r = review([{ decisions: [g("best"), g("great"), g("forced"), g("best"), g("good"), g("best")] }]);
    expect(bestStreak(r)).toBe(3);
  });
  it("is zero with none", () => {
    expect(bestStreak(review([{ decisions: [g("good")] }]))).toBe(0);
  });
});

describe("coachFor", () => {
  it("praises a clean game", () => {
    const c = coachFor(review([{ decisions: [g("best"), g("great"), g("best")] }], 99), you);
    expect(c.headline).toBe("Clean game: no blunders, 1 great move");
    expect(c.tone).toBe("good");
    expect(c.lesson).toMatch(/3 best moves/);
  });

  it("is a clean game without greats too", () => {
    expect(coachFor(review([{ decisions: [g("best"), g("good")] }], 97), you).headline).toBe("Clean game: no blunders");
  });

  it("is honest about a blunder-heavy game and points at the costliest move", () => {
    const c = coachFor(
      review(
        [
          { decisions: [g("blunder", { loss: 0.7, action: { type: "pass" }, phase: "bid1" }), g("best")] },
          { decisions: [g("blunder", { loss: 1.4, action: { type: "orderUp", alone: false }, phase: "bid1" })] },
          { decisions: [g("blunder", { loss: 0.9 })] },
        ],
        45,
      ),
      you,
    );
    expect(c.headline).toMatch(/^A rough one: 3 blunders/);
    expect(c.tone).toBe("rough");
    expect(c.lesson).toContain("your order-up in hand 2");
    expect(c.lesson).toContain("1.40 points");
  });

  it("celebrates defence", () => {
    const c = coachFor(review([{ decisions: [g("best"), g("inaccuracy", { loss: 0.2 })], result: "euchre" }, { decisions: [g("best")], result: "euchre" }, { decisions: [g("best")], result: "euchre" }]), you);
    expect(c.headline).toBe("Sharp defence: you euchred them 3 times");
  });

  it("notices loners", () => {
    const c = coachFor(review([{ decisions: [g("best"), g("inaccuracy", { loss: 0.2 })], result: "loner" }]), you);
    expect(c.headline).toBe("Bold play: you pulled off a loner");
    const many = coachFor(review([{ decisions: [g("good")], result: "loner" }, { decisions: [g("inaccuracy", { loss: 0.2 })], result: "loner" }]), you);
    expect(many.headline).toBe("Loner specialist: you made 2 of them");
  });

  it("adds the defence to a clean game", () => {
    const c = coachFor(review([{ decisions: [g("best")], result: "euchre" }, { decisions: [g("best")], result: "euchre" }]), you);
    expect(c.headline).toBe("Clean game and sharp defence: you euchred them twice");
  });

  it("flags a costly pass when play was fine", () => {
    const c = coachFor(
      review([{ decisions: [g("best")] }, { decisions: [g("best")] }, { decisions: [g("best")] }, { decisions: [g("best")] }, { decisions: [g("best")] }, { decisions: [g("mistake", { loss: 0.5, action: { type: "pass" }, phase: "bid1" })] }]),
      you,
    );
    expect(c.headline).toBe("Strong card play, one costly pass in hand 6");
    expect(c.lesson).toContain("pass in hand 6");
  });

  it("flags a costly play when bidding was fine", () => {
    const c = coachFor(review([{ decisions: [g("best", { phase: "bid1", action: { type: "pass" } }), g("mistake", { loss: 0.45 })] }]), you);
    expect(c.headline).toBe("Strong bidding, one costly play in hand 1");
  });

  it("uses the player's name in a shared game, never 'you'", () => {
    const named = { name: "Sam" };
    const lines = [
      coachFor(review([{ decisions: [g("best")] }]), named),
      coachFor(review([{ decisions: [g("best"), g("best"), g("best")] }]), named),
      coachFor(review([{ decisions: [g("blunder", { loss: 1, action: { type: "pass" }, phase: "bid1" })] }, { decisions: [g("blunder", { loss: 1 })] }, { decisions: [g("blunder", { loss: 1 })] }], 40), named),
      coachFor(review([{ decisions: [g("inaccuracy", { loss: 0.2 })], result: "euchre" }, { decisions: [g("good")], result: "euchre" }]), named),
      coachFor(review([{ decisions: [g("good")], result: "loner" }]), named),
      coachFor(review([{ decisions: [g("mistake", { loss: 0.5, action: { type: "pass" }, phase: "bid1" })] }]), named),
    ];
    for (const c of lines) expect(`${c.headline} ${c.lesson ?? ""}`).not.toMatch(/\byou(r)?\b/i);
    expect(lines[3]!.headline).toBe("Sharp defence: Sam euchred them twice");
    expect(lines[2]!.lesson).toContain("Sam's");
    expect(lines[1]!.lesson).toContain("Sam strung together");
  });

  it("copes with a game of nothing but forced moves", () => {
    const c = coachFor(review([{ decisions: [g("forced")] }]), you);
    expect(c.headline).toMatch(/Not much/);
  });

  it("is deterministic", () => {
    const r = review([{ decisions: [g("mistake", { loss: 0.5 }), g("best")] }]);
    expect(coachFor(r, you)).toEqual(coachFor(r, you));
  });
});
