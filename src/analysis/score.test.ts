import { describe, expect, it, vi } from "vitest";
import { type Card, cardEquals, createDeck, parseCard } from "../engine/cards";
import { type Action, type HandState, type Seat, SEATS, actionEquals, applyAction, dealHand, nextSeat } from "../engine/hand";
import { type MatchState, applyMatchAction, createMatch, nextHand } from "../engine/match";
import { createRng, shuffle } from "../engine/rng";
import { handWith } from "../engine/testing";
import { observe } from "../engine/view";
import { heuristicAction } from "../ai/heuristic";
import { OUTCOME_POINTS } from "../ai/rollout";
import { type AnalysisOptions, DEFAULT_ANALYSIS, type DecisionReview, SERIOUS_MIN_DEALS, THRESHOLDS, analyzeMatch, reviewDecision, showsWinChance } from "./analyze";
import { GRADING, accuracyFor } from "./grading";
import { scoreInsight } from "./reasons";
import { RATE_MAX, RATE_MIN, rateFor, scoreScale, scoresBefore } from "./scoreScale";

// Whole decisions played out hundreds of times: slow on a busy machine.
vi.setConfig({ testTimeout: 240_000 });

const RULES = { stickTheDealer: true, pointsToWin: 10 };
const cards = (s: string): Card[] => s.split(" ").map(parseCard);

/** A hand as dealt with South holding `hand` and `up` turned by `dealer`; the other cards lie anywhere (the review deals them afresh). */
function dealt(hand: string, up: string, dealer: Seat): HandState {
  const mine = cards(hand);
  const upcard = parseCard(up);
  const rest = shuffle(
    createDeck().filter((c) => !cardEquals(c, upcard) && !mine.some((h) => cardEquals(h, c))),
    createRng(1),
  );
  const deck: Card[] = [];
  let seat = nextSeat(dealer);
  for (let i = 0; i < 4; i++) {
    deck.push(...(seat === 0 ? mine : rest.splice(0, 5)));
    seat = nextSeat(seat);
  }
  deck.push(upcard, ...rest);
  return dealHand(deck, dealer, RULES);
}

const PASS: Action = { type: "pass" };
const ORDER: Action = { type: "orderUp", alone: false };
/** The review's own settings for one seat, with fewer deals on a bid so the tests stay quick. */
const OPTIONS: AnalysisOptions = { ...DEFAULT_ANALYSIS, maxBidSamples: 240 };
const FLAGGED = ["inaccuracy", "mistake", "blunder"];
const FINE = ["great", "best", "good"];

