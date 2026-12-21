import { it } from "vitest";
import { DEFAULT_ANALYSIS, GRADE_LABELS, type Grade, accuracyFor, analyzeMatch } from "../src/analysis/analyze";
import type { BotLevel } from "../src/ai/search";
import { type Bot, env, levelBot, playMatch, randomBot, rulesBot, selected } from "./lib";

/**
 * Calibrates the accuracy score: South is played by random legal moves, the
 * rule-based bot or the table's search bot (the other three seats are
 * always search bots), and each game is put through the review.
 *
 *   RUN=accuracy npm run arena
 *
 * WHO=random,rules,search,casual,strong picks the players, GAMES the games
 * each (default 2), FIRST_SEED the first match seed. TABLE=casual|strong
 * seats bots of that level at the other three seats and tells the review
 * so (AnalysisOptions.level); left out, they are Experts and the review is
 * not told, as the app runs it when no level is passed. Prints accuracy, points given up
 * per decision, grade counts and how long the review took per hand.
 */
const PLAYERS: Record<string, Bot> = { random: randomBot, rules: rulesBot, search: levelBot("expert"), casual: levelBot("casual"), strong: levelBot("strong") };

it.runIf(selected("accuracy"))("accuracy of random, rule-based and search play", () => {
  const level = env.TABLE as BotLevel | undefined;
  const table = levelBot(level ?? "expert");
  const games = Number(env.GAMES ?? 2);
  const first = Number(env.FIRST_SEED ?? 1);
  for (const who of (env.WHO ?? "random,rules,search").split(",")) {
    const south = PLAYERS[who]!;
    const losses: number[] = [];
    const counts: Partial<Record<Grade, number>> = {};
    let hands = 0;
    let seconds = 0;
    let deals = 0;
    for (let seed = first; seed < first + games; seed++) {
      const match = playMatch(seed, (seat) => (seat === 0 ? south : table));
      const start = performance.now();
      const review = analyzeMatch(match, 0, { ...DEFAULT_ANALYSIS, allSeats: false, ...(level ? { level } : {}) });
      seconds += (performance.now() - start) / 1000;
      hands += review.hands.length;
      for (const d of review.hands.flatMap((h) => h.decisions)) {
        counts[d.grade] = (counts[d.grade] ?? 0) + 1;
        if (d.grade === "forced") continue;
        losses.push(d.loss);
        deals += d.deals ?? 0;
      }
      console.log(`${who} seed ${seed}: accuracy ${review.accuracy.toFixed(1)}, gave up ${review.pointsLost.total.toFixed(2)} (bidding ${review.pointsLost.bidding.toFixed(2)}, play ${review.pointsLost.play.toFixed(2)}) over ${review.hands.length} hands`);
    }
    const accuracy = accuracyFor(losses.reduce((a, b) => a + b, 0) / losses.length);
    const grades = (Object.keys(GRADE_LABELS) as Grade[]).map((g) => `${g} ${counts[g] ?? 0}`).join(", ");
    console.log(
      `${who}: accuracy ${accuracy.toFixed(1)} over ${losses.length} decisions in ${games} games; ${(losses.reduce((a, b) => a + b, 0) / losses.length).toFixed(3)} points given up per decision; ` +
        `${grades}; ${(deals / losses.length).toFixed(0)} deals per decision; review took ${(seconds / hands).toFixed(1)} s per hand on one core`,
    );
    console.log(`LOSSES ${who} ${JSON.stringify(losses.map((l) => +l.toFixed(3)))}`);
  }
});
