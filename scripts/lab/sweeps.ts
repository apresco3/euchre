import { appendFileSync, readFileSync, readdirSync } from "node:fs";
import { type Action, type HandState, applyAction, teamOf } from "../../src/engine/hand";
import { createRng, mixSeed } from "../../src/engine/rng";
import { observe } from "../../src/engine/view";
import { sampleDeals } from "../../src/ai/sampler";
import { OUTCOME_POINTS, rollout } from "../../src/ai/rollout";
import { BOT_LEVELS, type BotLevel, chooseAction } from "../../src/ai/search";
import { LAB, naturalDeal, playOn, pointsOf } from "./bids";

/**
 * Hands the bots called, played again from the first card with the calling side playing in different
 * ways against the same defenders and the same seeds.
 *
 *   node scripts/lab/shards.mjs procs=5 shards=5 per=4000 first=1 -- scripts/lab/sweeps.ts play dir=<natural> alone=1 defence=expert out=<file>-{i}
 */
const isAlone = (a: Action) => "alone" in a && a.alone;
export function play({ dir, out, alone = 1, defence = "expert", first = 1, seeds = 1000, ways = "0,0.5,1", key = "sweep", maker = "expert", prefix = "natural-" }: { dir: string; out: string; alone?: number; defence?: BotLevel; first?: number; seeds?: number; ways?: string; key?: string; maker?: BotLevel; prefix?: string }): void {
  const rows = readdirSync(dir).filter((n) => n.startsWith(prefix)).flatMap((n) => readFileSync(`${dir}/${n}`, "utf8").split("\n").filter((l) => l.endsWith("}")).map((l) => JSON.parse(l) as { seed: number; salt?: number; log: Action[] }));
  for (const { seed, salt, log } of rows) {
    if (seed < first || seed >= first + seeds || log.some(isAlone) !== (alone === 1)) continue;
    let s = naturalDeal(seed, salt);
    for (const a of log) s = applyAction(s, a);
    if (s.phase !== "play") continue;
    const makers = teamOf(s.maker!);
    const got = String(ways).split(",").map((w) => {
      let x: HandState = s;
      while (x.phase !== "done") x = applyAction(x, chooseAction(observe(x, x.turn), { ...(teamOf(x.turn) === makers ? { ...BOT_LEVELS[maker], [key]: Number(w) } : BOT_LEVELS[defence]), seed: mixSeed(seed, x.log.length) }).action);
      const r = x.result!;
      return r.kind !== "played" ? 0 : r.scoringTeam === makers ? r.points : -r.points;
    });
    appendFileSync(out, JSON.stringify([seed, ...got]) + "\n");
  }
}
export function report({ files, ways = "0,0.5,1" }: { files: string; ways?: string }): void {
  const rows = files.split(",").flatMap((f) => readFileSync(f, "utf8").trim().split("\n").map((l) => JSON.parse(l) as number[]));
  String(ways).split(",").forEach((w, i) => {
    const xs = rows.map((r) => r[i + 1]!);
    const d = rows.map((r) => r[i + 1]! - r[1]!);
    const of = (v: number[]) => { const m = v.reduce((a, b) => a + b, 0) / v.length; return `${m.toFixed(4)} ±${(Math.sqrt(v.reduce((a, x) => a + (x - m) ** 2, 0)) / v.length).toFixed(4)}`; };
    const share = (p: number) => `${((100 * xs.filter((x) => x === p).length) / xs.length).toFixed(1)}%`;
    console.log(`${w.padEnd(5)} ${rows.length} hands: ${of(xs)}, against the first ${of(d)}; 4 points ${share(4)}, 2 ${share(2)}, 1 ${share(1)}, euchred ${share(-2)}`);
  });
}

/**
 * What solving the last tricks with every card seen does to a playout: hands the bots called, played out by the
 * lab's fast players with the last two tricks solved and with only the last (forced) one, beside the table's bots.
 *
 *   node scripts/lab/run.mjs scripts/lab/sweeps.ts exact dir=<natural> alone=1 hands=600
 */
