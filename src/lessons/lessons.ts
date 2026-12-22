import { type HandState, type Seat, applyAction } from "../engine/hand";
import { createMatch } from "../engine/match";
import { createRng, mixSeed, shuffle } from "../engine/rng";
import { type PlayerView, observe } from "../engine/view";
import { countPuzzle } from "../puzzles/count";
import { type Answer, type Draft, draftsOf, fateOf } from "./questions";
import { plainlyWrong, sensibleAction } from "./sound";
import { type AskType, type Asked, type Lesson, type Level, type Opening, type Question, type WatchedHand, YOU } from "./types";

/**
 * Card-memory lessons: the player watches the tricks of a hand from their own seat, one at a time, then
 * answers from memory. Which card has been turned up, who is out of a suit, what is the highest one left.
 *
 * Hands are dealt from a seed and played by the rule bot, set right where it is
 * plainly wrong (sound.ts), as in puzzles/count.ts, until one has a question
 * with the answer wished for. The wish is drawn first, from the seed alone, so that every answer comes up
 * about as often as the others. Hands with something plainly wrong in
 * them all the same are passed over. What a hand can be asked is worked out from the player's view of it
 * (questions.ts), so the question says nothing of the cards not seen, beyond everyone having played sensibly.
 */

/** Tricks watched before the question. (Count trump keeps to its own two or three: see `countHand`.) */
export const TRICKS: Record<Level, number> = { 1: 2, 2: 3, 3: 4 };

type Weights<T extends string> = readonly (readonly [T, number])[];

function draw<T extends string>(weights: Weights<T>, rng: () => number): T {
  let at = rng() * weights.reduce((sum, [, w]) => sum + w, 0);
  for (const [value, w] of weights) if ((at -= w) < 0) return value;
  return weights.at(-1)![0];
}

/** How often each question of a lesson is asked: the easier ones early. */
const ASKS: Record<Lesson, Record<Level, Weights<AskType>>> = {
  count: { 1: [["trumpLeft", 1]], 2: [["trumpLeft", 1]], 3: [["trumpLeft", 1]] },
  suits: { 1: [["ledYet", 3], ["whoIsOut", 1]], 2: [["ledYet", 1], ["whoIsOut", 1]], 3: [["ledYet", 1], ["whoIsOut", 3]] },
  boss: { 1: [["highest", 1]], 2: [["highest", 1]], 3: [["highest", 1]] },
  turned: { 1: [["whatHappened", 1], ["whichTurned", 1]], 2: [["whatHappened", 1], ["whichTurned", 1]], 3: [["whatHappened", 1], ["whichTurned", 1]] },
};

const EVEN: Weights<Answer> = [["yes", 1], ["no", 1]];
const HIGHEST: Record<Level, Weights<Answer>> = {
  // Below the queen takes three high cards of one suit gone: seldom so soon.
  1: [["A", 1], ["K", 1], ["Q", 1]],
  2: [["A", 5], ["K", 6], ["Q", 6], ["low", 3]],
  3: [["A", 1], ["K", 1], ["Q", 1], ["low", 1]],
};

function answersOf(ask: AskType, level: Level): Weights<Answer> {
  switch (ask) {
    case "trumpLeft":
    case "ledYet":
      return EVEN;
    case "whoIsOut":
      return [["left", 1], ["partner", 1], ["right", 1], ["nobody", 1]];
    case "highest":
      return HIGHEST[level];
    // "Turned down" is among the four options every time, each seat three times in four.
    case "whatHappened":
      return [["down", 4], ["you", 3], ["left", 3], ["partner", 3], ["right", 3]];
    case "whichTurned":
      return [["any", 1]];
  }
}

/**
 * The hand `seed` deals, played until `tricks` are over. Null when the player sits it out, when someone
 * makes a move that is plainly wrong (sound.ts), or when it is not called the way `called` wants it: that is asked
 * before the first lead, so as not to play it for nothing.
 */
export function watchHand(seed: number, tricks: number, called?: (state: HandState) => boolean): HandState | null {
  let state = createMatch({ seed }).hand;
  let begun = false;
  while (state.phase !== "done" && state.tricks.length < tricks) {
    if (!begun && state.phase === "play") {
      if (state.sittingOut === YOU || (called && !called(state))) return null;
      begun = true;
    }
    const view = observe(state, state.turn);
    const action = sensibleAction(view);
    if (plainlyWrong(view, action)) return null;
    state = applyAction(state, action);
  }
  return state.phase === "play" ? state : null;
}

