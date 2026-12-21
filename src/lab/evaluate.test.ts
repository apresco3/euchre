import { describe as suite, expect, it, vi } from "vitest";
import { cardEquals, parseCard } from "../engine/cards";
import { type LabWorker, startLab } from "./client";
import { CHUNK_DEALS, type LabChunk, compare, evaluatePosition, prepare, replayPlayout, runChunk, samplePlayouts, scoreGrid, summarize } from "./evaluate";
import { answerLab } from "./respond";
import { type LabPosition, PositionError } from "./position";

// Playouts take a moment each, and a busy machine makes them slower.
vi.setConfig({ testTimeout: 240_000 });

const cards = (s: string) => s.split(" ").map(parseCard);
/** First to act with both bowers, the ace and an off-suit ace: ordering up is plainly right. */
const strong: LabPosition = { position: 1, upcard: parseCard("9S"), hand: cards("JS JC AS AH 9D") };
/** First to act with nothing. */
const weak: LabPosition = { position: 1, upcard: parseCard("JS"), hand: cards("9H 10H 9D 10D 9C") };
const fast = { seed: 5, strength: "fast" } as const;
const order = { type: "orderUp", alone: false } as const;
const pass = { type: "pass" } as const;

suite("lab evaluation", () => {
  it("gives the same numbers for the same position, seed and deals, whatever order the chunks are run in", () => {
    const job = prepare(strong, { ...fast, only: [pass, order] });
    const a = [0, 1, 2].map((i) => runChunk(job, i));
    const again = prepare(strong, { ...fast, only: [pass, order] });
    const b = [2, 0, 1].map((i) => runChunk(again, i));
    expect(summarize(again, b)).toEqual(summarize(job, a));
    expect(summarize(job, a).deals).toBe(3 * CHUNK_DEALS);
    // Another seed is other deals.
    const other = prepare(strong, { ...fast, seed: 6, only: [pass, order] });
    expect(runChunk(other, 0).points).not.toEqual(a[0]!.points);
    // Only the run of chunks from the first counts: a gap stops it.
    expect(summarize(job, [a[0]!, a[2]!]).deals).toBe(CHUNK_DEALS);
  });

  it("reports points, the chance of winning, how hands end and the method", () => {
    const r = evaluatePosition(weak, { ...fast, deals: 48, only: [pass, order] });
    expect(r.engine).toMatch(/^lab-/);
    expect(r).toMatchObject({ seed: 5, deals: 48, strength: "fast", scoreAware: false, equity: "blind", equityProvisional: false, score: [0, 0], weDealNext: true });
    expect(r.effectiveDeals).toBe(48);
    expect(r.candidates).toBeGreaterThanOrEqual(48 * 32);
    const [passed, ordered, alone] = [r.options[0]!, r.options[1]!, r.options[2]!];
    expect(alone.scored).toBe(false);
    // Ordering a jack to the dealer on nothing is a euchre nearly every time.
    expect(passed.points.mean).toBeGreaterThan(ordered.points.mean);
    expect(passed.win.mean).toBeGreaterThan(ordered.win.mean);
    expect(ordered.whenWeCall.euchred).toBeGreaterThan(0.8);
    expect(ordered.points.error).toBeGreaterThan(0);
    expect(ordered.weCall).toBe(1);
    expect(ordered.whenWeCall.made + ordered.whenWeCall.euchred).toBeCloseTo(1, 12);
    const shares = Object.values(ordered.outcomes).reduce((x, y) => x + y, 0);
    expect(shares).toBeCloseTo(1, 12);
    expect(passed.weCall + passed.theyCall).toBeCloseTo(1, 12);
    expect(r.bestByPoints).toBe(0);
    expect(r.bestByWin).toBe(0);
    expect(r.riskTrade).toBeNull();
    const gap = r.againstBest[0]!;
    expect(gap).toMatchObject({ first: 0, second: 1, deals: 48 });
    expect(gap.points.verdict).toBe("first");
    expect(gap.points.low).toBeGreaterThan(0);
    expect(gap.histogram.reduce((n, bin) => n + bin.deals, 0)).toBe(48);
    // The chance of winning is the points read through the equity table: giving two points away leaves less than there was.
    expect(ordered.win.mean).toBeLessThan(r.winBefore);
  });

  it("calls a gap it can't tell from nothing too close to call", () => {
    // K♠ and Q♠ next to each other in one hand are the same card for every purpose.
    const lead: LabPosition = { position: 1, upcard: parseCard("9H"), bids: [order], hand: cards("KS QS 9C 9D 10D") };
    const job = prepare(lead, { ...fast, only: [{ type: "play", card: parseCard("KS") }, { type: "play", card: parseCard("QS") }] });
    const chunks = [runChunk(job, 0), runChunk(job, 1)];
    const scored = job.actions.map((_, i) => i).filter((i) => job.scored[i]);
    const c = compare(job, chunks, scored[0]!, scored[1]!);
    expect(c.points.verdict).toBe("tooClose");
    expect(c.win.verdict).toBe("tooClose");
    expect(Math.abs(c.points.mean)).toBeLessThan(0.5);
  });

  it("reads the score into the chance of winning without changing the playouts", () => {
    const level = evaluatePosition(weak, { ...fast, deals: 32, only: [pass, order] });
    const late = evaluatePosition({ ...weak, score: [9, 6] }, { ...fast, deals: 32, only: [pass, order] });
    // The same deals and the same play: points are identical, the chance of winning is not.
    expect(late.options.map((o) => o.points)).toEqual(level.options.map((o) => o.points));
    expect(late.options[0]!.win.mean).toBeGreaterThan(level.options[0]!.win.mean);
    expect(late.winBefore).toBeGreaterThan(0.7);
    // The grid of scores comes from the same deals: its cells at these two scores are the two results.
    const job = prepare(weak, { ...fast, only: [pass, order] });
    const chunks = [0, 1, 2, 3].map((i) => runChunk(job, i));
    const grid = scoreGrid(job, chunks, 0);
    expect(grid).toHaveLength(10);
    expect(grid[0]![0]!.mean).toBeCloseTo(level.options[0]!.win.mean, 12);
    expect(grid[9]![6]!.mean).toBeCloseTo(late.options[0]!.win.mean, 12);
    const gaps = scoreGrid(job, chunks, 0, 1);
    expect(gaps[9]![6]!.mean).toBeCloseTo(late.options[0]!.win.mean - late.options[1]!.win.mean, 12);
    expect(["first", "second", "tooClose"]).toContain(gaps[9]![6]!.verdict);
    // At 9–9 the hand is the game: passing and ordering differ by who scores, whatever the points.
    expect(Math.abs(gaps[9]![9]!.mean)).toBeLessThanOrEqual(1);
    expect(level.kept).toBe(1);
    expect(level.pointOfView).toBe(1);
    expect(level.options[0]!.scores).toBeGreaterThanOrEqual(0);
    // With play to the score switched on, the bots inside the playouts are given the score.
    const aware = evaluatePosition({ ...weak, score: [9, 6] }, { ...fast, deals: 16, scoreAware: true, only: [pass, order] });
    expect(aware.scoreAware).toBe(true);
    expect(aware.deals).toBe(16);
  });

  it("deals only what the position leaves open: stated cards stay where they are said to be", () => {
    const right = parseCard("JS");
    const position: LabPosition = { position: 1, upcard: parseCard("9S"), hand: cards("AS KS 9H 9D 10C"), holds: [null, [right], null, null], voids: [null, null, ["hearts"], null] };
    const job = prepare(position, fast);
    const samples = samplePlayouts(job, 1, 4, 12);
    expect(samples.length).toBeGreaterThan(0);
    for (const s of samples) {
      expect(s.hands[1]!.some((c) => cardEquals(c, right))).toBe(true);
      expect(s.hands[2]!.some((c) => c.suit === "hearts")).toBe(false);
      expect(s.hands[0]).toEqual(expect.arrayContaining(position.hand as never[]));
    }
  });

  it("hands over playouts that replay as legal hands, the common endings first", () => {
    for (const position of [strong, { position: 3, round: 2, upcard: parseCard("9H"), hand: cards("JD 10D AC 9S 10S") } as LabPosition, { position: 4, upcard: parseCard("9S"), bids: [pass, pass, pass, order], hand: cards("9S KS QH 10H KD 9C") } as LabPosition]) {
      const job = prepare(position, fast);
      const index = job.actions.length - 1;
      const samples = samplePlayouts(job, index, 3, 10);
      expect(samples.length).toBeGreaterThan(0);
      let before = 1;
      for (const s of samples) {
        expect(s.share).toBeLessThanOrEqual(before);
        before = s.share;
        const states = replayPlayout(s);
        const end = states[states.length - 1]!;
        expect(end.phase).toBe("done");
        expect(s.log[s.given]!.action).toEqual(job.actions[index]);
        const result = end.result!;
        if (result.kind === "played") expect(result.scoringTeam === job.valid.view.seat % 2 ? result.points : -result.points).toBe(s.points);
        // The position's own seat holds the cards it was given.
        expect(states[s.given]!.hands[job.valid.view.seat]).toEqual(expect.arrayContaining(position.hand as never[]));
      }
    }
  });

  it("refuses an illegal position with every problem listed", () => {
    expect(() => prepare({ ...strong, hand: cards("JS JC") }, fast)).toThrow(PositionError);
    expect(() => prepare(strong, { ...fast, only: [{ type: "callTrump", suit: "hearts", alone: false }] })).toThrow(/None of the options/);
  });
});

