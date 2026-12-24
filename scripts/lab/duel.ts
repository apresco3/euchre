import { appendFileSync, readFileSync } from "node:fs";
import { type Action, type HandState, type Seat, type Team, actionEquals, applyAction, dealHand, nextSeat, teamOf } from "../../src/engine/hand";
import { deckFor } from "../../src/engine/match";
import { mixSeed } from "../../src/engine/rng";
import { heuristicAction } from "../../src/ai/heuristic";
import { observe } from "../../src/engine/view";
import { botMove } from "../../src/ai/botMove";
import { BOT_LEVELS, type BotLevel, type SearchOptions } from "../../src/ai/search";

/**
 * Two kinds of bot on the same cards, for telling small differences apart. Every deal is played twice, A as
 * South and North and then as West and East, and every move of the hand has the same seed both times, so
 * a deal on which A and B do the same comes out level and only real differences are counted.
 *
 *   node scripts/lab/shards.mjs procs=5 shards=5 per=8000 first=1 -- scripts/lab/duel.ts play a=expert b=before-expert out=<dir>/d-{i}.jsonl
 *   node scripts/lab/run.mjs scripts/lab/duel.ts report files=<a,b,...>
 *
 * A and B are a level, "rules", "net:<weights.bin>" (the stranger of sparring.ts), "own:<own.bin>" (our network, scripts/net), search options as JSON laid over a level
 * ('{"level":"strong","callMargin":0.1}'), or "before-" and a level: the bots of an older version, whose
 * `src` has been copied to `before/src` in the project's folder (not to be committed).
 */
/** A move; with the match score by team, one made to win the game. */
export type Mover = (s: HandState, seed: number, scores?: readonly [number, number]) => Action;
export async function bot(spec: string): Promise<Mover> {
  if (spec === "rules") return (s) => heuristicAction(observe(s, s.turn));
  if (spec.startsWith("before-")) {
    const [search, move] = ["/before/src/ai/search.ts", "/before/src/ai/botMove.ts"];
    const level = ((await import(/* @vite-ignore */ search!)) as { BOT_LEVELS: typeof BOT_LEVELS }).BOT_LEVELS[spec.slice(7) as BotLevel];
    const old = (await import(/* @vite-ignore */ move!)) as { botMove: typeof botMove };
    return (s, seed, scores) => old.botMove(observe(s, s.turn), { ...level, seed, ...(scores ? { scores } : {}) }).action;
  }
  if (spec.startsWith("own:")) {
    const net = new (await import("../net/own")).OwnNet(spec.slice(4));
    return (s) => net.pick(s);
  }
  if (spec.startsWith("net:")) return (await import("./sparring")).stranger(spec.slice(4));
  const { level = "expert", ...rest } = spec in BOT_LEVELS ? { level: spec as BotLevel } : (JSON.parse(spec) as Partial<SearchOptions> & { level?: BotLevel });
  return (s, seed, scores) => botMove(observe(s, s.turn), { ...BOT_LEVELS[level], ...rest, seed, ...(scores ? { scores } : {}) }).action;
}

const SALT = 0xd0e1;
function on(s: HandState, a: Mover, b: Mover, aTeam: Team, seed: number, until: (s: HandState) => boolean): HandState {
  while (!until(s)) s = applyAction(s, (teamOf(s.turn) === aTeam ? a : b)(s, mixSeed(seed, s.log.length)));
  return s;
}

/** `cards=0` says that A and B play their cards alike, so that hands bid alike need not be played out. */
export async function play({ a, b, out, first = 1, seeds = 100, cards = 1 }: { a: string; b: string; out: string; first?: number; seeds?: number; cards?: number }): Promise<void> {
  const [A, B] = [await bot(a), await bot(b)];
  let text = "";
  for (let n = first; n < first + seeds; n++) {
    const deal = dealHand(deckFor(n, SALT), (n % 4) as Seat);
    const seed = mixSeed(n, SALT);
    const ends = ([0, 1] as const).map((team) => on(deal, A, B, team, seed, (s) => s.phase === "play" || s.phase === "done"));
    const same = ends[0]!.log.length === ends[1]!.log.length && ends[0]!.log.every((e, i) => actionEquals(e.action, ends[1]!.log[i]!.action));
    const row = [n, same ? 0 : 1];
    const done = same && !cards ? null : ends.map((s, team) => on(s, A, B, team as Team, seed, (x) => x.phase === "done"));
    // For each way round: A's points, whether A named trump, and whether alone.
    for (const team of [0, 1] as const) {
      const r = done?.[team]!.result;
      if (!r || r.kind !== "played") row.push(0, 0);
      else row.push(r.scoringTeam === team ? r.points : -r.points, (r.makers === team ? 1 : 2) + (r.alone ? 2 : 0));
    }
    text += `${JSON.stringify(row)}\n`;
    if ((n - first) % 100 === 99) {
      appendFileSync(out, text);
      text = "";
    }
  }
  appendFileSync(out, text);
}

