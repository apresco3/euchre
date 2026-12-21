import { describe, expect, it } from "vitest";
import { cardKey, effectiveSuit } from "../engine/cards";
import { type Action, applyAction, legalActions } from "../engine/hand";
import { type MatchState, applyMatchAction, createMatch, nextHand } from "../engine/match";
import { createRng } from "../engine/rng";
import { handWith } from "../engine/testing";
import { observe } from "../engine/view";
import { heuristicAction } from "../ai/heuristic";
import { analyzeMatch, decisionAccuracy, gradeFor, recommendedIndex, replayHand, reviewDecision } from "./analyze";
import { parseCard } from "../engine/cards";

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
  });

  it("rates random play worse than the rule-based bot's", () => {
    const careful = analyzeMatch(playedMatch(21, 0), 0, { samples: 12, playerSamples: 6 });
    const sloppy = analyzeMatch(playedMatch(21, 1), 0, { samples: 12, playerSamples: 6 });
    expect(careful.accuracy).toBeGreaterThan(sloppy.accuracy + 10);
  }, 120_000);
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
      for (const [i, s] of discardPositions(6, opponentsCalled).entries()) {
        const trump = s.trump!;
        const isTrump = (a: Action) => a.type === "discard" && effectiveSuit(a.card, trump) === trump;
        // Grade the textbook discard, then the weakest off-suit one, which asks the review for a better move.
        const natural = heuristicAction(observe(s, s.dealer));
        const good = reviewDecision(s, natural, 0, { samples: 24, playerSamples: 6 }, i + 1);
        expect(["great", "best", "good", "inaccuracy"]).toContain(good.grade);
        const offSuit = good.values.filter((v) => !isTrump(v.action)).sort((a, b) => a.value - b.value);
        const d = reviewDecision(s, offSuit[0]!.action, 0, { samples: 24, playerSamples: 6 }, i + 1);
        const top = Math.max(...d.values.map((v) => v.value));
        const offSuitTied = d.values.some((v) => !isTrump(v.action) && top - v.value < 0.03);
        if (offSuitTied) expect(isTrump(d.best)).toBe(false);
      }
    }
  }, 120_000);
});
