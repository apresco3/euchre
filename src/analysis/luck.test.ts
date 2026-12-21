import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Action, type Seat, teamOf } from "../engine/hand";
import { type MatchState, applyMatchAction, createMatch, nextHand } from "../engine/match";
import { matchHands } from "../engine/timeline";
import { observe } from "../engine/view";
import { heuristicAction } from "../ai/heuristic";
import { type AnalysisOptions, type GameReview, analyzeMatch, nextReview } from "./analyze";
import type { AnalysisMessage, WorkerRequest } from "./analysis.worker";
import { MatchAnalysis } from "./client";
import { dealValue } from "./dealValue";
import { DEALER_EDGE, dealSeed, handPoints, splitLuck } from "./luck";
import { answer } from "./respond";

/** A match of `hands` hands (or to the end) played by the rule-based bot. */
function playedMatch(seed: number, hands = Infinity): MatchState {
  let match = createMatch({ seed });
  while (true) {
    if (match.hand.phase === "done") {
      if (match.history.length + 1 >= hands || match.winner !== null) return match;
      match = nextHand(match);
      continue;
    }
    const action: Action = heuristicAction(observe(match.hand, match.hand.turn));
    match = applyMatchAction(match, action);
  }
}

const QUICK: AnalysisOptions = { samples: 2, playerSamples: 2, bidSamples: 2, exactTricks: 3, bidder: "rules", allSeats: true };

/** The review with every hand's deal valued, as the worker pool hands it over. */
function reviewed(match: MatchState, seat: Seat): GameReview {
  const review = analyzeMatch(match, seat, QUICK);
  return { ...review, hands: review.hands.map((h) => ({ ...h, deal: dealValue(h.start, dealSeed(match.seed, h.handNumber), 4) })) };
}

describe("dealValue", () => {
  it("is the same for the same seed, within the points a hand can score, and from the deal only", () => {
    const start = createMatch({ seed: 11 }).hand;
    const a = dealValue(start, 5, 6);
    expect(dealValue(start, 5, 6)).toEqual(a);
    expect(a.playouts).toBe(6);
    expect(Math.abs(a.value)).toBeLessThanOrEqual(4);
    expect(a.error).toBeGreaterThanOrEqual(0);
    const played = playedMatch(11, 1).hand;
    expect(() => dealValue(played, 5, 1)).toThrow();
  });
});

describe("splitLuck", () => {
  it("adds up to each hand's result and to the final margin, for either side", () => {
    const match = playedMatch(7);
    for (const seat of [0, 1] as const) {
      const split = splitLuck(reviewed(match, seat))!;
      const team = teamOf(seat);
      expect(split.seat).toBe(seat);
      expect(split.result).toBe(match.scores[team] - match.scores[1 - team]!);
      expect(split.hands).toHaveLength(matchHands(match).length);
      for (const h of split.hands) {
        expect(h.dealt! + h.turn + h.fell! + h.you + h.partner + h.opponents).toBeCloseTo(h.result, 9);
        expect(h.cards).toBeCloseTo(h.dealt! + h.turn + h.fell!, 9);
        expect(Math.abs(h.turn)).toBe(DEALER_EDGE);
        expect(h.turn > 0).toBe(teamOf(h.dealer) === team);
        // Giving points up never helps the side that did it.
        expect(h.you).toBeLessThanOrEqual(0);
        expect(h.partner).toBeLessThanOrEqual(0);
        expect(h.opponents).toBeGreaterThanOrEqual(0);
      }
      expect(split.cards + split.play).toBeCloseTo(split.result, 9);
      expect(split.dealt! + split.turn + split.fell!).toBeCloseTo(split.cards, 9);
      expect(split.you + split.partner + split.opponents).toBeCloseTo(split.play, 9);
    }
  });

  it("is the other side's with every sign turned", () => {
    const match = playedMatch(7, 2);
    // QUICK reviews every seat alike, so the two sides' reviews hold the same numbers.
    const south = splitLuck(reviewed(match, 0))!;
    const west = splitLuck(reviewed(match, 1))!;
    const hands = matchHands(match);
    south.hands.forEach((h, i) => {
      expect(h.result).toBe(handPoints(hands[i]!, 0));
      const other = west.hands[i]!;
      expect(other.result).toBe(-h.result);
      expect(other.cards).toBeCloseTo(-h.cards, 9);
      expect(other.dealt!).toBeCloseTo(-h.dealt!, 9);
      expect(other.turn).toBe(-h.turn);
      expect(other.fell!).toBeCloseTo(-h.fell!, 9);
      expect(other.you + other.partner).toBeCloseTo(-h.opponents, 9);
    });
  });

  it("uses the review's own points given up", () => {
    const match = playedMatch(9, 2);
    const review = reviewed(match, 0);
    const split = splitLuck(review)!;
    expect(-split.you).toBeCloseTo(review.players[0]!.pointsLost, 9);
    expect(-split.partner).toBeCloseTo(review.players[2]!.pointsLost, 9);
    expect(split.opponents).toBeCloseTo(review.players[1]!.pointsLost + review.players[3]!.pointsLost, 9);
  });

  it("waits for every seat, and does without the deals' values until they are in", () => {
    const match = playedMatch(9, 2);
    const own = analyzeMatch(match, 0, { ...QUICK, allSeats: false });
    expect(splitLuck(own)).toBeNull();
    const all = analyzeMatch(match, 0, QUICK);
    const split = splitLuck({ ...all, pending: true })!;
    expect(split.settling).toBe(true);
    expect(split.dealt).toBeNull();
    expect(split.fell).toBeNull();
    expect(split.hands[0]!.dealt).toBeNull();
    expect(split.cards + split.play).toBeCloseTo(split.result, 9);
    // One hand valued is not the game valued.
    const part = { ...all, hands: all.hands.map((h, i) => (i === 0 ? { ...h, deal: { value: 1, error: 0, playouts: 1 } } : h)) };
    expect(splitLuck(part)!.dealt).toBeNull();
    expect(splitLuck(part)!.hands[0]!.dealt).toBe(1 - splitLuck(part)!.hands[0]!.turn);
  });
});

