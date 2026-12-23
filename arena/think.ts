import { botMove } from "../src/ai/botMove";
import { heuristicAction } from "../src/ai/heuristic";
import { BOT_LEVELS } from "../src/ai/search";
import { type Action, actionEquals, partnerOf, playableCards } from "../src/engine/hand";
import type { PlayerView } from "../src/engine/view";
import { SUITS } from "../src/engine/cards";
import type { Decision } from "./protocol";

/** Everything the seat may do, from what it can see. */
export function legalFor(view: PlayerView): Action[] {
  switch (view.phase) {
    case "bid1":
      return [{ type: "pass" }, { type: "orderUp", alone: false }, { type: "orderUp", alone: true }];
    case "bid2": {
      const calls = SUITS.filter((suit) => suit !== view.upcard.suit).flatMap((suit): Action[] => [{ type: "callTrump", suit, alone: false }, { type: "callTrump", suit, alone: true }]);
      return view.rules.stickTheDealer && view.seat === view.dealer ? calls : [{ type: "pass" }, ...calls];
    }
    case "discard":
      return view.hand.map((card) => ({ type: "discard", card }));
    default:
      return playableCards(view.hand, view.trick!, view.trump!).map((card) => ({ type: "play", card }));
  }
}

/** The same decision always gets the same seed, so what the bot did can be asked again. */
function seedOf(d: Decision): number {
  let h = 0x811c9dc5;
  for (const c of `${d.game}/${d.handNumber}/${d.view.phase}/${d.view.hand.length}`) h = Math.imul(h ^ c.charCodeAt(0), 0x01000193) >>> 0;
  return h;
}

/**
 * The Expert bot's move, on `effort` times its usual number of deals (0: by rule, at once). Always a
 * legal one: an answer that isn't costs a violation, and two of those the game.
 */
export function think(d: Decision, effort: number): Action {
  const { view } = d;
  const legal = legalFor(view);
  if (legal.length === 1) return legal[0]!;
  const allowed = (a: Action) => legal.some((l) => actionEquals(l, a));
  const byRule = () => {
    try {
      const a = heuristicAction(view);
      return allowed(a) ? a : legal[0]!;
    } catch {
      return legal[0]!;
    }
  };
  let move: Action;
  if (effort <= 0) move = byRule();
  else {
    const { samples, bidSamples, ...expert } = BOT_LEVELS.expert;
    const deals = (n: number) => Math.max(8, Math.round(n * effort));
    try {
      move = botMove(view, { ...expert, samples: deals(samples), bidSamples: deals(bidSamples), seed: seedOf(d), ...(d.scores ? { scores: d.scores } : {}) }).action;
      if (!allowed(move)) move = byRule();
    } catch {
      move = byRule();
    }
  }
  if (d.canadian && move.type === "orderUp" && view.seat === partnerOf(view.dealer)) return { type: "orderUp", alone: true };
  return move;
}
