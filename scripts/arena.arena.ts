import { it } from "vitest";
import { type Bot, arena, env, legacyBot, selected, randomBot, report, rulesBot, searchBot } from "./lib";

/**
 * Bot-vs-bot duplicate matches. `npm run arena` runs the default set;
 * ARENA=name picks one matchup, SEEDS and FIRST_SEED size and shard it.
 */
const matchups: Record<string, () => [Bot, Bot, number]> = {
  rules: () => [rulesBot, randomBot, 100],
  search: () => [searchBot(32), rulesBot, 50],
  deals: () => [searchBot(96), searchBot(32), 30],
  // The current bot against the bot before tie-breaking and the call margin.
  legacy: () => [searchBot(96), legacyBot(96), 40],
  tiebreak: () => [searchBot(96, { callMargin: 0 }, "ties-only96"), legacyBot(96), 40],
  later: () => [searchBot(96), searchBot(96, { laterBids: "rules" }, "rules-later96"), 40],
  alone: () => [searchBot(96, { aloneMargin: 0.2 }, "alone-margin96"), searchBot(96), 40],
  margin0: () => [searchBot(96, { callMargin: 0 }, "margin0-96"), searchBot(96, { callMargin: 0.25 }, "margin25-96"), 40],
  margin5: () => [searchBot(96, { callMargin: 0.5 }, "margin50-96"), searchBot(96, { callMargin: 0.25 }, "margin25-96"), 40],
  margin: () => [searchBot(96), searchBot(96, { callMargin: 0 }, "no-margin96"), 40],
};

it.runIf(selected("bots", true))("arena", () => {
  const names = env.ARENA ? env.ARENA.split(",") : ["rules", "search", "deals", "legacy"];
  for (const name of names) {
    const [a, b, seeds] = matchups[name]!();
    console.log(report(a, b, arena(a, b, Number(env.SEEDS ?? seeds), Number(env.FIRST_SEED ?? 1))));
  }
});
