import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { type Suit, cardKey, parseCard } from "../../src/engine/cards";
import type { Action } from "../../src/engine/hand";
import { encodePosition } from "../../src/lab/code";
import { CHUNK_DEALS, type LabChunk, prepare, runChunk, scoreGrid, summarize } from "../../src/lab/evaluate";
import type { LabPosition } from "../../src/lab/position";
import { ORDER, PASS, call } from "./batch";

/**
 * Worked examples for the rules of thumb: spots picked from the first set of
 * the sweeps (set a) for showing a rule or an exception clearly, played out
 * again on other deals with the table's own bots in the playouts, so that a
 * figure here has not been flattered by the spot having been picked for it.
 *
 *   node scripts/lab/shards.mjs procs=3 shards=3 per=1 first=0 -- scripts/lab/rulesExamples.ts run dir=<dir>
 *   node scripts/lab/run.mjs scripts/lab/rulesExamples.ts collect dir=<dir>
 */

interface Pick {
  readonly sweep: "lead" | "s3order" | "next" | "nine" | "don1jack" | "don1none";
  readonly seed: number;
  readonly shows: string;
  /** Scores (yours first) at which the chance of winning is given; none where the question is about points alone. */
  readonly scores?: readonly (readonly [number, number])[];
}

const DONATING = [[9, 6], [9, 7], [8, 6], [0, 0]] as const;
const NINE = [[6, 9], [8, 9], [9, 9], [0, 0]] as const;
export const PICKS: readonly Pick[] = [
  { sweep: "lead", seed: 1000196, shows: "With the right, lead it to partner's call" },
  { sweep: "lead", seed: 1000102, shows: "Two trumps and an off-suit ace: trump first, then the ace" },
  { sweep: "s3order", seed: 8000253, shows: "S3 ordered it into the dealer's hand: S1 leads the only trump, before the off-suit ace" },
  { sweep: "s3order", seed: 8000215, shows: "The same with no ace at all" },
  { sweep: "lead", seed: 1000535, shows: "A lone ace of trump and nothing else to cash: every lead comes to the same" },
  { sweep: "next", seed: 2000006, shows: "The jack and one more, no ace: call next" },
  { sweep: "next", seed: 2000055, shows: "Both bowers and nothing else: call next" },
  { sweep: "next", seed: 2000062, shows: "The jack alone, where calling next is still the best of a bad lot" },
  { sweep: "next", seed: 2000016, shows: "The jack alone with a better suit elsewhere: don't call next" },
  { sweep: "next", seed: 2000131, shows: "The jack alone with two off-suit aces" },
  { sweep: "nine", seed: 3000038, shows: "S1 in round 1, a thin order: right only at 9-9", scores: NINE },
  { sweep: "nine", seed: 3000015, shows: "S2 in round 1, partner deals: a coin flip that is right at 9-9 and wrong at 6-9", scores: NINE },
  { sweep: "nine", seed: 3000039, shows: "The dealer with three useful jacks and one trump: wrong at every score, 9-9 included", scores: NINE },
  { sweep: "don1jack", seed: 4000073, shows: "Jack up, no stopper, no ace: the donating hand", scores: DONATING },
  { sweep: "don1jack", seed: 4000017, shows: "Jack up, no stopper but two aces", scores: DONATING },
  { sweep: "don1jack", seed: 4000064, shows: "Jack up, a bower in hand", scores: DONATING },
  { sweep: "don1none", seed: 5000103, shows: "No jack up, a hand with nothing", scores: DONATING },
];

interface SweepRow {
  readonly seed: number;
  readonly hand: string;
  readonly upcard: string;
  readonly position?: LabPosition;
  readonly next?: Suit;
  readonly other?: Suit;
  readonly call?: Action;
}

