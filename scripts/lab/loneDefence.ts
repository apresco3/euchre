import { appendFileSync, readFileSync } from "node:fs";
import { heuristicAction } from "../../src/ai/heuristic";
import { sampleDeals } from "../../src/ai/sampler";
import { BOT_LEVELS, chooseAction } from "../../src/ai/search";
import { type Card, parseCard } from "../../src/engine/cards";
import { type Action, type HandState, applyAction, legalActions, teamOf } from "../../src/engine/hand";
import { createRng, mixSeed } from "../../src/engine/rng";
import { observe } from "../../src/engine/view";
import { prepare, samplingFor } from "../../src/lab/evaluate";
import type { Place } from "../../src/lab/position";
import { cards } from "./batch";

/**
 * Two lone hands with a losing card, against defenders who never see it. (The lab's lighter playouts solve
 * the last two tricks with every card known, which lets defenders always keep the right card.) Everybody
 * plays from what they can see to the last card. The caller is an Expert, or leads trump, then the ace,
 * then the loser ("line"); the other players are of the kind asked for: "rules" is the plain rule-based
 * player, "random" throws any legal card when not leading.
 *
 *   node scripts/lab/shards.mjs procs=5 shards=5 per=400 first=1 -- scripts/lab/loneDefence.ts play out=<dir>/l-{i}.jsonl
 *   node scripts/lab/run.mjs scripts/lab/loneDefence.ts report files=<a,b,...>
 */
const HANDS = {
  "first-alone": { position: 1 as Place, up: "9S", hand: "JS JC KS AH 9D", bids: [] as Action[] },
  "second-alone": { position: 2 as Place, up: "QS", hand: "JS AS 9S AH 10D", bids: [{ type: "pass" }] as Action[] },
};
const KINDS = ["expert", "strong", "casual", "rules", "random"] as const;
type Kind = (typeof KINDS)[number];

function move(s: HandState, kind: Kind, seed: number): Action {
  const legal = legalActions(s);
  if (legal.length === 1) return legal[0]!;
  const view = observe(s, s.turn);
  if (kind === "random" && s.phase === "play" && (s.trick?.plays.length ?? 0) > 0) return legal[Math.floor(createRng(seed)() * legal.length)]!;
  if (kind === "rules" || kind === "random" || s.phase === "discard") return heuristicAction(view);
  return chooseAction(view, { ...BOT_LEVELS[kind], seed }).action;
}

export function play({ out, seeds, first = 1 }: { out: string; seeds: number; first?: number }): void {
  for (const [id, h] of Object.entries(HANDS)) {
    const job = prepare({ position: h.position, upcard: parseCard(h.up), hand: cards(h.hand), score: [0, 0], stickTheDealer: true, bids: h.bids }, { seed: first, strength: "fast" });
    const me = job.valid.view.seat;
    const line = cards(h.hand);
    const same = (a: Action, c: Card) => a.type === "play" && a.card.rank === c.rank && a.card.suit === c.suit;
    for (let n = first; n < first + seeds; n++) {
      const seed = mixSeed(n, 0x10de);
      const deal = sampleDeals(job.valid.view, 1, createRng(seed), samplingFor(job.valid))[0]!;
      const run = (alone: boolean, kind: Kind, byLine: boolean): number => {
        let s = applyAction(deal, { type: "orderUp", alone });
        while (s.phase !== "done") {
          const mine = s.turn === me;
          const legal = legalActions(s);
          const leading = (s.trick?.plays.length ?? 0) === 0;
          const planned = mine && byLine && leading ? line.map((c) => legal.find((a) => same(a, c))).find(Boolean) : undefined;
          s = applyAction(s, planned ?? move(s, mine ? "expert" : kind, mixSeed(seed, s.log.length)));
        }
        const r = s.result!;
        return r.kind === "thrownIn" ? 0 : r.scoringTeam === teamOf(me) ? r.points : -r.points;
      };
      const row: Record<string, unknown> = { id, n };
      for (const kind of KINDS) {
        row[`${kind}-alone`] = run(true, kind, false);
        row[`${kind}-line`] = run(true, kind, true);
        row[`${kind}-with`] = run(false, kind, false);
      }
      appendFileSync(out, `${JSON.stringify(row)}\n`);
    }
  }
}

export function report({ files }: { files: string }): void {
  const rows = files.split(",").flatMap((f) => readFileSync(f, "utf8").trim().split("\n").map((l) => JSON.parse(l) as Record<string, number | string>));
  for (const id of Object.keys(HANDS)) {
    const g = rows.filter((r) => r.id === id);
    console.log(`\n${id}: ${g.length} deals`);
    for (const kind of KINDS) {
      const stat = (k: string) => {
        const xs = g.map((r) => r[`${kind}-${k}`] as number);
        const m = xs.reduce((a, b) => a + b, 0) / xs.length;
        return { m, e: Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0)) / xs.length, xs };
      };
      const share = (xs: number[], p: number) => `${((100 * xs.filter((x) => x === p).length) / xs.length).toFixed(1)}%`;
      const [alone, line, partner] = [stat("alone"), stat("line"), stat("with")];
      console.log(`${kind.padEnd(7)} alone ${alone.m.toFixed(2)} ±${alone.e.toFixed(2)} (4 points ${share(alone.xs, 4)}) | trump, ace, loser ${line.m.toFixed(2)} ±${line.e.toFixed(2)} (4 points ${share(line.xs, 4)}) | with partner ${partner.m.toFixed(2)} ±${partner.e.toFixed(2)} (2 points ${share(partner.xs, 2)}, euchred ${share(partner.xs, -2)})`);
    }
  }
}