export function exact({ dir, alone = 1, hands = 600, prefix = "natural-", times = 1 }: { dir: string; alone?: number; hands?: number; prefix?: string; times?: number }): void {
  const starts: { s: HandState; seed: number }[] = [];
  for (const name of readdirSync(dir).filter((n) => n.startsWith(prefix)))
    for (const line of readFileSync(`${dir}/${name}`, "utf8").split("\n")) {
      if (!line.endsWith("}") || starts.length >= hands) continue;
      const { seed, salt, log } = JSON.parse(line) as { seed: number; salt?: number; log: Action[] };
      if (log.some(isAlone) !== (alone === 1)) continue;
      let s = naturalDeal(seed, salt);
      for (const a of log) s = applyAction(s, a);
      if (s.phase === "play") starts.push({ s, seed });
    }
  const base = { bidSamples: 16, discardSamples: 0, ownLaterBids: "bot" as const, table: { level: "expert" as const } };
  let first: number[] | null = null;
  for (const [name, o] of [
    ["fast, last two solved", { playerSamples: 16, exactTricks: 2 }],
    ["fast, none solved", { playerSamples: 16, exactTricks: 1 }],
    ["table bots", { playerSamples: 96, exactTricks: 1 }],
  ] as const) {
    const began = performance.now();
    const got: number[] = [];
    for (let t = 0; t < times; t++) for (const { s, seed } of starts) got.push(OUTCOME_POINTS[rollout(s, teamOf(s.maker!), { ...base, ...o, seed }, mixSeed(seed, t), new Map())]!);
    const ms = (performance.now() - began) / got.length;
    first ??= got;
    const of = (v: number[]) => { const m = v.reduce((a, b) => a + b, 0) / v.length; return `${m.toFixed(3)} ±${(Math.sqrt(v.reduce((a, x) => a + (x - m) ** 2, 0)) / v.length).toFixed(3)}`; };
    console.log(`${name.padEnd(22)} ${of(got)}, against the first ${of(got.map((x, i) => x - first![i]!))}; all five ${((100 * got.filter((x) => x >= 2).length) / got.length).toFixed(1)}%, euchred ${((100 * got.filter((x) => x === -2).length) / got.length).toFixed(1)}%; ${ms.toFixed(1)} ms a hand`);
  }
}

/**
 * Whether the bots go alone on the right hands: calls they make on which going alone and taking partner along
 * come within `near` points of each other in the search, both played out on `deals` deals.
 *
 *   node scripts/lab/shards.mjs procs=5 shards=5 per=2000 first=7000001 -- scripts/lab/sweeps.ts choices out=<dir>/c-{i}.jsonl
 *   node scripts/lab/run.mjs scripts/lab/sweeps.ts choicesReport files=<a,b,...>
 */
export function choices({ out, first = 1, seeds = 100, deals = 60, near = 0.6 }: { out: string; first?: number; seeds?: number; deals?: number; near?: number }): void {
  for (let seed = first; seed < first + seeds; seed++) {
    let s = naturalDeal(seed);
    for (let k = 0; s.phase === "bid1" || s.phase === "bid2"; k++) {
      const view = observe(s, s.turn);
      const { action, values } = chooseAction(view, { ...BOT_LEVELS.expert, seed: mixSeed(seed, k) });
      if (action.type !== "pass") {
        const of = (alone: boolean) => values.find((v) => (v.action.type === "orderUp" || (v.action.type === "callTrump" && action.type === "callTrump" && v.action.suit === action.suit)) && isAlone(v.action) === alone);
        const [w, l] = [of(false), of(true)];
        if (w && l && Math.abs(l.value - w.value) < near) {
          const team = teamOf(s.turn);
          const gaps = sampleDeals(view, deals, createRng(mixSeed(seed, 77)), LAB).map((deal, d) => {
            const points = (a: Action) => pointsOf(playOn(applyAction(deal, a), mixSeed(seed, d), 24, new Map()), team);
            return points(l.action) - points(w.action);
          });
          appendFileSync(out, JSON.stringify([seed, isAlone(action) ? 1 : 0, l.value - w.value, gaps.reduce((a, b) => a + b, 0) / deals]) + "\n");
        }
        break;
      }
      s = applyAction(s, action);
    }
  }
}
export function choicesReport({ files }: { files: string }): void {
  const rows = files.split(",").flatMap((f) => readFileSync(f, "utf8").trim().split("\n").map((l) => JSON.parse(l) as [number, number, number, number]));
  const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
  const of = (v: number[]) => `${mean(v).toFixed(3)} ±${(Math.sqrt(v.reduce((a, x) => a + (x - mean(v)) ** 2, 0)) / v.length).toFixed(3)}`;
  for (let from = -0.6; from < 0.59; from += 0.1) {
    const g = rows.filter((r) => r[2] >= from && r[2] < from + 0.1);
    if (g.length > 5) console.log(`the search has alone ahead by ${from.toFixed(1)} to ${(from + 0.1).toFixed(1)}: ${g.length} calls, played out ${of(g.map((r) => r[3]))}`);
  }
  for (const margin of [-0.1, -0.05, 0, 0.05, 0.1, 0.15, 0.2, 9]) console.log(`alone when ahead by ${margin}: ${((100 * rows.filter((r) => r[2] >= margin).length) / rows.length).toFixed(0)}% of these calls, worth ${of(rows.map((r) => (r[2] >= margin ? r[3] : 0)))} over never`);
}
