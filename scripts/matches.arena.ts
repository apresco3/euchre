import { it } from "vitest";
import { teamOf } from "../src/engine/hand";
import { botFromSpec, env, playMatch, selected } from "./lib";

/**
 * Whole matches between two bots, with error bars: each seed is played
 * twice with the teams swapped, and the spread is taken over those pairs.
 *
 *   RUN=matches A=expert B=strong SHARDS=9 SEEDS=14 sh scripts/shards.sh
 *
 * A and B are bot specs (see botFromSpec in lib.ts). For a small difference
 * in points per hand `RUN=duel` is far sharper; this one gives the win rate.
 */
it.runIf(selected("matches"))("duplicate matches", () => {
  const a = botFromSpec(env.A ?? "expert");
  const b = botFromSpec(env.B ?? "expert");
  const first = Number(env.FIRST_SEED ?? 1);
  const seeds = Number(env.SEEDS ?? 20);
  const t = { a: a.name, b: b.name, games: 0, wins: 0, hands: 0, points: 0, pairs: 0, pairSquares: 0, pairPoints: 0, pairPointSquares: 0, calls: 0, euchred: 0, loners: 0, lonerMarches: 0, seconds: 0 };
  const start = performance.now();
  for (let seed = first; seed < first + seeds; seed++) {
    let pairWins = 0;
    let pairPoints = 0;
    for (const aTeam of [0, 1] as const) {
      const match = playMatch(seed, (seat) => (teamOf(seat) === aTeam ? a : b), seed * 2 + aTeam);
      t.games++;
      if (match.winner === aTeam) pairWins++;
      for (const hand of [...match.history, match.hand]) {
        t.hands++;
        const r = hand.result!;
        if (r.kind !== "played") continue;
        pairPoints += r.scoringTeam === aTeam ? r.points : -r.points;
        if (r.makers !== aTeam) continue;
        t.calls++;
        if (r.makerTricks < 3) t.euchred++;
        if (r.alone) {
          t.loners++;
          if (r.makerTricks === 5) t.lonerMarches++;
        }
      }
    }
    t.pairs++;
    t.wins += pairWins;
    t.pairSquares += pairWins * pairWins;
    t.points += pairPoints;
    t.pairPoints += pairPoints;
    t.pairPointSquares += pairPoints * pairPoints;
  }
  t.seconds = Math.round((performance.now() - start) / 1000);
  console.log(`RESULT ${JSON.stringify(t)}`);
});
