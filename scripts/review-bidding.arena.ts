import { it } from "vitest";
import { type Action, type HandState, type Seat, actionEquals, applyAction, dealHand, nextSeat, teamOf } from "../src/engine/hand";
import { deckFor } from "../src/engine/match";
import { createRng, mixSeed } from "../src/engine/rng";
import { handWith } from "../src/engine/testing";
import { type PlayerView, observe } from "../src/engine/view";
import { bidStrength } from "../src/ai/heuristic";
import { RolloutEvaluator } from "../src/ai/rollout";
import { sampleDeal } from "../src/ai/sampler";
import { BOT_LEVELS, chooseAction, mean } from "../src/ai/search";
import { env, samplingFromEnv, searchBot, selected } from "./lib";

/**
 * Checks the review's bidding values against the truth: for a set of
 * bidding positions, how much better or worse calling is than passing
 * according to the review, against what actually happens when the hand is
 * then bid and played out by the table bots (many deals of the hidden cards
 * that fit the bids so far).
 *
 *   RUN=review-bidding npm run arena
 *
 * DEALS sizes the truth playouts per position (default 300), SHARD=i/n runs
 * a slice of the positions, BIDDER=rules scores the review with the plain
 * rule-based bidder in its rollouts for comparison, and TRUTH=0 prints the
 * review's values alone (quick, for comparing against an earlier run).
 */

interface Spot {
  readonly name: string;
  /** The hand just before the decision, with any cards for the hidden hands. */
  readonly state: HandState;
}

const pass: Action = { type: "pass" };

/** A spot given by the player's cards; the other hands are filled in arbitrarily and re-dealt later. */
function spot(name: string, dealer: Seat, seat: Seat, hand: string, upcard: string, passes: number): Spot {
  const used = new Set([...hand.split(" "), upcard]);
  const rest = deckFor(1, 1).filter((c) => !used.has(c.rank + c.suit[0]!.toUpperCase())).map((c) => c.rank + c.suit[0]!.toUpperCase());
  const hands = ["", "", "", ""] as [string, string, string, string];
  for (let s = 0; s < 4; s++) hands[s] = s === seat ? hand : rest.splice(0, 5).join(" ");
  let state = handWith({ dealer, hands, upcard, kitty: rest.join(" ") });
  for (let i = 0; i < passes; i++) state = applyAction(state, pass);
  if (state.turn !== seat) throw new Error(`${name}: it would be seat ${state.turn}'s turn`);
  return { name, state };
}

/** Close decisions from random deals bid by the table bots. */
function generated(count: number): Spot[] {
  const out: Spot[] = [];
  for (let seed = 1; out.length < count; seed++) {
    let s = dealHand(deckFor(seed, 5), (seed % 4) as Seat);
    let k = 0;
    while (s.phase === "bid1" || s.phase === "bid2") {
      const view = observe(s, s.turn);
      const round = s.phase === "bid1" ? 1 : 2;
      const stuck = round === 2 && s.turn === s.dealer;
      const strength = round === 1 ? bidStrength(view.hand, s.upcard.suit, { seat: s.turn, dealer: s.dealer, upcard: s.upcard, round }) : 0;
      // One spot per deal: a round-1 hand near the bots' calling line, or any round-2 decision that isn't forced.
      const close = round === 1 ? strength >= 4 && strength <= 7.5 : !stuck;
      if (close && (out.length + seed) % 2 === 0) {
        out.push({ name: `deal ${seed}, seat ${s.turn}, round ${round}`, state: s });
        break;
      }
      s = applyAction(s, chooseAction(view, { samples: 48, seed: seed * 17 + k++ }).action);
    }
  }
  return out;
}

export const SPOTS: Spot[] = [
  // The two from the audit that the review got wrong.
  spot("1st seat J♠ A♥ Q♥ 9♥ 10♣, J♣ up to opponent dealer", 3, 0, "JS AH QH 9H 10C", "JC", 0),
  spot("3rd seat J♠ J♣ A♠ 9♦ 10♥, 9♠ up, two passes", 1, 0, "JS JC AS 9D 10H", "9S", 2),
  ...generated(10),
  // Round 2, after the upcard was turned down.
  spot("1st seat round 2, J♦ A♦ 9♠ K♣ 10♣, 9♥ turned down", 3, 0, "JD AD 9S KC 10C", "9H", 4),
  spot("2nd seat round 2, A♠ K♠ Q♠ 9♥ K♦, 10♣ turned down, one pass", 0, 2, "AS KS QS 9H KD", "10C", 5),
  // Late in a passed-out auction, where who holds what leans hardest on how the others bid.
  // The table bots rarely let it get this far, so playouts for these take a long time to find.
  spot("3rd seat round 2, K♣ 10♣ 9♣ K♥ Q♥, J♠ turned down, two passes", 1, 0, "KC 10C 9C KH QH", "JS", 6),
  spot("3rd seat round 2, A♦ Q♦ 10♦ A♠ 9♣, 9♥ turned down, two passes", 1, 0, "AD QD 10D AS 9C", "9H", 6),
  spot("2nd seat round 2, J♥ A♥ 9♥ K♠ 10♣, Q♦ turned down, one pass", 0, 2, "JH AH 9H KS 10C", "QD", 5),
];

