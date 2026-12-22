import { type Card, parseCard } from "../../src/engine/cards";
import { type HandState, type Seat, applyAction, dealHand, legalActions } from "../../src/engine/hand";
import { deckFor } from "../../src/engine/match";
import { handWith } from "../../src/engine/testing";
import { observe } from "../../src/engine/view";
import { heuristicAction } from "../../src/ai/heuristic";
import { DEFAULT_ANALYSIS, reviewDecision } from "../../src/analysis/analyze";

/**
 * What the extra deals for a doubtful flag (AnalysisOptions.maxDoubtSamples) buy, and cost:
 *
 *   node scripts/lab/run.mjs scripts/score/doubt.ts spot seeds=24 cap=800
 *   node scripts/lab/run.mjs scripts/score/doubt.ts hands from=1 hands=40 cap=800 truth=3000
 *
 * `spot` grades one disputed lead (K♣ from JH 10D KC QC KH, diamonds trump), worth the same as the
 * best to about 0.04, over many seeds. `hands` grades the rule-based player's plays, and settles
 * each one flagged by the usual cap or by `cap` with `truth` deals of another seed.
 */
export function spot({ seeds = 24, cap = 800 }: { seeds?: number; cap?: number }): void {
  let s: HandState = handWith({ dealer: 3, hands: ["JH 10D KC QC KH", "9C 10C 9S 10S QS", "AS KS JS AC 9H", "JC AD QD 9D KD"], upcard: "AH", kitty: "JD 10H QH" });
  for (let i = 0; i < 4; i++) s = applyAction(s, { type: "pass" });
  s = applyAction(s, { type: "callTrump", suit: "diamonds", alone: false });
  const card: Card = parseCard("KC");
  const grades: Record<string, number> = {};
  let deals = 0;
  for (let seed = 1; seed <= seeds; seed++) {
    const r = reviewDecision(s, { type: "play", card }, s.log.length, { ...DEFAULT_ANALYSIS, maxDoubtSamples: cap }, seed * 7919);
    grades[r.grade] = (grades[r.grade] ?? 0) + 1;
    deals += r.deals ?? 0;
  }
  console.log(JSON.stringify({ cap, seeds, grades, dealsEach: Math.round(deals / seeds) }));
}

const FLAGGED = new Set(["inaccuracy", "mistake", "blunder"]);

export function hands({ from = 1, hands: n = 40, cap = 800, truth = 3000 }: { from?: number; hands?: number; cap?: number; truth?: number }): void {
  const time = { usual: 0, more: 0 };
  let plays = 0;
  for (let seed = from; seed < from + n; seed++) {
    let s = dealHand(deckFor(seed, 1), (seed % 4) as Seat);
    while (s.phase !== "done") {
      const action = heuristicAction(observe(s, s.turn));
      if (s.turn === 0 && (action.type === "play" || action.type === "discard") && legalActions(s).length > 1) {
        plays++;
        const at = (options: object, key: number) => reviewDecision(s, action, s.log.length, { ...DEFAULT_ANALYSIS, ...options }, key);
        let t = performance.now();
        const usual = at({ maxDoubtSamples: 160 }, seed * 7919 + s.log.length);
        time.usual += performance.now() - t;
        t = performance.now();
        const more = at({ maxDoubtSamples: cap }, seed * 7919 + s.log.length);
        time.more += performance.now() - t;
        if (FLAGGED.has(usual.grade) || FLAGGED.has(more.grade)) {
          const real = at({ samples: truth, maxSamples: truth, maxDoubtSamples: truth }, seed * 104729 + 1);
          console.log(JSON.stringify({ seed, step: s.log.length, usual: usual.grade, more: more.grade, deals: more.deals, truth: +real.loss.toFixed(3), error: +(real.lossError ?? 0).toFixed(3) }));
        }
      }
      s = applyAction(s, action);
    }
  }
  console.log(JSON.stringify({ plays, usualMs: Math.round(time.usual), moreMs: Math.round(time.more) }));
}
