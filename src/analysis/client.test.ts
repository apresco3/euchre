import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { scoresBefore } from "./scoreScale";
import { type Action, applyAction, legalActions } from "../engine/hand";
import { type MatchState, applyMatchAction, createMatch, nextHand } from "../engine/match";
import { observe } from "../engine/view";
import { heuristicAction } from "../ai/heuristic";
import { type AnalysisOptions, type GameReview, countDecisions, decisionSeed, latestReview, nextReview, reviewDecision } from "./analyze";
import type { AnalysisMessage, AnalysisRequest } from "./analysis.worker";
import { MatchAnalysis, poolSize } from "./client";
import { answer } from "./respond";
import { replayHand } from "../engine/timeline";

/** Two hands played by the rule-based bot. */
function shortMatch(seed: number): MatchState {
  let match = createMatch({ seed });
  while (true) {
    if (match.hand.phase === "done") {
      if (match.history.length === 1 || match.winner !== null) return match;
      match = nextHand(match);
      continue;
    }
    const action: Action = heuristicAction(observe(match.hand, match.hand.turn));
    match = applyMatchAction(match, action);
  }
}

/** Decisions of `seat` in the match that had no alternative (they never go to a worker). */
function matchForced(match: MatchState, seat: number): number {
  let forced = 0;
  for (const hand of [...match.history, match.hand]) {
    let s = replayHand(match, [...match.history, match.hand].indexOf(hand) + 1, hand)[0]!;
    for (const { seat: actor, action } of hand.log) {
      if (actor === seat && legalActions(s).length === 1) forced++;
      s = applyAction(s, action);
    }
  }
  return forced;
}

/** Stands in for a web worker: answers each request a moment later, in the order asked. */
class FakeWorker {
  static order: number[] = [];
  static tables: string[] = [];
  onmessage: ((event: { data: AnalysisMessage }) => void) | null = null;
  onerror: ((event: { message: string }) => void) | null = null;
  postMessage(request: AnalysisRequest): void {
    setTimeout(() => {
      FakeWorker.order.push(request.before.turn);
      FakeWorker.tables.push(`${request.options.level}/${request.options.human}`);
      // A copy, as a real worker's answer is.
      this.onmessage?.({ data: structuredClone(answer(request)) });
    }, 0);
  }
  terminate(): void {}
}

const QUICK: AnalysisOptions = { samples: 2, playerSamples: 2, bidSamples: 2, exactTricks: 3, bidder: "rules", allSeats: true };
/** Two deals at a time up to twelve: close decisions are still open after their first look. */
const STAGED: AnalysisOptions = { ...QUICK, maxSamples: 12, maxBidSamples: 12, others: { maxSamples: 2, maxBidSamples: 2 } };

/** Every version of a review, from the one given to the finished one. */
async function versions(review: GameReview): Promise<GameReview[]> {
  const out = [review];
  for (let next = nextReview(review); next; next = nextReview(out.at(-1)!)) out.push(await next);
  return out;
}

