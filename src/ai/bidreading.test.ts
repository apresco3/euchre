import { describe, expect, it } from "vitest";
import { DEFAULT_ANALYSIS, reviewDecision } from "../analysis/analyze";
import { type Suit, effectiveSuit } from "../engine/cards";
import { type HandState, type Seat, applyAction } from "../engine/hand";
import { createRng } from "../engine/rng";
import { handWith } from "../engine/testing";
import { observe } from "../engine/view";
import { modelLikelihood } from "./bidmodel";
import { REVIEW_SAMPLING, RolloutEvaluator, reviewSampling } from "./rollout";
import { type SamplingOptions, bidWeight, sampleDeals } from "./sampler";
import { BOT_LEVELS } from "./search";

/**
 * A spot a player disputed with the review: South, first to act, holds
 * JH 10D KC QC KH, everyone turned the A♥ down, South named diamonds and leads.
 */
function disputed(): HandState {
  let s = handWith({ dealer: 3, hands: ["JH 10D KC QC KH", "9C 10C 9S 10S QS", "AS KS JS AC 9H", "JC AD QD 9D KD"], upcard: "AH", kitty: "JD 10H QH" });
  for (let i = 0; i < 4; i++) s = applyAction(s, { type: "pass" });
  return applyAction(s, { type: "callTrump", suit: "diamonds", alone: false });
}

const byStrength: SamplingOptions = { ...REVIEW_SAMPLING, trust: { floor: REVIEW_SAMPLING.trust!.floor, bySuit: true } };

describe("reading a turned-down card by the cards a seat holds", () => {
  const view = observe(disputed(), 0);
  const share = (options: SamplingOptions, test: (deal: HandState) => boolean) => {
    const deals = sampleDeals(view, 4000, createRng(5), options);
    return (100 * deals.filter(test).length) / deals.length;
  };
  const without = (seat: Seat, suit: Suit) => (deal: HandState) => !deal.hands[seat]!.some((c) => c.suit === suit);
  const left = (seat: Seat) => (deal: HandState) => deal.hands[seat]!.some((c) => c.rank === "J" && effectiveSuit(c, "hearts") === "hearts" && c.suit === "diamonds");

  it("puts the cards where they are when Experts really all pass", () => {
    // On 3,730 deals where four Expert bots all passed: out of hearts 33.1, 19.7 and 55.2% of the time (West, North, East),
    // and the J♦ with North 33% and East 18%. By strength alone: 33.6, 27.9 and 46.4, 41 and 8.
    const off = {
      west: share(REVIEW_SAMPLING, without(1, "hearts")) - 33.1,
      north: share(REVIEW_SAMPLING, without(2, "hearts")) - 19.7,
      east: share(REVIEW_SAMPLING, without(3, "hearts")) - 55.2,
      leftNorth: share(REVIEW_SAMPLING, left(2)) - 33.2,
      leftEast: share(REVIEW_SAMPLING, left(3)) - 17.5,
    };
    for (const gap of Object.values(off)) expect(Math.abs(gap)).toBeLessThan(5);
    expect(share(byStrength, without(2, "hearts"))).toBeGreaterThan(25);
  });

  it("doesn't call the K♣ lead a slip on a run of deals that happen to go against it", () => {
    const before = disputed();
    // Seeds on which 160 deals alone called it an Inaccuracy (scripts/score/doubt.ts has the count over 40).
    const usual = { ...DEFAULT_ANALYSIS, maxDoubtSamples: DEFAULT_ANALYSIS.maxSamples! };
    const lead = { type: "play", card: { rank: "K", suit: "clubs" } } as const;
    const seed = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((n) => n * 7919).find((s) => reviewDecision(before, lead, before.log.length, usual, s).grade === "inaccuracy");
    expect(seed).toBeDefined();
    const review = reviewDecision(before, lead, before.log.length, DEFAULT_ANALYSIS, seed!);
    expect(review.deals).toBeGreaterThan(160);
    expect(["best", "good"]).toContain(review.grade);
  }, 240_000);

  it("rates the K♣ lead with the K♥, as playouts by the bots do", () => {
    // Bots' own playouts: K♣ 0.012 ± 0.020 behind K♥. Over 2,000 deals the review has it 0.04 behind.
    const evaluator = new RolloutEvaluator(view, { playerSamples: 8, exactTricks: 2, seed: 3 });
    const at = (rank: string, suit: Suit) => evaluator.actions.findIndex((a) => a.type === "play" && a.card.rank === rank && a.card.suit === suit);
    const [clubs, hearts] = [at("K", "clubs"), at("K", "hearts")];
    evaluator.actions.forEach((_, i) => {
      if (i !== clubs && i !== hearts) evaluator.retire(i);
    });
    evaluator.add(1500);
    const mean = (i: number) => evaluator.perDeal[i]!.reduce((a, b) => a + b, 0) / evaluator.perDeal[i]!.length;
    expect(Math.abs(mean(clubs) - mean(hearts))).toBeLessThan(0.12);
  }, 120_000);

  it("is for Expert and Strong bots: a Casual bot's bids are read by its own count", () => {
    const state = disputed();
    const trustOf = (level: "casual" | "strong" | "expert") => reviewSampling({ level }).trust!;
    const plain = (level: "casual" | "strong" | "expert") => ({ ...trustOf(level), cards: false });
    expect(bidWeight(view, state, trustOf("casual"))).toBe(bidWeight(view, state, plain("casual")));
    expect(bidWeight(view, state, trustOf("strong"))).not.toBe(bidWeight(view, state, plain("strong")));
    expect(bidWeight(view, state, trustOf("expert"))).not.toBe(bidWeight(view, state, plain("expert")));
    // At the table the Expert reads bids this way; the Strong bots keep to the strength of a hand.
    expect(BOT_LEVELS.expert.sampling.trust).toHaveProperty("cards", true);
    expect(BOT_LEVELS.strong.sampling.trust).not.toHaveProperty("cards");
  });

  it("still counts the rest of the hand", () => {
    const s = handWith({ dealer: 3, hands: ["9C 10C QC KC 9S", "9H 10H QD KD 10S", "AH KH 9D 10D JS", "JH AS AC AD KS"], upcard: "QH", kitty: "JD QS JC" });
    const ctx = { seat: 3 as Seat, dealer: 3 as Seat, upcard: s.upcard, round: 1 as const, stuck: false };
    const low = [s.hands[3]![0]!, ...s.hands[0]!.slice(0, 2), s.hands[1]![2]!, s.hands[0]![4]!];
    expect(modelLikelihood(low, { type: "pass" }, ctx)).toBeGreaterThan(modelLikelihood(s.hands[3]!, { type: "pass" }, ctx) + 0.1);
  });
});
