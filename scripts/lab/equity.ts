import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { type HandState, type Rules, type Seat, applyAction, dealHand, teamOf } from "../../src/engine/hand";
import { createRng } from "../../src/engine/rng";
import { EQUITY_SCALE, type EquityName, type HandOdds, equityTable, leafValues, solveEquity } from "../../src/lab/equity";
import { deckFor } from "../../src/engine/match";
import { mixSeed } from "../../src/engine/rng";
import { observe } from "../../src/engine/view";
import { bidPosition } from "../../src/ai/heuristic";
import { BOT_LEVELS, type BotLevel, chooseAction } from "../../src/ai/search";

/**
 * Where the match equity table (src/lab/equityTable.json) comes from.
 *
 *   # 1. Expert bots play hands in every seat; what each hand was worth, by who dealt, is counted.
 *   node scripts/lab/shards.mjs procs=5 shards=10 per=8000 first=1 -- scripts/lab/equity.ts tally out=<dir>/tally-{i}.json
 *   # 2. The counts are added up and the table solved backwards from 10 points.
 *   node scripts/lab/run.mjs scripts/lab/equity.ts solve dir=<dir>
 *
 * Every hand is `deckFor(seed, TALLY_SALT)` dealt by seat `seed % 4`, so a
 * range of seeds is a fixed set of deals and shards never overlap.
 */

export const TALLY_SALT = 7001;

/** A hand played to the end by four bots of one level; `salt` seeds their searches. */
export function playOut(start: HandState, level: BotLevel, salt: number): HandState {
  let s = start;
  for (let k = 0; s.phase !== "done"; k++) s = applyAction(s, chooseAction(observe(s, s.turn), { ...BOT_LEVELS[level], seed: mixSeed(salt, k) }).action);
  return s;
}

/**
 * How a hand ended, as a key: place of the caller in the bidding (0 first
 * seat … 3 dealer), round (1 or 2), alone (0 or 1), and result (0 euchred,
 * 1 one point, 2 all five tricks), then j or n for a jack turned up or not
 * (tallies made before that was added have four characters).
 */
export function resultKey(end: HandState): string {
  const r = end.result!;
  if (r.kind !== "played") return "thrown";
  const call = end.log.find((e) => e.action.type === "orderUp" || e.action.type === "callTrump")!;
  const round = call.action.type === "orderUp" ? 1 : 2;
  return `${bidPosition(call.seat, end.dealer)}${round}${r.alone ? 1 : 0}${r.makerTricks < 3 ? 0 : r.makerTricks < 5 ? 1 : 2}${end.upcard.rank === "J" ? "j" : "n"}`;
}

interface TallyArgs {
  readonly first?: number;
  readonly seeds?: number;
  readonly out?: string;
  readonly level?: BotLevel;
  readonly shard?: number;
  /** 0 plays without stick the dealer (for the "noStick" table). */
  readonly stick?: number;
}

/** Plays `seeds` hands from seed `first` and writes how they ended. */
export function tally({ first = 1, seeds = 100, out, level = "expert", shard = 0, stick = 1 }: TallyArgs): void {
  const rules: Rules = { stickTheDealer: stick !== 0, pointsToWin: 10 };
  const counts: Record<string, number> = {};
  const started = Date.now();
  for (let seed = first; seed < first + seeds; seed++) {
    const end = playOut(dealHand(deckFor(seed, TALLY_SALT), (seed % 4) as Seat, rules), level, mixSeed(seed, TALLY_SALT));
    const key = resultKey(end);
    counts[key] = (counts[key] ?? 0) + 1;
    if ((seed - first + 1) % 1000 === 0) console.log(`${seed - first + 1}/${seeds} hands, ${Math.round((Date.now() - started) / 1000)}s`);
  }
  const result = { level, stickTheDealer: rules.stickTheDealer, first, seeds, salt: TALLY_SALT, shard, seconds: Math.round((Date.now() - started) / 1000), counts };
  if (out) writeFileSync(out, JSON.stringify(result) + "\n");
  else console.log(JSON.stringify(result));
}

/** Adds up the tallies in a folder (files named tally-*.json). */
export function readTallies(dir: string): { hands: number; counts: Record<string, number>; seconds: number; shards: { first: number; seeds: number }[] } {
  const counts: Record<string, number> = {};
  let hands = 0;
  let seconds = 0;
  const shards: { first: number; seeds: number }[] = [];
  for (const name of readdirSync(dir).filter((n) => /^tally-\d+\.json$/.test(n)).sort()) {
    const t = JSON.parse(readFileSync(`${dir}/${name}`, "utf8")) as { first: number; seeds: number; seconds: number; counts: Record<string, number> };
    for (const [key, n] of Object.entries(t.counts)) counts[key] = (counts[key] ?? 0) + n;
    hands += t.seeds;
    seconds += t.seconds;
    shards.push({ first: t.first, seeds: t.seeds });
  }
  return { hands, counts, seconds, shards };
}

