import { describe, expect, it, vi } from "vitest";
import { type Card, cardKey, effectiveSuit } from "../engine/cards";
import { type Action, type HandState, type Seat, applyAction, dealHand, legalActions } from "../engine/hand";
import { type MatchState, applyMatchAction, createMatch, deckFor, nextHand } from "../engine/match";
import { createRng } from "../engine/rng";
import { handWith } from "../engine/testing";
import { observe } from "../engine/view";
import { heuristicAction } from "../ai/heuristic";
import { type DecisionReview, type HandReview, analyzeMatch, decisionAccuracy, gradeFor, interchangeable, recommendedIndex, replayHand, reviewDecision, summarize, withTable } from "./analyze";
import { reviewSampling } from "../ai/rollout";
import { bidWeight, sampleDeals } from "../ai/sampler";
import { drawsPartner, insightFor, partnersCard, reasonsFor } from "./reasons";
import { reason } from "../simple/why";
import { trumpName } from "../simple/words";
import { parseCard } from "../engine/cards";

// These play hands out thousands of times; on a busy machine the slower ones pass the default five seconds.
vi.setConfig({ testTimeout: 30_000 });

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
    expect(review.reasons!.some((r) => r.includes("5 trump"))).toBe(true);
  });

  it("keeps dealing on a close decision and stops early on a clear one", () => {
    const options = { samples: 12, maxSamples: 48, maxBidSamples: 48, playerSamples: 6 };
    const clear = reviewDecision(monster(), { type: "orderUp", alone: true }, 0, options, 1);
    expect(clear.deals).toBe(12);
    // Right bower and two low trump, K♣ turned up to an opponent: ordering up or passing is close.
    const close = handWith({
      dealer: 3,
      hands: ["10C JC KH 10S 9C", "AC KS QS JS 9S", "QC AS JD 10D 9D", "AD QD KD 9H JH"],
      upcard: "KC",
      kitty: "QH 10H AH",
    });
    const review = reviewDecision(close, { type: "pass" }, 0, options, 1);
    // One batch does not settle it: more deals are added (how many depends on how the first ones fall).
    expect(review.deals).toBeGreaterThan(12);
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

describe("the table the match was played at", () => {
  /** East deals and turns down the 9♥ after three passes; South, first to speak in round 2, holds little. */
  const turnedDown = () => {
    let s = handWith({
      dealer: 3,
      hands: ["AS KS 9C 10C 9D", "QS 10S KD QD KC", "AC QC JS 10D AD", "QH 10H KH JC 9S"],
      upcard: "9H",
      kitty: "JH JD AH",
    });
    for (let i = 0; i < 4; i++) s = applyAction(s, { type: "pass" });
    return s;
  };
  const hearts = (deals: HandState[], seat: Seat) => deals.reduce((n, d) => n + d.hands[seat]!.filter((c) => effectiveSuit(c, "hearts") === "hearts").length, 0) / deals.length;

  it("reads a Casual dealer's pass as saying less than an Expert's", () => {
    // An Expert dealer picks up on little, so one who turned the card down is short of hearts;
    // a Casual dealer waits for a real hand, and may well have passed holding two or three.
    // East really did hold K♥ Q♥ 10♥ here: all but impossible for an Expert who passed, quite likely for a Casual.
    const state = turnedDown();
    const view = observe(state, 0);
    const casualTable = reviewSampling({ level: "casual", human: 0 });
    expect(bidWeight(view, state, casualTable.trust)).toBeGreaterThan(1.5 * bidWeight(view, state, reviewSampling().trust));
    const expert = hearts(sampleDeals(view, 600, createRng(3), reviewSampling()), 3);
    const casual = hearts(sampleDeals(view, 600, createRng(3), casualTable), 3);
    expect(casual).toBeGreaterThan(expert);
  });

  it("trusts a person's bids less than a bot's", () => {
    // From North's seat, South (a person) passed twice: read as a bot, South is short of every suit's top cards.
    let s = turnedDown();
    s = applyAction(s, { type: "pass" });
    s = applyAction(s, { type: "pass" });
    const view = observe(s, 2);
    const sampling = reviewSampling({ level: "expert", human: 0 });
    expect(sampling.trust!.floors![0]).toBeGreaterThan(sampling.trust!.floor);
    expect(sampling.trust!.floors![1]).toBeUndefined();
    expect(bidWeight(view, s, sampling.trust)).toBeGreaterThan(bidWeight(view, s, reviewSampling().trust));
  });

  it("reviews a decision at any level, the same way each time, and as before when no level is given", () => {
    const before = turnedDown();
    const chosen: Action = { type: "pass" };
    const plain = reviewDecision(before, chosen, 4, { samples: 16, playerSamples: 6 }, 7);
    expect(reviewDecision(before, chosen, 4, { samples: 16, playerSamples: 6, level: undefined }, 7)).toEqual(plain);
    for (const level of ["casual", "strong", "expert"] as const) {
      const review = reviewDecision(before, chosen, 4, { samples: 16, playerSamples: 6, level, human: 0 }, 7);
      expect(review.values).toHaveLength(plain.values.length);
      expect(review.loss).toBeGreaterThanOrEqual(0);
      expect(reviewDecision(before, chosen, 4, { samples: 16, playerSamples: 6, level, human: 0 }, 7)).toEqual(review);
    }
  }, 60_000);

  it("takes the reviewed seat for the person when a level is given", () => {
    expect(withTable({ samples: 8, level: "strong" }, 2).human).toBe(2);
    expect(withTable({ samples: 8, level: "strong", human: null }, 2).human).toBeNull();
    expect(withTable({ samples: 8 }, 2).human).toBeUndefined();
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

const play = (key: string): Action => ({ type: "play", card: parseCard(key) });

/** Hearts ordered up by North; West leads a spade, North's ace is winning, and South, out of spades, plays last. */
function partnersAce() {
  let s = handWith({
    dealer: 0,
    hands: ["10H QH 9C 10C 9D", "9S QS AD KD QD", "JH JD AH AS KC", "KS 10S JS AC QC"],
    upcard: "9H",
    kitty: "KH JC 10D",
  });
  s = applyAction(s, { type: "pass" });
  s = applyAction(s, { type: "orderUp", alone: false });
  s = applyAction(s, { type: "discard", card: parseCard("9D") });
  for (const key of ["9S", "AS", "KS"]) s = applyAction(s, play(key));
  return s;
}

/** Hearts called by West, who trumped South's A♠ on the first trick. South is on lead again with K♠ 9♠ A♣. */
function voidOpponent() {
  let s = handWith({
    dealer: 3,
    hands: ["AS KS 9S AC 9H", "JH QH 10D KD QD", "QS 10S JS KC 9D", "AH KH 10H QC JC"],
    upcard: "JD",
    kitty: "9C 10C AD",
  });
  for (let i = 0; i < 5; i++) s = applyAction(s, { type: "pass" });
  s = applyAction(s, { type: "callTrump", suit: "hearts", alone: false });
  for (const key of ["AS", "QH", "10S", "QC", "KD", "9D", "JC", "9H"]) s = applyAction(s, play(key));
  return s;
}

describe("interchangeable", () => {
  const groups = (s: ReturnType<typeof partnersAce>) => {
    const actions = legalActions(s);
    const same = interchangeable(observe(s, s.turn), actions);
    return actions.map((a, i) => `${cardKey((a as { card: Card }).card)}=${cardKey((actions[same[i]!] as { card: Card }).card)}`);
  };

  it("treats touching cards as one option", () => {
    // 9♥ 10♥ Q♥ are consecutive trump (the J♥ is the right bower, above them all); 9♣ 10♣ touch too.
    const same = groups(partnersAce());
    expect(same).toEqual(expect.arrayContaining(["10H=10H", "QH=10H", "9H=10H", "9C=9C", "10C=9C"]));
  });

  it("keeps cards apart while a card between them is still out", () => {
    // K♠ and 9♠: the 10♠ has been played, but the Q♠ and J♠ have not been seen.
    const same = groups(voidOpponent());
    expect(same).toEqual(expect.arrayContaining(["KS=KS", "9S=9S", "AC=AC"]));
  });

  it("counts a card in the trick under way as still between them", () => {
    // South holds K♠ and 10♠ and threw the J♠ away, so only the Q♠ lies between them: and it has just been led.
    let s = handWith({
      dealer: 0,
      hands: ["KS 10S JS 9C 10C", "QS 9D AD KD QD", "JH JD AH AS KC", "9S QH 10H AC QC"],
      upcard: "9H",
      kitty: "KH JC 10D",
    });
    for (let i = 0; i < 3; i++) s = applyAction(s, { type: "pass" });
    s = applyAction(s, { type: "orderUp", alone: false });
    s = applyAction(s, { type: "discard", card: parseCard("JS") });
    for (const key of ["QS", "AS", "9S"]) s = applyAction(s, play(key));
    expect(groups(s)).toEqual(["KS=KS", "10S=10S"]);
  });

  it("gives interchangeable options the same value and grades choosing either alike", () => {
    const options = { samples: 16, playerSamples: 6 };
    const review = reviewDecision(partnersAce(), play("10C"), 0, options, 1);
    const value = (key: string) => review.values.find((v) => cardKey((v.action as { card: Card }).card) === key)!.value;
    expect(value("9C")).toBe(value("10C"));
    expect(value("9H")).toBe(value("QH"));
    // The twin is the same move: same points given up, same grade, and never recommended over the card played.
    const twin = reviewDecision(partnersAce(), play("9C"), 0, options, 1);
    expect(twin.loss).toBe(review.loss);
    expect(twin.grade).toBe(review.grade);
    expect(review.best).not.toEqual(play("9C"));
    expect(twin.best).not.toEqual(play("10C"));
  });
});

describe("textbook spots", () => {
  const options = { samples: 40, maxSamples: 120, playerSamples: 12 };

  it("flags trumping partner's winning ace and says why", () => {
    const s = partnersAce();
    const review = reviewDecision(s, play("9H"), 0, options, 3);
    expect(["inaccuracy", "mistake", "blunder"]).toContain(review.grade);
    expect(review.best.type === "play" && review.best.card.suit).toBe("clubs");
    const view = observe(s, 0);
    expect(insightFor(view, play("9H"), review.best, review.values)).toBe(
      "Your partner was already winning the trick with the A♠, so trumping it spent a trump on a trick your side had.",
    );
    expect(insightFor(view, play("9H"), review.best, review.values, "Sam")).toBe(
      "Sam's partner was already winning the trick with the A♠, so trumping it spent a trump on a trick Sam's side had.",
    );
    expect(insightFor(view, review.best, review.best, review.values)).toBeNull();
  });

  it("flags leading a suit an opponent is out of", () => {
    const s = voidOpponent();
    const review = reviewDecision(s, play("KS"), 0, options, 3);
    expect(["mistake", "blunder"]).toContain(review.grade);
    expect(review.best).toEqual(play("AC"));
    expect(insightFor(observe(s, 0), play("KS"), review.best, review.values)).toBe("West and East had already shown out of spades, so this lead could be trumped.");
  });

  it("flags passing with the right bower, two more trump and an outside ace", () => {
    let s = handWith({
      dealer: 2,
      hands: ["JH AH QH AS 9C", "9S QS AD KD QD", "KH 9D 10D KC 10C", "KS 10S JS AC QC"],
      upcard: "10H",
      kitty: "JD JC 9H",
    });
    s = applyAction(s, { type: "pass" });
    const review = reviewDecision(s, { type: "pass" }, 0, { samples: 40, maxSamples: 80, maxBidSamples: 80, playerSamples: 12, bidSamples: 12 }, 3);
    expect(["mistake", "blunder"]).toContain(review.grade);
    expect(review.best).toEqual({ type: "orderUp", alone: false });
    expect(insightFor(observe(s, 0), { type: "pass" }, review.best, review.values)).toMatch(/^This hand was strong enough to call: ordering it up makes the point \d+% of the time and is euchred \d+%\.$/);
  }, 60_000);
});

describe("a thin call that is still the best bid", () => {
  // South deals with 9♠ Q♥ 10♥ 9♥ 10♦ and the 10♠ turned up; three passes come round.
  const dealerSpot = () => {
    let s = handWith({
      dealer: 0,
      hands: ["9S QH 10H 9H 10D", "AS KD QD AC 9C", "KS QS AD KC 10C", "JS JC AH KH QC"],
      upcard: "10S",
      kitty: "JH JD 9D",
    });
    for (let i = 0; i < 3; i++) s = applyAction(s, { type: "pass" });
    return s;
  };
  const outcomes = (o: Partial<NonNullable<ReturnType<typeof reviewDecision>["values"][number]["outcomes"]>>) => ({ euchred: 0, makerOne: 0, march: 0, loner: 0, oppEuchred: 0, oppOne: 0, oppMarch: 0, oppLoner: 0, ...o });
  const pickUp: Action = { type: "orderUp", alone: false };
  const passed: Action = { type: "pass" };

  it("says passing was worse, not that the hand was strong, and has the dealer pick up", () => {
    const view = observe(dealerSpot(), 0);
    const values = [
      { action: passed, value: -0.8, outcomes: outcomes({ oppEuchred: 0.1, oppOne: 0.45, oppMarch: 0.2, makerOne: 0.15, euchred: 0.1 }) },
      { action: pickUp, value: -0.15, outcomes: outcomes({ euchred: 0.4, makerOne: 0.55, march: 0.05 }) },
    ];
    expect(insightFor(view, passed, pickUp, values)).toBe(
      "Passing was worse: after a pass West or East names trump 75% of the time and makes it 65%. Picking it up is euchred 40% of the time, and still loses less.",
    );
  });

  it("still calls a sound hand strong enough, in the dealer's words", () => {
    const view = observe(dealerSpot(), 0);
    const values = [
      { action: passed, value: -0.3, outcomes: outcomes({ oppOne: 0.5, makerOne: 0.5 }) },
      { action: pickUp, value: 0.6, outcomes: outcomes({ euchred: 0.12, makerOne: 0.7, march: 0.18 }) },
    ];
    expect(insightFor(view, passed, pickUp, values)).toBe("This hand was strong enough to call: picking it up makes the point 88% of the time and is euchred 12%.");
  });
});

describe("a donation where the score doesn't call for one", () => {
  // South is first to speak with no heart in hand, and the J♥ is turned up to East, who deals.
  const spot = () => {
    const before = handWith({ dealer: 3, hands: ["9C KD KC QS AS", "9D AH KS 10C 10D", "AD 10H QH JS KH", "JC AC QD QC 9H"], upcard: "JH", kitty: "9S 10S JD" });
    return observe(before, 0);
  };
  const outcomes = (o: Partial<NonNullable<ReturnType<typeof reviewDecision>["values"][number]["outcomes"]>>) => ({ euchred: 0, makerOne: 0, march: 0, loner: 0, oppEuchred: 0, oppOne: 0, oppMarch: 0, oppLoner: 0, ...o });
  const pass: Action = { type: "pass" };
  const order = (alone = false): Action => ({ type: "orderUp", alone });
  const values = (euchred: number, loner: number, alone = false) => [
    { action: pass, value: -1.3, outcomes: outcomes({ oppOne: 0.93 - loner, oppEuchred: 0.07, oppLoner: loner }) },
    { action: order(alone), value: -1.7, outcomes: outcomes({ euchred, makerOne: 1 - euchred }) },
  ];

  it("weighs the lone hands it stops against what it gives away", () => {
    expect(insightFor(spot(), order(), pass, values(0.9, 0.13))).toBe(
      "This hand was too thin to call, and as a donation it gives away more than it saves: ordering it up is euchred 90% of the time, while after a pass the other side takes all five alone 13% of the time.",
    );
  });

  it("is only for a hand that is nearly always euchred, with partner in, where a pass does let lone hands through", () => {
    const thin = /^This hand was too thin to call: ordering it up( alone)? is euchred \d+% of the time, which costs more than passing does\.$/;
    expect(insightFor(spot(), order(), pass, values(0.5, 0.13))).toMatch(thin);
    expect(insightFor(spot(), order(), pass, values(0.9, 0.02))).toMatch(thin);
    expect(insightFor(spot(), order(true), pass, values(0.9, 0.13, true))).toMatch(thin);
  });
});

/**
 * Clubs ordered up to West, who picked up the Q♣ and still holds it. The makers have two tricks and
 * South, who has just won the third, leads to the fourth holding the A♣ (the highest trump left) and A♠.
 */
function lastTrump() {
  let s = handWith({
    dealer: 1,
    hands: ["QD 9C KC AC AS", "KD JC 9D 9S 9H", "JD JS 10H QH KS", "10D 10C JH AH KH"],
    upcard: "QC",
    kitty: "10S QS AD",
  });
  for (let i = 0; i < 3; i++) s = applyAction(s, { type: "pass" });
  s = applyAction(s, { type: "orderUp", alone: false });
  s = applyAction(s, { type: "discard", card: parseCard("9S") });
  for (const key of ["JD", "10D", "QD", "KD", "JC", "JS", "10C", "9C", "9D", "10H", "JH", "KC"]) s = applyAction(s, play(key));
  return s;
}

describe("what the tricks so far demand", () => {
  it("says to pull the last trump before cashing an ace, and that both tricks are needed", () => {
    const s = lastTrump();
    const view = observe(s, 0);
    expect(insightFor(view, play("AS"), play("AC"), [])).toBe(
      "Your side has 1 trick and needs both of the last two for the euchre. West still holds the Q♣, the card picked up. " +
        "Leading the A♣, the highest trump left, draws it, so your A♠ can't be trumped; lead the A♠ first and West could trump it.",
    );
    expect(insightFor(view, play("AS"), play("AC"), [], "Sam")).not.toMatch(/\b[Yy]ou(r)?\b/);
    // The fact comes first among the reasons, in place of the bare trick count.
    const reasons = reasonsFor(view, play("AS"), play("AC"), []);
    expect(reasons[0]).toBe("Your side has 1 trick and needs both of the last two for the euchre");
    expect(reasons.join(" ")).not.toContain("the other side 2");
  });

  it("is borne out by the playouts: the trump lead euchres, the ace lead often does not", () => {
    const s = lastTrump();
    const review = reviewDecision(s, play("AS"), 0, { samples: 40, playerSamples: 12 }, 5);
    expect(review.best).toEqual(play("AC"));
    expect(review.bestValue).toBe(2);
    expect(review.loss).toBeGreaterThan(0.5);
  });

  it("keeps to the plain trick count while there is room either way", () => {
    // A trick each, three to play: nothing is forced yet.
    expect(reasonsFor(observe(voidOpponent(), 0), play("KS"), play("AC"), []).join(" · ")).not.toMatch(/needs/);
    expect(reasonsFor(observe(partnersAce(), 0), play("9H"), play("9C"), []).join(" · ")).not.toMatch(/needs/);
  });

  /** Hand 1 of the match with this seed, with these moves made (as the practice puzzles store a spot). */
  const spot = (seed: number, dealer: Seat, moves: string): HandState => {
    let s = dealHand(deckFor(seed, 1), dealer);
    for (const token of moves.split(" ").filter(Boolean)) {
      const action: Action =
        token === "P"
          ? { type: "pass" }
          : token === "O"
            ? { type: "orderUp", alone: false }
            : token[0] === "C" && token.length === 2
              ? { type: "callTrump", suit: ({ S: "spades", H: "hearts", C: "clubs", D: "diamonds" } as const)[token[1] as "S"]!, alone: false }
              : token[0] === "X"
                ? { type: "discard", card: parseCard(token.slice(1)) }
                : play(token);
      s = applyAction(s, action);
    }
    return s;
  };

  it("says who can still beat a card played too low", () => {
    // Spades, called by North. North led the 10♦ and East played the 9♦: South holds J♦ and A♦, with West still to play.
    const view = observe(spot(95020, 2, "P P P O XQC AH 9H QH 9S 10D 9D"), 0);
    expect(insightFor(view, play("JD"), play("AD"), [])).toBe("West still plays after you and could beat the J♦ with the Q♦ or K♦; the A♦ can only be trumped.");
    // South called hearts and has two tricks. North's K♣ is winning; South is out of clubs and West has yet to play. The left bower (J♦) hasn't been seen, but West is out of trump.
    const trumpIn = observe(spot(88001, 1, "P P P P P P CH JH QH 9H 9C AD KD QS 10D KC 10C"), 0);
    expect(insightFor(trumpIn, play("AS"), play("KH"), [])).toBe(
      "Your side has 2 tricks and needs just one more to make the point. West still plays after you and could beat your partner's K♣ with the A♣; nobody left on the other side can beat the K♥.",
    );
  });

  it("says when going over partner's winner is for the lead", () => {
    // South picked up diamonds and has two tricks. North's K♥ cannot be beaten, but South holds the right bower to cash.
    const view = observe(spot(105007, 0, "P P P O XQS AS AD 10S 9C JH QD 10D 9H KH QH"), 0);
    expect(insightFor(view, play("10H"), play("AH"), [])).toBe(
      "Your side has 2 tricks and needs just one more to make the point. Taking the trick with the A♥ puts you on lead with the right bower (J♦), a trick ready to cash; " +
        "left to your partner, the next lead comes from a hand that may have nothing good to lead.",
    );
  });

  it("says the top trump need not be spent where partner may win", () => {
    // East called hearts and leads the 9♠. South, out of spades, holds the left bower, now the highest trump; North plays last.
    const view = observe(spot(95022, 0, "P P P P P P CH 10H 9C JH AH 9S"), 0);
    expect(insightFor(view, play("JD"), play("9D"), [])).toBe(
      "The left bower (J♦) is the highest trump left and takes a trick whenever it is played. Throwing the 9♦ keeps it and gives your partner the chance to win this trick as well.",
    );
  });

  it("puts a loner in terms of what partner can add, and names next in round 2", () => {
    const s = spot(91005, 3, "");
    const o = (loner: number, march: number, one: number) => ({ euchred: 0, makerOne: one, march, loner, oppEuchred: 0, oppOne: 0, oppMarch: 0, oppLoner: 0 });
    const values = [
      { action: { type: "orderUp", alone: false } as Action, value: 1.84, outcomes: o(0, 0.84, 0.16) },
      { action: { type: "orderUp", alone: true } as Action, value: 3.5, outcomes: o(0.84, 0, 0.16) },
    ];
    expect(insightFor(observe(s, 0), values[0]!.action, values[1]!.action, values)).toBe(
      "Alone: 4 points 84% of the time. With your partner the same hands make 2 points: your partner can't add a trick here, and the hand is all but never euchred either way.",
    );
    // The same hand after the K♣ is turned down: spades is next, and South sits against the dealer.
    let passed = s;
    for (let i = 0; i < 4; i++) passed = applyAction(passed, { type: "pass" });
    const told = reasonsFor(observe(passed, 0), { type: "pass" }, { type: "callTrump", suit: "spades", alone: false }, []);
    expect(told.some((r) => r.startsWith(`Spades is "next" (the black suit beside the turned-down club)`))).toBe(true);
    expect(told.some((r) => r.includes("a green ace (A♦)"))).toBe(true);
  });
});

describe("a high card in the suit the dealer turned down", () => {
  it("is not called a trick ready to be cashed, and the facts say who turned the suit down", () => {
    // East turns down the ace of hearts; South names diamonds and is on lead with the king of hearts, now the highest heart left.
    let s = handWith({ dealer: 3, hands: ["JD AD QD KH 9C", "9S 10S QS KS 9H", "10D KD AC KC QC", "JH AS JS 10H QH"], upcard: "AH", kitty: "9D JC 10C" });
    for (let i = 0; i < 4; i++) s = applyAction(s, { type: "pass" });
    s = applyAction(s, { type: "callTrump", suit: "diamonds", alone: false });
    expect(s.turn).toBe(0);
    const view = observe(s, 0);
    const [king, club] = [play("KH"), play("9C")];
    const text = insightFor(view, club, king, [])!;
    expect(text).toContain("The K♥ was the highest heart left");
    expect(text).not.toContain("ready to be cashed");
    expect(text).toContain("East turned hearts down and probably holds few or none");
    expect(reasonsFor(view, club, king, []).some((r) => r === "East turned hearts down, so probably holds few or none")).toBe(true);
    // Leading something else, with no heart in question: nothing about the turned-down suit.
    expect(reasonsFor(view, club, play("JD"), []).some((r) => r.includes("turned hearts down"))).toBe(false);
  });
});

/** A hand from its deal: the bids, the dealer's discard, then the cards by key. */
const upTo = (hand: HandState, bids: readonly Action[], thrown: string, cards: string) =>
  [...bids, { type: "discard", card: parseCard(thrown) } as Action, ...cards.split(" ").filter(Boolean).map(play)].reduce(applyAction, hand);
const PASS: Action = { type: "pass" };
const ORDER: Action = { type: "orderUp", alone: false };

/** From a player's note: South called hearts, partner North dealt and picked up the right bower, and South leads the left to the third trick. */
const rightWithPartner = () =>
  upTo(
    handWith({ dealer: 2, hands: ["QD JC 10H 9C JD", "10D AC JS KD KS", "10S QH 9H QC KH", "AD KC 10C QS AS"], upcard: "JH", kitty: "AH 9S 9D" }),
    [PASS, ORDER],
    "QC",
    "AD QD 10D 9H 10S QS 10H JS",
  );
/** The same hands with West the dealer in North's place: the right bower is against South. */
const rightWithWest = () =>
  upTo(
    handWith({ dealer: 1, hands: ["QD JC 10H 9C JD", "10S QH 9H QC KH", "10D AC JS KD KS", "AD KC 10C QS AS"], upcard: "JH", kitty: "AH 9S 9D" }),
    [PASS, PASS, ORDER],
    "QC",
    "10D AD QD 9H 10S KS QS 10H",
  );

describe("a trump known to be in partner's hand", () => {
  const shares = (makerOne: number, march: number, euchred = 0) => ({ euchred, makerOne, march, loner: 0, oppEuchred: 0, oppOne: 0, oppMarch: 0, oppLoner: 0 });
  const values = (euchred = 0) => [
    { action: play("9C"), value: 1.72, outcomes: shares(0.28, 0.72) },
    { action: play("JD"), value: 1.32, outcomes: shares(0.68 - euchred, 0.32, euchred) },
  ];

  it("is no danger to a trump led: what that gave up is the march", () => {
    const view = observe(rightWithPartner(), 0);
    expect(insightFor(view, play("JD"), play("9C"), values())).toBe(
      "Your side makes the point either way. What this lead gives up is the march: all five tricks come 32% of the time after it, against 72% after the better lead.",
    );
    // With no such figures, or the point not safe, what can be said of the card itself.
    for (const v of [[], values(0.1)]) {
      expect(insightFor(view, play("JD"), play("9C"), v)).toBe(
        "The left bower (J♦) is your last trump, and the other side has nothing that beats it. " +
          "Kept back, it stops the other side's good cards and wins the lead back; led now, it leaves you with nothing to trump with.",
      );
    }
    expect(insightFor(view, play("JD"), play("9C"), values(), "Sam")).not.toMatch(/\b[Yy]ou(r)?\b/);
    const facts = reasonsFor(view, play("JD"), play("9C"), values());
    expect(facts).toContain("Trump still out: A♥, K♥ and Q♥, besides your partner's right bower (J♥)");
    expect(facts).toContain("Your partner picked up the J♥ and hasn't played it");
  });

  it("is still a danger when an opponent picked it up, in the same words as ever", () => {
    const view = observe(rightWithWest(), 0);
    for (const v of [[], values()]) expect(insightFor(view, play("JD"), play("9C"), v)).toBe("The right bower (J♥) was still out and beats the J♦, so this trump lead could lose the trick and a trump with it.");
    const facts = reasonsFor(view, play("JD"), play("9C"), []);
    expect(facts).toContain("4 trump still out, including the right bower (J♥)");
    expect(facts).toContain("West picked up the J♥ and hasn't played it");
  });

  it("is not drawn from the other side by leading trump, nor able to trump an ace", () => {
    // North picked up the queen of clubs and holds the only trump South can't see; South leads the fourth trick.
    const s = upTo(
      handWith({ dealer: 2, hands: ["QD 9C KC AC AS", "JD JS 10H QH KS", "KD JC 9D 9S 9H", "10D 10C JH AH KH"], upcard: "QC", kitty: "10S QS AD" }),
      [PASS, ORDER],
      "9S",
      "10D QD JD KD JC 10C 9C JS 9D JH KC 10H",
    );
    const view = observe(s, 0);
    expect(insightFor(view, play("AS"), play("AC"), [])).toBeNull();
    expect(reasonsFor(view, play("AS"), play("AC"), [])).toContain("The only trump still out is your partner's Q♣");
  });

  it("cannot come down from an opponent still to play", () => {
    // East leads a club, South has none, West is to play: North holds the ace of hearts picked up.
    const lead = (upcard: string, south: string, kitty: string) =>
      observe(upTo(handWith({ dealer: 2, hands: [south, "QC 10C 10D 9D 10S", "KC JC KD QS 9S", "AC 9C AD KS QD"], upcard, kitty }), [PASS, ORDER], "9S", "AC"), 0);
    const ace = lead("AH", "9H KH JD AS JS", "JH QH 10H");
    expect(insightFor(ace, play("9H"), play("KH"), [])).toBe("West still plays after you and could beat the 9♥ with the 10♥ or Q♥; here the K♥ loses only to the right bower (J♥).");
    // Nothing but partner's ace is between the king and the left bower.
    expect(insightFor(ace, play("KH"), play("JD"), [])).toBeNull();
    const right = lead("JH", "QH KH JD AS JS", "AH 10H 9H");
    expect(insightFor(right, play("KH"), play("JD"), [])).toBe("West still plays after you and could beat the K♥ with the A♥; nobody left on the other side can beat the left bower (J♦).");
  });

  it("is not counted among the trump a lead draws, nor passed over as if there were no others", () => {
    // North picked up the queen of hearts.
    const s = upTo(handWith({ dealer: 2, hands: ["KC AH KH JH JS", "10D AS QS KD 9H", "10S 9S JD 9C QC", "JC 9D AD QD 10H"], upcard: "QH", kitty: "10C AC KS" }), [PASS, ORDER], "10S", "AD KH 10D 9S");
    expect(insightFor(observe(s, 0), play("KC"), play("JH"), [])).toBe(
      "Leading the right bower (J♥) draws the trump the other side could still have, the left bower (J♦), 10♥ and 9♥, before it can be used on your K♣; led first, the K♣ can be trumped.",
    );
  });
});

describe("trump led again after partner followed", () => {
  // South called hearts and led the right bower, and has the left; whether partner had a heart to give is the difference.
  const after = (north: string, kitty: string, gave: string) =>
    observe(upTo(handWith({ dealer: 3, hands: ["JH JD AC KS 9C", "9H AH AS QS 10S", north, "QD 10D QC 10C 9S"], upcard: "KH", kitty }), [ORDER], "9S", `JH 9H ${gave} KH`), 0);
  it("owns up to what it may cost partner, unless partner is out of trump", () => {
    const [more, none] = [after("10H KC KD 9D AD", "QH JS JC", "10H"), after("JS KC KD 9D AD", "QH 10H JC", "9D")];
    const cost = " It can take a trump from your partner too, but drawing the other side's is worth more here.";
    expect(insightFor(more, play("AC"), play("JD"), [])).toBe(
      `Leading the left bower (J♦), the highest trump left, draws the trump still out, the A♥ and Q♥, before it can be used on your A♣; led first, the A♣ can be trumped.${cost}`,
    );
    expect(insightFor(more, play("AC"), play("JD"), [], "Sam")).toContain("a trump from Sam's partner too");
    expect(insightFor(none, play("AC"), play("JD"), [])).toMatch(/led first, the A♣ can be trumped\.$/);
    expect(drawsPartner(more)).toBe("may");
    expect(drawsPartner(none)).toBeNull();
    // Nor before trump has been led at all, when it is what everybody expects.
    expect(drawsPartner(observe(upTo(handWith({ dealer: 3, hands: ["JH JD AC KS 9C", "9H AH AS QS 10S", "10H KC KD 9D AD", "QD 10D QC 10C 9S"], upcard: "KH", kitty: "QH JS JC" }), [ORDER], "9S", ""), 0))).toBeNull();
    // One trump out, the ace, is with partner or with the other side, never with both.
    const one = observe(upTo(handWith({ dealer: 3, hands: ["JH JD QH AC KS", "9H AH AS QS 10S", "10H KC KD 9D AD", "QD 10D QC 10C 9S"], upcard: "KH", kitty: "9C JS JC" }), [ORDER], "9S", "JH 9H 10H KH"), 0);
    expect(drawsPartner(one)).toBeNull();
    expect(insightFor(one, play("AC"), play("JD"), [])).toMatch(/led first, the A♣ can be trumped\.$/);
    // Partner dealt, picked up the king and still has it: that one is sure to go.
    const sure = observe(
      upTo(handWith({ dealer: 2, hands: ["JH QH AC KS QD", "9H AH QC QS 10S", "10H KC KD 9D AD", "9C 10D 10C 9S AS"], upcard: "KH", kitty: "JD JS JC" }), [PASS, ORDER], "9D", "9C AC QC KC JH 9H 10H 9S"),
      0,
    );
    expect(drawsPartner(sure)).toBe("will");
    expect(insightFor(sure, play("KS"), play("QH"), [])).toMatch(/^Your side called trump: .* It takes a trump from your partner too, but drawing the other side's is worth more here\.$/);
    expect(reason(sure, play("KS"), play("QH"), [])).toBe(
      "Your side called trump. Lead trump first, before they can use theirs on your good cards. It takes one from Partner too, but getting theirs out helps more here.",
    );
    // In the plain page's words.
    expect(reason(more, play("AC"), play("JD"), [])).toBe(
      "Lead your left bower first to pull out their trump. Then they can't use it on your ace of clubs. It may take one from Partner too, but getting theirs out helps more here.",
    );
    expect(reason(more, play("KS"), play("JD"), [])).toBe("Your left bower can't be beaten. Lead it now to pull out their trump. It may take one from Partner too, but getting theirs out helps more here.");
    expect(reason(none, play("KS"), play("JD"), [])).toBe("Your left bower can't be beaten. Lead it now to pull out their trump.");
  });
});

describe("a trump known to be with an opponent who has played to the trick", () => {
  it("can't beat a card in this trick, and isn't spoken of as gone", () => {
    // East picked up the jack of spades and led to the second trick, or is winning it; West is still to play.
    const led = upTo(handWith({ dealer: 3, hands: ["KS JC KD 9H QD", "AC QS JD KC JH", "9C KH QC 9S 10D", "9D AS QH 10C 10H"], upcard: "JS", kitty: "AH AD 10S" }), [PASS, PASS, PASS, ORDER], "9D", "9H JH KH 10H 9C 10C");
    expect(insightFor(observe(led, 0), play("KS"), play("JC"), [])).toBe("West still plays after you and could beat the K♠ with the A♠; nobody left on the other side can beat the left bower (J♣).");
    const trumped = upTo(handWith({ dealer: 3, hands: ["KC 10S 10D AS QS", "JD AD QD 10H 9C", "KH 9H 10C JC KD", "AC 9S KS QH 9D"], upcard: "JS", kitty: "JH AH QC" }), [PASS, PASS, PASS, ORDER], "QH", "10D JD KD 9D 9H 9S");
    expect(insightFor(observe(trumped, 0), play("10S"), play("AS"), [])).toBe("West still plays after you and could beat the 10♠ with the K♠; here the A♠ loses only to the left bower (J♣).");
  });
});

describe("the card partner picked up, over many hands", () => {
  it("is in no sentence on why one card beats another, in either app", () => {
    let spots = 0;
    for (let seed = 1; seed <= 80; seed++) {
      // North deals and South or North orders it up.
      let s = dealHand(deckFor(seed, 3), 2);
      for (const bid of seed % 2 ? [PASS, ORDER] : [PASS, PASS, PASS, ORDER]) s = applyAction(s, bid);
      while (s.phase !== "done") {
        const view = observe(s, s.turn);
        const [legal, held] = [legalActions(s), s.phase === "play" ? partnersCard(view) : null];
        if (held) {
          expect(s.hands[2]).toContainEqual(held);
          for (const a of legal) {
            for (const b of legal) {
              if (a === b) continue;
              spots++;
              expect(insightFor(view, a, b, []) ?? "").not.toContain(`${held.rank}${{ spades: "♠", hearts: "♥", clubs: "♣", diamonds: "♦" }[held.suit]}`);
              expect(reason(view, a, b, []) ?? "").not.toContain(trumpName(held, s.trump));
            }
          }
        }
        // Any card, so that the hands go every way they can.
        s = applyAction(s, s.phase === "play" ? legal[(seed * 7 + s.log.length * 5) % legal.length]! : heuristicAction(view));
      }
    }
    expect(spots).toBeGreaterThan(300);
  });
});

describe("trump both opponents have shown out of", () => {
  // South leads the right bower and neither West nor East has a heart: the ace and king still out can only be with North, or out of play.
  const s = () =>
    upTo(
      handWith({ dealer: 3, hands: ["JH QH AS 9C 10C", "KS QS JS AD KD", "JD KH KC QC 9D", "AC JC QD 10D 9S"], upcard: "9H", kitty: "AH 10H 10S" }),
      [PASS, PASS, ORDER],
      "9H",
      "AS KS 9D 9S JH QS JD 10D",
    );
  it("is no danger to a trump led, and can't trump a suit they are out of", () => {
    const view = observe(s(), 0);
    expect(insightFor(view, play("QH"), play("10C"), [])).not.toMatch(/still out and beats|draws/);
    expect(insightFor(view, play("QH"), play("10C"), [])).toMatch(/^The Q♥ is your last trump, and the other side has nothing that beats it\./);
  });
});

describe("reasons in the third person", () => {
  it("name the player instead of saying you", () => {
    const s = voidOpponent();
    const view = observe(s, 0);
    const mine = reasonsFor(view, play("KS"), play("AC"), []);
    const sams = reasonsFor(view, play("KS"), play("AC"), [], "Sam");
    expect(mine).toContain("Your K♠ is the highest spade left");
    expect(sams).toContain("Sam's K♠ is the highest spade left");
    expect(sams.join(" ")).not.toMatch(/\b[Yy]ou(r)?\b/);
    const bid = handWith({ dealer: 0, hands: ["JH AH QH AS 9C", "9S QS AD KD QD", "KH 9D 10D KC 10C", "KS 10S JS AC QC"], upcard: "10H", kitty: "JD JC 9H" });
    let b = bid;
    for (let i = 0; i < 3; i++) b = applyAction(b, { type: "pass" });
    const told = reasonsFor(observe(b, 0), { type: "pass" }, { type: "orderUp", alone: false }, [], "Sam");
    expect(told).toContain("If ordered up, the 10♥ goes to Sam's hand");
    expect(told).toContain("West, Sam's partner and East passed");
    expect(told.join(" ")).not.toMatch(/\b[Yy]ou(r)?\b/);
  });
});
