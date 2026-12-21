import { describe, expect, it } from "vitest";
import { cardKey } from "../engine/cards";
import { type Action, applyAction, legalActions } from "../engine/hand";
import { type MatchState, applyMatchAction, createMatch, nextHand } from "../engine/match";
import { createRng } from "../engine/rng";
import { handWith } from "../engine/testing";
import { observe } from "../engine/view";
import { heuristicAction } from "../ai/heuristic";
import { analyzeMatch, decisionAccuracy, gradeFor, replayHand, reviewDecision } from "./analyze";

/** A quick full match played by the rule-based bot, with some random moves by South. */
function playedMatch(seed: number, mistakeRate = 0.3): MatchState {
  const rng = createRng(seed);
  let match = createMatch({ seed });
  while (true) {
    if (match.hand.phase === "done") {
      if (match.winner !== null) return match;
      match = nextHand(match);
      continue;
    }
    const hand = match.hand;
    const legal = legalActions(hand);
    const action: Action =
      hand.turn === 0 && rng() < mistakeRate ? legal[Math.floor(rng() * legal.length)]! : heuristicAction(observe(hand, hand.turn));
    match = applyMatchAction(match, action);
  }
}

describe("grades", () => {
  it("follow the loss thresholds", () => {
    expect(gradeFor(0, 0.1, 3)).toBe("best");
    expect(gradeFor(0, 0.8, 3)).toBe("great");
    expect(gradeFor(0.05, 0, 3)).toBe("good");
    expect(gradeFor(0.2, 0, 3)).toBe("inaccuracy");
    expect(gradeFor(0.45, 0, 3)).toBe("mistake");
    expect(gradeFor(1.5, 0, 3)).toBe("blunder");
    expect(gradeFor(0, 0, 1)).toBe("forced");
  });

  it("score accuracy 100 for best and lower as loss grows", () => {
    expect(decisionAccuracy(0)).toBe(100);
    expect(decisionAccuracy(0.3)).toBeLessThan(decisionAccuracy(0.1));
    expect(decisionAccuracy(2)).toBeGreaterThan(0);
  });
});

describe("replayHand", () => {
  it("rebuilds every hand of a match exactly", () => {
    const match = playedMatch(3);
    [...match.history, match.hand].forEach((hand, i) => {
      const states = replayHand(match, i + 1, hand);
      expect(states).toHaveLength(hand.log.length + 1);
      expect(states.at(-1)).toEqual(hand);
    });
  });
});

describe("reviewDecision", () => {
  const monster = () =>
    handWith({
      dealer: 3,
      hands: ["JH JD AH KH QH", "AS KS QS JS 10S", "AC KC QC JC 10C", "AD KD QD 10D 9D"],
      upcard: "9H",
      kitty: "9C 10H 9S",
    });

  it("calls passing with the five best trumps a blunder", () => {
    const review = reviewDecision(monster(), { type: "pass" }, 0, { samples: 48 }, 1);
    expect(review.grade).toBe("blunder");
    expect(review.best).toEqual({ type: "orderUp", alone: true });
    expect(review.loss).toBeGreaterThan(1);
  });

  it("calls going alone with them the best move", () => {
    const review = reviewDecision(monster(), { type: "orderUp", alone: true }, 0, { samples: 48 }, 1);
    expect(["best", "great"]).toContain(review.grade);
    expect(review.loss).toBe(0);
  });

  it("marks the last card of a hand as forced", () => {
    let s = monster();
    while (s.phase !== "done" && !(s.turn === 0 && s.phase === "play" && s.hands[0]!.length === 1)) {
      s = applyAction(s, heuristicAction(observe(s, s.turn)));
    }
    if (s.phase === "done") return; // South sat out or the hand ended early
    const review = reviewDecision(s, legalActions(s)[0]!, 0, { samples: 8 }, 1);
    expect(review.grade).toBe("forced");
  });
});

describe("analyzeMatch", () => {
  it("grades every one of South's decisions and reports progress", () => {
    const match = playedMatch(8);
    const progress: number[] = [];
    const review = analyzeMatch(match, 0, { samples: 16 }, (done) => progress.push(done));
    const decisions = review.hands.flatMap((h) => h.decisions);
    const southMoves = [...match.history, match.hand].flatMap((h) => h.log.filter((e) => e.seat === 0));
    expect(decisions).toHaveLength(southMoves.length);
    expect(progress.at(-1)).toBe(southMoves.length);
    expect(review.accuracy).toBeGreaterThanOrEqual(0);
    expect(review.accuracy).toBeLessThanOrEqual(100);
    expect(Object.values(review.counts).reduce((a, b) => a + b, 0)).toBe(decisions.length);
    for (const d of decisions) {
      expect(d.loss).toBeGreaterThanOrEqual(0);
      expect(d.before.turn).toBe(0);
      if (d.chosen.type === "play") expect(d.before.hands[0]!.map(cardKey)).toContain(cardKey(d.chosen.card));
    }
  });

  it("rates random play worse than the rule-based bot's", () => {
    const careful = analyzeMatch(playedMatch(21, 0), 0, { samples: 24 });
    const sloppy = analyzeMatch(playedMatch(21, 1), 0, { samples: 24 });
    expect(careful.accuracy).toBeGreaterThan(sloppy.accuracy + 10);
  });
});
