import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { parseCard } from "../../src/engine/cards";
import { type Action, actionEquals } from "../../src/engine/hand";
import { encodePosition } from "../../src/lab/code";
import type { LabOptions } from "../../src/lab/evaluate";
import { CHUNK_DEALS, type Comparison, type GridCell, type LabChunk, type LabResult, compare, prepare, runChunk, scoreGrid, summarize } from "../../src/lab/evaluate";
import type { LabPosition } from "../../src/lab/position";

/**
 * Runs a list of lab positions offline and keeps each result as a JSON file.
 *
 *   node scripts/lab/shards.mjs procs=3 shards=3 -- scripts/lab/batch.ts run spec=donation out=<dir>
 *   node scripts/lab/run.mjs scripts/lab/batch.ts collect dir=<dir> out=scripts/lab/results/donation.json
 *
 * `spec` names a list in scripts/lab/specs.ts. With `shard` and `shards`
 * (which shards.mjs adds) a process takes every shards-th item; an item whose
 * file is already there (or claimed by another process) is skipped, so a run
 * can be stopped and picked up, and more processes can join one under way.
 */

export interface BatchItem {
  readonly id: string;
  readonly title: string;
  readonly position: LabPosition;
  readonly options?: Omit<LabOptions, "seed">;
  readonly deals: number;
  readonly seed?: number;
  /** Two options whose gap is wanted at every score (first minus second). */
  readonly grid?: readonly [Action, Action];
  /** Free text kept with the result: what is being asked, what was assumed. */
  readonly note?: string;
}

export const cards = (s: string) => s.trim().split(/\s+/).map(parseCard);
export const PASS: Action = { type: "pass" };
export const ORDER: Action = { type: "orderUp", alone: false };
export const ORDER_ALONE: Action = { type: "orderUp", alone: true };
export const call = (suit: "spades" | "hearts" | "clubs" | "diamonds", alone = false): Action => ({ type: "callTrump", suit, alone });
export const play = (card: string): Action => ({ type: "play", card: parseCard(card) });
export const passes = (n: number): Action[] => new Array<Action>(n).fill(PASS);

const round4 = (x: number) => Math.round(x * 1e4) / 1e4;
/** Numbers cut to four places, so the files stay small and diff cleanly. */
function trim<T>(value: T): T {
  if (typeof value === "number") return round4(value) as T;
  if (Array.isArray(value)) return value.map(trim) as T;
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, trim(v)])) as T;
  return value;
}

/** A chunk as it is kept on disk: each option's points per deal as one digit a deal (points + 4). */
interface StoredChunk {
  readonly index: number;
  readonly points: string[];
  readonly outcomes: readonly (readonly number[])[];
  readonly candidates: number;
  readonly effective: number;
}

const store = (c: LabChunk): StoredChunk => ({ ...c, points: c.points.map((list) => list.map((p) => p + 4).join("")), effective: Math.round(c.effective * 100) / 100 });
const restore = (c: StoredChunk): LabChunk => ({ ...c, points: c.points.map((text) => [...text].map((d) => Number(d) - 4)) });

/** What a run keeps of an item: the playouts themselves, so that results can be read again (with a newer equity table, say) without playing anything. */
interface StoredRun {
  readonly id: string;
  readonly seed: number;
  readonly seconds: number;
  readonly chunks: StoredChunk[];
}

export function runItem(item: BatchItem, dealsOverride?: number): StoredRun {
  const seed = item.seed ?? 20261221;
  const job = prepare(item.position, { ...item.options, seed });
  const deals = dealsOverride ?? item.deals;
  const chunks: StoredChunk[] = [];
  const started = Date.now();
  for (let i = 0; i * CHUNK_DEALS < deals; i++) chunks.push(store(runChunk(job, i)));
  return { id: item.id, seed, seconds: Math.round((Date.now() - started) / 1000), chunks };
}

