import { it } from "vitest";
import { type Action, type HandState, legalActions, teamOf } from "../src/engine/hand";
import { applyMatchAction, createMatch, nextHand } from "../src/engine/match";
import { createRng, mixSeed } from "../src/engine/rng";
import { observe } from "../src/engine/view";
import { heuristicAction } from "../src/ai/heuristic";
import { chooseAction } from "../src/ai/search";

type Bot = { name: string; act: (hand: HandState, salt: number) => Action };

const randomBot: Bot = {
  name: "random",
  act: (hand, salt) => {
    const legal = legalActions(hand);
    return legal[Math.floor(createRng(salt)() * legal.length)]!;
  },
};
const heuristicBot: Bot = { name: "rules", act: (hand) => heuristicAction(observe(hand, hand.turn)) };
const searchBot = (samples: number): Bot => ({
  name: `search${samples}`,
  act: (hand, salt) => chooseAction(observe(hand, hand.turn), { samples, seed: salt }).action,
});

/**
 * Plays duplicate-style pairs: each seed is played twice with the teams
 * swapped, so luck of the cards cancels out.
 */
function arena(a: Bot, b: Bot, seeds: number) {
  let winsA = 0;
  let pointsA = 0;
  let hands = 0;
  const start = performance.now();
  for (let seed = 1; seed <= seeds; seed++) {
    for (const aTeam of [0, 1] as const) {
      let match = createMatch({ seed });
      let salt = 0;
      while (true) {
        if (match.hand.phase === "done") {
          hands++;
          const r = match.hand.result!;
          if (r.kind === "played") pointsA += r.scoringTeam === aTeam ? r.points : -r.points;
          if (match.winner !== null) break;
          match = nextHand(match);
          continue;
        }
        const bot = teamOf(match.hand.turn) === aTeam ? a : b;
        match = applyMatchAction(match, bot.act(match.hand, mixSeed(seed * 2 + aTeam, salt++)));
      }
      if (match.winner === aTeam) winsA++;
    }
  }
  const games = seeds * 2;
  console.log(
    `${a.name} vs ${b.name}: won ${winsA}/${games} (${((100 * winsA) / games).toFixed(0)}%),` +
      ` ${(pointsA / hands).toFixed(2)} points per hand, ${((performance.now() - start) / 1000).toFixed(1)}s`,
  );
}

it("arena", () => {
  arena(heuristicBot, randomBot, 100);
  arena(searchBot(32), heuristicBot, 50);
  arena(searchBot(96), searchBot(32), 30);
});