/** The bid in a spot that calling means: ordering up, or the best suit in round 2. */
export function callOf(view: PlayerView): Action {
  if (view.phase === "bid1") return { type: "orderUp", alone: false };
  const values = chooseAction(view, { samples: 200, seed: 3 }).values.filter((v) => v.action.type === "callTrump" && !v.action.alone);
  return values.reduce((a, b) => (b.value > a.value ? b : a)).action;
}

/** Deals of the hidden cards on which the table bots would have made the bids so far. */
export function fittingDeals(view: PlayerView, count: number, seed: number): HandState[] {
  const rng = createRng(seed);
  const out: HandState[] = [];
  for (let tries = 0; out.length < count; tries++) {
    const deal = sampleDeal(view, rng);
    let s: HandState = { ...deal, phase: "bid1", turn: nextSeat(deal.dealer), log: [] };
    let fits = true;
    for (const [i, bid] of view.bids.entries()) {
      // The player's own earlier bids are a given; everyone else's must be what a bot would do.
      if (bid.seat !== view.seat) {
        const would = chooseAction(observe(s, s.turn), { ...BOT_LEVELS.expert, samples: 48, bidSamples: 48, seed: mixSeed(seed, tries * 16 + i) }).action;
        if (!actionEquals(would, bid.action)) {
          fits = false;
          break;
        }
      }
      s = applyAction(s, bid.action);
    }
    if (fits) out.push(deal);
  }
  return out;
}

/** What calling gains over passing when the table bots bid and play the hand out. */
function truth(view: PlayerView, call: Action, deals: number, seed: number): { gain: number; error: number } {
  const bot = searchBot(96);
  const team = teamOf(view.seat);
  const diffs = fittingDeals(view, deals, seed).map((deal, d) => {
    const points = [call, pass].map((option) => {
      let s = applyAction(deal, option);
      for (let k = 0; s.phase !== "done"; k++) s = applyAction(s, bot.act(s, mixSeed(seed + d, k)));
      const r = s.result!;
      return r.kind !== "played" ? 0 : r.scoringTeam === team ? r.points : -r.points;
    });
    return points[0]! - points[1]!;
  });
  const m = mean(diffs);
  return { gain: m, error: Math.sqrt(diffs.reduce((a, x) => a + (x - m) ** 2, 0) / (diffs.length - 1) / diffs.length) };
}

/**
 * The same gain as the review sees it. One setting differs from a real
 * review: here the player's own later bid (after passing) is made by a
 * table bot, as in the playouts, where the review assumes the best one.
 */
function reviewed(view: PlayerView, call: Action, bidder: "bots" | "rules"): number {
  const evaluator = new RolloutEvaluator(view, { playerSamples: Number(env.PLAYER_SAMPLES ?? 16), bidSamples: env.BID_SAMPLES ? Number(env.BID_SAMPLES) : undefined, exactTricks: Number(env.EXACT ?? 2), seed: Number(env.REVIEW_SEED ?? 11), bidder, ownLaterBids: "bot", sampling: samplingFromEnv() });
  evaluator.add(400);
  const value = (a: Action) => mean(evaluator.perDeal[evaluator.actions.findIndex((x) => actionEquals(x, a))]!);
  return value(call) - value(pass);
}

it.runIf(selected("review-bidding"))("review bidding values against playouts by the table bots", () => {
  const [shard, shards] = (env.SHARD ?? "0/1").split("/").map(Number) as [number, number];
  const deals = Number(env.DEALS ?? 300);
  const bidder = env.BIDDER === "rules" ? "rules" : "bots";
  let total = 0;
  let count = 0;
  SPOTS.forEach((sp, i) => {
    if (i % shards !== shard) return;
    const view = observe(sp.state, sp.state.turn);
    const call = callOf(view);
    const review = reviewed(view, call, bidder);
    if (env.TRUTH === "0") {
      console.log(`SPOT ${i} ${sp.name}: calling vs passing: review ${review.toFixed(2)}`);
      return;
    }
    const real = truth(view, call, deals, 1000 + i);
    total += Math.abs(review - real.gain);
    count++;
    console.log(
      `SPOT ${i} ${sp.name}: calling vs passing: review ${review.toFixed(2)}, playouts ${real.gain.toFixed(2)} ±${real.error.toFixed(2)}, off by ${(review - real.gain).toFixed(2)}` +
        ` [hand ${view.hand.map((c) => c.rank + c.suit[0]).join(" ")}, up ${view.upcard.rank}${view.upcard.suit[0]}, dealer ${view.dealer}, call ${JSON.stringify(call)}]`,
    );
  });
  console.log(`Mean absolute error over ${count} spots (${bidder} bidder in rollouts): ${(total / count).toFixed(3)}`);
});
