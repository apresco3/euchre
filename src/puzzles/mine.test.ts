import { describe, expect, it } from "vitest";
import { heuristicAction } from "../ai/heuristic";
import type { DecisionReview, GameReview, HandReview } from "../analysis/analyze";
import { actionEquals, legalActions } from "../engine/hand";
import { type MatchState, applyMatchAction, createMatch, nextHand } from "../engine/match";
import { matchHands, replayHand } from "../engine/timeline";
import { observe } from "../engine/view";
import { GRADING } from "../analysis/grading";
import { minePuzzles } from "./mine";
import { puzzleDecision } from "./puzzle";

/** A whole match played by the rule-based player in every seat. */
function playMatch(seed: number): MatchState {
  let match = createMatch({ seed });
  while (match.winner === null) {
    if (match.hand.phase === "done") match = nextHand(match);
    else match = applyMatchAction(match, heuristicAction(observe(match.hand, match.hand.turn)));
  }
  return match;
}

/** A review of the match with made-up values: every decision of South's with a choice is graded as `grade`, the first other option being best. */
function fakeReview(match: MatchState, grade: DecisionReview["grade"], loss: number): GameReview {
  const hands: HandReview[] = matchHands(match).map((finished, i) => {
    const states = replayHand(match, i + 1, finished);
    const decisions: DecisionReview[] = [];
    finished.log.forEach(({ seat, action }, step) => {
      const before = states[step]!;
      const legal = legalActions(before);
      if (seat !== 0 || legal.length < 2) return;
      const best = legal.find((a) => !actionEquals(a, action))!;
      const values = legal.map((a) => ({ action: a, value: actionEquals(a, best) ? 0.5 : actionEquals(a, action) ? 0.5 - loss : -1 }));
      decisions.push({ step, seat, before, chosen: action, chosenValue: 0.5 - loss, best, bestValue: 0.5, values, loss, grade, deals: 160, lossError: 0.05 });
    });
    return { handNumber: i + 1, start: states[0]!, end: finished, states, decisions };
  });
  const counts = { great: 0, best: 0, good: 0, inaccuracy: 0, mistake: 0, blunder: 0, forced: 0 };
  return { seat: 0, hands, accuracy: 50, counts, pointsLost: { total: 0, bidding: 0, play: 0, perHand: [] }, players: [] };
}

describe("puzzles from the player's own games", () => {
  const match = playMatch(4242);

  it("turns each mistake into a puzzle that reads back as the same spot", () => {
    const review = fakeReview(match, "mistake", 0.4);
    const all = review.hands.flatMap((h) => h.decisions.map((d) => ({ d, hand: h.handNumber })));
    const puzzles = minePuzzles(match, review, 1234);
    expect(puzzles).toHaveLength(all.length);
    expect(puzzles.length).toBeGreaterThan(10);
    expect(new Set(puzzles.map((p) => p.id)).size).toBe(puzzles.length);
    puzzles.forEach((p, i) => {
      const { d, hand } = all[i]!;
      const back = puzzleDecision(p);
      expect(p.hand).toBe(hand);
      expect(p.at).toBe(1234);
      expect(back.before).toEqual(d.before);
      expect(actionEquals(back.best, d.best)).toBe(true);
      expect(actionEquals(back.chosen, d.chosen)).toBe(true);
      back.values.forEach((v, k) => expect(v.value).toBeCloseTo(d.values[k]!.value, 3));
      expect(back.grade).toBe("mistake");
      expect(p.level).toBe(3);
    });
    // Later hands of the match are there too, not just the first.
    expect(puzzles.some((p) => p.hand > 1)).toBe(true);
  });

  it("carries the match score each hand was dealt at", () => {
    const review = fakeReview(match, "mistake", 0.4);
    const puzzles = minePuzzles(match, review, 1234);
    const before: [number, number][] = [];
    const running: [number, number] = [0, 0];
    for (const hand of review.hands) {
      before.push([running[0], running[1]]);
      const r = hand.end.result;
      if (r?.kind === "played") running[r.scoringTeam]! += r.points;
    }
    expect(running).toEqual([...match.scores]);
    for (const p of puzzles) expect(p.score).toEqual(before[p.hand - 1]);
    expect(puzzles.find((p) => p.hand === 1)?.score).toEqual([0, 0]);
    expect(puzzles.some((p) => p.score![0] + p.score![1] > 0)).toBe(true);
  });

  it("marks each with the grading it was found with, and keeps what the score did to it", () => {
    const review = fakeReview(match, "blunder", 0.8);
    const plain = minePuzzles(match, review, 1);
    expect(plain.every((p) => p.g === GRADING && p.m === undefined)).toBe(true);
    expect(puzzleDecision(plain[0]!).match).toBeUndefined();
    // The same game graded with the score: every option has its points and win chance, and the reading comes back whole.
    const scored: GameReview = {
      ...review,
      hands: review.hands.map((h) => ({
        ...h,
        decisions: h.decisions.map((d) => ({
          ...d,
          values: d.values.map((v, k) => ({ ...v, points: v.value - 0.1, win: 0.5 - k / 100 })),
          match: { score: [9, 6] as const, point: 0.0877, rate: 0.0877, winLoss: 0.0702, winLossError: 0.0123, pointsBest: d.chosen, pointsLoss: 0, matters: "answer" as const },
        })),
      })),
    };
    const puzzles = minePuzzles(match, scored, 1);
    expect(puzzles).toHaveLength(plain.length);
    const p = puzzles.find((x) => x.score![0] + x.score![1] > 0)!;
    const back = puzzleDecision(p);
    // The score is the one the hand was dealt at, which the puzzle carries itself.
    expect(back.match).toEqual({ score: p.score, point: 0.0877, rate: 0.0877, winLoss: 0.0702, winLossError: 0.0123, pointsBest: back.chosen, pointsLoss: 0, matters: "answer" });
    back.values.forEach((v, k) => {
      expect(v.points).toBeCloseTo(v.value - 0.1, 3);
      expect(v.win).toBeCloseTo(0.5 - k / 100, 4);
    });
  });

  it("leaves out inaccuracies and decisions still being checked", () => {
    expect(minePuzzles(match, fakeReview(match, "inaccuracy", 0.2), 0)).toEqual([]);
    const review = fakeReview(match, "blunder", 0.8);
    const unsettled = { ...review, hands: review.hands.map((h) => ({ ...h, decisions: h.decisions.map((d) => ({ ...d, provisional: true })) })) };
    expect(minePuzzles(match, unsettled, 0)).toEqual([]);
    expect(minePuzzles(match, review, 0).every((p) => p.level === 1)).toBe(true);
  });
});
