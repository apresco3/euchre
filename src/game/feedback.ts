import { type AnalysisOptions, type DecisionReview, type Grade, decisionSeed } from "../analysis/analyze";
import type { Action, HandState, Seat } from "../engine/hand";
import { type LoggedAction, actionEquals, legalActions } from "../engine/hand";
import type { MatchState } from "../engine/match";
import { actionChar } from "../engine/record";
import { observe } from "../engine/view";
import { heuristicAction } from "../ai/heuristic";
import { matchHands, scoresBefore } from "../engine/timeline";
import type { Possible, Question } from "../simple/review";

/**
 * Feedback as you play: each of your own moves is graded once it stands, and the grades are counted. The
 * grade is the one the review after the game gives (the same look, on the same deals, judged on what you
 * could see), so the two never disagree. Nothing is ever said of a move before it is made, and the game
 * waits for none of it.
 */

const HUMAN: Seat = 0;

/** What a grade counts as beside the score. */
export type Tally = "right" | "miss" | "blunder" | "forced";
export const TALLIES: readonly Tally[] = ["right", "miss", "blunder", "forced"];
export const tallyOf = (grade: Grade): Tally => (grade === "forced" || grade === "blunder" ? grade : grade === "inaccuracy" || grade === "mistake" ? "miss" : "right");

/** Looks at moves: the simple page's Reviewer (src/simple/review.ts) with the review's own settings. */
export interface Looker {
  prepare(at: string, moves: readonly Possible[]): void;
  look(key: string, question: Question, at?: string): Promise<DecisionReview | null>;
  clear(): void;
}

export interface Graded {
  readonly hand: number;
  readonly step: number;
  readonly action: Action;
  readonly grade: Grade;
  /** The whole of what was found; not kept over a reload. */
  readonly review: DecisionReview | null;
}

const nameOf = (hand: number, step: number, action: Action) => `${hand}.${step}.${actionChar(action)}`;

/** Grades as they are kept over a reload: the match they are of, and each move's. */
export function packGrades(seed: number, grades: ReadonlyMap<string, Graded>): string {
  return JSON.stringify({ v: 1, seed, grades: Object.fromEntries([...grades].map(([name, g]) => [name, g.grade])) });
}

const GRADES: readonly Grade[] = ["great", "best", "good", "inaccuracy", "mistake", "blunder", "forced"];

export class Feedback {
  private seed: number | null = null;
  private readonly grades = new Map<string, Graded>();
  /** The move of yours that is awaited: a hand, a step in it, and the hand as it stands. */
  private awaited: { readonly match: MatchState; readonly hand: number; readonly step: number; readonly before: HandState } | null = null;
  /** Goes up with every match: a look that comes back for one that was left says nothing. */
  private generation = 0;

  constructor(
    private readonly looker: Looker,
    /** A move of yours has just been graded; `quiet` when it was made before the game began, and has been spoken of. */
    private readonly onGrade: (graded: Graded, quiet: boolean) => void,
    private readonly storage: Pick<Storage, "getItem" | "setItem"> | null = null,
    private readonly key = "euchre.feedback",
  ) {}

  /** The match on the table, after a deal, a move that stands, or the start of a match. */
  follow(match: MatchState): void {
    if (match.seed !== this.seed) this.start(match);
    const { hand } = match;
    const waiting = this.awaited;
    if (waiting && waiting.hand === match.handNumber && hand.log.length > waiting.step) {
      this.awaited = null;
      const made = hand.log[waiting.step]!;
      // (A hand skipped is played out for you: more than a move or two has gone by at once.)
      if (made.seat === HUMAN && hand.log.length <= waiting.step + 2 && sameStart(waiting.before.log, hand.log)) this.grade(waiting.match, waiting.hand, waiting.step, waiting.before, made.action);
    }
    if (hand.phase === "done" || hand.turn !== HUMAN) return;
    if (this.awaited?.hand === match.handNumber && this.awaited.step === hand.log.length && this.awaited.before === hand) return;
    this.awaited = { match, hand: match.handNumber, step: hand.log.length, before: hand };
    if (legalActions(hand).length < 2) return;
    const action = heuristicAction(observe(hand, HUMAN));
    // A head start on the likeliest move, whose deals serve any other: nothing of it is shown.
    this.looker.prepare(this.placeOf(match, hand), [{ key: this.placeOf(match, hand) + actionChar(action), question: question(match, match.handNumber, hand.log.length, hand, action) }]);
  }

