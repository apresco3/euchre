import { poolSize } from "../analysis/client";
import { CHUNK_DEALS, type LabChunk, type LabJob, type LabOptions, type LabResult, prepare, summarize } from "./evaluate";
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
  /** Ends the run and resolves `done` with the latest result (rejects if no chunk has come in yet). */
  stop(): void;
  /** Ends the run and rejects `done`. */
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
  const { maxDeals = 4000, target, minDeals = 200, onProgress, workers = poolSize(), spawn = () => new Worker(new URL("./lab.worker.ts", import.meta.url), { type: "module" }) as unknown as LabWorker, ...labOptions } = options;
  const run = ++runs;
  const limit = Math.max(1, Math.ceil(maxDeals / CHUNK_DEALS));
  const chunks: LabChunk[] = [];
  const pool: LabWorker[] = [];
  let job: LabJob | null = null;
  let next = 0;
  let nextId = 1;
  /** Chunks 0 … reported − 1 are in, and the result over them is `latest`. */
  let reported = 0;
  let latest: LabResult | null = null;
  let over = false;
  let resolve!: (result: LabResult) => void;
  let reject!: (error: Error) => void;
  const done = new Promise<LabResult>((res, rej) => {
    resolve = res;
    reject = rej;
  });

  const end = (error?: Error) => {
    if (over) return;
    over = true;
    for (const worker of pool) worker.terminate();
    pool.length = 0;
    if (error || !latest) reject(error ?? new Error("Stopped before the first result"));
    else resolve(latest);
  };

  const take = (chunk: LabChunk) => {
    chunks[chunk.index] = chunk;
    // Go through the run of chunks one at a time: where it stops must not depend on how many arrived together.
    while (!over && chunks[reported] !== undefined) {
      reported++;
      latest = summarize(job!, chunks.slice(0, reported));
      onProgress?.(latest);
      if (reported >= limit || reached(latest, target, minDeals)) end();
    }
  };

  const feed = (worker: LabWorker) => {
    if (over || next >= limit) return;
    worker.postMessage({ id: nextId++, run, position, options: labOptions, chunk: next++ });
  };

  try {
    // Checked here first, so that an illegal position is reported at once and with every problem listed.
    job = prepare(position, labOptions);
  } catch (error) {
    end(error instanceof Error ? error : new Error(String(error)));
    return { done, stop: () => {}, cancel: () => {} };
  }
  for (let i = 0; i < Math.min(workers, limit); i++) {
    const worker = spawn();
    pool.push(worker);
    worker.onmessage = ({ data }) => {
      if (over) return;
      if (!data.ok) return end(new Error(data.error));
      take(data.chunk);
      feed(worker);
    };
    worker.onerror = (e) => end(new Error(e.message || "The lab stopped unexpectedly"));
    feed(worker);
  }
  return { done, stop: () => end(), cancel: () => end(new Error("Cancelled")) };
}
