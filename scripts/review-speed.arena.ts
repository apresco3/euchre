import { it } from "vitest";
import { matchHands } from "../src/engine/timeline";
import { DEFAULT_ANALYSIS, type DecisionReview, type GameReview, nextReview } from "../src/analysis/analyze";
import type { AnalysisMessage, AnalysisRequest, WorkerRequest } from "../src/analysis/analysis.worker";
import { answer } from "../src/analysis/respond";
import { MatchAnalysis } from "../src/analysis/client";
import type { BotLevel } from "../src/ai/search";
import { env, playMatch, rulesBot, selected } from "./lib";

/**
 * How long a review takes to arrive, stage by stage, through the real
 * scheduler (MatchAnalysis) on a pool of pretend workers.
 *
 *   RUN=review-speed npm run arena
 *
 * Times are processor time, so a busy machine does not stretch them.
 *
 * Each game (SEEDS, default 7,777,31337; all four seats played by the
 * rule-based bot, South reviewed) is analyzed from scratch, as a shared link
 * is. Every request is really computed, once, on this one core and timed;
 * the pool is then simulated in virtual time for each size in WORKERS
 * (default 1,2,8), a worker being busy for as long as its request took. So
 * the figures are what a machine with that many free cores would show, and
 * they do not depend on what else this machine is doing in parallel.
 *
 * Prints when the review opens (every own decision looked at), when the
 * player's own grades are settled, when half and all of the other seats'
 * decisions are in, when "Cards or play?" can show (every hand looked at all
 * round: "split") and when its deals are valued ("deals"), and where the
 * one-core time went. DEALS=0 leaves the deals' playouts out, to see what
 * they add. LEVEL=casual|strong
 * tells the review the table's level. The DECISIONS line holds every
 * decision's final grade and loss: save two runs' output and compare them
 * with `node scripts/review-compare.mjs before.log after.log`.
 */

interface Timed {
  readonly message: AnalysisMessage;
  readonly ms: number;
}

/** Virtual time: workers answer after as long as their request really took to compute. */
class Sim {
  now = 0;
  private readonly events: { at: number; order: number; run: () => void }[] = [];
  private order = 0;
  schedule(at: number, run: () => void): void {
    this.events.push({ at, order: this.order++, run });
  }
  async drain(): Promise<void> {
    while (this.events.length > 0) {
      let first = 0;
      this.events.forEach((e, i) => {
        const f = this.events[first]!;
        if (e.at < f.at || (e.at === f.at && e.order < f.order)) first = i;
      });
      const event = this.events.splice(first, 1)[0]!;
      this.now = event.at;
      event.run();
      // Let the promises the answer resolved run before time moves on.
      await new Promise((resolve) => setImmediate(resolve));
    }
  }
}

declare const setImmediate: (run: (value: unknown) => void) => void;
declare const process: { cpuUsage(): { user: number; system: number } };

/** Processor time this process has used: unlike the clock, it does not count time spent waiting for a busy machine. */
const cpuMs = () => process.cpuUsage().user / 1000;

const phaseOf = (request: AnalysisRequest): string => {
  const { before } = request;
  if (before.phase !== "play") return before.phase === "discard" ? "discard" : "bid";
  return `trick${before.tricks.length + 1}`;
};

