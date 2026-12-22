import type { Grade } from "../analysis/analyze";
import type { Action, HandResult } from "../engine/hand";

/**
 * The coach's verdict on the review summary: a one-line headline and a short
 * pointer to the biggest lesson, built only from the review's own fields.
 * Pure and deterministic; the words use the player's name in a shared game.
 */

/** The parts of a review the coach reads (a GameReview satisfies it). */
export interface CoachReview {
  readonly seat: number;
  readonly accuracy: number;
  readonly counts: Readonly<Record<Grade, number>>;
  readonly hands: readonly {
    readonly handNumber: number;
    readonly end: { readonly result: HandResult | null };
    readonly decisions: readonly {
      readonly grade: Grade;
      readonly loss: number;
      /** What the move gave up in words, where that is not points ("10.0% of win chance"). */
      readonly given?: string;
      readonly chosen: Action;
      readonly before: { readonly phase: string; readonly tricks: readonly unknown[] };
    }[];
  }[];
}

/** How to refer to the player: "you" in your own review, their name in a shared game. */
export interface Voice {
  /** The shared game's player, or null when the reader is the player. */
  readonly name: string | null;
}

export interface Coach {
  readonly headline: string;
  readonly lesson: string | null;
  /** "good" for a game to feel pleased about, "ok" for a middling one, "rough" for one with a lot to learn. */
  readonly tone: "good" | "ok" | "rough";
}

const PROBLEMS = new Set<Grade>(["inaccuracy", "mistake", "blunder"]);
const COSTLY = new Set<Grade>(["mistake", "blunder"]);

/** Longest run of consecutive Best or Great moves; forced moves neither extend nor break it. */
export function bestStreak(review: Pick<CoachReview, "hands">): number {
  let run = 0;
  let longest = 0;
  for (const hand of review.hands) {
    for (const d of hand.decisions) {
      if (d.grade === "forced") continue;
      if (d.grade === "best" || d.grade === "great") longest = Math.max(longest, ++run);
      else run = 0;
    }
  }
  return longest;
}

interface Tally {
  euchres: number;
  euchred: number;
  lonersMade: number;
  lonersTried: number;
  marches: number;
}

function tally(review: CoachReview): Tally {
  const own = review.seat % 2;
  const t: Tally = { euchres: 0, euchred: 0, lonersMade: 0, lonersTried: 0, marches: 0 };
  for (const hand of review.hands) {
    const r = hand.end.result;
    if (!r || r.kind !== "played") continue;
    if (r.makers === own) {
      if (r.scoringTeam !== own) t.euchred++;
      else {
        if (r.makerTricks === 5) t.marches++;
        if (r.alone) t.lonersMade++;
      }
      if (r.alone) t.lonersTried++;
    } else if (r.scoringTeam === own) t.euchres++;
  }
  return t;
}

const times = (n: number) => (n === 1 ? "once" : n === 2 ? "twice" : `${n} times`);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** What a decision was, for "a pass in hand 6". */
function describe(action: Action, before: { phase: string; tricks: readonly unknown[] }): string {
  switch (action.type) {
    case "pass":
      return "pass";
    case "orderUp":
      return action.alone ? "lone order-up" : "order-up";
    case "callTrump":
      return action.alone ? "lone call" : "call";
    case "discard":
      return "discard";
    case "play":
      return `play on trick ${before.tricks.length + 1}`;
  }
}