function find({ sweep, seed }: Pick, dir: string): { position: LabPosition; only?: Action[] } {
  const row = readdirSync(dir)
    .filter((n) => n.startsWith(`${sweep}-a-`))
    .flatMap((n) => readFileSync(`${dir}/${n}`, "utf8").split("\n").filter(Boolean))
    .map((l) => JSON.parse(l) as SweepRow)
    .find((r) => r.seed === seed);
  if (!row) throw new Error(`${sweep} has no row for seed ${seed}`);
  if (row.position) return { position: row.position, ...(row.call ? { only: [PASS, row.call] } : {}) };
  const basics = { position: 1 as const, upcard: parseCard(row.upcard), hand: row.hand.split(" ").map(parseCard) };
  return sweep === "next" ? { position: { ...basics, round: 2 }, only: [PASS, call(row.next!), call(row.other!)] } : { position: basics, only: [PASS, ORDER] };
}

const fileOf = (p: Pick, dir: string) => `${dir}/example-${p.sweep}-${p.seed}.json`;
const DEALS_SEED = 20261222;

export function run({ dir, shard = 0, shards = 3, deals = 1600 }: { dir: string; shard?: number; shards?: number; deals?: number }): void {
  PICKS.forEach((p, i) => {
    if (i % shards !== shard || existsSync(fileOf(p, dir))) return;
    const { position, only } = find(p, dir);
    const job = prepare(position, { seed: DEALS_SEED, strength: "full", ...(only ? { only } : {}) });
    const chunks: LabChunk[] = [];
    for (let k = 0; k * CHUNK_DEALS < deals; k++) chunks.push(runChunk(job, k));
    writeFileSync(fileOf(p, dir), JSON.stringify(chunks));
    console.log(p.shows);
  });
}

const nameOf = (a: Action) => (a.type === "play" ? cardKey(a.card) : a.type === "callTrump" ? a.suit : a.type === "orderUp" ? "order" : a.type);

export function collect({ dir, out = "scripts/lab/results/rules-examples.json" }: { dir: string; out?: string }): void {
  const round = (x: number, places: number) => Math.round(x * 10 ** places) / 10 ** places;
  const rows = PICKS.filter((p) => existsSync(fileOf(p, dir))).map((p) => {
    const { position, only } = find(p, dir);
    const job = prepare(position, { seed: DEALS_SEED, strength: "full", ...(only ? { only } : {}) });
    const chunks = JSON.parse(readFileSync(fileOf(p, dir), "utf8")) as LabChunk[];
    const r = summarize(job, chunks);
    const cards = position.hand.map(cardKey).join(" ");
    const wins = job.actions.map((_, i) => (job.scored[i] && p.scores ? scoreGrid(job, chunks, i) : null));
    const calls = (position.bids ?? []).map((b, i) => `S${(i % 4) + 1} ${nameOf(b)}`).join(", ");
    return {
      shows: p.shows,
      from: `${p.sweep} ${p.seed}`,
      seat: `S${position.position}`,
      hand: cards,
      upcard: cardKey(position.upcard),
      ...(position.round === 2 || calls ? { bids: position.round === 2 ? "everyone passed" : calls } : {}),
      ...(position.tricks?.length ? { played: position.tricks.map((t) => t.map(cardKey).join(" ")).join(" | ") } : {}),
      code: encodePosition(position, DEALS_SEED),
      deals: r.deals,
      options: r.options.flatMap((o, i) => (o.scored ? [{ option: nameOf(o.action), points: round(o.points.mean, 2), error: round(o.points.error, 2), ...(wins[i] ? { win: p.scores!.map(([us, them]) => `${us}-${them}: ${round(100 * wins[i]![us]![them]!.mean, 1)}`).join(", ") } : {}) }] : [])),
    };
  });
  writeFileSync(out, JSON.stringify({ about: "Worked examples for rules.json and donation-sweep.json: points a hand for the player's side with a standard error, and chances of winning in percent at some scores (yours first). `code` opens the position in the Hand lab.", hands: rows }, null, 1).replace(/\{[^{}]*\}/g, (m) => m.replace(/\s*\n\s*/g, " ")) + "\n");
  console.log(`${rows.length} hands -> ${out}`);
}
