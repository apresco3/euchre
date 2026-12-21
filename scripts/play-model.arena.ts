import { it } from "vitest";
import { type Seat, applyAction, dealHand } from "../src/engine/hand";
import { deckFor } from "../src/engine/match";
import { mixSeed } from "../src/engine/rng";
import { classifyPlay } from "../src/ai/playmodel";
import { botFromSpec, env, selected } from "./lib";

/**
 * Fits PLAY_MODEL in src/ai/playmodel.ts: lets the table bots play random
 * deals and counts, for each situation a card is played in, how often each
 * kind of play is made.
 *
 *   RUN=play-model SHARDS=9 SEEDS=300 sh scripts/shards.sh
 *
 * prints the table to paste in (or `RUN=play-model npm run arena` for one
 * process's counts). WHO picks the bot (default expert). The bots read
 * each other's plays with this table, so fit, paste and fit once more.
 */
it.runIf(selected("play-model"))("count how the bots play", () => {
  const bot = botFromSpec(env.WHO ?? "expert");
  const first = Number(env.FIRST_SEED ?? 1);
  const seeds = Number(env.SEEDS ?? 200);
  const counts: Record<string, Record<string, number>> = {};
  for (let seed = first; seed < first + seeds; seed++) {
    let s = dealHand(deckFor(seed, 9191), (seed % 4) as Seat);
    for (let k = 0; s.phase !== "done"; k++) {
      const action = bot.act(s, mixSeed(seed, k));
      if (action.type === "play") {
        const play = classifyPlay(s.hands[s.turn]!, action.card, {
          trump: s.trump!,
          seat: s.turn,
          maker: s.maker!,
          prior: s.trick!.plays,
          players: s.sittingOut === null ? 4 : 3,
          trickNumber: s.tricks.length,
        });
        if (play) {
          const row = (counts[play.key] ??= {});
          row[play.kind] = (row[play.kind] ?? 0) + 1;
        }
      }
      s = applyAction(s, action);
    }
  }
  console.log(`RESULT ${JSON.stringify({ counts })}`);
});
