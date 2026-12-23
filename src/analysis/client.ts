import { type HandState, type Seat, actionEquals, legalActions } from "../engine/hand";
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
  setNextReview,
  summarize,
  withTable,
} from "./analyze";
import type { BotLevel } from "../ai/search";
import type { AnalysisMessage, AnalysisRequest, DealRequest, WorkerRequest } from "./analysis.worker";
import { type DealValue, dealSeed } from "./luck";
import { scoresBefore } from "./scoreScale";

export interface AnalysisJob {
  /**
   * The review as soon as it is worth opening: every one of the player's own
   * decisions has had a first look. While more is on the way it is marked
   * `pending`: close decisions are `provisional` until they have had their
   * full share of deals, and the other seats come in hand by hand (a hand's
   * `others` once each of their decisions in it has had a first look, the
   * seats' summaries once every hand has; then each hand's `deal`, what it
   * was worth as dealt, all in one version). `nextReview(review)` brings each
   * fuller version.
   */
  readonly promise: Promise<GameReview>;
  /** The finished review. The same as `promise` when nothing was left to wait for. */
  readonly full: Promise<GameReview>;
  /**
   * Stops waiting: `promise` (if still waiting) and `full` reject. Hands already queued keep being
   * analyzed, and a review already handed over still gets its later versions through `nextReview`.
   */
  readonly cancel: () => void;
}

interface HandJob {
  readonly handNumber: number;
  readonly states: readonly HandState[];
  /** Decisions to review in the hand. */
  readonly total: number;
  /** The latest review of each decision, by its step; the player's own may be provisional. */
  readonly reviews: Map<number, DecisionReview>;
  /** How many of the player's own decisions there are, how many have been looked at, and how many are settled. */
  readonly ownTotal: number;
  ownSeen: number;
  ownSettled: number;
  /** Decisions of any seat that have been looked at, and those with their final review. */
  seen: number;
  settled: number;
  /** The whole hand, once every decision in it is settled. */
  review: HandReview | null;
  /** Whether the deal is to be valued (see AnalysisOptions.dealPlayouts), and its value once it has been. */
  readonly wantsDeal: boolean;
  deal: DealValue | null;
}

/**
 * What a worker does next: the first look at the player's own decisions,
 * then the rest of the deals for their close ones (bids, which take longest,
 * before plays), then a first look at the other seats' decisions, hand by
 * hand, then what each deal was worth as dealt (quick, and "cards or play?"
 * on the summary waits for it), and last the rest of the deals for the other
 * seats' close decisions.
 */
const Priority = { OwnFirstLook: 0, OwnBid: 1, OwnPlay: 2, OthersFirstLook: 3, Deal: 4, Others: 5 } as const;
type Priority = (typeof Priority)[keyof typeof Priority];

/**
 * Settling the player's own close decisions (lane 1) and going through the
 * other seats and the deals (lane 2) go on side by side, each with half of the workers
 * while both have work waiting (with one worker, the player's own come
 * first). The settling takes long, and someone who has opened the review
 * and clicks on another seat should not have to wait it out.
 */
const lane = (priority: Priority): 0 | 1 | 2 => (priority === Priority.OwnFirstLook ? 0 : priority >= Priority.OthersFirstLook ? 2 : 1);

/** One decision (or one deal to value) waiting for a worker. */
interface Task {
  readonly id: number;
  readonly handNumber: number;
  readonly job: HandJob;
  readonly priority: Priority;
  readonly request: WorkerRequest;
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
export function poolSize(cores: number | undefined = globalThis.navigator?.hardwareConcurrency, most = MAX_WORKERS): number {
  return Math.max(1, Math.min((cores || 4) - 1, most));
}
const MAX_WORKERS = 6;
/** Once the match is over nothing else needs the cores, so someone waiting for the review gets more of them. */
const MAX_WORKERS_WAITING = 8;

/**
 * Reviews one match in background workers, a decision per worker at a time.
 * Hands can be queued as they finish, so that little is left to do when the
 * match ends. The player's own decisions are reviewed first, then the other
 * seats', which are handed over hand by hand as they come in.
 */
export class MatchAnalysis {
  private readonly pool: PoolWorker[] = [];
  private readonly queue: Task[] = [];
  /** Queued and analyzed hands by hand number. */
  private readonly hands = new Map<number, HandJob>();
  private readonly waiters = new Set<Waiter>();
  private isDisposed = false;
  private nextId = 1;
  /** Workers in use now: more while someone waits in `finish` than during play. */
  private workers: number;
  private readonly workersIdle: number;
  private readonly workersWaiting: number;