export function report({ files }: { files: string }): void {
  const rows = files.split(",").flatMap((f) => readFileSync(f, "utf8").trim().split("\n").map((l) => JSON.parse(l) as number[]));
  const xs = rows.map((r) => (r[2]! + r[4]!) / 2);
  const m = xs.reduce((p, c) => p + c, 0) / xs.length;
  const e = Math.sqrt(xs.reduce((p, x) => p + (x - m) ** 2, 0) / xs.length / xs.length);
  const sides = rows.flatMap((r) => [[r[2]!, r[3]!], [r[4]!, r[5]!]] as [number, number][]).filter(([, k]) => k > 0);
  const tell = (mine: boolean) => {
    const calls = sides.filter(([, k]) => (k % 2 === 1) === mine);
    const lone = calls.filter(([, k]) => k > 2);
    const euchred = (g: [number, number][]) => g.filter(([p]) => (mine ? -p : p) === 2).length;
    const pct = (x: number, of: number) => `${((100 * x) / Math.max(1, of)).toFixed(1)}%`;
    return `calls ${pct(calls.length, sides.length)}, euchred ${pct(euchred(calls), calls.length)}, alone ${pct(lone.length, calls.length)} (swept ${pct(lone.filter(([p]) => Math.abs(p) === 4).length, lone.length)})`;
  };
  console.log(`${rows.length} deals, bid differently ${((100 * rows.filter((r) => r[1]).length) / rows.length).toFixed(1)}%: A ${m >= 0 ? "+" : ""}${m.toFixed(4)} ±${e.toFixed(4)} points a hand (standard error)\n  A ${tell(true)}\n  B ${tell(false)}`);
}

/**
 * Whole games to 10, bots playing to the score (Casual bots never do), each game's cards played twice with the
 * sides changed over. A row is [seed, A's wins of 2]; `matchReport` adds them up.
 *
 *   node scripts/lab/shards.mjs procs=5 shards=5 per=400 first=1 -- scripts/lab/duel.ts games a=expert b=before-expert out=<dir>/m-{i}.jsonl
 */
export async function games({ a, b, out, first = 1, seeds = 100 }: { a: string; b: string; out: string; first?: number; seeds?: number }): Promise<void> {
  const [A, B] = [await bot(a), await bot(b)];
  const plain = [a, b].map((x) => x === "rules" || x.includes("casual"));
  for (let n = first; n < first + seeds; n++) {
    let wins = 0;
    for (const aTeam of [0, 1] as const) {
      const score: [number, number] = [0, 0];
      let dealer = (n % 4) as Seat;
      for (let h = 1; Math.max(score[0], score[1]) < 10; h++) {
        let s = dealHand(deckFor(mixSeed(n, 0x6a3e), h), dealer);
        const seed = mixSeed(mixSeed(n, 0x6a3f), h);
        while (s.phase !== "done") {
          const mine = teamOf(s.turn) === aTeam;
          s = applyAction(s, (mine ? A : B)(s, mixSeed(seed, s.log.length), plain[mine ? 0 : 1] ? undefined : score));
        }
        const r = s.result!;
        if (r.kind === "played") score[r.scoringTeam] += r.points;
        dealer = nextSeat(dealer);
      }
      if (score[aTeam] >= 10) wins++;
    }
    appendFileSync(out, `${JSON.stringify([n, wins])}\n`);
  }
}
export function matchReport({ files }: { files: string }): void {
  const xs = files.split(",").flatMap((f) => readFileSync(f, "utf8").trim().split("\n").map((l) => (JSON.parse(l) as number[])[1]! / 2));
  const m = xs.reduce((p, c) => p + c, 0) / xs.length;
  console.log(`${2 * xs.length} games: A wins ${(100 * m).toFixed(1)}% ±${(100 * Math.sqrt(xs.reduce((p, x) => p + (x - m) ** 2, 0)) / xs.length).toFixed(1)} (standard error)`);
}
