import { writeFileSync } from "node:fs";
import { cardEquals, effectiveSuit } from "../../src/engine/cards";
import { type HandState, applyAction, teamOf } from "../../src/engine/hand";
import { createRng, mixSeed } from "../../src/engine/rng";
import { bestDiscard } from "../../src/ai/heuristic";
import { OUTCOME_POINTS, type RolloutOptions, rollout } from "../../src/ai/rollout";
import { sampleDeals } from "../../src/ai/sampler";
import { prepare, samplingFor } from "../../src/lab/evaluate";
import type { BatchItem } from "./batch";

const round4 = (x: number) => Math.round(x * 1e4) / 1e4;

/**
 * What the dealer is taken to have thrown away.
 *
 * Once the dealer has picked up, the sampler fills the discard with any
 * unseen card, however unlikely (the ace of trump included), so in the
 * deals a play is judged on the opposing dealer holds a worse hand than
 * a dealer would. This counts how often, and plays a listed position out
 * both on the sampler's deals and on the same deals with the discard
 * chosen again from the dealer's six cards by the bots' own rule:
 *
 *   node scripts/lab/run.mjs scripts/lab/discard.ts check spec=questions id=q13 deals=10000 seed=7 out=scripts/lab/results/discard.json
 *
 * Choosing again is exact for the bidding: the bids are weighed by the five
 * cards the dealer was dealt, which stay as they were.
 */
export async function check({ spec, id, deals = 2000, seed = 1, out }: { spec: string; id: string; deals?: number; seed?: number; out?: string }): Promise<void> {
  const items = ((await import("./specs")) as unknown as Record<string, readonly BatchItem[]>)[spec] ?? [];
  const item = items.find((i) => i.id.startsWith(id));
  if (!item) throw new Error(`Nothing called ${id} in ${spec}`);
  const job = prepare(item.position, { ...item.options, seed });
  const { view } = job.valid;
  const trump = view.trump;
  if (!trump || !view.pickedUp || view.dealer === view.seat) throw new Error("The question only comes up when another player has picked up");
  const sampling = samplingFor(job.valid);
  const options: Omit<RolloutOptions, "deals"> = { playerSamples: 16, bidSamples: 16, discardSamples: 0, exactTricks: 2, seed, sampling, ownLaterBids: "bot", table: job.valid.table };
  const drawn: HandState[] = [];
  for (let k = 0; drawn.length < deals; k++) drawn.push(...sampleDeals(view, 8, createRng(mixSeed(seed, k + 1)), sampling));

  const again = drawn.map((deal) => {
    const six = [...deal.hands[deal.dealer]!, deal.discarded!];
    const thrown = bestDiscard(six, trump);
    return { ...deal, discarded: thrown, hands: deal.hands.map((h, s) => (s === deal.dealer ? six.filter((c) => !cardEquals(c, thrown)) : h)) };
  });
  const isTrump = (s: HandState) => effectiveSuit(s.discarded!, trump) === trump;
  const share = (list: readonly HandState[], test: (s: HandState) => boolean) => list.filter(test).length / list.length;
  const team = teamOf(view.seat);
  const stat = (list: readonly number[]) => {
    const mean = list.reduce((a, b) => a + b, 0) / list.length;
    return { mean: round4(mean), error: round4(Math.sqrt(list.reduce((a, b) => a + (b - mean) ** 2, 0) / (list.length - 1) / list.length)) };
  };
  const read = (list: readonly HandState[]) => {
    const points = job.actions.map((action, i) => (job.played[i] ? list.map((deal, d) => OUTCOME_POINTS[rollout(applyAction(deal, action), team, options, mixSeed(seed, 7919 * (d + 1)), new Map())]!) : []));
    const means = points.map((p) => (p.length ? stat(p).mean : -Infinity));
    const top = points[means.indexOf(Math.max(...means))]!;
    return {
      discardIsTrump: round4(share(list, isTrump)),
      discardIsOffAce: round4(share(list, (s) => s.discarded!.rank === "A" && !isTrump(s))),
      dealersTrumps: round4(list.reduce((n, s) => n + s.hands[s.dealer]!.filter((c) => effectiveSuit(c, trump) === trump).length, 0) / list.length),
      options: job.actions.flatMap((action, i) => (points[i]!.length ? [{ action, points: stat(points[i]!), behindBest: stat(points[i]!.map((x, d) => top[d]! - x)) }] : [])),
    };
  };
  const result = { id: item.id, title: item.title, deals, seed, asSampled: read(drawn), chosenAgain: read(again) };
  console.log(JSON.stringify(result, null, 1));
  if (out) writeFileSync(out, JSON.stringify(result, null, 1) + "\n");
}
