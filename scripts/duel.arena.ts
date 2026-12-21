import { it } from "vitest";
import { type HandState, type Seat, dealHand, teamOf } from "../src/engine/hand";
import { deckFor } from "../src/engine/match";
import { botFromSpec, env, playHand, selected } from "./lib";

/**
 * Two bots on the same deals, for telling small differences apart: every
 * deal is played twice, once with bot A as South/North and once as
 * West/East, and A's edge on the deal is half the difference in hand
 * points. Luck of the cards cancels deal by deal, so the points-per-hand
 * edge comes with a much smaller error than whole matches give.
 *
 *   RUN=duel A=expert B='{"samples":96,"trust":"plain"}' SEEDS=400 npm run arena
 *
 * A and B are bot specs (see botFromSpec in lib.ts): a level name, "rules",
 * "random", or search options as JSON. SEEDS deals from FIRST_SEED. Prints a
 * RESULT line with the sums, so shards (scripts/shards.sh) can be added up.
 */

it.runIf(selected("duel"))("duplicate hands", () => {
  const a = botFromSpec(env.A ?? "expert");
  const b = botFromSpec(env.B ?? "expert");
  const first = Number(env.FIRST_SEED ?? 1);
  const seeds = Number(env.SEEDS ?? 200);
  let n = 0;
  let sum = 0;
  let squares = 0;
  let differ = 0;
  let aCalls = 0;
  let aEuchred = 0;
  let aLoners = 0;
  let bCalls = 0;
  let bEuchred = 0;
  let bLoners = 0;
  let playMs = 0;
  let playMoves = 0;
  let slowest = 0;
  const start = performance.now();
  for (let seed = first; seed < first + seeds; seed++) {
    const deal = dealHand(deckFor(seed, 4242), (seed % 4) as Seat);
    const tally = (end: HandState, aTeam: 0 | 1) => {
      const r = end.result!;
      if (r.kind !== "played") return;
      if (r.makers === aTeam) {
        aCalls++;
        if (r.makerTricks < 3) aEuchred++;
        if (r.alone) aLoners++;
      } else {
        bCalls++;
        if (r.makerTricks < 3) bEuchred++;
        if (r.alone) bLoners++;
      }
    };
    const ns = playHand(deal, (seat) => (teamOf(seat) === 0 ? a : b), seed * 2);
    const ew = playHand(deal, (seat) => (teamOf(seat) === 1 ? a : b), seed * 2 + 1);
    playMs += ns.ms + ew.ms;
    playMoves += ns.moves + ew.moves;
    slowest = Math.max(slowest, ns.slowest, ew.slowest);
    tally(ns.end, 0);
    tally(ew.end, 1);
    const edge = (ns.points - ew.points) / 2;
    n++;
    sum += edge;
    squares += edge * edge;
    if (edge !== 0) differ++;
  }
  const seconds = (performance.now() - start) / 1000;
  console.log(`RESULT ${JSON.stringify({ a: a.name, b: b.name, n, sum, squares, differ, aCalls, aEuchred, aLoners, bCalls, bEuchred, bLoners, playMs: Math.round(playMs), playMoves, slowest: +slowest.toFixed(0), seconds: +seconds.toFixed(0) })}`);
});
