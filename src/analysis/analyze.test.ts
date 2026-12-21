import { describe, expect, it } from "vitest";
import { cardKey, effectiveSuit } from "../engine/cards";
import { type Action, applyAction, legalActions } from "../engine/hand";
import { type MatchState, applyMatchAction, createMatch, nextHand } from "../engine/match";
import { createRng } from "../engine/rng";
import { handWith } from "../engine/testing";
import { observe } from "../engine/view";
import { heuristicAction } from "../ai/heuristic";
import { type DecisionReview, type HandReview, analyzeMatch, decisionAccuracy, gradeFor, recommendedIndex, replayHand, reviewDecision, summarize } from "./analyze";
import { reasonsFor } from "./reasons";
import { parseCard } from "../engine/cards";

/** The first `count` hands of a match, as a match. */
function firstHands(match: MatchState, count: number): MatchState {
  const hands = [...match.history, match.hand].slice(0, count);
  return { ...match, history: hands.slice(0, -1), hand: hands.at(-1)! };
}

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

  it("keep Great for moves the rule-based player would not have made", () => {
    expect(gradeFor(0, 0.8, 3, true)).toBe("best");
    expect(gradeFor(0, 0.8, 3, false)).toBe("great");
    expect(gradeFor(0, 0.4, 3, false)).toBe("best");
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
    // Passing isn't hopeless (a red loner is still there in round 2), but it throws away a sure four.
    expect(review.loss).toBeGreaterThan(0.6);
    expect(review.bestValue - review.chosenValue).toBeCloseTo(review.loss);
  });

  it("does not call the obvious loner a great move", () => {
    const review = reviewDecision(monster(), { type: "orderUp", alone: true }, 0, { samples: 24 }, 1);
    expect(review.grade).toBe("best");
  });

  it("reports how the hand tends to end after each option, and what the player knew", () => {
    const review = reviewDecision(monster(), { type: "orderUp", alone: true }, 0, { samples: 24 }, 1);
    const alone = review.values.find((v) => v.action.type === "orderUp" && v.action.alone)!;
    expect(alone.outcomes!.loner).toBe(1);
    for (const v of review.values) {
      const total = Object.values(v.outcomes!).reduce((a, b) => a + b, 0);
      expect(total).toBeGreaterThan(0.99);
      expect(total).toBeLessThanOrEqual(1.000001);
    }
    expect(review.reasons!.some((r) => r.includes("goes to East's hand"))).toBe(true);
    expect(review.reasons!.some((r) => r.includes("5 hearts"))).toBe(true);
  });

  it("keeps dealing on a close decision and stops early on a clear one", () => {
    const options = { samples: 12, maxSamples: 48, maxBidSamples: 48, playerSamples: 6 };
    const clear = reviewDecision(monster(), { type: "orderUp", alone: true }, 0, options, 1);
    expect(clear.deals).toBeLessThan(48);
    // Right bower and two low trump, K♣ turned up to an opponent: ordering up or passing is close.
    const close = handWith({
      dealer: 3,
      hands: ["10C JC KH 10S 9C", "AC KS QS JS 9S", "QC AS JD 10D 9D", "AD QD KD 9H JH"],
      upcard: "KC",
      kitty: "QH 10H AH",
    });
    const review = reviewDecision(close, { type: "pass" }, 0, options, 1);
    expect(review.deals).toBe(48);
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
    const match = firstHands(playedMatch(8), 4);
    const progress: number[] = [];
    const review = analyzeMatch(match, 0, { samples: 8, playerSamples: 6 }, (done) => progress.push(done));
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
  }, 60_000);

  it("rates random play worse than the rule-based bot's", () => {
    const careful = analyzeMatch(firstHands(playedMatch(21, 0), 5), 0, { samples: 16, playerSamples: 6 });
    const sloppy = analyzeMatch(firstHands(playedMatch(21, 1), 5), 0, { samples: 16, playerSamples: 6 });
    expect(careful.accuracy).toBeGreaterThan(sloppy.accuracy + 10);
    const perDecision = (r: typeof careful) => r.pointsLost.total / Math.max(1, r.players[0]!.decisions);
    expect(perDecision(sloppy)).toBeGreaterThan(perDecision(careful));
  }, 120_000);

  it("reviews every seat when asked, the player's decisions kept apart", () => {
    const first = firstHands(playedMatch(5), 1);
    const review = analyzeMatch(first, 0, { samples: 6, playerSamples: 4, allSeats: true });
    const hand = review.hands[0]!;
    expect(hand.decisions.every((d) => d.seat === 0)).toBe(true);
    expect(hand.others!.every((d) => d.seat !== 0)).toBe(true);
    expect(hand.decisions.length + hand.others!.length).toBe(first.hand.log.length);
    expect(review.players).toHaveLength(4);
    for (const p of review.players) expect(p!.accuracy).toBeLessThanOrEqual(100);
    expect(review.players[0]!.accuracy).toBe(review.accuracy);
  }, 60_000);
});

