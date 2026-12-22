import { parseCard } from "../../src/engine/cards";
import { evaluatePosition, prepare, samplePlayouts, replayPlayout } from "../../src/lab/evaluate";
import type { LabPosition } from "../../src/lab/position";

const cards = (s: string) => s.split(" ").map(parseCard);

/** A quick look at one position: `node scripts/lab/run.mjs scripts/lab/try.ts go deals=64 strength=fast`. */
export function go({ deals = 64, strength = "fast", place = 1, hand = "JS AS 9H 9D 10C", up = "9S", round = 1, us = 0, them = 0, seed = 1, samples = 0 }: { deals?: number; strength?: "fast" | "full"; place?: number; hand?: string; up?: string; round?: number; us?: number; them?: number; seed?: number; samples?: number }): void {
  const position: LabPosition = { position: place as 1, upcard: parseCard(up), hand: cards(hand.replaceAll(",", " ")), round: round as 1, score: [us, them] };
  const t = performance.now();
  const r = evaluatePosition(position, { seed, deals, strength });
  const ms = performance.now() - t;
  console.log(`${r.deals} deals (worth ${r.effectiveDeals}), ${r.candidates} candidates, ${(ms / r.deals).toFixed(0)} ms a deal for ${r.options.length} options, win before ${r.winBefore.toFixed(3)}`);
  for (const o of r.options) console.log(`  ${JSON.stringify(o.action)}: ${o.points.mean.toFixed(3)} ±${o.points.error.toFixed(3)} points, win ${(100 * o.win.mean).toFixed(1)}% ±${(100 * o.win.error).toFixed(1)}; we call ${(100 * o.weCall).toFixed(0)}% (euchred ${(100 * o.whenWeCall.euchred).toFixed(0)}%), they call ${(100 * o.theyCall).toFixed(0)}% (euchred ${(100 * o.whenTheyCall.euchred).toFixed(0)}%)`);
  for (const c of r.againstBest) console.log(`  best vs ${c.second}: ${c.points.mean.toFixed(3)} ±${c.points.error.toFixed(3)} points (${c.points.verdict}), win ${(100 * c.win.mean).toFixed(1)} ±${(100 * c.win.error).toFixed(1)} (${c.win.verdict})`);
  if (samples) {
    const job = prepare(position, { seed, strength });
    for (const s of samplePlayouts(job, r.bestByWin, samples)) {
      const states = replayPlayout(s);
      console.log(`  sample: ${s.outcome} (${(100 * s.share).toFixed(0)}%), ${s.points} points, ${s.log.length} moves, replays to ${states[states.length - 1]!.phase}`);
    }
  }
}
