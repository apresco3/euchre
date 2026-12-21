import { it } from "vitest";
import { SUITS } from "../src/engine/cards";
import { type Seat, applyAction, dealHand } from "../src/engine/hand";
import { deckFor } from "../src/engine/match";
import { observe } from "../src/engine/view";
import { BOT_BIDDING, BOT_BIDDING_BY_SUIT, bidPosition, bidStrength, nextSuit } from "../src/ai/heuristic";
import { BOT_LEVELS, type BotLevel, chooseAction } from "../src/ai/search";
import { env, selected } from "./lib";

/**
 * Fits BOT_BIDDING in src/ai/heuristic.ts: deals random hands, lets the
 * table's search bots bid them, and for each round and position finds the
 * hand strength at which a bot is as likely to call as to pass.
 *
 *   RUN=bid-model npm run arena
 *
 * Also fits BOT_BIDDING_BY_SUIT, the round-2 summary that treats "next"
 * (the suit of the turned-down card's colour) apart from the other two;
 * that one wants a few thousand deals (SEEDS=4000) to be steady.
 *
 * SEEDS sets the number of deals (default 600), FIRST_SEED the first one.
 * Copy the printed numbers into BOT_BIDDING when the bots' bidding changes.
 * The bots themselves use these numbers to guess later bids, so fit, paste
 * and fit once more to let them settle.
 */

interface Row {
  readonly round: 1 | 2;
  readonly position: number;
  readonly strength: number;
  readonly called: boolean;
  readonly alone: boolean;
  /** Round 2: strength in the next suit, and in the better of the other two. */
  readonly next: number;
  readonly cross: number;
}

/** The same fit with one more number: what being the next suit adds to a suit's strength. */
function fitBySuit(rows: readonly Row[]): { call: number; soft: number; next: number; gain: number } {
  const likelihood = (call: number, soft: number, next: number) => {
    let ll = 0;
    for (const r of rows) {
      const p = Math.min(1 - 1e-6, Math.max(1e-6, 1 / (1 + Math.exp(-(Math.max(r.next + next, r.cross) - call) / soft))));
      ll += Math.log(r.called ? p : 1 - p);
    }
    return ll / rows.length;
  };
  let best = { call: 0, soft: 1, next: 0, ll: -Infinity };
  let plain = -Infinity;
  for (let call = 2.5; call <= 7; call += 0.1) {
    for (let soft = 0.3; soft <= 2; soft += 0.1) {
      plain = Math.max(plain, likelihood(call, soft, 0));
      for (let next = -3; next <= 3; next += 0.25) {
        const ll = likelihood(call, soft, next);
        if (ll > best.ll) best = { call, soft, next, ll };
      }
    }
  }
  return { call: +best.call.toFixed(1), soft: +best.soft.toFixed(1), next: best.next, gain: best.ll - plain };
}

/** Maximum-likelihood logistic cut-off and softness by grid search. */
function fit(rows: readonly { strength: number; yes: boolean }[]): { call: number; soft: number } {
  let best = { call: 0, soft: 1, ll: -Infinity };
  for (let call = 3; call <= 9; call += 0.1) {
    for (let soft = 0.3; soft <= 2; soft += 0.1) {
      let ll = 0;
      for (const r of rows) {
        const p = Math.min(1 - 1e-6, Math.max(1e-6, 1 / (1 + Math.exp(-(r.strength - call) / soft))));
        ll += Math.log(r.yes ? p : 1 - p);
      }
      if (ll > best.ll) best = { call, soft, ll };
    }
  }
  return { call: +best.call.toFixed(1), soft: +best.soft.toFixed(1) };
}

it.runIf(selected("bid-model"))("fit the bots' bidding cut-offs", () => {
  const first = Number(env.FIRST_SEED ?? 1);
  const seeds = Number(env.SEEDS ?? 600);
  // WHO=strong fits the Strong bots' bidding instead (the review reads them with the Expert numbers, softened).
  const level = (env.WHO ?? "expert") as BotLevel;
  const rows: Row[] = [];
  for (let seed = first; seed < first + seeds; seed++) {
    let s = dealHand(deckFor(seed, 77), (seed % 4) as Seat);
    for (let k = 0; s.phase === "bid1" || s.phase === "bid2"; k++) {
      const view = observe(s, s.turn);
      const round = s.phase === "bid1" ? 1 : 2;
      const suits = round === 1 ? [s.upcard.suit] : SUITS.filter((x) => x !== s.upcard.suit);
      const strength = Math.max(...suits.map((suit) => bidStrength(view.hand, suit, { seat: s.turn, dealer: s.dealer, upcard: s.upcard, round })));
      const { action } = chooseAction(view, { ...BOT_LEVELS[level], seed: seed * 31 + k });
      const stuck = round === 2 && s.turn === s.dealer && s.rules.stickTheDealer;
      const alone = (action.type === "orderUp" || action.type === "callTrump") && action.alone;
      const of = (suit: (typeof SUITS)[number]) => bidStrength(view.hand, suit, { seat: s.turn, dealer: s.dealer, upcard: s.upcard, round });
      const next = round === 2 ? of(nextSuit(s.upcard.suit)) : 0;
      const cross = round === 2 ? Math.max(...suits.filter((x) => x !== nextSuit(s.upcard.suit)).map(of)) : 0;
      if (!stuck) rows.push({ round, position: bidPosition(s.turn, s.dealer), strength, called: action.type !== "pass", alone, next, cross });
      s = applyAction(s, action);
    }
  }
  for (const round of [1, 2] as const) {
    for (let position = 0; position < 4; position++) {
      const here = rows.filter((r) => r.round === round && r.position === position);
      if (here.length < 20) continue;
      const calls = here.filter((r) => r.called).map((r) => r.strength).sort((a, b) => a - b);
      const now = (round === 1 ? BOT_BIDDING.round1 : BOT_BIDDING.round2)[position]!;
      const { call, soft } = fit(here.map((r) => ({ strength: r.strength, yes: r.called })));
      console.log(
        `round ${round} position ${position}: ${here.length} bids, ${calls.length} calls; fit { call: ${call}, soft: ${soft}, floor: ${(calls[0] ?? call).toFixed(1)} }` +
          ` (now call ${now.call}, soft ${now.soft}, floor ${now.floor})`,
      );
    }
  }
  for (let position = 0; position < 4; position++) {
    const here = rows.filter((r) => r.round === 2 && r.position === position);
    if (here.length < 20) continue;
    const now = BOT_BIDDING_BY_SUIT[position]!;
    const { call, soft, next, gain } = fitBySuit(here);
    console.log(
      `round 2 by suit, position ${position}: ${here.length} bids; fit { call: ${call}, soft: ${soft}, next: ${next} }, log-likelihood per bid ${gain.toFixed(3)} better than one cut-off for every suit` +
        ` (now call ${now.call}, soft ${now.soft}, next ${now.next})`,
    );
  }
  const calls = rows.filter((r) => r.called);
  const alone = fit(calls.map((r) => ({ strength: r.strength, yes: r.alone })));
  const weakest = Math.min(...calls.filter((r) => r.alone).map((r) => r.strength));
  console.log(`alone: ${calls.filter((r) => r.alone).length} of ${calls.length} calls; fit alone ${alone.call}, aloneSoft ${alone.soft}, weakest ${weakest.toFixed(1)} (now ${BOT_BIDDING.alone}, ${BOT_BIDDING.aloneSoft})`);
});
