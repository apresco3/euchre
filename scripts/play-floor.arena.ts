import { it } from "vitest";
import { type Seat, applyAction, dealHand } from "../src/engine/hand";
import { deckFor } from "../src/engine/match";
import { mixSeed } from "../src/engine/rng";
import { PLAY_MODELS, type PlayContext, classifyPlay, playLikelihood } from "../src/ai/playmodel";
import { botFromSpec, env, selected } from "./lib";

/**
 * Checks how well a play model fits a bot: lets WHO play random deals and
 * finds the `floor` (the share of plays taken to say nothing) under which
 * the plays it really made are likeliest when read with MODEL (expert,
 * strong or casual; default expert). A model that fits its bot wants a
 * floor near 0; one counted from another kind of player wants more.
 *
 *   RUN=play-floor WHO=casual MODEL=casual SEEDS=1500 npm run arena
 */
it.runIf(selected("play-floor"))("fit the play-reading floor for a level", () => {
  const bot = botFromSpec(env.WHO ?? "strong");
  const first = Number(env.FIRST_SEED ?? 1);
  const seeds = Number(env.SEEDS ?? 1500);
  const model = PLAY_MODELS[(env.MODEL ?? "expert") as keyof typeof PLAY_MODELS];
  const floors = Array.from({ length: 21 }, (_, i) => i / 20);
  const ll = floors.map(() => 0);
  let n = 0;
  for (let seed = first; seed < first + seeds; seed++) {
    let s = dealHand(deckFor(seed, 9191), (seed % 4) as Seat);
    for (let k = 0; s.phase !== "done"; k++) {
      const action = bot.act(s, mixSeed(seed, k));
      if (action.type === "play") {
        const hand = s.hands[s.turn]!;
        const ctx: PlayContext = { trump: s.trump!, seat: s.turn, maker: s.maker!, prior: s.trick!.plays, players: s.sittingOut === null ? 4 : 3, trickNumber: s.tricks.length };
        if (classifyPlay(hand, action.card, ctx)) {
          n++;
          floors.forEach((f, i) => (ll[i]! += Math.log(Math.max(1e-9, playLikelihood(hand, action.card, ctx, f, undefined, model)))));
        }
      }
      s = applyAction(s, action);
    }
  }
  const best = ll.indexOf(Math.max(...ll));
  console.log(`${bot.name}: ${n} plays; likeliest floor ${floors[best]}; log-likelihood per play by floor: ${floors.map((f, i) => `${f}: ${(ll[i]! / n).toFixed(4)}`).join(", ")}`);
});
