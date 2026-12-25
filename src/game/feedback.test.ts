import { describe, expect, it } from "vitest";
import { heuristicAction } from "../ai/heuristic";
import { DEFAULT_ANALYSIS, decisionSeed, reviewDecision } from "../analysis/analyze";
import type { AnalysisRequest } from "../analysis/analysis.worker";
import { answer } from "../analysis/respond";
import { type Action, legalActions } from "../engine/hand";
import { type MatchState, applyMatchAction, createMatch } from "../engine/match";
import { scoresBefore } from "../engine/timeline";
import { observe } from "../engine/view";
import { Reviewer } from "../simple/review";
import { Feedback, type Graded, lookOptions, tallyOf } from "./feedback";

/** The analysis worker, in this thread. */
class HereWorker {
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  postMessage(request: AnalysisRequest): void {
    const { onmessage } = this;
    queueMicrotask(() => onmessage?.({ data: answer(request) }));
  }
  terminate(): void {}
}

const LEVEL = "strong" as const;
// (Fewer deals than the game's, and the same number wherever they are compared.)
const BASE = { ...DEFAULT_ANALYSIS, samples: 12, maxSamples: 24, maxDoubtSamples: 36, maxBidSamples: 24, maxBidDoubtSamples: 36, playerSamples: 6, bidSamples: 6 };
const options = lookOptions(BASE, LEVEL);
const reviewer = () => new Reviewer(() => new HereWorker() as unknown as Worker, 1, () => options);
const settle = () => new Promise((r) => setTimeout(r, 0));

/** Plays by the rule bot, the player now and then doing something else, following every move as the game does. */
async function play(feedback: Feedback, got: Graded[], from: MatchState, moves: number): Promise<{ match: MatchState; own: number }> {
  let match = from;
  let own = 0;
  feedback.follow(match);
  for (let i = 0; i < moves && match.winner === null && match.hand.phase !== "done"; i++) {
    const { hand } = match;
    const legal = legalActions(hand);
    const action: Action = hand.turn === 0 && i % 3 === 0 ? legal[legal.length - 1]! : heuristicAction(observe(hand, hand.turn));
    if (hand.turn === 0) own++;
    match = applyMatchAction(match, action);
    feedback.follow(match);
    for (let k = 0; k < 400 && got.length < own; k++) await settle();
  }
  return { match, own };
}

describe("feedback as you play", () => {
  it("grades each of your moves once, exactly as the review will", async () => {
    const got: Graded[] = [];
    const feedback = new Feedback(reviewer(), (g) => got.push(g));
    const { match, own } = await play(feedback, got, createMatch({ seed: 41 }), 40);
    expect(match.hand.phase).toBe("done");
    expect(got).toHaveLength(own);
    for (const g of got) {
      if (g.grade === "forced") {
        expect(g.review).toBeNull();
        continue;
      }
      const d = g.review!;
      const alone = reviewDecision(d.before, d.chosen, d.step, options, decisionSeed(match.seed, 1, d.step), scoresBefore(match, 1));
      expect([d.grade, d.loss, d.best]).toEqual([alone.grade, alone.loss, alone.best]);
    }
    const count = feedback.count(match);
    expect(count.right + count.miss + count.blunder + count.forced).toBe(own);
  }, 60_000);

  it("says nothing of a hand played out for you, nor of the bots' moves", async () => {
    const got: Graded[] = [];
    const feedback = new Feedback(reviewer(), (g) => got.push(g));
    let match = createMatch({ seed: 41 });
    while (match.hand.turn !== 0) match = applyMatchAction(match, heuristicAction(observe(match.hand, match.hand.turn)));
    feedback.follow(match);
    while (match.hand.phase !== "done") match = applyMatchAction(match, heuristicAction(observe(match.hand, match.hand.turn)));
    feedback.follow(match);
    for (let k = 0; k < 20; k++) await settle();
    expect(got).toHaveLength(0);
  }, 60_000);

  it("grades the move a game was begun with, without a word", async () => {
    const got: [Graded, boolean][] = [];
    const feedback = new Feedback(reviewer(), (g, quiet) => got.push([g, quiet]));
    let before = createMatch({ seed: 41 });
    while (before.hand.turn !== 0) before = applyMatchAction(before, heuristicAction(observe(before.hand, before.hand.turn)));
    const step = before.hand.log.length;
    const match = applyMatchAction(before, legalActions(before.hand).at(-1)!);
    feedback.opened(before, match);
    // The game has gone on by the time it is looked at.
    const later = applyMatchAction(match, heuristicAction(observe(match.hand, match.hand.turn)));
    feedback.follow(later);
    for (let k = 0; k < 400 && got.length < 1; k++) await settle();
    expect(got).toHaveLength(1);
    const [g, quiet] = got[0]!;
    expect(quiet).toBe(true);
    expect(g).toMatchObject({ hand: 1, step });
    const alone = reviewDecision(before.hand, match.hand.log[step]!.action, step, options, decisionSeed(match.seed, 1, step), [0, 0]);
    expect([g.grade, g.review!.loss]).toEqual([alone.grade, alone.loss]);
    expect(Object.values(feedback.count(later)).reduce((a, b) => a + b)).toBe(1);
    feedback.opened(before, later);
    for (let k = 0; k < 20; k++) await settle();
    expect(got).toHaveLength(1);
  }, 60_000);

  it("keeps the count over a reload, and starts again with another match", async () => {
    const kept = new Map<string, string>();
    const storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
    const got: Graded[] = [];
    const feedback = new Feedback(reviewer(), (g) => got.push(g), storage);
    const { match } = await play(feedback, got, createMatch({ seed: 41 }), 12);
    const count = feedback.count(match);
    const again = new Feedback(reviewer(), () => {}, storage);
    again.follow(match);
    expect(again.count(match)).toEqual(count);
    // The same cards from the start: what was done the first time doesn't count.
    const fresh = createMatch({ seed: 41 });
    expect(Object.values(again.count(fresh)).every((n) => n === 0)).toBe(true);
    again.follow(createMatch({ seed: 42 }));
    expect(Object.values(again.count(match)).every((n) => n === 0)).toBe(true);
  }, 60_000);

  it("counts close calls as right", () => {
    expect((["great", "best", "good", "inaccuracy", "mistake", "blunder", "forced"] as const).map(tallyOf)).toEqual(["right", "right", "right", "miss", "miss", "blunder", "forced"]);
  });
});