  private options: AnalysisOptions;

  constructor(
    private readonly seat: Seat,
    options: AnalysisOptions = DEFAULT_ANALYSIS,
    /** A fixed number of workers; by default it goes by the machine's cores. */
    workers?: number,
  ) {
    this.options = withTable(options, seat);
    this.workersIdle = workers ?? poolSize();
    this.workersWaiting = workers ?? poolSize(undefined, MAX_WORKERS_WAITING);
    this.workers = this.workersIdle;
  }

  get disposed(): boolean {
    return this.isDisposed;
  }

  /**
   * The level of the bots this match is played against (see
   * AnalysisOptions.level), for hands queued from now on: set it before the
   * first hand is added. Hands already queued keep the reading they had.
   */
  setLevel(level: BotLevel): void {
    if (this.options.level !== level) this.options = withTable({ ...this.options, level }, this.seat);
  }

  /**
   * Queues a finished hand of the match (numbered from 1). Does nothing if it is already queued. `known`: the player's
   * decisions in it that were reviewed as they were made, with these same settings (game/feedback.ts): not done again.
   */
  addHand(match: MatchState, handNumber: number, known: readonly DecisionReview[] = []): void {
    this.queueHand(match, handNumber, known);
    try {
      this.dispatch();
    } catch (error) {
      // Forget the hand, so that asking again retries it.
      this.dropHand(handNumber);
      throw error;
    }
  }

  /** Puts a hand's decisions in the queue without starting on them. */
  private queueHand(match: MatchState, handNumber: number, known: readonly DecisionReview[] = []): void {
    if (this.isDisposed || this.hands.has(handNumber)) return;
    const finished = matchHands(match)[handNumber - 1];
    if (!finished || finished.phase !== "done") return;
    const states = replayHand(match, handNumber, finished);
    const steps = finished.log.map((entry, step) => ({ ...entry, step })).filter((e) => this.options.allSeats || e.seat === this.seat);
    const ownTotal = steps.filter((e) => e.seat === this.seat).length;
    const playouts = this.options.allSeats ? (this.options.dealPlayouts ?? 0) : 0;
    const job: HandJob = { handNumber, states, total: steps.length, reviews: new Map(), ownTotal, ownSeen: 0, ownSettled: 0, seen: 0, settled: 0, review: null, wantsDeal: playouts > 0, deal: null };
    this.hands.set(handNumber, job);
    if (job.wantsDeal) this.enqueue(job, Priority.Deal, { type: "deal", start: states[0]!, seed: dealSeed(match.seed, handNumber), playouts });

    // The score the hand was played at: every decision in it is graded on the chance of winning from there.
    const scores = scoresBefore(match, handNumber);
    for (const { seat, action, step } of steps) {
      const before = states[step]!;
      const own = seat === this.seat;
      const options = optionsFor(this.options, own);
      const seed = decisionSeed(match.seed, handNumber, step);
      // A move with no alternative needs no worker.
      const done = own ? known.find((d) => d.step === step && !d.provisional && actionEquals(d.chosen, action)) : undefined;
      if (done) this.record(job, { ...done, before });
      else if (legalActions(before).length === 1) this.record(job, reviewDecision(before, action, step, options, seed, scores));
      else {
        // Every decision gets a first batch of deals before any gets more: the player's own, then the other seats'.
        const request = { type: "decision", before, chosen: action, step, seed, scores, options: { ...options, firstLook: true } } as const;
        this.enqueue(job, own ? Priority.OwnFirstLook : Priority.OthersFirstLook, request);
      }
    }
    this.settle(job);
  }

  private enqueue(job: HandJob, priority: Priority, request: Omit<AnalysisRequest, "id"> | Omit<DealRequest, "id">): void {
    const id = this.nextId++;
    this.queue.push({ id, handNumber: job.handNumber, job, priority, request: { ...request, id } });
  }

