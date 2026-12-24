import { availableParallelism } from "node:os";
import { Worker } from "node:worker_threads";
import type { Action } from "../src/engine/hand";
import type { Decision } from "./protocol";

/** What a worker is sent and sends back: a few decisions at a time. */
export interface Task {
  readonly n: number;
  readonly decisions: readonly Decision[];
  readonly effort: number;
  /** When its answers must be on their way (Date.now()): what isn't thought about by then is played by rule. */
  readonly by: number;
}
export interface Done {
  readonly n: number;
  readonly actions: readonly Action[];
  /** Time taken for each deal's worth of effort, for judging the next batch. */
  readonly ms: number;
}

/** Share of the time given that thinking may take; the rest is for the network and for a machine that is busy. */
const SHARE = 0.45;
/** What a decision takes at an effort of 1 until it has been measured. */
const FIRST_GUESS_MS = 14;

/** Several workers sharing out batches, thinking as long as the deadline allows and no longer than `most` times the usual. */
export class Pool {
  private readonly workers: Worker[] = [];
  private readonly free: Worker[] = [];
  private readonly queue: Task[] = [];
  private readonly waiting = new Map<number, (done: Done) => void>();
  private next = 0;
  private backlog = 0;
  private cost = FIRST_GUESS_MS;
  constructor(
    file: URL,
    private readonly most: number,
    size = Math.max(1, availableParallelism() - 2),
  ) {
    for (let i = 0; i < size; i++) {
      const worker = new Worker(file, { workerData: "think" });
      worker.on("message", (done: Done) => {
        this.free.push(worker);
        this.waiting.get(done.n)?.(done);
        this.waiting.delete(done.n);
        this.feed();
      });
      worker.on("error", (error) => {
        // Better to stop, and be started again, than to miss deadlines unseen.
        console.error("A worker failed", error);
        process.exit(1);
      });
      this.workers.push(worker);
      this.free.push(worker);
    }
  }

  get size(): number {
    return this.workers.length;
  }

  /** The move for each decision, in order. */
  async decide(decisions: readonly Decision[], timeoutMs: number): Promise<Action[]> {
    const start = Date.now();
    const time = timeoutMs * SHARE;
    this.backlog += decisions.length;
    // Whatever else is waiting is thought about in the same time.
    const effort = Math.min(this.most, Math.max(0.1, (time * this.size) / (Math.max(this.backlog, this.size) * this.cost)));
    // Small helpings, so that no worker is left with a long tail.
    const each = Math.max(1, Math.ceil(decisions.length / (this.size * 4)));
    const parts: Promise<Done>[] = [];
    for (let i = 0; i < decisions.length; i += each) {
      const n = this.next++;
      parts.push(new Promise((resolve) => this.waiting.set(n, resolve)));
      this.queue.push({ n, decisions: decisions.slice(i, i + each), effort, by: start + timeoutMs * 0.7 });
    }
    this.feed();
    const done = await Promise.all(parts);
    this.backlog -= decisions.length;
    const ms = done.reduce((sum, d) => sum + d.ms, 0) / decisions.length / effort;
    if (decisions.length >= 4) this.cost = Math.max(2, 0.8 * this.cost + 0.2 * ms);
    return done.flatMap((d) => d.actions);
  }

  private feed(): void {
    while (this.free.length && this.queue.length) this.free.pop()!.postMessage(this.queue.shift()!);
  }

  async close(): Promise<void> {
    await Promise.all(this.workers.map((w) => w.terminate()));
  }
}
