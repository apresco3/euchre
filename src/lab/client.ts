import { poolSize } from "../analysis/client";
import { CHUNK_DEALS, type Comparison, type GridCell, type LabChunk, type LabJob, type LabOptions, type LabResult, type SamplePlayout, compare as compareOptions, prepare, scoreGrid, summarize } from "./evaluate";
import type { LabMessage, LabRequest } from "./respond";
import type { LabPosition } from "./position";

/**
 * A lab evaluation running in background workers: a first estimate after
 * one chunk of deals (about a second), then a sharper one with every chunk
 * that comes in, until it is stopped, has used `maxDeals`, or the figures
 * are as tight as asked.
 *
 * The workers are a pool of the size the review uses (`poolSize`), each
 * working on the next chunk of deals not yet handed out. Results are read
 * off the run of chunks from the first with no gap, so what is reported
 * never depends on which worker happened to finish first: the same
 * position, seed and number of deals give the same numbers on any machine.
 */

export interface LabRunOptions extends LabOptions {
  /** Stop after this many deals (rounded up to whole chunks). Default 4,000. */
  readonly maxDeals?: number;
  /**
   * Stop once the gap between the best option (by chance of winning) and
   * every other is known this well: one standard error of the gap, in hand
   * points and in chance of winning (0.01 is one percentage point). Either
   * may be left out; with both, both must be met.
   */
  readonly target?: { readonly points?: number; readonly win?: number };
  /** Never stop on `target` before this many deals: early errors are themselves rough. Default 200. */
  readonly minDeals?: number;
  /** Told of every new result. */
  readonly onProgress?: (result: LabResult) => void;
  /** Workers to use; by default it goes by the machine's cores, as the review does. */
  readonly workers?: number;
  /** Makes the workers; for tests. */
  readonly spawn?: () => LabWorker;
}

/** The little of a Worker the pool uses. */
export interface LabWorker {
  postMessage(request: LabRequest): void;
  onmessage: ((event: { data: LabMessage }) => void) | null;
  onerror: ((event: { message?: string }) => void) | null;
  terminate(): void;
}

export interface LabRun {
  /** The final result: at the deal limit, at the target, or what there was when `stop` was called. Rejects on `cancel` or an illegal position. */
  readonly done: Promise<LabResult>;
  /** The checked position the run works on (null if it was not a legal one). */
  readonly job: LabJob | null;
  /** The latest result, or null before the first chunk is in. */
  latest(): LabResult | null;
  /** The chunks the latest result was read from. */
  chunks(): LabChunk[];
  /**
   * The chance of winning at every score, from the deals played so far:
   * for one option, or the gap between two (first minus second) with a
   * verdict per score. grid[yours][theirs]. See `scoreGrid`.
   */
  grid(first: number, second?: number): GridCell[][];
  /** Two options against each other on the deals played so far. */
  compare(first: number, second: number): Comparison;
  /** A few playouts of one option to watch, worked out in a worker of their own; works during a run and after it. */
  samples(option: number, count?: number): Promise<SamplePlayout[]>;
  /**
   * Carries a finished or stopped run on for `deals` more (the same
   * position, seed and options: the deals already played are kept and the
   * next ones are the ones a longer run would have got to). The promise is
   * the new final result; `onProgress`, `stop` and `cancel` work as before.
   * `target` replaces the run's target for this stretch (pass null for none).
   * Rejects if the run is still going or was cancelled.
   */
  more(deals: number, target?: LabRunOptions["target"] | null): Promise<LabResult>;
  /** Ends the run and resolves the pending promise with the latest result (rejects if no chunk has come in yet). */
  stop(): void;
  /** Ends the run and rejects the pending promise. The run cannot be carried on afterwards. */
  cancel(): void;
}

let runs = 0;

/** Whether the latest result is as tight as the target asks. */
export function reached(result: LabResult, target: LabRunOptions["target"], minDeals: number): boolean {
  if (!target || (target.points === undefined && target.win === undefined) || result.deals < minDeals) return false;
  if (result.againstBest.length === 0) return true;
  return result.againstBest.every((c) => (target.points === undefined || c.points.error <= target.points) && (target.win === undefined || c.win.error <= target.win));
}

