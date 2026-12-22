import { type AnalysisOptions, type DecisionReview, DEFAULT_ANALYSIS } from "../analysis/analyze";
import type { AnalysisMessage, AnalysisRequest } from "../analysis/analysis.worker";

/** The review's own analysis worker, a decision at a time, with nothing but the player's own moves in it. */

/**
 * The bots this page plays with: the ones the main app gives someone who says "I play". They are sound
 * club players, so Partner can be relied on, where the easiest ones call on thin trump and play half
 * their cards by habit.
 */
export const LEVEL = "strong";

const { others: _, ...OWN } = DEFAULT_ANALYSIS;
/**
 * The review's own settings, but for the long second looks it gives a move close to its line for an
 * Inaccuracy: this page only speaks up well past that line (SAY_FROM in mistake.ts), and the player is waiting.
 */
export const OPTIONS: AnalysisOptions = { ...OWN, maxDoubtSamples: 160, maxBidSamples: 240, allSeats: false, dealPlayouts: 0, level: LEVEL, human: 0 };

export type Question = Pick<AnalysisRequest, "before" | "chosen" | "step" | "seed" | "scores">;

interface Job {
  readonly request: AnalysisRequest;
  readonly done: (review: DecisionReview | null) => void;
}

/** Few enough to leave a phone's processor for the page and the bots. */
const workersFor = (cores: number | undefined): number => Math.max(1, Math.min(3, (cores || 4) - 2));

export class Reviewer {
  private readonly answers = new Map<string, Promise<DecisionReview | null>>();
  private queue: Job[] = [];
  private readonly idle: Worker[] = [];
  private running = 0;
  private nextId = 1;

  constructor(
    private readonly spawn: () => Worker = () => new Worker(new URL("../analysis/analysis.worker.ts", import.meta.url), { type: "module" }),
    private readonly most: number = workersFor(globalThis.navigator?.hardwareConcurrency),
  ) {}

  /** Looks at a move in the background; asking again gives the same answer. Null if it could not be looked at. */
  look(key: string, question: Question): Promise<DecisionReview | null> {
    const known = this.answers.get(key);
    if (known) return known;
    const answer = new Promise<DecisionReview | null>((done) => {
      this.queue.push({ request: { type: "decision", id: this.nextId++, options: OPTIONS, ...question }, done });
    });
    this.answers.set(key, answer);
    this.start();
    return answer;
  }

  /** Forgets everything not started yet: the hand it was about has been left behind. */
  clear(): void {
    for (const job of this.queue) job.done(null);
    this.queue = [];
    this.answers.clear();
  }

  private start(): void {
    while (this.queue.length > 0 && (this.idle.length > 0 || this.running < this.most)) {
      const job = this.queue.shift()!;
      let worker: Worker;
      try {
        worker = this.idle.pop() ?? this.spawn();
      } catch {
        job.done(null);
        continue;
      }
      this.running++;
      const finish = (review: DecisionReview | null, usable: boolean) => {
        worker.onmessage = worker.onerror = null;
        this.running--;
        if (usable) this.idle.push(worker);
        else worker.terminate();
        job.done(review);
        this.start();
      };
      worker.onmessage = ({ data }: MessageEvent<AnalysisMessage>) => finish(data.type === "decision" ? data.review : null, true);
      worker.onerror = () => finish(null, false);
      worker.postMessage(job.request);
    }
  }
}
