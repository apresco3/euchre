import type { Seat } from "../engine/hand";
import type { MatchState } from "../engine/match";
import { matchHands } from "../engine/timeline";
import { type AnalysisOptions, DEFAULT_ANALYSIS, type GameReview, type HandReview, summarize } from "./analyze";
import type { AnalysisMessage, AnalysisRequest } from "./analysis.worker";

export interface AnalysisJob {
  readonly promise: Promise<GameReview>;
  /** Stops waiting (the promise rejects); hands already queued keep being analyzed. */
  readonly cancel: () => void;
}

interface HandJob {
  /** The seat's decisions in the hand, and how many are reviewed so far. */
  readonly total: number;
  done: number;
  review: HandReview | null;
}

interface Waiter {
  update(): void;
  fail(error: Error): void;
}

/**
 * Reviews one match in a background worker, a hand at a time. Hands can be
 * queued as they finish, so that little is left to do when the match ends.
 */
export class MatchAnalysis {
  private worker: Worker | null = null;
  /** Queued and analyzed hands by hand number. */
  private readonly hands = new Map<number, HandJob>();
  private readonly waiters = new Set<Waiter>();
  private isDisposed = false;

  constructor(
    private readonly seat: Seat,
    private readonly options: AnalysisOptions = DEFAULT_ANALYSIS,
  ) {}

  get disposed(): boolean {
    return this.isDisposed;
  }

  /** Queues a finished hand of the match (numbered from 1). Does nothing if it is already queued. */
  addHand(match: MatchState, handNumber: number): void {
    if (this.isDisposed || this.hands.has(handNumber)) return;
    const finished = matchHands(match)[handNumber - 1];
    if (!finished || finished.phase !== "done") return;
    const total = finished.log.filter((e) => e.seat === this.seat).length;
    this.hands.set(handNumber, { total, done: 0, review: null });
    const request: AnalysisRequest = {
      type: "hand",
      id: handNumber,
      match: { seed: match.seed, rules: match.rules },
      handNumber,
      finished,
      seat: this.seat,
      options: this.options,
    };
    try {
      this.start().postMessage(request);
    } catch (error) {
      this.hands.delete(handNumber);
      throw error;
    }
  }

  /**
   * Queues whatever hands of the finished match are not yet queued and
   * resolves with the review once all are analyzed. Progress counts the whole
   * match, so decisions analyzed beforehand are done from the start.
   */
  finish(match: MatchState, onProgress: (done: number, total: number) => void): AnalysisJob {
    let cancel = () => {};
    const promise = new Promise<GameReview>((resolve, reject) => {
      if (this.isDisposed) return reject(new Error("Cancelled"));
      const count = matchHands(match).length;
      const waiter: Waiter = {
        update: () => {
          const jobs = [...this.hands.values()];
          onProgress(
            jobs.reduce((n, j) => n + j.done, 0),
            jobs.reduce((n, j) => n + j.total, 0),
          );
          const reviews = jobs.flatMap((j) => (j.review ? [j.review] : []));
          if (reviews.length < count) return;
          this.waiters.delete(waiter);
          resolve(summarize(this.seat, reviews.sort((a, b) => a.handNumber - b.handNumber)));
        },
        fail: (error) => {
          this.waiters.delete(waiter);
          reject(error);
        },
      };
      cancel = () => waiter.fail(new Error("Cancelled"));
      try {
        for (let n = 1; n <= count; n++) this.addHand(match, n);
      } catch (error) {
        return reject(error instanceof Error ? error : new Error(String(error)));
      }
      this.waiters.add(waiter);
      waiter.update();
    });
    return { promise, cancel: () => cancel() };
  }

  /** Stops the worker and drops everything; anyone waiting is rejected. */
  dispose(): void {
    if (this.isDisposed) return;
    this.isDisposed = true;
    this.worker?.terminate();
    this.worker = null;
    this.hands.clear();
    this.failWaiters(new Error("Cancelled"));
  }

  private start(): Worker {
    if (this.worker) return this.worker;
    const worker = new Worker(new URL("./analysis.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = ({ data }: MessageEvent<AnalysisMessage>) => {
      const job = this.hands.get(data.id);
      if (!job) return;
      if (data.type === "progress") job.done = Math.min(job.total, job.done + 1);
      else if (data.type === "hand") {
        job.done = job.total;
        job.review = data.review;
      } else {
        // Forget the hand, so that asking again retries it.
        this.hands.delete(data.id);
        this.failWaiters(new Error(data.error));
        return;
      }
      for (const waiter of [...this.waiters]) waiter.update();
    };
    worker.onerror = (e) => {
      // The worker itself broke: keep the finished hands, retry the rest on a new worker next time.
      worker.terminate();
      if (this.worker === worker) this.worker = null;
      for (const [n, job] of this.hands) if (!job.review) this.hands.delete(n);
      this.failWaiters(new Error(e.message || "The analysis stopped unexpectedly"));
    };
    this.worker = worker;
    return worker;
  }

  private failWaiters(error: Error): void {
    for (const waiter of [...this.waiters]) waiter.fail(error);
  }
}

/** Analyzes a finished match from scratch in a worker of its own. */
export function analyzeInWorker(
  match: MatchState,
  seat: Seat,
  onProgress: (done: number, total: number) => void,
  options: AnalysisOptions = DEFAULT_ANALYSIS,
): AnalysisJob {
  const analysis = new MatchAnalysis(seat, options);
  const job = analysis.finish(match, onProgress);
  // Cancelling disposes, which rejects the promise.
  const promise = job.promise.finally(() => analysis.dispose());
  return { promise, cancel: () => analysis.dispose() };
}