/** An item's result from its kept playouts. */
export function readItem(item: BatchItem, stored: StoredRun): Record<string, unknown> {
  const job = prepare(item.position, { ...item.options, seed: stored.seed });
  const chunks = stored.chunks.map(restore);
  const result = summarize(job, chunks);
  const index = (a: Action) => job.actions.findIndex((x) => actionEquals(x, a));
  let grid: Record<string, unknown> | undefined;
  if (item.grid) {
    const [first, second] = [index(item.grid[0]), index(item.grid[1])];
    const gap = scoreGrid(job, chunks, first, second);
    const pct = (cells: GridCell[][], field: "mean" | "error") => cells.map((row) => row.map((c) => Math.round(c[field] * 1e4) / 100));
    grid = {
      about: "Chance of winning the game in percent, by score: rows are your side's points 0 to 9, columns the other side's. gap is the first option minus the second; verdict has one letter per score: F the first is better, S the second, a dot too close to call.",
      first: item.grid[0],
      second: item.grid[1],
      points: compare(job, chunks, first, second).points,
      gap: pct(gap, "mean"),
      gapError: pct(gap, "error"),
      verdict: gap.map((row) => row.map((c) => (c.verdict === "first" ? "F" : c.verdict === "second" ? "S" : ".")).join("")),
      firstWin: pct(scoreGrid(job, chunks, first), "mean"),
      secondWin: pct(scoreGrid(job, chunks, second), "mean"),
    };
  }
  return trim({ id: item.id, title: item.title, note: item.note, position: job.valid.position, code: encodePosition(item.position, stored.seed), cpuSeconds: stored.seconds, result, grid });
}

interface RunArgs {
  readonly spec: string;
  readonly out: string;
  readonly shard?: number;
  readonly shards?: number;
  readonly deals?: number;
  readonly only?: string;
}

export async function run({ spec, out, shard = 0, shards = 1, deals, only }: RunArgs): Promise<void> {
  const specs = (await import("./specs")) as unknown as Record<string, readonly BatchItem[]>;
  const items = specs[spec];
  if (!items) throw new Error(`No list called ${spec} in scripts/lab/specs.ts`);
  mkdirSync(out, { recursive: true });
  for (const [i, item] of items.entries()) {
    if (i % shards !== shard || (only && !item.id.includes(only))) continue;
    const file = `${out}/${item.id}.json`;
    // A claim file keeps two processes off the same item; delete stale ones (`*.claim`) after a run that was killed.
    if (existsSync(file) || existsSync(`${file}.claim`)) continue;
    writeFileSync(`${file}.claim`, "");
    const started = Date.now();
    writeFileSync(file, JSON.stringify(runItem(item, deals)) + "\n");
    console.log(`${item.id}: ${Math.round((Date.now() - started) / 1000)}s`);
  }
}

/**
 * A result with what can be worked out again from the kept playouts left out,
 * for a long list: the grid keeps its gaps and verdicts, not each option's
 * own chance of winning nor the errors; comparisons lose their histograms,
 * and options that weren't scored their empty figures. `more` goes on to
 * the size of the gap at each score (its verdicts stay) and the errors of
 * the shares.
 */
function slimmed(row: Record<string, unknown>, more: boolean): Record<string, unknown> {
  const result = row.result as LabResult;
  const grid = row.grid as Record<string, unknown> | undefined;
  const bare = (c: Comparison) => ({ ...c, histogram: undefined });
  return {
    ...row,
    result: { ...result, options: result.options.map((o) => (o.scored ? (more ? { ...o, outcomeErrors: undefined } : o) : { action: o.action, scored: false })), riskTrade: result.riskTrade && bare(result.riskTrade), againstBest: result.againstBest.map(bare) },
    grid: grid && { ...grid, about: undefined, gapError: undefined, firstWin: undefined, secondWin: undefined, ...(more ? { gap: undefined } : {}) },
  };
}

/** Reads a folder of kept playouts into one file of results, in the order of the list; `slim=1` leaves out what a long list can do without, `slim=2` more still. */
export async function collect({ spec, dir, out, slim = 0 }: { spec: string; dir: string; out: string; slim?: number }): Promise<void> {
  const specs = (await import("./specs")) as unknown as Record<string, readonly BatchItem[]>;
  const rows: unknown[] = [];
  for (const item of specs[spec] ?? []) {
    const file = `${dir}/${item.id}.json`;
    if (!existsSync(file)) continue;
    const row = readItem(item, JSON.parse(readFileSync(file, "utf8")) as StoredRun);
    rows.push(slim ? slimmed(row, slim > 1) : row);
  }
  writeFileSync(out, "[\n" + rows.map((r) => JSON.stringify(r)).join(",\n") + "\n]\n");
  console.log(`${rows.length} results -> ${out}`);
}