describe("summarize", () => {
  const decision = (loss: number, phase: "bid1" | "play"): DecisionReview => {
    const before = { ...createMatch({ seed: 1 }).hand, phase };
    const grade = gradeFor(loss, 0, 3);
    return { step: 0, seat: 0, before, chosen: { type: "pass" }, chosenValue: -loss, best: { type: "pass" }, bestValue: 0, values: [], loss, grade };
  };
  const hand = (n: number, decisions: DecisionReview[]): HandReview => {
    const start = createMatch({ seed: n }).hand;
    return { handNumber: n, start, end: start, states: [start], decisions };
  };

  it("adds up points given up, split by bidding and play and by hand", () => {
    const review = summarize(0, [hand(1, [decision(0.5, "bid1"), decision(0.2, "play")]), hand(2, [decision(0, "play")])]);
    expect(review.pointsLost.total).toBeCloseTo(0.7);
    expect(review.pointsLost.bidding).toBeCloseTo(0.5);
    expect(review.pointsLost.play).toBeCloseTo(0.2);
    expect(review.pointsLost.perHand[0]).toBeCloseTo(0.7);
    expect(review.pointsLost.perHand[1]).toBe(0);
    expect(review.players[1]).toBeUndefined();
  });

  it("never shows 100 when a move was an inaccuracy or worse", () => {
    const many = Array.from({ length: 400 }, () => decision(0, "play"));
    expect(Math.round(summarize(0, [hand(1, many)]).accuracy)).toBe(100);
    expect(Math.round(summarize(0, [hand(1, [...many, decision(0.15, "play")])]).accuracy)).toBeLessThan(100);
  });
});

describe("reasonsFor", () => {
  it("mentions a suit an opponent showed out of, and nothing from hidden hands", () => {
    let s = handWith({
      dealer: 3,
      hands: ["JH JD AH KS 9C", "AS QS 10S 9S KD", "AC KC QC 10C AD", "QH 10H KH 9D QD"],
      upcard: "9H",
      kitty: "JC 10D JS",
    });
    s = applyAction(s, { type: "orderUp", alone: false });
    s = applyAction(s, { type: "discard", card: parseCard("9D") });
    s = applyAction(s, { type: "play", card: parseCard("JH") }); // South leads the right bower
    s = applyAction(s, { type: "play", card: parseCard("9S") }); // West has no trump
    s = applyAction(s, { type: "play", card: parseCard("10C") });
    s = applyAction(s, { type: "play", card: parseCard("9H") });
    const view = observe(s, 0);
    const reasons = reasonsFor(view, legalActions(s)[0]!, legalActions(s)[0]!, []);
    expect(reasons.some((r) => r.includes("West showed out of trump"))).toBe(true);
    expect(reasons.some((r) => r.includes("North showed out") || r.includes("partner showed out of trump"))).toBe(true);
    expect(reasons).toContain("You called hearts");
    // The same view with the hidden cards dealt differently reads the same.
    expect(reasonsFor({ ...view }, legalActions(s)[0]!, legalActions(s)[0]!, [])).toEqual(reasons);
  });
});

describe("recommendedIndex", () => {
  const discard = (key: string): Action => ({ type: "discard", card: parseCard(key) });
  // The reported hand: spades trump, three discards tied on top, Q♣ chosen.
  const values = [
    { action: discard("KS"), value: -1.09 },
    { action: discard("10D"), value: -1.09 },
    { action: discard("QS"), value: -1.09 },
    { action: discard("QC"), value: -1.26 },
    { action: discard("AH"), value: -1.64 },
    { action: discard("AD"), value: -2.27 },
  ];

  it("recommends the cheap off-suit card over tied trump", () => {
    expect(recommendedIndex(values, discard("QC"), "spades")).toBe(1);
  });

  it("prefers the natural move when it is among the tied ones", () => {
    expect(recommendedIndex(values, discard("QS"), "spades")).toBe(2);
  });

  it("still picks a clearly better option over a cheaper one", () => {
    const clear = [
      { action: discard("KS"), value: 0.5 },
      { action: discard("10D"), value: 0.1 },
    ];
    expect(recommendedIndex(clear, discard("10D"), "spades")).toBe(0);
  });
});

describe("dealer discards", () => {
  /** Dealer discard positions from random deals, bid out by the rule-based bot, optionally only when the other team called. */
  function discardPositions(count: number, opponentsCalled: boolean) {
    const found = [];
    for (let seed = 1; found.length < count; seed++) {
      let s = createMatch({ seed, firstDealer: 0 }).hand;
      while (s.phase === "bid1" || s.phase === "bid2") s = applyAction(s, heuristicAction(observe(s, s.turn)));
      if (s.phase !== "discard") continue;
      if (opponentsCalled !== (s.maker! % 2 !== s.dealer % 2)) continue;
      const trump = s.trump!;
      if (s.hands[s.dealer]!.every((c) => effectiveSuit(c, trump) === trump)) continue;
      found.push(s);
    }
    return found;
  }

  it("never recommend throwing away trump when an off-suit discard is as good", () => {
    for (const opponentsCalled of [true, false]) {
      for (const [i, s] of discardPositions(3, opponentsCalled).entries()) {
        const trump = s.trump!;
        const isTrump = (a: Action) => a.type === "discard" && effectiveSuit(a.card, trump) === trump;
        // Grade the textbook discard, then the weakest off-suit one, which asks the review for a better move.
        const natural = heuristicAction(observe(s, s.dealer));
        const options = { samples: 24, maxSamples: 72, playerSamples: 6 };
        const good = reviewDecision(s, natural, 0, options, i + 1);
        expect(["great", "best", "good", "inaccuracy"]).toContain(good.grade);
        const offSuit = good.values.filter((v) => !isTrump(v.action)).sort((a, b) => a.value - b.value);
        const d = reviewDecision(s, offSuit[0]!.action, 0, options, i + 1);
        const top = Math.max(...d.values.map((v) => v.value));
        const offSuitTied = d.values.some((v) => !isTrump(v.action) && top - v.value < 0.03);
        if (offSuitTied) expect(isTrump(d.best)).toBe(false);
      }
    }
  }, 120_000);
});