/** Stands in for a web worker: answers each request a moment later, in the order asked. */
class FakeWorker {
  static asked: string[] = [];
  onmessage: ((event: { data: AnalysisMessage }) => void) | null = null;
  onerror: ((event: { message: string }) => void) | null = null;
  postMessage(request: WorkerRequest): void {
    setTimeout(() => {
      FakeWorker.asked.push(request.type === "deal" ? "deal" : request.before.turn === 0 ? (request.options.firstLook ? "own first" : "own") : request.options.firstLook ? "others first" : "others");
      this.onmessage?.({ data: structuredClone(answer(request)) });
    }, 0);
  }
  terminate(): void {}
}

describe("MatchAnalysis with dealPlayouts", () => {
  beforeEach(() => {
    FakeWorker.asked = [];
    vi.stubGlobal("Worker", FakeWorker);
  });
  afterEach(() => vi.unstubAllGlobals());

  const STAGED: AnalysisOptions = { ...QUICK, maxSamples: 8, maxBidSamples: 8, others: { maxSamples: 4, maxBidSamples: 4 }, dealPlayouts: 3 };

  it("values every deal after the player's own decisions and the others' first look, in one later version", async () => {
    const match = playedMatch(5, 2);
    const analysis = new MatchAnalysis(0, STAGED, 1);
    const job = analysis.finish(match, () => {});
    const early = await job.promise;
    // The review opens without them.
    expect(early.hands.every((h) => h.deal === undefined)).toBe(true);
    const versions = [early];
    for (let next = nextReview(early); next; next = nextReview(versions.at(-1)!)) versions.push(await next);
    const full = await job.full;
    expect(versions.at(-1)).toBe(full);
    for (const h of full.hands) {
      expect(h.deal).toEqual(dealValue(h.start, dealSeed(match.seed, h.handNumber), 3));
    }
    // No version has some deals and not others, and none has them before every seat has been looked at.
    for (const v of versions) {
      const valued = v.hands.filter((h) => h.deal).length;
      expect([0, v.hands.length]).toContain(valued);
      if (valued) expect(v.hands.every((h) => h.others)).toBe(true);
    }
    expect(splitLuck(full)!.dealt).not.toBeNull();

    // With one worker, strictly in order: the player's own, then the others' first look, then the deals.
    const asked = FakeWorker.asked;
    const last = (kind: string) => asked.lastIndexOf(kind);
    const first = (kind: string) => asked.indexOf(kind);
    expect(asked.filter((k) => k === "deal")).toHaveLength(2);
    expect(Math.max(last("own first"), last("own"))).toBeLessThan(first("deal"));
    expect(last("others first")).toBeLessThan(first("deal"));
    if (first("others") >= 0) expect(last("deal")).toBeLessThan(first("others"));
    analysis.dispose();
  });

  it("asks for no deals unless told to, and rejects the same when cancelled", async () => {
    const match = playedMatch(5, 2);
    const plain = new MatchAnalysis(0, QUICK, 2);
    const full = await plain.finish(match, () => {}).full;
    expect(FakeWorker.asked).not.toContain("deal");
    expect(full.hands.every((h) => h.deal === undefined)).toBe(true);
    expect(splitLuck(full)!.dealt).toBeNull();
    plain.dispose();

    const analysis = new MatchAnalysis(0, STAGED, 2);
    const job = analysis.finish(match, () => {});
    await job.promise;
    analysis.dispose();
    await expect(job.full).rejects.toThrow("Cancelled");
  });
});
