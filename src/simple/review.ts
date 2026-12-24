import { type AnalysisOptions, type DecisionReview, type ReviewProgress, DEFAULT_ANALYSIS } from "../analysis/analyze";
import type { AnalysisMessage, AnalysisRequest } from "../analysis/analysis.worker";

/** The review's own analysis worker, a decision at a time, with nothing but the player's own moves in it. */

/**
 * The other side: the bots the main app gives someone who says "I play". They are sound club players
 * who misjudge a card now and then.
 */
export const LEVEL = "strong";
/** Partner never slips on purpose: a card of Partner's that makes no sense spoils the lesson. */
export const PARTNER_LEVEL = "expert";

const { others: _, ...OWN } = DEFAULT_ANALYSIS;
/**
 * The review's own settings, but for the long second looks it gives a move close to its line for an
 * Inaccuracy: this page only speaks up well past that line (SAY_FROM in mistake.ts), and the player is waiting.
 */
export const OPTIONS: AnalysisOptions = { ...OWN, maxDoubtSamples: 160, maxBidSamples: 240, maxBidDoubtSamples: 480, allSeats: false, dealPlayouts: 0, level: LEVEL, human: 0 };

export type Question = Pick<AnalysisRequest, "before" | "chosen" | "step" | "seed" | "scores">;

/** A move that may be made in a position, by the name its look is asked for under. */
export interface Possible {
  readonly key: string;
  readonly question: Question;
}

/** What is known of a position ahead of the move made in it. */
interface Ahead {
  /** The deals so far, and every playout on them. */
  progress?: ReviewProgress | undefined;
  /** Done when the first deals are. */
  readonly first: Promise<void>;
  readonly done: Map<string, DecisionReview>;
  /** The player has moved: the moves not made need no more looking at. */
  stopped: boolean;
  /** How many deals `progress` has. */
  deals?: number;
}

interface Answer {
  readonly review: DecisionReview;
  readonly progress?: ReviewProgress | undefined;
}

interface Job {
  readonly request: AnalysisRequest;
  readonly done: (answer: Answer | null) => void;
}

/** Few enough to leave a phone's processor for the page and the bots. */
const workersFor = (cores: number | undefined): number => Math.max(1, Math.min(3, (cores || 4) - 2));

export class Reviewer {
  private readonly answers = new Map<string, Promise<DecisionReview | null>>();
  /** What has been worked out about a position ahead of the move, by the position's name. */
  private readonly ahead = new Map<string, Ahead>();
  private queue: Job[] = [];
  private readonly idle: Worker[] = [];
  private running = 0;
  private nextId = 1;

  constructor(
    private readonly spawn: () => Worker = () => new Worker(new URL("../analysis/analysis.worker.ts", import.meta.url), { type: "module" }),
    private readonly most: number = workersFor(globalThis.navigator?.hardwareConcurrency),
    /** How each move is looked at: this page's settings, or the main game's (game/feedback.ts). */
    private readonly options: () => AnalysisOptions = () => OPTIONS,
  ) {}

  /** The first deals of a decision, dealt before the player has moved in it: what every look at a move there starts from. */
  private get firstLook(): AnalysisOptions {
    return { ...this.options(), firstLook: true, keepProgress: true };
  }

  /** A look at a move that hands on its deals, for the next move looked at in the same place. */
  private get handedOn(): AnalysisOptions {
    return { ...this.options(), keepProgress: true };
  }

  private ask(request: Omit<AnalysisRequest, "type" | "id">, first: boolean): Promise<Answer | null> {
    const answer = new Promise<Answer | null>((done) => {
      const job: Job = { request: { type: "decision", id: this.nextId++, ...request }, done };
      if (first) this.queue.unshift(job);
      else this.queue.push(job);
    });
    this.start();
    return answer;
  }

  /**
   * Starts on the position `at` before the player has moved in it, ahead of everything else that is waiting: the
   * deals are dealt once, and each of the `moves` that can be made there is looked at on them in turn (the first
   * given first). The deals do not depend on the move, so all of them together take little longer than the
   * closest one alone, and the move that is then made has usually been looked at already.
   */
  prepare(at: string, moves: readonly Possible[]): void {
    const [lead] = moves;
    if (this.ahead.has(at) || !lead) return;
    const ahead: Ahead = {
      done: new Map(),
      stopped: false,
      first: this.ask({ options: this.firstLook, ...lead.question }, true).then((got) => {
        ahead.progress = got?.progress;
      }),
    };
    this.ahead.set(at, ahead);
    void ahead.first.then(async () => {
      for (const { key, question } of moves) {
        if (ahead.stopped || this.ahead.get(at) !== ahead) return;
        if (!ahead.done.has(key)) await this.carryOn(ahead, key, question);
      }
    });
  }

  /** Looks at one move of a prepared position on the deals there are, adding what that move needs. */
  private async carryOn(ahead: Ahead, key: string, question: Question): Promise<DecisionReview | null> {
    const got = await this.ask({ options: this.handedOn, ...question, ...(ahead.progress ? { progress: ahead.progress } : {}) }, true);
    if (!got) return null;
    // (Whichever look has dealt the most has everything the others had.)
    if (got.progress && (got.review.deals ?? 0) >= (ahead.deals ?? 0)) {
      ahead.progress = got.progress;
      ahead.deals = got.review.deals ?? 0;
    }
    ahead.done.set(key, got.review);
    return got.review;
  }

  /**
   * Looks at a move in the background; asking again gives the same answer. Null if it could not be looked at.
   * `at` names the position, for what `prepare` has done about it (or is still doing) to be built on.
   */
  look(key: string, question: Question, at = ""): Promise<DecisionReview | null> {
    const known = this.answers.get(key);
    if (known) return known;
    const ahead = this.ahead.get(at);
    if (ahead) ahead.stopped = true;
    const answer = ahead ? ahead.first.then(() => ahead.done.get(key) ?? this.carryOn(ahead, key, question)) : this.ask({ options: this.options(), ...question }, false).then((got) => got?.review ?? null);
    this.answers.set(key, answer);
    return answer;
  }

  /** Forgets everything not started yet: the hand it was about has been left behind. */
  clear(): void {
    for (const job of this.queue) job.done(null);
    this.queue = [];
    this.answers.clear();
    this.ahead.clear();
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
      const finish = (review: Answer | null, usable: boolean) => {
        worker.onmessage = worker.onerror = null;
        this.running--;
        if (usable) this.idle.push(worker);
        else worker.terminate();
        job.done(review);
        this.start();
      };
      worker.onmessage = ({ data }: MessageEvent<AnalysisMessage>) => finish(data.type === "decision" ? { review: data.review, progress: data.progress } : null, true);
      worker.onerror = () => finish(null, false);
      worker.postMessage(job.request);
    }
  }
}
