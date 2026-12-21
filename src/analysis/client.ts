import { type HandState, type Seat, legalActions } from "../engine/hand";
import type { MatchState } from "../engine/match";
import { matchHands, replayHand } from "../engine/timeline";
import {
  type AnalysisOptions,
  DEFAULT_ANALYSIS,
  type DecisionReview,
  type GameReview,
  type HandReview,
  buildHandReview,
  decisionSeed,
  optionsFor,
  reviewDecision,
  summarize,
} from "./analyze";
import type { AnalysisMessage, AnalysisRequest } from "./analysis.worker";

export interface AnalysisJob {
  readonly promise: Promise<GameReview>;
  /** Stops waiting (the promise rejects); hands already queued keep being analyzed. */
  readonly cancel: () => void;
}

interface HandJob {
  readonly states: readonly HandState[];
  /** Decisions to review in the hand, and those reviewed so far. */
  readonly total: number;
  readonly reviews: DecisionReview[];
  review: HandReview | null;
}

/** One decision waiting for a worker. */
interface Task {
  readonly id: number;
  readonly handNumber: number;
  readonly job: HandJob;
  /** The player's own decisions go before everyone else's. */
  readonly own: boolean;
  readonly request: AnalysisRequest;
}

interface PoolWorker {
  readonly worker: Worker;
  task: Task | null;
}

interface Waiter {
  update(): void;
  fail(error: Error): void;
}

/** Workers to run side by side: leave a core for the table, and don't take over a big machine. */
export function poolSize(cores: number | undefined = globalThis.navigator?.hardwareConcurrency): number {
  return Math.max(1, Math.min((cores || 4) - 1, MAX_WORKERS));
}
const MAX_WORKERS = 6;

/**
 * Reviews one match in background workers, a decision per worker at a time.
 * Hands can be queued as they finish, so that little is left to do when the
 * match ends. The player's own decisions are reviewed first, then the other
 * seats' (for their accuracy).
 */
export class MatchAnalysis {
  private readonly pool: PoolWorker[] = [];
  private readonly queue: Task[] = [];
  /** Queued and analyzed hands by hand number. */
  private readonly hands = new Map<number, HandJob>();
  private readonly waiters = new Set<Waiter>();
  private isDisposed = false;
  private nextId = 1;

  constructor(
    private readonly seat: Seat,
    private readonly options: AnalysisOptions = DEFAULT_ANALYSIS,
    private readonly workers = poolSize(),
  ) {}

  get disposed(): boolean {
    return this.isDisposed;
  }

  /** Queues a finished hand of the match (numbered from 1). Does nothing if it is already queued. */
  addHand(match: MatchState, handNumber: number): void {
    if (this.isDisposed || this.hands.has(handNumber)) return;
    const finished = matchHands(match)[handNumber - 1];
    if (!finished || finished.phase !== "done") return;
    const states = replayHand(match, handNumber, finished);
    const steps = finished.log.map((entry, step) => ({ ...entry, step })).filter((e) => this.options.allSeats || e.seat === this.seat);
    const job: HandJob = { states, total: steps.length, reviews: [], review: null };
    this.hands.set(handNumber, job);

    for (const { seat, action, step } of steps) {
      const before = states[step]!;
      const options = optionsFor(this.options, seat === this.seat);
      const seed = decisionSeed(match.seed, handNumber, step);
      // A move with no alternative needs no worker.
      if (legalActions(before).length === 1) job.reviews.push(reviewDecision(before, action, step, options, seed));
      else {
        const id = this.nextId++;
        this.queue.push({ id, handNumber, job, own: seat === this.seat, request: { type: "decision", id, before, chosen: action, step, options, seed } });
      }
    }
    this.settle(handNumber, job);
    try {
      this.dispatch();
    } catch (error) {
      this.dropHand(handNumber);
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
            jobs.reduce((n, j) => n + j.reviews.length, 0),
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

  /** Stops the workers and drops everything; anyone waiting is rejected. */
  dispose(): void {
    if (this.isDisposed) return;
    this.isDisposed = true;
    for (const { worker } of this.pool) worker.terminate();
    this.pool.length = 0;
    this.queue.length = 0;
    this.hands.clear();
    this.failWaiters(new Error("Cancelled"));
  }

  /** Hands every idle worker the next decision: the player's own first, then in the order queued. */
  private dispatch(): void {
    while (this.queue.length > 0) {
      const slot = this.pool.find((w) => w.task === null) ?? (this.pool.length < this.workers ? this.spawn() : null);
      if (!slot) return;
      const index = Math.max(0, this.queue.findIndex((t) => t.own));
      const task = this.queue.splice(index, 1)[0]!;
      slot.task = task;
      slot.worker.postMessage(task.request);
    }
  }

  private spawn(): PoolWorker {
    const worker = new Worker(new URL("./analysis.worker.ts", import.meta.url), { type: "module" });
    const slot: PoolWorker = { worker, task: null };
    worker.onmessage = ({ data }: MessageEvent<AnalysisMessage>) => {
      const task = slot.task;
      if (!task || task.id !== data.id) return;
      slot.task = null;
      // A hand dropped (and perhaps queued afresh) since this was sent no longer wants the answer.
      const { job } = task;
      if (this.hands.get(task.handNumber) === job) {
        if (data.type === "error") {
          // Forget the hand, so that asking again retries it.
          this.dropHand(task.handNumber);
          this.failWaiters(new Error(data.error));
        } else {
          job.reviews.push(data.review);
          this.settle(task.handNumber, job);
          for (const waiter of [...this.waiters]) waiter.update();
        }
      }
      this.dispatch();
    };
    worker.onerror = (e) => {
      // The worker itself broke: keep the finished hands, retry the rest on new workers next time.
      worker.terminate();
      const at = this.pool.indexOf(slot);
      if (at >= 0) this.pool.splice(at, 1);
      for (const [n, job] of this.hands) if (!job.review) this.dropHand(n);
      this.failWaiters(new Error(e.message || "The analysis stopped unexpectedly"));
    };
    this.pool.push(slot);
    return slot;
  }

  /** Builds the hand's review once every decision in it is in. */
  private settle(handNumber: number, job: HandJob): void {
    if (job.review || job.reviews.length < job.total) return;
    job.review = buildHandReview(handNumber, job.states, this.seat, job.reviews, this.options.allSeats ?? false);
  }

  /** Forgets a hand and whatever of it is still waiting for a worker. */
  private dropHand(handNumber: number): void {
    this.hands.delete(handNumber);
    for (let i = this.queue.length - 1; i >= 0; i--) if (this.queue[i]!.handNumber === handNumber) this.queue.splice(i, 1);
  }

  private failWaiters(error: Error): void {
    for (const waiter of [...this.waiters]) waiter.fail(error);
  }
}

/** Analyzes a finished match from scratch in workers of its own. */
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