describe("MatchAnalysis.finish", () => {
  beforeEach(() => {
    FakeWorker.order = [];
    FakeWorker.tables = [];
    vi.stubGlobal("Worker", FakeWorker);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("tells the workers the level of the bots once it is set, with the reviewed seat as the person", async () => {
    const match = shortMatch(5);
    const plain = new MatchAnalysis(0, QUICK, 2);
    await plain.finish(match, () => {}).full;
    expect(new Set(FakeWorker.tables)).toEqual(new Set(["undefined/undefined"]));
    plain.dispose();

    FakeWorker.tables = [];
    const levelled = new MatchAnalysis(0, QUICK, 2);
    levelled.setLevel("casual");
    await levelled.finish(match, () => {}).full;
    expect(new Set(FakeWorker.tables)).toEqual(new Set(["casual/0"]));
    levelled.dispose();

    FakeWorker.tables = [];
    const given = new MatchAnalysis(0, { ...QUICK, level: "strong" }, 2);
    await given.finish(match, () => {}).full;
    expect(new Set(FakeWorker.tables)).toEqual(new Set(["strong/0"]));
    given.dispose();
  });

  it("hands over the player's review first and the other seats' afterwards", async () => {
    const match = shortMatch(5);
    const analysis = new MatchAnalysis(0, QUICK, 2);
    const progress: [number, number][] = [];
    const job = analysis.finish(match, (done, total) => progress.push([done, total]));

    const early = await job.promise;
    expect(early.pending).toBe(true);
    expect(early.hands).toHaveLength(2);
    expect(early.hands.flatMap((h) => h.decisions)).toHaveLength(countDecisions(match, 0));
    expect(early.players[0]).toBeDefined();
    expect(early.players[1]).toBeUndefined();
    // Progress counts the player's own decisions and ends complete.
    expect(progress.at(-1)).toEqual([countDecisions(match, 0), countDecisions(match, 0)]);
    const calls = progress.length;
    // Every one of the player's decisions went to a worker before anyone else's.
    expect(FakeWorker.order.length).toBeGreaterThan(0);
    expect(FakeWorker.order.every((seat) => seat === 0)).toBe(true);

    const full = await job.full;
    expect((await versions(early)).at(-1)).toBe(full);
    expect(latestReview(early)).toBe(full);
    expect(full.pending).toBeUndefined();
    expect(full.players.every((p) => p !== undefined)).toBe(true);
    expect(nextReview(full)).toBeNull();
    expect(latestReview(full)).toBe(full);
    // Nothing more is reported once the review has been handed over.
    expect(progress).toHaveLength(calls);

    // Asking again has it all at once.
    const again = analysis.finish(match, () => {});
    expect((await again.promise).pending).toBeUndefined();
    analysis.dispose();
  });

  it("shows close decisions after a first look, then settles them and brings the other seats in hand by hand", async () => {
    const match = shortMatch(5);
    const analysis = new MatchAnalysis(0, STAGED, 2);
    const job = analysis.finish(match, () => {});
    const early = await job.promise;
    const open = early.hands.flatMap((h) => h.decisions).filter((d) => d.provisional);
    expect(open.length).toBeGreaterThan(0);
    for (const d of open) expect(d.deals).toBe(2);
    expect(early.hands.every((h) => h.others === undefined)).toBe(true);

    const all = await versions(early);
    const full = all.at(-1)!;
    expect(full).toBe(await job.full);
    const own = (review: GameReview) => review.hands.flatMap((h) => h.decisions);
    const settled = all.find((v) => !own(v).some((d) => d.provisional))!;
    // The player's own decisions are settled before everything else is done.
    expect(settled.pending).toBe(true);
    const decisions = own(settled);
    expect(decisions.filter((d) => (d.deals ?? 0) > 2).length).toBeGreaterThan(0);
    // Decisions that were clear at first look are the very same reviews throughout.
    own(early).forEach((d, i) => {
      if (!d.provisional) expect(decisions[i]).toBe(d);
    });
    expect(full.hands.map((h) => h.decisions)).toEqual(settled.hands.map((h) => h.decisions));
    // A settled decision reads the same as one reviewed in a single go, though it was built on its first look.
    const again = decisions.find((d) => (d.deals ?? 0) > 2)!;
    const hand = settled.hands.find((h) => h.decisions.includes(again))!;
    expect(reviewDecision(again.before, again.chosen, again.step, STAGED, decisionSeed(match.seed, hand.handNumber, again.step), scoresBefore(match, hand.handNumber))).toEqual(again);

    // The other seats come in a hand at a time: whole hands only, and the seats' summaries once every hand is in.
    const shown = all.map((v) => v.hands.filter((h) => h.others !== undefined).length);
    expect(shown).toEqual([...shown].sort((a, b) => a - b));
    expect(new Set(shown).size).toBe(3);
    for (const v of all) {
      const complete = v.hands.every((h) => h.others !== undefined);
      expect(v.players[1] !== undefined).toBe(complete);
      for (const h of v.hands) if (h.others) expect(h.others.length + h.decisions.length).toBe(h.end.log.length);
    }
    analysis.dispose();
  });

  it("gives the other seats' decisions the same reviews as one go at each, first look and all", async () => {
    const match = shortMatch(5);
    const options: AnalysisOptions = { ...QUICK, others: { maxSamples: 8, maxBidSamples: 8 } };
    const analysis = new MatchAnalysis(0, options, 3);
    const full = await analysis.finish(match, () => {}).full;
    const others = full.hands.flatMap((h) => (h.others ?? []).map((d) => ({ d, hand: h.handNumber })));
    expect(others.some(({ d }) => (d.deals ?? 0) > 2)).toBe(true);
    for (const { d, hand } of others) {
      expect(d.provisional).toBeUndefined();
      expect(reviewDecision(d.before, d.chosen, d.step, { ...options, ...options.others }, decisionSeed(match.seed, hand, d.step), scoresBefore(match, hand))).toEqual(d);
    }
    analysis.dispose();
  });

  it("shares the workers between settling the player's decisions and looking at the other seats", async () => {
    const match = shortMatch(5);
    const analysis = new MatchAnalysis(0, STAGED, 2);
    await analysis.finish(match, () => {}).full;
    // Every own first look comes before anything else; after that both kinds of work are under way together.
    const firstOther = FakeWorker.order.findIndex((seat) => seat !== 0);
    const ownFirstLooks = countDecisions(match, 0) - matchForced(match, 0);
    expect(firstOther).toBeGreaterThanOrEqual(ownFirstLooks);
    expect(FakeWorker.order.slice(firstOther).filter((seat) => seat === 0).length).toBeGreaterThan(0);
    analysis.dispose();
  });

  it("resolves once, complete, when only the player is reviewed", async () => {
    const match = shortMatch(6);
    const analysis = new MatchAnalysis(0, { ...QUICK, allSeats: false }, 2);
    const job = analysis.finish(match, () => {});
    const review = await job.promise;
    expect(review.pending).toBeUndefined();
    expect(review.hands.flatMap((h) => h.decisions).some((d) => d.provisional)).toBe(false);
    expect(await job.full).toBe(review);
    analysis.dispose();
  });

  it("keeps a review already handed over going to its later versions when the job is cancelled", async () => {
    const match = shortMatch(5);
    const analysis = new MatchAnalysis(0, STAGED, 2);
    const job = analysis.finish(match, () => {});
    const early = await job.promise;
    job.cancel();
    await expect(job.full).rejects.toThrow("Cancelled");
    const all = await versions(early);
    expect(all.at(-1)!.pending).toBeUndefined();
    expect(latestReview(early).players.every((p) => p !== undefined)).toBe(true);
    analysis.dispose();
  });

  it("rejects when cancelled before anything is ready", async () => {
    const analysis = new MatchAnalysis(0, QUICK, 1);
    const job = analysis.finish(shortMatch(5), () => {});
    job.cancel();
    await expect(job.promise).rejects.toThrow("Cancelled");
    await expect(job.full).rejects.toThrow("Cancelled");
    analysis.dispose();
  });

  it("rejects the finished review when the analysis is dropped after the early one", async () => {
    const match = shortMatch(5);
    const analysis = new MatchAnalysis(0, QUICK, 1);
    const job = analysis.finish(match, () => {});
    const early = await job.promise;
    expect(early.pending).toBe(true);
    analysis.dispose();
    await expect(job.full).rejects.toThrow("Cancelled");
  });
});

describe("poolSize", () => {
  it("leaves a core free and stops at the cap", () => {
    expect(poolSize(2)).toBe(1);
    expect(poolSize(4)).toBe(3);
    expect(poolSize(16)).toBe(6);
    expect(poolSize(16, 8)).toBe(8);
    expect(poolSize(undefined)).toBeGreaterThanOrEqual(1);
  });
});
