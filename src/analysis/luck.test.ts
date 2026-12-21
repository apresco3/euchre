import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Action, type Seat, teamOf } from "../engine/hand";
import { type MatchState, applyMatchAction, createMatch, nextHand } from "../engine/match";
import { matchHands } from "../engine/timeline";
import { observe } from "../engine/view";
import { heuristicAction } from "../ai/heuristic";
import { type AnalysisOptions, type GameReview, analyzeMatch, evenLoss, nextReview } from "./analyze";
import { createRng } from "../engine/rng";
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

describe("evenLoss", () => {
  /** Mean over many decisions of the plain loss (best on all deals less the chosen) and of evenLoss. */
  function average(edge: number, deals: number, options: number, trials = 4000) {
    const rng = createRng(42);
    // Hand points are lumpy: −2, 1 or 2, like a call that is euchred, made or marched.
    const draw = (shift: number) => (rng() < 0.3 - shift / 4 ? -2 : rng() < 0.8 ? 1 : 2);
    let plain = 0;
    let even = 0;
    for (let t = 0; t < trials; t++) {
      // Option 0 is the move made; option 1 is really `edge` better; the rest are worth the same as the move made.
      const perDeal = Array.from({ length: options }, (_, i) => Array.from({ length: deals }, () => draw(i === 1 ? edge : 0)));
      const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
      plain += Math.max(0, ...perDeal.slice(1).map((p) => mean(p) - mean(perDeal[0]!)));
      even += evenLoss(perDeal, 0, perDeal.map((_, i) => i).slice(1));
    }
    return { plain: plain / trials, even: even / trials };
  }

  it("does not pile noise up when the options are worth the same, where the plain loss does", () => {
    const { plain, even } = average(0, 24, 4);
    expect(plain).toBeGreaterThan(0.15);
    expect(Math.abs(even)).toBeLessThan(0.03);
  });

  it("keeps a real loss at about its size", () => {
    // draw(shift) moves the mean by about 0.75 × shift.
    const { even } = average(1.2, 48, 3);
    const truth = average(1.2, 2000, 2, 40).plain;
    expect(even).toBeGreaterThan(truth - 0.08);
    expect(even).toBeLessThan(truth + 0.08);
  });

  it("is zero with no other option or too few deals, and for the move that is best on both halves", () => {
    expect(evenLoss([[1, 1, 1]], 0, [])).toBe(0);
    expect(evenLoss([[1], [2]], 0, [1])).toBe(0);
    expect(evenLoss([[2, 2, 2, 2], [1, 1, 1, 1]], 0, [1])).toBe(0);
    expect(evenLoss([[1, 1, 1, 1], [2, 2, 2, 2]], 0, [1])).toBe(1);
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

  it("is made of each seat's points given up: the even-handed estimate, or the plain one where a review has none", () => {
    const match = playedMatch(9, 2);
    const review = reviewed(match, 0);
    const split = splitLuck(review)!;
    const all = review.hands.flatMap((h) => [...h.decisions, ...h.others!]);
    const even = (seats: number[]) => all.reduce((n, d) => (seats.includes(d.seat) ? n + (d.evenLoss ?? 0) : n), 0);
    expect(all.every((d) => d.grade === "forced" || d.evenLoss !== undefined)).toBe(true);
    expect(-split.you).toBeCloseTo(even([0]), 9);
    expect(-split.partner).toBeCloseTo(even([2]), 9);
    expect(split.opponents).toBeCloseTo(even([1, 3]), 9);

    // A review made before the estimate existed.
    const old = { ...review, hands: review.hands.map((h) => ({ ...h, decisions: h.decisions.map(({ evenLoss: _, ...d }) => d), others: h.others!.map(({ evenLoss: _, ...d }) => d) })) };
    const plain = splitLuck(old)!;
    expect(-plain.you).toBeCloseTo(review.players[0]!.pointsLost, 9);
    expect(plain.opponents).toBeCloseTo(review.players[1]!.pointsLost + review.players[3]!.pointsLost, 9);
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