/** Counts of hands by what they were worth: to the dealing side (1, 2, 4), to the other side (1, 2, 4), thrown in. */
export function worthCounts(counts: Record<string, number>): number[] {
  const out = [0, 0, 0, 0, 0, 0, 0];
  for (const [key, n] of Object.entries(counts)) {
    if (key === "thrown") {
      out[6]! += n;
      continue;
    }
    const dealerSide = key[0] === "1" || key[0] === "3";
    const [alone, result] = [key[2] === "1", Number(key[3])];
    // A euchre is two points to the side that did not call.
    const toDealer = result === 0 ? !dealerSide : dealerSide;
    const slot = result === 0 ? 1 : result === 1 ? 0 : alone ? 2 : 1;
    out[(toDealer ? 0 : 3) + slot]! += n;
  }
  return out;
}

const oddsOf = (worth: readonly number[]): HandOdds => {
  const n = worth.reduce((a, b) => a + b, 0);
  const p = worth.map((x) => x / n);
  return { dealer: [p[0]!, p[1]!, p[2]!], other: [p[3]!, p[4]!, p[5]!], thrown: p[6]! };
};

/** A standard normal draw. */
function normal(rng: () => number): number {
  return Math.sqrt(-2 * Math.log(1 - rng())) * Math.cos(2 * Math.PI * rng());
}

/** The table for hands that end as counted, with one standard error per cell from redrawing the counts. */
function tableFrom(worth: readonly number[], redraws = 400): { dealing: number[]; error: number[] } {
  const dealing = solveEquity(() => oddsOf(worth), 10);
  const n = worth.reduce((a, b) => a + b, 0);
  const rng = createRng(20261221);
  const sums = dealing.map(() => 0);
  const squares = dealing.map(() => 0);
  for (let r = 0; r < redraws; r++) {
    // Each count redrawn about its own spread; near enough to a fresh sample of n hands at this size.
    const redrawn = worth.map((x) => Math.max(0, x + normal(rng) * Math.sqrt(x * (1 - x / n))));
    solveEquity(() => oddsOf(redrawn), 10).forEach((v, i) => {
      sums[i]! += v;
      squares[i]! += v * v;
    });
  }
  const error = dealing.map((_, i) => Math.sqrt(Math.max(0, squares[i]! / redraws - (sums[i]! / redraws) ** 2)));
  return { dealing, error };
}

interface SolveArgs {
  /** Folders of tallies: Expert bots with stick the dealer, and without. */
  readonly blind?: string;
  readonly nostick?: string;
}

const DATA = "scripts/lab/data/equity-counts.json";

/**
 * Adds up tallies into scripts/lab/data/equity-counts.json (what is kept of
 * the hands played) and writes src/lab/equityTable.ts from those counts. Run
 * without arguments it rebuilds the table from the counts already kept.
 */