/** A hand of the "Count trump" drill: one the player called and leads in, with a trump and something else to play. */
function countHand(seed: number, level: Level): HandState | null {
  // The seed's last bit is what puzzles/count.ts goes by: two tricks, or three.
  const puzzle = countPuzzle(((seed & ~1) | (level === 1 ? 0 : 1)) >>> 0);
  // Hardest to keep apart: every trump gone, or all but one.
  return puzzle && (level < 3 || puzzle.out.length <= 1) ? puzzle.state : null;
}

export function openingOf(view: PlayerView): Opening {
  return {
    dealer: view.dealer,
    upcard: view.upcard,
    pickedUpBy: view.pickedUp ? view.dealer : null,
    leftLying: fateOf(view) === null,
    yourDiscard: view.discarded,
    caller: view.maker!,
    trump: view.trump!,
    alone: view.alone,
    sittingOut: view.sittingOut,
  };
}

const watched = (seed: number, state: HandState): WatchedHand => ({ seed, state, opening: openingOf(observe(state, YOU)) });

const asked = ({ lesson, ask, proof, build }: Draft, rng: () => number): Asked => ({ lesson, ask, proof, ...build(rng) });

/** What to ask, and the answer wished for: null for any. */
export interface Wish {
  readonly lesson: Lesson;
  readonly level: Level;
  readonly ask?: AskType | undefined;
  readonly answer?: Answer | undefined;
}

/**
 * The question a hand makes, or null if it has none like that. `rng` picks the suit, the wrong options and
 * their order. The hidden cards in `state` are left alone: see `observe`.
 */
export function askAbout(state: HandState, wish: Wish, rng: () => number): Asked | null {
  const drafts = draftsOf(observe(state, YOU), wish.lesson, wish.level).filter(
    (d) => (wish.ask === undefined || d.ask.type === wish.ask) && (wish.answer === undefined || d.answer === wish.answer),
  );
  const draft = drafts[Math.floor(rng() * drafts.length)];
  return draft ? asked(draft, rng) : null;
}

export interface QuestionOptions {
  readonly lesson: Lesson;
  readonly level: Level;
  readonly seed: number;
  /** One question of the lesson and no other: for a screen that has just explained it. */
  readonly ask?: AskType;
}

/** Hands looked at for the answer wished for, before any answer will do. */
const PATIENCE = 2000;

/** A question with the hand to watch before it. The same options give the same question. */
export function lessonQuestion({ lesson, level, seed, ask }: QuestionOptions): Question {
  const wishes = createRng(mixSeed(seed, 0x1e55));
  const wantedAsk = ask ?? draw(ASKS[lesson][level], wishes);
  const answer = draw(answersOf(wantedAsk, level), wishes);
  const deals = mixSeed(seed, 0xdea1 + ["count", "suits", "boss", "turned"].indexOf(lesson) * 8 + level);
  for (let i = 0; ; i++) {
    const from = mixSeed(deals, i);
    const state = lesson === "count" ? countHand(from, level) : watchHand(from, TRICKS[level]);
    if (!state) continue;
    const found = askAbout(state, { lesson, level, ask: wantedAsk, answer: i < PATIENCE ? answer : undefined }, createRng(mixSeed(from, 0x0a5c)));
    const dealt = lesson === "count" ? ((from & ~1) | (level === 1 ? 0 : 1)) >>> 0 : from;
    if (found) return { ...found, level, hand: watched(dealt, state) };
  }
}

/** Easiest first: the first thing seen, then a suit, then seven trump, then one card in particular. */
export const ROUND_ORDER: readonly Lesson[] = ["turned", "suits", "count", "boss"];

/** One hand watched once, and four questions about it. */
export interface MemoryRound {
  readonly level: Level;
  readonly hand: WatchedHand;
  /** One of each kind, in ROUND_ORDER. The suit to track and the suit of the highest card are never the same. */
  readonly questions: readonly Question[];
}

export interface RoundOptions {
  readonly level: Level;
  /** The seed of a run of rounds: a new one each time the minigame is opened. */
  readonly run: number;
  /** Which round of the run, from 0. */
  readonly n: number;
}

/** What a round should be like. */
interface Plan {
  readonly caller: Seat;
  readonly wishes: Record<Lesson, { readonly ask: AskType; readonly answer: Answer }>;
}

/**
 * The rule that keeps the rounds of a run apart. The call goes round all four seats, never the same one
 * twice running; the two questions of each kind that has two take turns, together through all four pairs;
 * the highest card is another one than last time; and the rest of the answers are drawn anew. It needs
 * nothing remembered: a round follows from the run and its number.
 */