describe("the score's scale", () => {
  const scores = Array.from({ length: 10 }, (_, a) => Array.from({ length: 10 }, (_, b) => [a, b] as [number, number])).flat();

  it("never puts a chance of winning outside 0 to 1, and a game won or lost is exactly that", () => {
    for (const [us, them] of scores) {
      for (const dealer of SEATS) {
        const scale = scoreScale(RULES, [us, them], dealer, 0)!;
        for (const points of OUTCOME_POINTS) {
          const w = scale.win(points);
          expect(w).toBeGreaterThanOrEqual(0);
          expect(w).toBeLessThanOrEqual(1);
          if (us + points >= 10) expect(w).toBe(1);
          if (them - points >= 10) expect(w).toBe(0);
        }
        expect(scale.worth(0)).toBe(0);
        expect(scale.level).toBeGreaterThan(0);
        expect(scale.level).toBeLessThan(1);
      }
    }
  });

  it("is the same for both sides: what one gains the other loses, and a point is worth the same to each", () => {
    for (const [south, west] of scores) {
      for (const dealer of SEATS) {
        const ours = scoreScale(RULES, [south, west], dealer, 0)!;
        const theirs = scoreScale(RULES, [south, west], dealer, 1)!;
        expect([theirs.us, theirs.them]).toEqual([west, south]);
        expect(theirs.weDealNext).toBe(!ours.weDealNext);
        for (const points of OUTCOME_POINTS) expect(ours.win(points) + theirs.win(-points)).toBeCloseTo(1, 12);
        expect(theirs.point).toBeCloseTo(ours.point, 12);
        expect(theirs.rate).toBeCloseTo(ours.rate, 12);
        // Partners share a scale.
        expect(scoreScale(RULES, [south, west], dealer, 2)!.win(2)).toBe(ours.win(2));
      }
    }
  });

  it("reads close to plain points early in a game", () => {
    for (const [us, them] of scores.filter(([a, b]) => a <= 4 && b <= 4)) {
      const scale = scoreScale(RULES, [us, them], 3, 0)!;
      expect(scale.rate).toBe(scale.point);
      expect(scale.worth(1) - scale.worth(-1)).toBeCloseTo(2, 12);
      // Scoring one and giving one up are about a point each way, a march or a euchre about two.
      expect(scale.worth(1)).toBeGreaterThan(0.75);
      expect(scale.worth(1)).toBeLessThan(1.25);
      expect(Math.abs(scale.worth(2) - 2)).toBeLessThan(0.5);
      expect(Math.abs(scale.worth(-2) + 2)).toBeLessThan(0.5);
    }
  });

  it("follows the game near its end", () => {
    // At 9 a march or a lone hand wins no more than a point does.
    const nine = scoreScale(RULES, [9, 6], 3, 0)!;
    expect(nine.worth(2)).toBe(nine.worth(1));
    expect(nine.worth(4)).toBe(nine.worth(1));
    // A lone hand by the side at 6 is the game: far worse than four single points would be.
    expect(nine.win(-4)).toBe(0);
    expect(nine.worth(-4)).toBeLessThan(4 * nine.worth(-1) - 2);
    // At 9–9 the hand is the game: every way of winning it is the same, and so is every way of losing it.
    const last = scoreScale(RULES, [9, 9], 0, 0)!;
    expect([1, 2, 4].map(last.win)).toEqual([1, 1, 1]);
    expect([-1, -2, -4].map(last.win)).toEqual([0, 0, 0]);
    expect(last.point).toBe(0.5);
  });

  it("keeps the rate a point is counted at between its two limits", () => {
    expect(rateFor(0.001)).toBe(RATE_MIN);
    expect(rateFor(0.5)).toBe(RATE_MAX);
    expect(rateFor(0.08)).toBe(0.08);
    // 9–0: the game is all but won, and a point is worth next to nothing of it. It is not divided by next to nothing.
    const decided = scoreScale(RULES, [9, 0], 3, 0)!;
    expect(decided.point).toBeLessThan(RATE_MIN);
    expect(decided.rate).toBe(RATE_MIN);
    // A whole point thrown away there costs under a point's worth, however sure the game.
    expect(decided.worth(1) - decided.worth(-1)).toBeLessThan(2);
    for (const [us, them] of scores) {
      const { rate } = scoreScale(RULES, [us, them], 0, 0)!;
      expect(rate).toBeGreaterThanOrEqual(RATE_MIN);
      expect(rate).toBeLessThanOrEqual(RATE_MAX);
    }
  });

  it("has no scale for a game not played to 10, and reads the score a hand was dealt at", () => {
    expect(scoreScale({ stickTheDealer: true, pointsToWin: 63 }, [3, 2], 0, 0)).toBeNull();
    expect(scoreScale(RULES, [10, 2], 0, 0)).toBeNull();
    let match: MatchState = createMatch({ seed: 5 });
    const seen: [number, number][] = [];
    while (match.winner === null) {
      if (match.hand.phase === "done") match = nextHand(match);
      else {
        if (match.hand.log.length === 0) seen.push([...match.scores]);
        match = applyMatchAction(match, heuristicAction(observe(match.hand, match.hand.turn)));
      }
    }
    seen.forEach((scores, i) => expect(scoresBefore(match, i + 1)).toEqual(scores));
  });
});