export function solve({ blind, nostick }: SolveArgs): void {
  type Kept = { hands: number; seeds: { first: number; seeds: number }[]; counts: Record<string, number> };
  const kept: Record<string, Kept> & { aware?: unknown } = existsSync(DATA) ? JSON.parse(readFileSync(DATA, "utf8")) : {};
  for (const [name, dir] of [["blind", blind], ["noStick", nostick]] as const) {
    if (!dir) continue;
    const t = readTallies(dir);
    kept[name] = { hands: t.hands, seeds: t.shards, counts: Object.fromEntries(Object.entries(t.counts).sort()) };
  }
  writeFileSync(DATA, JSON.stringify(kept, null, 1) + "\n");
  const tables: Record<string, { hands: number; dealing: number[]; error: number[] }> = {};
  const round = (xs: number[]) => xs.map((x) => Math.round(x * EQUITY_SCALE));
  for (const name of ["blind", "noStick"]) {
    const k = kept[name];
    if (!k) continue;
    const worth = worthCounts(k.counts);
    const t = tableFrom(worth);
    tables[name] = { hands: k.hands, dealing: round(t.dealing), error: round(t.error) };
    const o = oddsOf(worth);
    const mean = o.dealer[0] + 2 * o.dealer[1] + 4 * o.dealer[2] - o.other[0] - 2 * o.other[1] - 4 * o.other[2];
    console.log(`${name}: ${k.hands} hands; dealing side +1 ${pct(o.dealer[0])} +2 ${pct(o.dealer[1])} +4 ${pct(o.dealer[2])}; other side +1 ${pct(o.other[0])} +2 ${pct(o.other[1])} +4 ${pct(o.other[2])}; thrown in ${pct(o.thrown ?? 0)}; the deal is worth ${mean.toFixed(3)} points a hand`);
    console.log(`  dealer wins from 0-0 ${pct(t.dealing[0]!)} ±${pct(t.error[0]!)}, from 9-9 ${pct(t.dealing[99]!)} ±${pct(t.error[99]!)}`);
  }
  const aware = kept.aware as { deals: number; dealing: number[]; error: number[] } | undefined;
  if (aware) tables.aware = { hands: aware.deals, dealing: aware.dealing, error: aware.error };
  const lines = Object.entries(tables).map(([name, t]) => `    ${name}: {\n      hands: ${t.hands},\n      dealing: [${t.dealing.join(", ")}],\n      error: [${t.error.join(", ")}],\n    },`);
  const text = `// Generated by scripts/lab/equity.ts (\`solve\`) from scripts/lab/data/equity-counts.json. Do not edit by hand.\n// dealing[x * 10 + y] is the chance, in ten-thousandths, that the side about to deal wins with x points to y;\n// error is one standard error of it. See src/lab/equity.ts.\nexport const EQUITY_DATA = {\n  version: 1,\n  target: 10,\n  tables: {\n${lines.join("\n")}\n  },\n};\n`;
  writeFileSync("src/lab/equityTable.ts", text);
}

const pct = (x: number) => `${(100 * x).toFixed(2)}%`;

/** What a hand was worth, as a digit: 0–2 one, two or four points to the dealing side, 3–5 the same to the other side, 6 thrown in. */
function worthCode(end: HandState): number {
  const r = end.result!;
  if (r.kind !== "played") return 6;
  const toDealer = teamOf(end.dealer) === r.scoringTeam;
  return (toDealer ? 0 : 3) + (r.points === 1 ? 0 : r.points === 2 ? 1 : 2);
}

const AWARE_SALT = 7002;

/**
 * Hands for the table of players who play to the score. The same deals
 * (seeds `first` on, dealt by seat seed % 4) are played once by plain
 * Experts and once at every score asked for by Experts who play to that
 * score with table `table`; what each hand was worth is kept deal by deal,
 * so the two can be compared on the same cards.
 *
 *   node scripts/lab/shards.mjs procs=3 shards=6 per=0 -- scripts/lab/equity.ts awareTally deals=300 min=6 of=6 out=<dir>/aware-{i}.json
 *
 * Scores are (dealing side, other side); `min` leaves out scores where
 * neither side has that many (play there hardly differs). `shard`/`of`
 * split the scores between processes; shard 0 also plays the plain hands.
 */
export function awareTally({ deals = 100, first = 1, table = "blind", min = 0, shard = 0, of = 1, out }: { deals?: number; first?: number; table?: string; min?: number; shard?: number; of?: number; out?: string }): void {
  const equity = equityTable(table as EquityName);
  const cells: Record<string, string> = {};
  const started = Date.now();
  const playAll = (leafFor: ((dealer: Seat) => ReturnType<typeof leafValues>) | null): string => {
    let codes = "";
    for (let seed = first; seed < first + deals; seed++) {
      const dealer = (seed % 4) as Seat;
      const leaf = leafFor?.(dealer);
      let s = dealHand(deckFor(seed, AWARE_SALT), dealer);
      for (let k = 0; s.phase !== "done"; k++) s = applyAction(s, chooseAction(observe(s, s.turn), { ...BOT_LEVELS.expert, seed: mixSeed(mixSeed(seed, AWARE_SALT), k), ...(leaf ? { leaf } : {}) }).action);
      codes += worthCode(s);
    }
    return codes;
  };
  if (shard === 0) cells.plain = playAll(null);
  let n = 0;
  for (let x = 0; x < 10; x++) {
    for (let y = 0; y < 10; y++) {
      if (Math.max(x, y) < min || n++ % of !== shard) continue;
      cells[`${x},${y}`] = playAll((dealer) => leafValues(equity, teamOf(dealer) === 0 ? [x, y] : [y, x], dealer));
      console.log(`${x}-${y} done, ${Math.round((Date.now() - started) / 1000)}s`);
    }
  }
  const result = { table, first, deals, min, shard, of, seconds: Math.round((Date.now() - started) / 1000), cells };
  if (out) writeFileSync(out, JSON.stringify(result) + "\n");
  else console.log(JSON.stringify(result));
}