export function coachFor(review: CoachReview, voice: Voice): Coach {
  const me = voice.name === null;
  const Who = me ? "You" : voice.name!;
  const whose = me ? "your" : `${voice.name}'s`;
  const decisions = review.hands.flatMap((hand) => hand.decisions.map((d) => ({ d, hand })));
  const real = decisions.filter(({ d }) => d.grade !== "forced");
  const { counts } = review;
  const problems = real.filter(({ d }) => PROBLEMS.has(d.grade));
  const costly = real.filter(({ d }) => COSTLY.has(d.grade));
  const bidCostly = costly.filter(({ d }) => d.before.phase !== "play");
  const playCostly = costly.filter(({ d }) => d.before.phase === "play");
  const worst = [...problems].sort((a, b) => b.d.loss - a.d.loss)[0];
  const tallies = tally(review);
  const streak = bestStreak(review);
  const greats = counts.great;

  const lessonFor = (item: typeof worst): string | null => {
    if (!item) return null;
    const what = describe(item.d.chosen, item.d.before);
    // To two places, as the same move is listed under Key moments just below.
    const gave = item.d.given ?? `${item.d.loss.toFixed(2)} points`;
    return `Biggest lesson: ${whose} ${what} in hand ${item.hand.handNumber} gave up ${gave}. Open it to see the better move.`;
  };

  if (real.length === 0) {
    return { headline: "Not much to judge in this one", lesson: "There were hardly any real choices to grade.", tone: "ok" };
  }

  // A game without a slip.
  if (problems.length === 0) {
    const headline = tallies.euchres >= 2 ? `Clean game and sharp defence: ${me ? "you" : voice.name} euchred them ${times(tallies.euchres)}` : greats > 0 ? `Clean game: no blunders, ${plural(greats, "great move")}` : "Clean game: no blunders";
    const lesson = streak >= 3 ? `${Who} strung together ${streak} best moves in a row. Hard to improve on that.` : "Nothing given up worth chasing. Keep playing like this.";
    return { headline, lesson, tone: "good" };
  }

  // A rough game, whatever else happened.
  if (counts.blunder >= 3 || review.accuracy < 55) {
    const blunders = counts.blunder;
    const headline = blunders >= 1 ? `A rough one: ${plural(blunders, "blunder")}, but each is a lesson` : "A rough one: lots of small leaks";
    return { headline, lesson: lessonFor(worst), tone: "rough" };
  }

  // Standout stories.
  if (tallies.euchres >= 2) {
    const clean = costly.length === 0;
    return {
      headline: `Sharp defence: ${me ? "you" : voice.name} euchred them ${times(tallies.euchres)}`,
      lesson: clean ? "No costly mistakes either. A solid game all round." : lessonFor(worst),
      tone: costly.length <= 1 ? "good" : "ok",
    };
  }
  if (tallies.lonersMade >= 1 && costly.length <= 1) {
    return {
      headline: tallies.lonersMade === 1 ? `Bold play: ${me ? "you" : voice.name} pulled off a loner` : `Loner specialist: ${me ? "you" : voice.name} made ${tallies.lonersMade} of them`,
      lesson: lessonFor(worst) ?? "And hardly a move given up. Nice.",
      tone: "good",
    };
  }
  if (tallies.lonersTried >= 2 && tallies.lonersMade < tallies.lonersTried) {
    return {
      headline: `Going alone ${times(tallies.lonersTried)} is bold; ${tallies.lonersMade === 0 ? "none" : `${tallies.lonersMade}`} came off`,
      lesson: lessonFor(worst),
      tone: "ok",
    };
  }

  // Where the game was won or lost.
  if (bidCostly.length > 0 && playCostly.length === 0) {
    const first = [...bidCostly].sort((a, b) => b.d.loss - a.d.loss)[0]!;
    const passes = bidCostly.filter(({ d }) => d.chosen.type === "pass");
    const headline =
      bidCostly.length === 1
        ? `Strong card play, one costly ${describe(first.d.chosen, first.d.before)} in hand ${first.hand.handNumber}`
        : passes.length === bidCostly.length
          ? `Strong card play, ${plural(passes.length, "costly pass", "costly passes")} in the bidding`
          : `Strong card play, ${bidCostly.length} costly calls in the bidding`;
    return { headline, lesson: lessonFor(worst), tone: "ok" };
  }
  if (playCostly.length > 0 && bidCostly.length === 0) {
    const first = [...playCostly].sort((a, b) => b.d.loss - a.d.loss)[0]!;
    const headline =
      playCostly.length === 1
        ? `Strong bidding, one costly play in hand ${first.hand.handNumber}`
        : `Strong bidding, ${playCostly.length} costly plays to learn from`;
    return { headline, lesson: lessonFor(worst), tone: "ok" };
  }
  if (costly.length === 0) {
    const headline = review.accuracy >= 90 ? `Sharp game: no mistakes, just ${plural(problems.length, "small slip")}` : `Steady game: no mistakes, ${plural(problems.length, "inaccuracy", "inaccuracies")}`;
    return { headline, lesson: lessonFor(worst), tone: review.accuracy >= 90 ? "good" : "ok" };
  }
  if (streak >= 5) {
    return { headline: `A hot streak: ${streak} best moves in a row`, lesson: lessonFor(worst), tone: "ok" };
  }
  return {
    headline: review.accuracy >= 80 ? `Solid game with ${plural(costly.length, "costly move")}` : `Room to grow: ${plural(costly.length, "costly move")}`,
    lesson: lessonFor(worst),
    tone: review.accuracy >= 80 ? "ok" : "rough",
  };
}
