import { appendFileSync, readFileSync } from "node:fs";
import type { Card, Suit } from "../../src/engine/cards";
import { type Action, actionEquals } from "../../src/engine/hand";
import type { PlayerView } from "../../src/engine/view";
import { CHUNK_DEALS, type LabChunk, compare, prepare, runChunk, summarize } from "../../src/lab/evaluate";
import type { LabPosition, Place } from "../../src/lab/position";
import { legalFor } from "../../arena/think";

/**
 * Goes over what the arena bot recorded (arena/games, see arena/record.ts): every decision that was a choice, each
 * option played out by the bots from what the seat knew. One JSON line a decision, for reading together.
 *
 *   node scripts/lab/run.mjs scripts/lab/arenaReview.ts review file=arena/games/2026-12-23.jsonl out=/tmp/review.jsonl deals=240
 *
 * `only` names a file of rows from an earlier run to look at again (on other deals, with another `salt`), `shard` of
 * `shards` splits the work.
 */

interface Row {
  readonly what: string;
  readonly game: string;
  readonly hand: number;
  readonly scores: readonly [number, number] | null;
  readonly view: PlayerView;
  readonly move: Action;
}

const SUIT: Record<string, Suit> = { s: "spades", h: "hearts", c: "clubs", d: "diamonds" };
const revive = (_: string, x: unknown) => (typeof x === "string" && /^[9TJQKA][shcd]$/.test(x) ? ({ rank: x[0] === "T" ? "10" : x[0], suit: SUIT[x[1]!]! } as Card) : x);

export function read(file: string): Row[] {
  return readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l, revive) as Row).filter((r) => r.what === "move");
}

const keyOf = (r: { game: string; hand: number; phase: string; cards: number }) => `${r.game}/${r.hand}/${r.phase}/${r.cards}`;

/** What the seat saw, as the lab takes it. */
function positionOf(r: Row): LabPosition {
  const v = r.view;
  const us = v.seat % 2;
  return {
    position: (((v.seat - v.dealer + 3) % 4) + 1) as Place,
    upcard: v.upcard,
    hand: v.hand,
    bids: v.bids.map((b) => b.action).filter((a) => a.type === "pass" || a.type === "orderUp" || a.type === "callTrump"),
    tricks: [...v.tricks, ...(v.trick && v.trick.plays.length ? [v.trick] : [])].map((t) => t.plays.map((p) => p.card)),
    stickTheDealer: v.rules.stickTheDealer,
    ...(v.discarded ? { discard: v.discarded } : {}),
    ...(r.scores ? { score: [r.scores[us]!, r.scores[1 - us]!] as [number, number] } : {}),
  };
}

export function review(args: { file: string; out: string; deals?: number; salt?: number; strength?: "fast" | "full"; only?: string; shard?: number; shards?: number; most?: number }): void {
  const { file, out, deals = 240, salt = 1, strength = "fast", only, shard = 0, shards = 1, most = Infinity } = args;
  const wanted = only ? new Set(readFileSync(only, "utf8").split("\n").filter(Boolean).map((l) => keyOf(JSON.parse(l)))) : null;
  const asked = read(file).filter((r) => legalFor(r.view).length > 1 && (!wanted || wanted.has(keyOf({ game: r.game, hand: r.hand, phase: r.view.phase, cards: r.view.hand.length }))));
  asked.filter((_, i) => i % shards === shard).slice(0, most).forEach((r, i) => {
    const about = { game: r.game, hand: r.hand, phase: r.view.phase, cards: r.view.hand.length };
    try {
      const job = prepare(positionOf(r), { seed: salt * 1_000_003 + i * 7 + shard, strength, scoreAware: true });
      const chunks: LabChunk[] = [];
      for (let c = 0; c * CHUNK_DEALS < deals; c++) chunks.push(runChunk(job, c));
      const s = summarize(job, chunks);
      const chosen = job.actions.findIndex((a) => actionEquals(a, r.move));
      const [did, best] = [job.sameAs[chosen]!, s.bestByWin];
      const gap = did === best || !s.options[did]!.scored ? null : compare(job, chunks, best, did);
      appendFileSync(out, JSON.stringify({ ...about, score: s.score, position: job.valid.position, maker: r.view.maker, seat: r.view.seat, alone: r.view.alone, move: r.move, best: job.actions[best], dominated: job.dominatedBy[chosen], winBefore: s.winBefore, lost: gap ? [gap.win.mean, gap.win.error] : [0, 0], lostPoints: gap ? [gap.points.mean, gap.points.error] : [0, 0], options: s.options.map((o) => ({ a: o.action, win: o.win.mean, points: o.points.mean, euchred: o.outcomes.euchred, scored: o.scored })), deals: s.deals }) + "\n");
    } catch (error) {
      appendFileSync(out, JSON.stringify({ ...about, error: String(error) }) + "\n");
    }
  });
}