/**
 * Solves the table of players who play to the score from awareTally's files
 * (aware-*.json in `dir`) and the plain counts already kept: at each score
 * the plain players' odds, moved by what playing to the score changed on
 * the same deals. Keeps the result in equity-counts.json; run `solve` after.
 */
export function solveAware({ dir }: { dir: string }): void {
  const kept = JSON.parse(readFileSync(DATA, "utf8")) as Record<string, { counts: Record<string, number> }> & { aware?: unknown };
  const pooled = worthCounts(kept.blind!.counts);
  const total = pooled.reduce((a, b) => a + b, 0);
  const cells: Record<string, string> = {};
  let meta = { table: "blind", first: 1, deals: 0, min: 0 };
  for (const name of readdirSync(dir).filter((n) => /^aware-\d+\.json$/.test(n))) {
    const t = JSON.parse(readFileSync(`${dir}/${name}`, "utf8")) as { table: string; first: number; deals: number; min: number; cells: Record<string, string> };
    Object.assign(cells, t.cells);
    meta = { table: t.table, first: t.first, deals: t.deals, min: t.min };
  }
  const plain = cells.plain;
  if (!plain) throw new Error("The plain hands (shard 0) are missing");
  const n = plain.length;
  /** Odds at a score from the deals in `picks` (indices into the deals played; all of them where left out). */
  const solveWith = (picks: Int32Array | null, pool: readonly number[]): number[] => {
    const countOf = (codes: string): number[] => {
      const c = [0, 0, 0, 0, 0, 0, 0];
      if (picks) for (let i = 0; i < n; i++) c[Number(codes[picks[i]!])]!++;
      else for (let i = 0; i < n; i++) c[Number(codes[i])]!++;
      return c;
    };
    const base = countOf(plain);
    const poolTotal = pool.reduce((a, b) => a + b, 0);
    const memo = new Map<string, HandOdds>();
    return solveEquity((x, y) => {
      const key = `${x},${y}`;
      let o = memo.get(key);
      if (!o) {
        const here = cells[key] ? countOf(cells[key]!) : base;
        const p = pool.map((count, k) => count / poolTotal + (here[k]! - base[k]!) / n);
        o = { dealer: [p[0]!, p[1]!, p[2]!], other: [p[3]!, p[4]!, p[5]!], thrown: p[6]! };
        memo.set(key, o);
      }
      return o;
    }, 10);
  };
  const dealing = solveWith(null, pooled);
  // Errors: the deals redrawn (the same redraw at every score, as they were played) together with the plain counts.
  const rng = createRng(20261222);
  const redraws = 200;
  const sums = dealing.map(() => 0);
  const squares = dealing.map(() => 0);
  for (let r = 0; r < redraws; r++) {
    const picks = Int32Array.from({ length: n }, () => Math.floor(rng() * n));
    const pool = pooled.map((x) => Math.max(0, x + normal(rng) * Math.sqrt(x * (1 - x / total))));
    solveWith(picks, pool).forEach((v, i) => {
      sums[i]! += v;
      squares[i]! += v * v;
    });
  }
  const error = dealing.map((_, i) => Math.sqrt(Math.max(0, squares[i]! / redraws - (sums[i]! / redraws) ** 2)));
  const plainTable = solveEquity(() => oddsOf(pooled), 10);
  // How much playing to the score changed, and where.
  let changed = 0;
  let cellsDiffering = 0;
  for (const [key, codes] of Object.entries(cells)) {
    if (key === "plain") continue;
    let d = 0;
    for (let i = 0; i < n; i++) if (codes[i] !== plain[i]) d++;
    changed += d;
    if (d > 0) cellsDiffering++;
  }
  const scores = Object.keys(cells).length - 1;
  console.log(`${scores} scores x ${n} deals; playing to the score changed what the hand was worth on ${((100 * changed) / (scores * n)).toFixed(1)}% of them (${cellsDiffering} scores touched)`);
  for (const [x, y] of [[0, 0], [6, 6], [8, 8], [9, 9], [9, 6], [6, 9], [9, 7], [7, 9], [9, 8], [8, 9]] as const) {
    const i = x * 10 + y;
    console.log(`  dealer ${x}, other ${y}: plain ${pct(plainTable[i]!)}, to the score ${pct(dealing[i]!)} ±${pct(error[i]!)}`);
  }
  const round = (xs: number[]) => xs.map((x) => Math.round(x * EQUITY_SCALE));
  kept.aware = { ...meta, deals: n, scores, dealing: round(dealing), error: round(error) };
  writeFileSync(DATA, JSON.stringify(kept, null, 1) + "\n");
}