function planOf(run: number, n: number, level: Level): Plan {
  const fix = createRng(mixSeed(run, 0x9a7e));
  const rng = createRng(mixSeed(mixSeed(run, n), 0x7a17));
  const callers = shuffle<Seat>([0, 1, 2, 3], fix);
  const cards = shuffle(HIGHEST[level], fix);
  const turn = n + Math.floor(fix() * 4);
  const suits: AskType = turn % 2 === 0 ? "ledYet" : "whoIsOut";
  const turned: AskType = (turn >> 1) % 2 === 0 ? "whichTurned" : "whatHappened";
  return {
    caller: callers[n % 4]!,
    wishes: {
      turned: { ask: turned, answer: draw(answersOf(turned, level), rng) },
      suits: { ask: suits, answer: draw(answersOf(suits, level), rng) },
      count: { ask: "trumpLeft", answer: draw(EVEN, rng) },
      boss: { ask: "highest", answer: cards[n % cards.length]![0] },
    },
  };
}

/** Hands that will do, looked at for the best match, and how many to deal at most while there is one. */
const ROUND_HANDS = 120;
const ROUND_DEALS = 2500;
/** Trump all gone is the hardest to come by, and counts for more, or it would hardly ever be right. */
const worth = (lesson: Lesson, answer: Answer) => (lesson === "count" && answer === "no" ? 3 : 1);

function turnedAsWished(state: HandState, { wishes }: Plan): boolean {
  const { ask, answer } = wishes.turned;
  return ask !== "whatHappened" || fateOf(observe(state, YOU)) === answer;
}

/** The questions a hand makes for a plan, or null; and how much of what was wished for they have. */
function roundQuestions(state: HandState, plan: Plan, level: Level, rng: () => number): { questions: Asked[]; score: number; full: number } | null {
  const view = observe(state, YOU);
  let score = 0;
  let full = 0;
  const chosen: Draft[] = [];
  for (const lesson of ROUND_ORDER) {
    const { ask, answer } = plan.wishes[lesson];
    const used = chosen.flatMap((d) => ("suit" in d.ask ? [d.ask.suit] : []));
    const drafts = draftsOf(view, lesson, level).filter((d) => d.ask.type === ask && !("suit" in d.ask && used.includes(d.ask.suit)));
    const wished = drafts.filter((d) => d.answer === answer);
    const from = wished.length > 0 ? wished : drafts;
    const draft = from[Math.floor(rng() * from.length)];
    if (!draft) return null;
    full += worth(lesson, answer);
    if (wished.length > 0) score += worth(lesson, answer);
    chosen.push(draft);
  }
  return { questions: chosen.map((d) => asked(d, rng)), score, full };
}

/** Round `n` of a run: one hand, then four questions. The same options give the same round. */
export function memoryRound({ level, run, n }: RoundOptions): MemoryRound {
  const plan = planOf(run, n, level);
  const deals = mixSeed(mixSeed(run, n), 0x2047 + level);
  let best: { seed: number; state: HandState; questions: Asked[]; score: number } | null = null;
  let usable = 0;
  for (let i = 0; !best || (i < ROUND_DEALS && usable < ROUND_HANDS); i++) {
    const seed = mixSeed(deals, i);
    // Who called and what became of the turned-up card are settled first. Some pairs hardly ever happen: then only the first.
    const strict = i < ROUND_DEALS;
    const state = watchHand(seed, TRICKS[level], (s) => s.maker === plan.caller && (!strict || turnedAsWished(s, plan)));
    if (!state) continue;
    const found = roundQuestions(state, plan, level, createRng(mixSeed(seed, 0x0a5c)));
    if (!found) continue;
    usable++;
    if (!best || found.score > best.score) best = { seed, state, ...found };
    if (found.score === found.full) break;
  }
  const hand = watched(best.seed, best.state);
  return { level, hand, questions: best.questions.map((q) => ({ ...q, level, hand })) };
}

/** Whether option `picked` is the right one. */
export const isRight = (question: Asked, picked: number | null): boolean => picked === question.right;

export interface RoundScore {
  readonly right: number;
  readonly of: number;
  /** For each question asked, in order. */
  readonly marks: readonly boolean[];
}

/** How a round went: the options picked, in order, null for none. */
export function scoreRound(round: MemoryRound, picked: readonly (number | null)[]): RoundScore {
  const marks = round.questions.map((q, i) => isRight(q, picked[i] ?? null));
  return { right: marks.filter(Boolean).length, of: marks.length, marks };
}