/** Stands in for a real worker: answers on a later tick, in the order asked or, with `shuffle`, the other way round. */
function fakeWorkers(shuffle = false) {
  const made: { terminated: boolean }[] = [];
  let waiting: (() => void)[] = [];
  const flush = () => {
    const now = shuffle ? waiting.reverse() : waiting;
    waiting = [];
    for (const send of now) send();
  };
  const spawn = (): LabWorker => {
    const state = { terminated: false };
    made.push(state);
    const worker: LabWorker = {
      onmessage: null,
      onerror: null,
      postMessage(request) {
        const message = answerLab(request);
        if (waiting.length === 0) setTimeout(flush, 0);
        waiting.push(() => {
          if (!state.terminated) worker.onmessage?.({ data: message });
        });
      },
      terminate() {
        state.terminated = true;
      },
    };
    return worker;
  };
  return { spawn, made };
}

suite("lab runs in workers", () => {
  const options = { ...fast, only: [pass, order] };

  it("refines the result chunk by chunk and ends at the deal limit with the numbers a single thread gives", async () => {
    const seen: number[] = [];
    const workers = fakeWorkers(true);
    const run = startLab(strong, { ...options, maxDeals: 40, workers: 3, spawn: workers.spawn, onProgress: (r) => seen.push(r.deals) });
    const result = await run.done;
    expect(seen).toEqual([8, 16, 24, 32, 40]);
    // The run hands over what the grid and the comparisons are read from.
    expect(scoreGrid(run.job!, run.chunks(), 0, 1)[0]![0]!.mean).toBeCloseTo(result.options[0]!.win.mean - result.options[1]!.win.mean, 12);
    expect(result).toEqual(evaluatePosition(strong, { ...options, deals: 40 }));
    expect(workers.made.every((w) => w.terminated)).toBe(true);
  });

  it("stops at a target error, at the same place however many workers there are", async () => {
    const target = { points: 0.3 };
    const one = await startLab(strong, { ...options, maxDeals: 160, minDeals: 16, target, workers: 1, spawn: fakeWorkers().spawn }).done;
    const four = await startLab(strong, { ...options, maxDeals: 160, minDeals: 16, target, workers: 4, spawn: fakeWorkers(true).spawn }).done;
    expect(one.deals).toBeLessThan(160);
    expect(one.againstBest[0]!.points.error).toBeLessThanOrEqual(0.3);
    expect(four).toEqual(one);
  });

  it("can be stopped with what it has, or cancelled", async () => {
    const workers = fakeWorkers();
    let run!: ReturnType<typeof startLab>;
    const chunksSeen: LabChunk["index"][] = [];
    run = startLab(strong, {
      ...options,
      maxDeals: 4000,
      workers: 2,
      spawn: workers.spawn,
      onProgress: (r) => {
        chunksSeen.push(r.chunks);
        if (r.chunks === 2) run.stop();
      },
    });
    const result = await run.done;
    expect(result.deals).toBe(16);
    expect(chunksSeen).toEqual([1, 2]);
    expect(workers.made.every((w) => w.terminated)).toBe(true);

    const cancelled = startLab(strong, { ...options, maxDeals: 4000, workers: 2, spawn: fakeWorkers().spawn });
    cancelled.cancel();
    await expect(cancelled.done).rejects.toThrow(/Cancelled/);
    await expect(cancelled.more(8)).rejects.toThrow(/cancelled/);
    await expect(startLab({ ...strong, hand: [] }, { ...options, spawn: fakeWorkers().spawn }).done).rejects.toThrow(PositionError);
  });

  it("answers from what it has, and can be carried on to more deals", async () => {
    const seen: number[] = [];
    const run = startLab(weak, { ...options, maxDeals: 16, workers: 3, spawn: fakeWorkers(true).spawn, onProgress: (r) => seen.push(r.deals) });
    expect(run.latest()).toBeNull();
    await expect(run.more(8)).rejects.toThrow(/still going/);
    const first = await run.done;
    expect(first.deals).toBe(16);
    expect(run.latest()).toEqual(first);
    // The grid and the comparison are read off the same deals as the result.
    expect(run.compare(0, 1)).toEqual(first.againstBest[0]);
    expect(run.grid(0)[0]![0]!.mean).toBeCloseTo(first.options[0]!.win.mean, 12);
    expect(run.grid(0, 1)[9]![6]!.verdict).toBeDefined();
    const samples = await run.samples(0, 2);
    expect(samples.length).toBeGreaterThan(0);
    expect(replayPlayout(samples[0]!).at(-1)!.phase).toBe("done");
    // Carried on, it ends where one longer run would have.
    const longer = await run.more(24);
    expect(longer.deals).toBe(40);
    expect(seen).toEqual([8, 16, 24, 32, 40]);
    expect(longer).toEqual(evaluatePosition(weak, { ...options, deals: 40 }));
    expect(run.grid(0)[0]![0]!.mean).toBeCloseTo(longer.options[0]!.win.mean, 12);
    // And again, to a target this time.
    const tight = await run.more(400, { points: 0.5 });
    expect(tight.deals).toBeLessThan(440);
  });
});