export function startLab(position: LabPosition, options: LabRunOptions): LabRun {
  const { maxDeals = 4000, minDeals = 200, onProgress, workers = poolSize(), spawn = () => new Worker(new URL("./lab.worker.ts", import.meta.url), { type: "module" }) as unknown as LabWorker, ...labOptions } = options;
  delete (labOptions as { target?: unknown }).target;
  let target = options.target;
  const run = ++runs;
  let limit = Math.max(1, Math.ceil(maxDeals / CHUNK_DEALS));
  const chunks: LabChunk[] = [];
  let pool: LabWorker[] = [];
  let job: LabJob | null = null;
  let nextId = 1;
  /** Chunks 0 … reported − 1 are in, and the result over them is `latest`. */
  let reported = 0;
  let latest: LabResult | null = null;
  /** Chunks handed to a worker in this stretch and not yet back. */
  const out = new Set<number>();
  let over = true;
  let cancelled = false;
  let resolve: (result: LabResult) => void = () => {};
  let reject: (error: Error) => void = () => {};

  const end = (error?: Error) => {
    if (over) return;
    over = true;
    for (const worker of pool) worker.terminate();
    pool = [];
    out.clear();
    if (error || !latest) reject(error ?? new Error("Stopped before the first result"));
    else resolve(latest);
  };

  const take = (chunk: LabChunk) => {
    chunks[chunk.index] = chunk;
    out.delete(chunk.index);
    // Go through the run of chunks one at a time: where it stops must not depend on how many arrived together.
    while (!over && chunks[reported] !== undefined) {
      reported++;
      latest = summarize(job!, chunks.slice(0, reported));
      onProgress?.(latest);
      if (reported >= limit || reached(latest, target, minDeals)) end();
    }
  };

  /** The next chunk nobody has: one that came in before an earlier stop is not worked out twice. */
  const feed = (worker: LabWorker) => {
    if (over) return;
    for (let index = reported; index < limit; index++) {
      if (chunks[index] !== undefined || out.has(index)) continue;
      out.add(index);
      worker.postMessage({ id: nextId++, run, position, options: labOptions, chunk: index });
      return;
    }
  };

  /** Starts a stretch of work up to `limit` chunks; its promise is the result it ends with. */
  const begin = (): Promise<LabResult> => {
    const promise = new Promise<LabResult>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    over = false;
    // A stretch with nothing left to do (the chunks are already in) ends at once.
    while (!over && chunks[reported] !== undefined) take(chunks[reported]!);
    if (!over && reported >= limit) end();
    for (let i = 0; !over && i < Math.min(workers, limit - reported); i++) {
      const worker = spawn();
      pool.push(worker);
      worker.onmessage = ({ data }) => {
        if (over || !pool.includes(worker)) return;
        if (!data.ok) return end(new Error(data.error));
        if ("chunk" in data) take(data.chunk);
        feed(worker);
      };
      worker.onerror = (e) => end(new Error(e.message || "The lab stopped unexpectedly"));
      feed(worker);
    }
    return promise;
  };

  const need = (): LabJob => {
    if (!job) throw new Error("The position is not a legal one");
    return job;
  };
  const handle = (done: Promise<LabResult>): LabRun => ({
    done,
    job,
    latest: () => latest,
    chunks: () => chunks.slice(0, reported),
    grid: (first, second) => scoreGrid(need(), chunks.slice(0, reported), first, second),
    compare: (first, second) => compareOptions(need(), chunks.slice(0, reported), first, second),
    samples: (option, count = 3) =>
      new Promise<SamplePlayout[]>((res, rej) => {
        need();
        // A worker of its own, so that a run under way is not held up and a finished one needs none kept alive.
        const worker = spawn();
        const finish = (settle: () => void) => {
          worker.terminate();
          settle();
        };
        worker.onmessage = ({ data }) => finish(() => (data.ok && "samples" in data ? res(data.samples) : rej(new Error(data.ok ? "Unexpected answer" : data.error))));
        worker.onerror = (e) => finish(() => rej(new Error(e.message || "The lab stopped unexpectedly")));
        worker.postMessage({ id: nextId++, run, position, options: labOptions, chunk: 0, samples: { option, count } });
      }),
    more: (deals, newTarget) => {
      if (!over) return Promise.reject(new Error("The run is still going"));
      if (cancelled || !job) return Promise.reject(new Error("The run was cancelled"));
      if (newTarget !== undefined) target = newTarget ?? undefined;
      limit = reported + Math.max(1, Math.ceil(deals / CHUNK_DEALS));
      return begin();
    },
    stop: () => end(),
    cancel: () => {
      cancelled = true;
      end(new Error("Cancelled"));
    },
  });

  try {
    // Checked here first, so that an illegal position is reported at once and with every problem listed.
    job = prepare(position, labOptions);
  } catch (error) {
    cancelled = true;
    const failed = Promise.reject<LabResult>(error instanceof Error ? error : new Error(String(error)));
    failed.catch(() => {});
    return handle(failed);
  }
  return handle(begin());
}