describe("a review with the score", () => {
  // Nothing to stop a lone hand, a jack turned up to the opponent on the right: the hand players "donate" with at 9–6.
  const danger = () => dealt("9C 10C 9H 9S 9D", "JD", 3);
  const safer = () => dealt("9C 9H 9S 9D AD", "JD", 3);
  const review = (before: HandState, chosen: Action, scores?: [number, number], seed = 3) => reviewDecision(before, chosen, 0, OPTIONS, seed, scores);
  const of = (d: DecisionReview, a: Action) => d.values.find((v) => actionEquals(v.action, a))!;

  it.each([
    [9, 6],
    [9, 7],
  ])("has the danger hand order the jack up at %i–%i, where a lone hand against it is the game", (us, them) => {
    const d = review(danger(), PASS, [us, them]);
    expect(d.best).toEqual(ORDER);
    expect(["mistake", "blunder"]).toContain(d.grade);
    expect(d.deals).toBeGreaterThanOrEqual(SERIOUS_MIN_DEALS);
    // The figure shown is the gap between the two options listed, in points and in win chance.
    expect(d.bestValue - d.chosenValue).toBeCloseTo(d.loss, 9);
    const m = d.match!;
    expect(m.score).toEqual([us, them]);
    expect(of(d, ORDER).win! - of(d, PASS).win!).toBeCloseTo(m.winLoss, 9);
    expect(m.winLoss).toBeCloseTo(d.loss * m.rate, 9);
    expect(m.winLoss).toBeGreaterThan(0.04);
    // Ordering up is all but always euchred: in points it is no better than passing, in games it is.
    expect(of(d, ORDER).outcomes!.euchred).toBeGreaterThan(0.85);
    expect(of(d, ORDER).points! - of(d, PASS).points!).toBeLessThan(0.12);
    expect(m.matters).toBeDefined();
    // The best option reads its plain points; the pass is set below it by what it gave up.
    expect(of(d, ORDER).value).toBeCloseTo(of(d, ORDER).points!, 9);
    // And the donation made is the best move, not a slip.
    const made = review(danger(), ORDER, [us, them]);
    expect(FINE).toContain(made.grade);
    expect(made.loss).toBeLessThan(THRESHOLDS.best);
  });

  it("says in one sentence what the score did", () => {
    const d = review(danger(), PASS, [9, 6]);
    expect(d.match!.matters).toBe("answer");
    expect(d.match!.pointsBest).toEqual(PASS);
    const view = observe(d.before, 0);
    const text = scoreInsight(view, d)!;
    expect(text).toMatch(/^Passing is worth (0\.\d\d points more on average|about as many points), but ahead 9–6 ordering it up wins \d+(\.\d)?% more games: it stops a lone hand, which would be the game\.$/);
    // For someone else's game the words name nobody wrongly: there is no "you" in it to get wrong.
    expect(scoreInsight(view, d, "Sam")).toBe(text);
    // The move made for the score carries the same sentence, so "Best" beside a euchre doesn't read as a mistake missed.
    const made = review(danger(), ORDER, [9, 6]);
    expect(scoreInsight(observe(made.before, 0), made)).toMatch(/but ahead 9–6 ordering it up wins/);
    // With no score there is nothing to say.
    expect(scoreInsight(view, review(danger(), PASS))).toBeNull();
  });

  it.each([
    [0, 0],
    [7, 7],
  ])("lets the same hand pass at %i–%i", (us, them) => {
    const d = review(danger(), PASS, [us, them]);
    expect(FINE).toContain(d.grade);
    expect(d.loss).toBeLessThan(THRESHOLDS.good);
    expect(d.match!.matters).toBeUndefined();
  });

  it("has the safer hand pass at 7–7, clearly", () => {
    const d = review(safer(), ORDER, [7, 7]);
    expect(d.best).toEqual(PASS);
    expect(FLAGGED).toContain(d.grade);
    expect(d.loss).toBeGreaterThan(0.2);
    expect(of(d, PASS).win!).toBeGreaterThan(of(d, ORDER).win! + 0.02);
  });

  it("grades as it always did with no score, and near enough the same early in a game", () => {
    const before = danger();
    const plain = review(before, PASS);
    expect(plain.match).toBeUndefined();
    expect(plain.values.every((v) => v.points === undefined && v.win === undefined)).toBe(true);
    // Asked to leave the score out, it is the review without one, to the last digit.
    expect(reviewDecision(before, PASS, 0, { ...OPTIONS, plainPoints: true }, 3, [9, 6])).toEqual(plain);
    // At 0–0 the same deals read the same to within a few hundredths.
    const early = review(before, PASS, [0, 0]);
    for (const v of early.values) {
      const was = of(plain, v.action);
      if (early.deals === plain.deals) expect(v.points!).toBeCloseTo(was.value, 9);
      expect(Math.abs(v.value - was.value)).toBeLessThan(0.15);
    }
    expect(Math.abs(early.loss - plain.loss)).toBeLessThan(0.1);
  });

  it("makes nothing of how a hand is won at 9–9: only how often", () => {
    // The five best trumps: alone is four points, with partner two. At 9–9 both are simply the game.
    const monster = handWith({ dealer: 3, hands: ["JH JD AH KH QH", "AS KS QS JS 10S", "AC KC QC JC 10C", "AD KD QD 10D 9D"], upcard: "9H", kitty: "9C 10H 9S" });
    const options = { samples: 40, maxSamples: 40, maxBidSamples: 40, playerSamples: 8 };
    const onPoints = reviewDecision(monster, ORDER, 0, options, 1);
    expect(onPoints.grade).toBe("blunder");
    const last = reviewDecision(monster, ORDER, 0, options, 1, [9, 9]);
    expect(last.loss).toBe(0);
    expect(FINE).toContain(last.grade);
    expect(of(last, ORDER).win).toBe(1);
    expect(of(last, { type: "orderUp", alone: true }).win).toBe(1);
    expect(last.match!.pointsLoss).toBeGreaterThan(1);

    // A thin call at 9–9: every option is worth exactly how often the side scores after it, euchres and marches alike.
    const thin = handWith({ dealer: 3, hands: ["10C JC KH 10S 9C", "AC KS QS JS 9S", "QC AS JD 10D 9D", "AD QD KD 9H JH"], upcard: "KC", kitty: "QH 10H AH" });
    const d = reviewDecision(thin, PASS, 0, options, 1, [9, 9]);
    for (const v of d.values) {
      const o = v.outcomes!;
      expect(v.win!).toBeCloseTo(o.makerOne + o.march + o.loner + o.oppEuchred, 9);
      expect(v.win!).toBeGreaterThanOrEqual(0);
      expect(v.win!).toBeLessThanOrEqual(1);
    }
    // The graded figures here are not points a hand could score, so they are shown as win chances; the plain points always are.
    expect(showsWinChance(d)).toBe(true);
    expect(showsWinChance(last)).toBe(true);
    for (const v of [...d.values, ...last.values]) expect(Math.abs(v.points!)).toBeLessThanOrEqual(4);
    // With no score there is nothing but points; early in a game the graded figure is the points.
    expect(showsWinChance(onPoints)).toBe(false);
    const early = reviewDecision(thin, PASS, 0, options, 1, [0, 0]);
    for (const v of early.values) expect(Math.abs(v.value - v.points!)).toBeLessThan(0.25);
    // A point is worth half the game here, and is counted at the limit: the figure is the win chance at that rate.
    expect(d.match!.point).toBe(0.5);
    expect(d.match!.rate).toBe(RATE_MAX);
    expect(d.loss * RATE_MAX).toBeCloseTo(d.match!.winLoss, 9);
  });

  it("reads the score from the side of the player who decides", () => {
    // West, first to speak with South dealing, at 6 to South's 9.
    let s = handWith({ dealer: 0, hands: ["AD KD QD 10D JH", "9C 10C 9H 9S 9D", "AS KS QS JS 10S", "AC KC QC JC 10H"], upcard: "JD", kitty: "QH KH AH" });
    expect(s.turn).toBe(1);
    const quick = { samples: 24, maxSamples: 24, maxBidSamples: 24, playerSamples: 6 };
    const d = reviewDecision(s, PASS, 0, quick, 2, [9, 6]);
    expect(d.match!.score).toEqual([6, 9]);
    expect(d.values.every((v) => v.win! >= 0 && v.win! < 0.5)).toBe(true);
    s = applyAction(s, PASS);
    expect(reviewDecision(s, PASS, 1, quick, 2, [9, 6]).match!.score).toEqual([9, 6]);
  });

  it("keeps a game's early grades where plain points put them", () => {
    // The first three hands of a game: nobody is near the end, so the score changes next to nothing.
    let match: MatchState = createMatch({ seed: 11 });
    while (match.history.length < 3 && match.winner === null) {
      if (match.hand.phase === "done") match = nextHand(match);
      else match = applyMatchAction(match, heuristicAction(observe(match.hand, match.hand.turn)));
    }
    const firstThree = { ...match, hand: match.history[2]!, history: match.history.slice(0, 2) };
    const options = { samples: 24, maxSamples: 48, maxBidSamples: 48, playerSamples: 6 };
    const before = analyzeMatch(firstThree, 0, { ...options, plainPoints: true });
    const now = analyzeMatch(firstThree, 0, options);
    const step = (loss: number) => [THRESHOLDS.best, THRESHOLDS.good, THRESHOLDS.inaccuracy, THRESHOLDS.mistake].filter((t) => loss >= t).length;
    let compared = 0;
    now.hands.forEach((hand, h) => {
      hand.decisions.forEach((d, k) => {
        const was = before.hands[h]!.decisions[k]!;
        expect(d.match === undefined).toBe(d.grade === "forced");
        if (d.grade === "forced") return;
        compared++;
        // Within what the sampling itself leaves open, and never more than one grade apart.
        expect(Math.abs(d.loss - was.loss)).toBeLessThan(0.1 + 2 * (was.lossError ?? 0));
        expect(Math.abs(step(d.loss) - step(was.loss))).toBeLessThanOrEqual(1);
      });
    });
    expect(compared).toBeGreaterThan(5);
    expect(Math.abs(now.accuracy - before.accuracy)).toBeLessThan(6);
  });
});

