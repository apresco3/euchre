import { it } from "vitest";
import { type Action, type HandState, type Seat, applyAction, dealHand, teamOf } from "../src/engine/hand";
import { deckFor } from "../src/engine/match";
import { createRng, mixSeed } from "../src/engine/rng";
import { observe } from "../src/engine/view";
import { bidPosition } from "../src/ai/heuristic";
import { REVIEW_SAMPLING } from "../src/ai/rollout";
import { sampleDeals } from "../src/ai/sampler";
import { BOT_LEVELS, chooseAction } from "../src/ai/search";
import { botFromSpec, env, playHand, selected } from "./lib";

/**
 * Measures how much the bots' face-up search flatters a call, seat by seat,
 * to set the margins a call has to clear (CALL_MARGINS in search.ts).
 *
 * Random deals are bid by the table bots until a bid comes up where the
 * search has calling within reach of passing. There the hidden cards are
 * dealt DEALS ways (default 40) from the bidder's point of view and each
 * deal is played out twice by the bots, after the call and after the pass.
 * What the search said (call minus pass) is printed beside what happened,
 * one ROW per spot; `node scripts/margin-fit.mjs` over the output gives,
 * for each round and seat, the search edge at which calling breaks even.
 * Going alone against calling with partner is measured the same way.
 *
 *   RUN=margin-fit SEEDS=300 npm run arena
 */
it.runIf(selected("margin-fit"))("how much the face-up search flatters a call", () => {
  const first = Number(env.FIRST_SEED ?? 1);
  const seeds = Number(env.SEEDS ?? 100);
  const deals = Number(env.DEALS ?? 40);
  const table = botFromSpec(env.WHO ?? "expert");
  const players = botFromSpec(env.PLAYERS ?? '{"samples":32}');
  for (let seed = first; seed < first + seeds; seed++) {
    let s = dealHand(deckFor(seed, 606), (seed % 4) as Seat);
    for (let k = 0; s.phase === "bid1" || s.phase === "bid2"; k++) {
      const view = observe(s, s.turn);
      const { values } = chooseAction(view, { ...BOT_LEVELS.expert, seed: mixSeed(seed, k) });
      const pass = values.find((v) => v.action.type === "pass");
      const isAlone = (a: Action) => (a.type === "orderUp" || a.type === "callTrump") && a.alone;
      const withPartner = values.filter((v) => v.action.type !== "pass" && !isAlone(v.action)).sort((a, b) => b.value - a.value)[0]!;
      const alone = values.find((v) => isAlone(v.action) && (v.action.type !== "callTrump" || (withPartner.action.type === "callTrump" && v.action.suit === withPartner.action.suit)))!;
      const round = s.phase === "bid1" ? 1 : 2;
      const position = bidPosition(s.turn, s.dealer);
      const edge = pass ? withPartner.value - pass.value : NaN;
      const aloneEdge = alone.value - withPartner.value;
      const closeCall = pass !== undefined && edge > -0.5 && edge < 1.0;
      const closeAlone = (!pass || edge > 0) && aloneEdge > -0.6 && aloneEdge < 0.9;
      if (closeCall || closeAlone) {
        const seat = s.turn;
        const team = teamOf(seat);
        const options: Action[] = [withPartner.action, ...(closeCall ? [pass!.action] : []), ...(closeAlone ? [alone.action] : [])];
        const sums = options.map(() => 0);
        const hidden = sampleDeals(view, deals, createRng(mixSeed(seed, 99)), REVIEW_SAMPLING);
        const per: number[][] = options.map(() => []);
        hidden.forEach((deal: HandState, d) => {
          options.forEach((option, i) => {
            const { points } = playHand(applyAction(deal, option), () => players, mixSeed(seed, 1000 + d));
            const mine = team === 0 ? points : -points;
            sums[i]! += mine;
            per[i]!.push(mine);
          });
        });
        const diff = (i: number) => {
          const xs = per[i]!.map((x, d) => per[0]![d]! - x);
          const m = xs.reduce((a, b) => a + b, 0) / xs.length;
          const v = xs.reduce((a, x) => a + (x - m) ** 2, 0) / (xs.length - 1);
          return { mean: +m.toFixed(3), se: +Math.sqrt(v / xs.length).toFixed(3) };
        };
        const row: Record<string, unknown> = { seed, round, position, stuck: !pass };
        if (closeCall) row.call = { search: +edge.toFixed(3), ...diff(1) };
        if (closeAlone) {
          const i = closeCall ? 2 : 1;
          const d = diff(i);
          row.alone = { search: +aloneEdge.toFixed(3), mean: -d.mean, se: d.se };
        }
        console.log(`ROW ${JSON.stringify(row)}`);
        break;
      }
      s = applyAction(s, table.act(s, mixSeed(seed, k)));
    }
  }
});
