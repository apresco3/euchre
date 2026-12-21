import { type Action, type HandState, type Seat, legalActions, teamOf } from "../src/engine/hand";
import { type MatchState, applyMatchAction, createMatch, nextHand } from "../src/engine/match";
import { createRng, mixSeed } from "../src/engine/rng";
import { observe } from "../src/engine/view";
import { heuristicAction } from "../src/ai/heuristic";
import { REVIEW_SAMPLING } from "../src/ai/rollout";
import type { SamplingOptions } from "../src/ai/sampler";
import { type SearchOptions, chooseAction, evaluateActions } from "../src/ai/search";

/** Shared helpers for the arena scripts: bots to pit against each other and duplicate matches. */

export interface Bot {
  readonly name: string;
  act(hand: HandState, salt: number): Action;
}

export const randomBot: Bot = {
  name: "random",
  act: (hand, salt) => {
    const legal = legalActions(hand);
    return legal[Math.floor(createRng(salt)() * legal.length)]!;
  },
};

export const rulesBot: Bot = { name: "rules", act: (hand) => heuristicAction(observe(hand, hand.turn)) };

export const searchBot = (samples: number, extra: Partial<SearchOptions> = {}, name = `search${samples}`): Bot => ({
  name,
  act: (hand, salt) => chooseAction(observe(hand, hand.turn), { samples, seed: salt, ...extra }).action,
});

/** The search bot as it was before tie-breaking and the call margin: the first top-valued option. */
export const legacyBot = (samples: number): Bot => ({
  name: `legacy${samples}`,
  act: (hand, salt) => {
    const values = evaluateActions(observe(hand, hand.turn), { samples, seed: salt });
    let best = values[0]!;
    for (const v of values) if (v.value > best.value + 1e-9) best = v;
    return best.action;
  },
});

export interface ArenaStats {
  games: number;
  wins: number;
  hands: number;
  points: number;
  /** Hands where A's team named trump, and how many of those were euchred. */
  calls: number;
  euchred: number;
  /** The same for calls from first seat (left of the dealer) in round 1. */
  firstSeatCalls: number;
  firstSeatEuchred: number;
  loners: number;
  lonerMarches: number;
  seconds: number;
}

/** Plays one match to the end; `botFor` picks who plays each seat. */
export function playMatch(seed: number, botFor: (seat: Seat) => Bot, saltBase = seed): MatchState {
  let match = createMatch({ seed });
  let salt = 0;
  while (true) {
    if (match.hand.phase === "done") {
      if (match.winner !== null) return match;
      match = nextHand(match);
      continue;
    }
    match = applyMatchAction(match, botFor(match.hand.turn).act(match.hand, mixSeed(saltBase, salt++)));
  }
}

/**
 * Plays duplicate-style pairs: each seed is played twice with the teams
 * swapped, so luck of the cards cancels out. Stats are for bot `a`.
 */
export function arena(a: Bot, b: Bot, seeds: number, firstSeed = 1): ArenaStats {
  const st: ArenaStats = { games: 0, wins: 0, hands: 0, points: 0, calls: 0, euchred: 0, firstSeatCalls: 0, firstSeatEuchred: 0, loners: 0, lonerMarches: 0, seconds: 0 };
  const start = performance.now();
  for (let seed = firstSeed; seed < firstSeed + seeds; seed++) {
    for (const aTeam of [0, 1] as const) {
      const match = playMatch(seed, (seat) => (teamOf(seat) === aTeam ? a : b), seed * 2 + aTeam);
      st.games++;
      if (match.winner === aTeam) st.wins++;
      for (const hand of [...match.history, match.hand]) {
        st.hands++;
        const r = hand.result!;
        if (r.kind !== "played") continue;
        st.points += r.scoringTeam === aTeam ? r.points : -r.points;
        if (r.makers !== aTeam) continue;
        st.calls++;
        const euchred = r.makerTricks < 3;
        if (euchred) st.euchred++;
        const call = hand.log.find((e) => e.action.type === "orderUp" || e.action.type === "callTrump")!;
        if (call.action.type === "orderUp" && call.seat === (hand.dealer + 1) % 4) {
          st.firstSeatCalls++;
          if (euchred) st.firstSeatEuchred++;
        }
        if (r.alone) {
          st.loners++;
          if (r.makerTricks === 5) st.lonerMarches++;
        }
      }
    }
  }
  st.seconds = (performance.now() - start) / 1000;
  return st;
}

export function report(a: Bot, b: Bot, st: ArenaStats): string {
  const pct = (n: number, d: number) => (d ? `${((100 * n) / d).toFixed(0)}%` : "-");
  return (
    `${a.name} vs ${b.name}: won ${st.wins}/${st.games} (${pct(st.wins, st.games)}), ${(st.points / st.hands).toFixed(3)} points/hand over ${st.hands} hands; ` +
    `${a.name} called ${pct(st.calls, st.hands)} of hands, euchred ${pct(st.euchred, st.calls)} of calls ` +
    `(first seat round 1: ${st.firstSeatEuchred}/${st.firstSeatCalls} = ${pct(st.firstSeatEuchred, st.firstSeatCalls)}), ` +
    `loners ${st.lonerMarches}/${st.loners} swept; ${st.seconds.toFixed(0)}s`
  );
}

declare const process: { env: Record<string, string | undefined> };
/** Environment variables, for sizing and sharding runs. */
export const env = process.env;

/** True when this script was asked for with RUN=name (or, for the default script, when nothing was). */
export const selected = (name: string, byDefault = false): boolean => (env.RUN ? env.RUN.split(",").includes(name) : byDefault);

/**
 * How the review draws its deals, with any part overridden for an experiment:
 * OVERSAMPLE, SPREAD, MAXOVER, FLOOR, BYSUIT=0|1. OVERSAMPLE=4 SPREAD=0 FLOOR=0 BYSUIT=0
 * is the review as it was before deals were spread out and round 2 was read suit by suit.
 */
export function samplingFromEnv(): SamplingOptions {
  return {
    oversample: Number(env.OVERSAMPLE ?? REVIEW_SAMPLING.oversample),
    spread: Number(env.SPREAD ?? REVIEW_SAMPLING.spread),
    maxOversample: Number(env.MAXOVER ?? REVIEW_SAMPLING.maxOversample),
    trust: { floor: Number(env.FLOOR ?? REVIEW_SAMPLING.trust!.floor), bySuit: env.BYSUIT ? env.BYSUIT === "1" : REVIEW_SAMPLING.trust!.bySuit },
  };
}