it.runIf(selected("review-speed"))("time for a review to arrive, by stage and pool size", async () => {
  const seeds = (env.SEEDS ?? "7,777,31337").split(",").map(Number);
  const pools = (env.WORKERS ?? "1,2,8").split(",").map(Number);
  const level = env.LEVEL as BotLevel | undefined;
  const out: unknown[] = [];
  const totals = new Map<string, { ms: number; n: number; deals: number }>();
  const stages: Record<string, number[]> = {};
  const note = (key: string, value: number) => (stages[key] ??= []).push(value);

  for (const seed of seeds) {
    const match = playMatch(seed, () => rulesBot);
    const memo = new Map<string, Timed>();
    const compute = (request: WorkerRequest): Timed => {
      if (request.type === "deal") {
        const key = `deal ${request.seed}`;
        let timed = memo.get(key);
        if (!timed) {
          const start = cpuMs();
          timed = { message: answer(request), ms: cpuMs() - start };
          memo.set(key, timed);
          const t = totals.get("deal values") ?? { ms: 0, n: 0, deals: 0 };
          t.ms += timed.ms;
          t.n++;
          t.deals += request.playouts;
          totals.set("deal values", t);
        }
        return timed;
      }
      const { id: _, before: __, progress, ...rest } = request;
      const key = JSON.stringify({ ...rest, resumed: progress !== undefined });
      let timed = memo.get(key);
      if (!timed) {
        const start = cpuMs();
        const message = answer(progress ? { ...request, progress: structuredClone(progress) } : request);
        timed = { message, ms: cpuMs() - start };
        memo.set(key, timed);
        const own = request.before.turn === 0;
        const kind = `${own ? "own" : "others"} ${request.options.firstLook ? "first look" : "settle"} ${phaseOf(request)}`;
        const t = totals.get(kind) ?? { ms: 0, n: 0, deals: 0 };
        t.ms += timed.ms;
        t.n++;
        if (message.type === "decision") t.deals += message.review.deals ?? 0;
        totals.set(kind, t);
      }
      return timed;
    };

    for (const workers of pools) {
      const sim = new Sim();
      class SimWorker {
        onmessage: ((event: { data: AnalysisMessage }) => void) | null = null;
        onerror: ((event: { message: string }) => void) | null = null;
        postMessage(request: WorkerRequest): void {
          const { message, ms } = compute(request);
          // A copy, as a real worker's answer is: work resumed from it must not change what was timed.
          sim.schedule(sim.now + ms, () => this.onmessage?.({ data: structuredClone({ ...message, id: request.id }) as AnalysisMessage }));
        }
        terminate(): void {}
      }
      (globalThis as { Worker?: unknown }).Worker = SimWorker;
      const analysis = new MatchAnalysis(0, { ...DEFAULT_ANALYSIS, ...(level ? { level } : {}), ...(env.DEALS === "0" ? { dealPlayouts: 0 } : {}) }, workers);
      const job = analysis.finish(match, () => {});
      const othersTotal = matchHands(match).reduce((n, h) => n + h.log.filter((e) => e.seat !== 0).length, 0);
      const marks: { open?: number; settled?: number; half?: number; bids?: number; split?: number; deals?: number; full?: number; versions: number } = { versions: 0 };
      const others = (review: GameReview) => review.hands.flatMap((h) => h.others ?? []);
      const otherBids = matchHands(match).reduce((n, h) => n + h.log.filter((e) => e.seat !== 0 && e.action.type !== "play").length, 0);
      const follow = (review: GameReview) => {
        marks.versions++;
        marks.open ??= sim.now;
        const own = review.hands.flatMap((h) => h.decisions);
        if (!own.some((d) => d.provisional)) marks.settled ??= sim.now;
        const got = others(review);
        if (got.length * 2 >= othersTotal) marks.half ??= sim.now;
        if (got.filter((d) => d.before.phase !== "play").length >= otherBids) marks.bids ??= sim.now;
        if (review.hands.every((h) => h.others)) marks.split ??= sim.now;
        if (review.hands.every((h) => h.deal)) marks.deals ??= sim.now;
        if (!review.pending) marks.full = sim.now;
        void nextReview(review)?.then(follow);
      };
      void job.promise.then(follow);
      await sim.drain();
      const review = await job.full;
      analysis.dispose();
      const s = (ms: number | undefined) => (ms === undefined ? "-" : (ms / 1000).toFixed(1));
      console.log(
        `seed ${seed}, ${review.hands.length} hands, ${workers} worker(s): opens ${s(marks.open)} s, own settled ${s(marks.settled)} s, ` +
          `others' bids ${s(marks.bids)} s, half of others ${s(marks.half)} s, split ${s(marks.split)} s, deals ${s(marks.deals)} s, everything ${s(marks.full)} s (${marks.versions} versions)`,
      );
      for (const key of ["open", "settled", "bids", "half", "split", "deals", "full"] as const) note(`${workers} ${key}`, (marks[key] ?? NaN) / 1000);
      if (workers === pools[0]) {
        const all: DecisionReview[] = review.hands.flatMap((h) => [...h.decisions, ...(h.others ?? [])]);
        for (const h of review.hands) {
          for (const d of [...h.decisions, ...(h.others ?? [])]) {
            out.push({ seed, hand: h.handNumber, step: d.step, seat: d.seat, phase: d.before.phase, grade: d.grade, loss: +d.loss.toFixed(4), deals: d.deals ?? 0 });
          }
        }
        console.log(`seed ${seed}: accuracy by seat ${review.players.map((p) => p?.accuracy.toFixed(1)).join(" / ")}, ${all.length} decisions`);
      }
    }
  }

  const sum = [...totals.values()].reduce((n, t) => n + t.ms, 0);
  console.log(`One core, ${seeds.length} games: ${(sum / 1000).toFixed(0)} s`);
  for (const [kind, t] of [...totals].sort((a, b) => b[1].ms - a[1].ms)) {
    console.log(`  ${kind.padEnd(24)} ${(t.ms / 1000).toFixed(1).padStart(7)} s  ${((100 * t.ms) / sum).toFixed(0).padStart(3)}%  ${String(t.n).padStart(4)} requests  ${(t.deals / t.n).toFixed(0).padStart(4)} deals each  ${(t.ms / Math.max(1, t.deals)).toFixed(1)} ms/deal`);
  }
  const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
  for (const workers of pools) {
    const m = (key: string) => avg(stages[`${workers} ${key}`]!).toFixed(1);
    console.log(`MEAN ${workers} worker(s): opens ${m("open")} s, own settled ${m("settled")} s, others' bids ${m("bids")} s, half of others ${m("half")} s, split ${m("split")} s, deals ${m("deals")} s, everything ${m("full")} s`);
  }
  console.log(`DECISIONS ${JSON.stringify(out)}`);
});
