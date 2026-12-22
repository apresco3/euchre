import { type Card, parseCard } from "../../src/engine/cards";
import type { Action } from "../../src/engine/hand";
import { evaluatePosition, prepare, samplePlayouts, replayPlayout } from "../../src/lab/evaluate";
import type { LabPosition } from "../../src/lab/position";
import type { BatchItem } from "./batch";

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

const SIGNS: Record<string, string> = { spades: "♠", hearts: "♥", clubs: "♣", diamonds: "♦" };
const short = (c: Card) => c.rank + SIGNS[c.suit]!;

/**
 * Typical playouts of each option of a listed position, written out bid by
 * bid and trick by trick, to check by eye that a result makes sense:
 * `node scripts/lab/run.mjs scripts/lab/try.ts watch spec=questions id=q09 count=3`.
 */
export async function watch({ spec, id, count = 3, looked = 48, option }: { spec: string; id: string; count?: number; looked?: number; option?: number }): Promise<void> {
  const items = ((await import("./specs")) as unknown as Record<string, readonly BatchItem[]>)[spec] ?? [];
  const item = items.find((i) => i.id.startsWith(id));
  if (!item) throw new Error(`Nothing called ${id} in ${spec}`);
  const job = prepare(item.position, { ...item.options, seed: item.seed ?? 1 });
  console.log(item.title);
  const said = (a: Action) => (a.type === "play" || a.type === "discard" ? `${a.type === "discard" ? "discards " : ""}${short(a.card)}` : a.type === "pass" ? "pass" : `${a.type === "orderUp" ? "orders" : a.suit}${a.alone ? " alone" : ""}`);
  const seat = (s: number, dealer: number) => `S${((s - dealer + 3) % 4) + 1}`;
  job.actions.forEach((action, i) => {
    if (!job.played[i] || (option !== undefined && option !== i)) return;
    console.log(`\n=== ${i}: ${said(action)}`);
    for (const s of samplePlayouts(job, i, count, looked)) {
      const states = replayPlayout(s);
      console.log(`-- ${s.outcome} (${Math.round(100 * s.share)}%), ${s.points} points; ${s.hands.map((h, k) => ({ at: seat(k, s.dealer), h })).sort((a, b) => a.at.localeCompare(b.at)).map(({ at, h }) => `${at}: ${h.map(short).join(" ")}`).join(" | ")} | up ${short(s.upcard)}, buried ${s.kitty.map(short).join(" ")}`);
      const moves = s.log.map((l) => ({ at: seat(l.seat, s.dealer), a: l.action }));
      console.log("   " + moves.filter((m) => m.a.type !== "play").map((m) => `${m.at} ${said(m.a)}`).join(", "));
      for (const trick of states[states.length - 1]!.tricks) console.log("   " + trick.plays.map((p) => `${seat(p.seat, s.dealer)} ${short(p.card)}`).join("  "));
    }
  });
}