  /** A match that opens with a move of yours already made (`before`, the answer to a puzzle): graded as any other is. */
  opened(before: MatchState, match: MatchState): void {
    if (match.seed !== this.seed) this.start(match);
    const step = before.hand.log.length;
    const made = match.hand.log[step];
    if (made?.seat === HUMAN && !this.grades.has(nameOf(match.handNumber, step, made.action))) this.grade(before, match.handNumber, step, before.hand, made.action, true);
  }

  private start(match: MatchState): void {
    this.generation++;
    this.seed = match.seed;
    this.awaited = null;
    this.grades.clear();
    this.looker.clear();
    try {
      const kept = JSON.parse(this.storage?.getItem(this.key) ?? "null") as { v?: unknown; seed?: unknown; grades?: Record<string, unknown> } | null;
      if (kept?.v !== 1 || kept.seed !== match.seed) return;
      matchHands(match).forEach((hand, h) =>
        hand.log.forEach((entry, step) => {
          const name = nameOf(h + 1, step, entry.action);
          const grade = kept.grades?.[name] as Grade;
          if (entry.seat === HUMAN && GRADES.includes(grade)) this.grades.set(name, { hand: h + 1, step, action: entry.action, grade, review: null });
        }),
      );
    } catch {
      // Nothing kept that can be read: the count starts here.
    }
  }

  /** Forgets the match: feedback was switched off. */
  stop(): void {
    this.generation++;
    this.seed = null;
    this.awaited = null;
    this.looker.clear();
  }

  private placeOf = (match: MatchState, hand: HandState): string => `${match.seed}:${match.handNumber}:${hand.log.map((e) => actionChar(e.action)).join("")}>`;

  private grade(match: MatchState, hand: number, step: number, before: HandState, action: Action, quiet = false): void {
    const put = (grade: Grade, review: DecisionReview | null) => {
      const graded: Graded = { hand, step, action, grade, review };
      this.grades.set(nameOf(hand, step, action), graded);
      try {
        this.storage?.setItem(this.key, packGrades(match.seed, this.grades));
      } catch {
        // Counted for as long as the page is open.
      }
      this.onGrade(graded, quiet);
    };
    if (legalActions(before).length < 2) return put("forced", null);
    const at = this.placeOf(match, before);
    const generation = this.generation;
    void this.looker.look(at + actionChar(action), question(match, hand, step, before, action), at).then((review) => {
      if (review && generation === this.generation) put(review.grade, review);
    });
  }

  /** The graded moves that stand in the match as it is now, in order: one taken back with its hand no longer counts. */
  graded(match: MatchState): Graded[] {
    if (match.seed !== this.seed) return [];
    return matchHands(match).flatMap((hand, h) => hand.log.flatMap((e, step) => (e.seat === HUMAN ? (this.grades.get(nameOf(h + 1, step, e.action)) ?? []) : [])));
  }

  count(match: MatchState): Record<Tally, number> {
    const out: Record<Tally, number> = { right: 0, miss: 0, blunder: 0, forced: 0 };
    for (const { grade } of this.graded(match)) out[tallyOf(grade)]++;
    return out;
  }
}

const question = (match: MatchState, handNumber: number, step: number, before: HandState, chosen: Action): Question => ({ before, chosen, step, seed: decisionSeed(match.seed, handNumber, step), scores: scoresBefore(match, handNumber) });

const sameStart = (a: readonly LoggedAction[], b: readonly LoggedAction[]): boolean => a.every((e, i) => b[i]?.seat === e.seat && actionEquals(b[i]!.action, e.action));

/** The review's settings for a move of the player's against bots of `level`. */
export const lookOptions = (base: AnalysisOptions, level: AnalysisOptions["level"]): AnalysisOptions => ({ ...base, ...(level ? { level } : {}), human: HUMAN });