  /**
   * Queues whatever hands of the finished match are not yet queued and hands
   * the review over in stages, so it can be opened long before everything is
   * analyzed (see AnalysisJob). Progress counts the player's own decisions
   * looked at, over the whole match, so those analyzed beforehand are done
   * from the start; it stops once `promise` resolves.
   */
  finish(match: MatchState, onProgress: (done: number, total: number) => void): AnalysisJob {
    let cancel = () => {};
    let resolveFull!: (review: GameReview) => void;
    let rejectFull!: (error: Error) => void;
    const full = new Promise<GameReview>((resolve, reject) => {
      resolveFull = resolve;
      rejectFull = reject;
    });
    // Nobody has to be listening for the later versions.
    full.catch(() => {});

    const promise = new Promise<GameReview>((resolve, reject) => {
      /** Passes on the next version of the review: to `promise` the first time, then to whoever holds the one before. */
      let hand: (review: GameReview) => void = resolve;
      let drop: (error: Error) => void = reject;
      /** Whether the last version handed over had close decisions of the player's still to settle. */
      let provisional = false;
      let handed = 0;
      /** Hands whose other seats had all been looked at in the last version handed over. */
      let handsShown = 0;
      /** Whether the last version handed over had every deal's value. */
      let dealsShown = false;
      const fail = (error: Error) => {
        drop(error);
        rejectFull(error);
      };
      if (this.isDisposed) return fail(new Error("Cancelled"));
      const count = matchHands(match).length;

      const emit = (review: GameReview) => {
        handed++;
        const pass = hand;
        if (review.pending) {
          const next = new Promise<GameReview>((res, rej) => {
            hand = res;
            drop = rej;
          });
          next.catch(() => {});
          setNextReview(review, next);
        }
        pass(review);
      };

      const waiter: Waiter = {
        update: () => {
          const jobs = [...this.hands.values()].filter((j) => j.handNumber <= count).sort((a, b) => a.handNumber - b.handNumber);
          const queued = jobs.length === count;
          if (handed === 0) {
            onProgress(
              jobs.reduce((n, j) => n + j.ownSeen, 0),
              jobs.reduce((n, j) => n + j.ownTotal, 0),
            );
          }
          const valued = queued && jobs.every((j) => !j.wantsDeal || j.deal);
          if (queued && valued && jobs.every((j) => j.review)) {
            this.waiters.delete(waiter);
            this.workers = this.workersIdle;
            const review = summarize(
              this.seat,
              jobs.map((j) => this.withDeal(j, j.review!)),
            );
            emit(review);
            resolveFull(review);
            return;
          }
          const seen = queued && jobs.every((j) => j.ownSeen >= j.ownTotal);
          const settled = queued && jobs.every((j) => j.ownSettled >= j.ownTotal);
          const shown = jobs.filter((j) => this.looked(j)).length;
          // The deals' values go out together, once every hand has been looked at all round: nothing reads them before.
          const deals = valued && shown === count && jobs.some((j) => j.deal);
          // First when every own decision has been looked at; then again when the close ones are settled,
          // each time another hand has had its first look at the other seats, and when the deals are valued.
          if (seen && (handed === 0 || (provisional && settled) || shown > handsShown || (deals && !dealsShown))) {
            provisional = !settled;
            handsShown = shown;
            dealsShown = deals;
            emit({ ...summarize(this.seat, jobs.map((j) => this.withDeal(j, j.review ?? this.handSoFar(j)))), pending: true });
          }
        },
        fail: (error) => {
          this.waiters.delete(waiter);
          this.workers = this.workersIdle;
          fail(error);
        },
      };
      // Once a review has been handed over, others may hold it and be following it to its later versions
      // (the hands go on being analyzed regardless), so cancelling then only gives up this job's `full`.
      cancel = () => (handed === 0 ? waiter.fail(new Error("Cancelled")) : rejectFull(new Error("Cancelled")));
      try {
        this.workers = this.workersWaiting;
        // Queue every hand before starting, so that all of the player's own decisions go first.
        for (let n = 1; n <= count; n++) this.queueHand(match, n);
        this.dispatch();
      } catch (error) {
        this.workers = this.workersIdle;
        return fail(error instanceof Error ? error : new Error(String(error)));
      }
      this.waiters.add(waiter);
      waiter.update();
    });
    return { promise, full, cancel: () => cancel() };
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

  /**
   * Hands every idle worker the next decision: by priority, then in the
   * order queued. The exception is the other seats' work, which takes a
   * turn whenever fewer workers are on it than on settling the player's own
   * decisions (see `lane`).
   */
  private dispatch(): void {
    while (this.queue.length > 0) {
      const slot = this.pool.find((w) => w.task === null) ?? (this.pool.length < this.workers ? this.spawn() : null);
      if (!slot) return;
      const first = (among: (task: Task) => boolean) => {
        let index = -1;
        this.queue.forEach((t, i) => {
          if (among(t) && (index < 0 || t.priority < this.queue[index]!.priority)) index = i;
        });
        return index;
      };
      let index = first(() => true);
      if (lane(this.queue[index]!.priority) === 1) {
        const busy = (which: 1 | 2) => this.pool.filter((w) => w.task && lane(w.task.priority) === which).length;
        const others = first((t) => lane(t.priority) === 2);
        if (others >= 0 && busy(2) < busy(1)) index = others;
      }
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
        } else if (data.type === "deal") {
          job.deal = data.deal;
          for (const waiter of [...this.waiters]) waiter.update();
        } else if (task.request.type === "decision") {
          this.record(job, data.review);
          if (data.review.provisional) {
            // A close one: back in the queue for its full share of deals, on top of the ones it has had.
            const { id: _, options, progress: __, ...request } = task.request;
            const bidding = request.before.phase === "bid1" || request.before.phase === "bid2";
            const priority = data.review.seat !== this.seat ? Priority.Others : bidding ? Priority.OwnBid : Priority.OwnPlay;
            this.enqueue(job, priority, { ...request, options: { ...options, firstLook: false }, ...(data.progress ? { progress: data.progress } : {}) });
          }
          this.settle(job);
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
      for (const [n, job] of this.hands) if (!job.review || (job.wantsDeal && !job.deal)) this.dropHand(n);
      this.failWaiters(new Error(e.message || "The analysis stopped unexpectedly"));
    };
    this.pool.push(slot);
    return slot;
  }

  /** Takes in a decision's review: its first, or the settled one replacing a provisional one. */
  private record(job: HandJob, review: DecisionReview): void {
    const own = review.seat === this.seat;
    if (!job.reviews.has(review.step)) {
      job.seen++;
      if (own) job.ownSeen++;
    }
    job.reviews.set(review.step, review);
    if (review.provisional) return;
    job.settled++;
    if (own) job.ownSettled++;
  }

  /** Builds the hand's review once every decision in it is settled. */
  private settle(job: HandJob): void {
    if (job.review || job.settled < job.total) return;
    job.review = buildHandReview(job.handNumber, job.states, this.seat, [...job.reviews.values()], this.options.allSeats ?? false);
  }

  /** The hand with what its deal was worth, where that has been worked out. */
  private withDeal(job: HandJob, review: HandReview): HandReview {
    return job.deal ? { ...review, deal: job.deal } : review;
  }

  /** Whether every decision in the hand, the other seats' included, has had at least a first look. */
  private looked(job: HandJob): boolean {
    return (this.options.allSeats ?? false) && job.seen >= job.total;
  }

  /**
   * The hand as it stands, for a review handed over early: with every seat's
   * decisions once all of them have been looked at, and until then with
   * just the player's own (a hand never lists half of what the others did).
   */
  private handSoFar(job: HandJob): HandReview {
    const all = [...job.reviews.values()];
    if (this.looked(job)) return buildHandReview(job.handNumber, job.states, this.seat, all, true);
    const own = all.filter((d) => d.seat === this.seat);
    return buildHandReview(job.handNumber, job.states, this.seat, own, false);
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
  // Cancelling disposes, which rejects the promises.
  const done = () => analysis.dispose();
  job.full.then(done, done);
  return { promise: job.promise, full: job.full, cancel: done };
}