describe("the sentence on a loss the score made smaller", () => {
  it("gives no reason that argues the other way", () => {
    const s = handWith({ dealer: 3, hands: ["10C JC KH 10S 9C", "AC KS QS JS 9S", "QC AS JD 10D 9D", "AD QD KD 9H JH"], upcard: "KC", kitty: "QH 10H AH" });
    const outcomes = { euchred: 0.2, makerOne: 0.5, march: 0.3, loner: 0, oppEuchred: 0, oppOne: 0, oppMarch: 0, oppLoner: 0 };
    const d = {
      chosen: PASS,
      best: ORDER,
      loss: 0.2,
      values: [
        { action: ORDER, value: 0.9, points: 0.9, win: 0.9, outcomes },
        { action: PASS, value: 0.7, points: 0.3, win: 0.88, outcomes: { ...outcomes, makerOne: 0.2, oppOne: 0.3 } },
      ],
      match: { score: [9, 4] as const, point: 0.05, rate: 0.05, winLoss: 0.02, winLossError: 0.005, pointsBest: ORDER, pointsLoss: 0.6, matters: "size" as const },
    };
    expect(scoreInsight(observe(s, 0), d)).toBe("Ahead 9–4 the 0.60 points given up cost only 2.0% of win chance.");
  });
});

describe("what is kept of a review", () => {
  it("is marked with the grading it was made with", () => {
    expect(GRADING).toBe(3);
    expect(accuracyFor(0)).toBe(100);
    expect(accuracyFor(0.05)).toBeGreaterThan(accuracyFor(0.1));
  });
});
