import type { BotLevel } from "../ai/search";
import type { GameReview, Grade } from "../analysis/analyze";
import { GRADING } from "../analysis/grading";
import type { MatchState } from "../engine/match";
import { encodeMatch } from "../engine/record";
import { CLEARED_KEY, type HistoryEntry, loadHistory } from "../game/history";
import { type Day, dailyStreak, dayKey, dayOf, loadDaily } from "../puzzles/daily";
import { type Progress, gameKey, loadPractice, overall } from "../puzzles/store";
import { BADGES, type Badge, type BadgeContext, type BadgeProgress, type ReviewFacts, badgeOf, earned, matchFacts, nextBadges } from "./badges";
import { matchHeadline } from "./coach";
import { type Goal, goalsMet, weekGoals } from "./goals";
import { type ActivityKind, type HabitsState, PUZZLES_A_DAY, type Streak, absorbed, countedUpTo, loadHabits, markCounted, saveHabits, streakOf, withActivity, withBest } from "./habits";
import { type SkillProfile, type WeekRecap, pruneSkillGames, skillProfile, skillTally, weekRecap, withSkillGame } from "./skills";
import { PROVISIONAL_GAMES } from "./rating";
import { type ProgressState, type RushMode, loadProgressState, saveProgressState, unratedReason, withBadges, withGame, withPuzzleDay, withRush, withUnrated } from "./store";

/**
 * Progress: the game rating, badges, Puzzle Rush bests and the week's goals. This file is the way in
 * for the rest of the game:
 *
 *   matchFinished(match, level)      a game of yours just ended: rates it (once), unlocks what it earned,
 *                                    and answers with what to show under the result;
 *   recordEvent(event)               something else worth a look happened (a review finished, a puzzle
 *                                    was answered, a Puzzle Rush ended); answers with the badges it unlocked;
 *   onUnlock(listener)               told about every badge as it is unlocked (the toast listens here);
 *   profile()                        everything the profile card shows;
 *   recordActivity(kind, when?)      something was done that makes a day count for the day streak;
 *   streak()                         the day streak: the run, the best, and the last seven days;
 *   skills()                         the skill profile: reviewed games by kind of decision;
 *   recordReview(match, review, at)  a review of one of your own games has finished: keeps its tally
 *                                    for the skill profile and reports it as an event.
 *
 * Each has a pure core (finishMatch, applyEvent, …) that takes the state and the world it reads from,
 * which is what the tests drive. Nothing here is called during a hand.
 */

export { BADGES, GROUP_LABELS, badgeOf, matchFacts, type Badge, type BadgeGroup, type BadgeProgress, type MatchFacts } from "./badges";
export { matchHeadline } from "./coach";
export { type Goal, weekGoals } from "./goals";
export { BOT_RATINGS, PROVISIONAL_GAMES, START_RATING, expectedWin } from "./rating";
export { type GameRating, type ProgressState, type RushMode, type RushRecord, loadProgressState } from "./store";
export { type ActivityKind, type DayStatus, type Streak, type StreakDay, streakLine, streakName } from "./habits";
export { type SkillKind, type SkillProfile, type SkillRow, type WeekRecap, MIN_DECISIONS, MIN_GAMES } from "./skills";

/** What the badges are judged against besides the progress itself: read from the rest of the game's storage. */
export interface World {
  readonly history: readonly HistoryEntry[];
  readonly practice: Progress;
  readonly dailyStreak: number;
  readonly today: Day;
}

export function readWorld(now = new Date()): World {
  const today = dayOf(now);
  return { history: loadHistory(), practice: loadPractice().progress, dailyStreak: dailyStreak(loadDaily(), today), today };
}

/**
 * Starts the rating from the games already in the history, oldest first, the first time progress is
 * kept on a device: someone with fifty games behind them doesn't begin again at the bottom.
 */
export function seeded(state: ProgressState, history: readonly HistoryEntry[]): ProgressState {
  if (state.seeded) return state;
  let game = state.game;
  if (game.games === 0) {
    for (const e of [...history].sort((a, b) => a.at - b.at)) {
      const key = gameKey(e.code);
      if (!game.recent.some((r) => r.k === key)) game = withGame(game, { k: key, s: -1, at: e.at, l: e.level, w: e.won }).game;
    }
  }
  return { ...state, game, seeded: true };
}

/** Counts the puzzles solved at the first move since the last look to today (for the week's goals). */
export function puzzlesCounted(state: ProgressState, world: World): ProgressState {
  const solved = overall(world.practice).solved;
  if (solved === state.puzzlesSeen) return state;
  let next: ProgressState = { ...state, puzzlesSeen: solved };
  // The first look, or progress was reset: there is nothing new to count.
  if (state.puzzlesSeen >= 0) for (let i = state.puzzlesSeen; i < solved; i++) next = withPuzzleDay(next, dayKey(world.today));
  return next;
}

function contextOf(state: ProgressState, world: World, extra: Pick<BadgeContext, "match" | "review">): BadgeContext {
  return {
    game: state.game,
    history: world.history,
    practice: world.practice,
    dailyStreak: world.dailyStreak,
    rush: state.rush,
    weekDone: goalsMet(weekGoals(world.history, state.days, world.today)),
    held: state.badges,
    ...extra,
  };
}

/** Unlocks whatever the state and the world now earn. */
function unlock(state: ProgressState, world: World, extra: Pick<BadgeContext, "match" | "review">, now: number): { state: ProgressState; fresh: Badge[] } {
  const prepared = puzzlesCounted(seeded(state, world.history), world);
  const ids = earned(contextOf(prepared, world, extra)).filter((id) => prepared.badges[id] === undefined);
  // A badge made of others ("Full house") can come with the one that completes it: look once more.
  const first = withBadges(prepared, ids, now);
  const more = ids.length > 0 ? earned(contextOf(first, world, extra)).filter((id) => first.badges[id] === undefined) : [];
  const next = withBadges(first, more, now);
  return { state: next, fresh: [...ids, ...more].flatMap((id) => badgeOf(id) ?? []) };
}

/** What the end of a match shows about your progress. */
export interface MatchOutcome {
  /** Why the game didn't move the rating, or null when it did: the same deals again, or a game with friends. */
  readonly unrated: "replay" | "friends" | null;
  readonly before: number;
  readonly after: number;
  readonly delta: number;
  /** Rated games so far, this one included; the rating is still settling for the first few. */
  readonly games: number;
  readonly provisional: boolean;
  /** Rated wins in a row, this one included. */
  readonly streak: number;
  /** A new best rating. */
  readonly peak: boolean;
  /** False when this match had been counted before (the page was reloaded at its result). */
  readonly fresh: boolean;
  readonly headline: string;
  readonly badges: readonly Badge[];
}

export function finishMatch(state: ProgressState, world: World, match: MatchState, level: BotLevel, now: number, friends = false): { state: ProgressState; outcome: MatchOutcome } {
  if (match.winner === null) throw new Error("Only a finished match can be rated");
  const facts = matchFacts(match);
  const key = gameKey(encodeMatch(match));
  // The history already lists this match; the rating started from the games before it.
  let next = seeded(state, world.history.filter((e) => gameKey(e.code) !== key));
  const headline = matchHeadline(facts);
  const reason = friends ? "friends" : unratedReason(next, key, match.seed);

  if (reason === "again") {
    // Counted before: say again what it did, from the entry kept for it.
    const at = next.game.recent.findIndex((r) => r.k === key);
    const entry = next.game.recent[at]!;
    const after = next.game.rating - next.game.recent.slice(0, at).reduce((n, r) => n + r.d, 0);
    const badges = BADGES.filter((b) => next.badges[b.id] === entry.at);
    const outcome: MatchOutcome = { unrated: null, before: after - entry.d, after, delta: entry.d, games: next.game.games - at, provisional: next.game.games - at <= PROVISIONAL_GAMES, streak: at === 0 ? next.game.streak : 0, peak: false, fresh: false, headline, badges };
    return { state: next, outcome };
  }

  const before = next.game.rating;
  const peakBefore = next.game.peak;
  if (reason === null) next = { ...next, game: withGame(next.game, { k: key, s: match.seed, at: now, l: level, w: facts.won }).game };
  const unlocked = unlock(next, world, { match: { facts, level } }, now);
  const game = unlocked.state.game;
  const outcome: MatchOutcome = {
    unrated: reason,
    before,
    after: game.rating,
    delta: game.rating - before,
    games: game.games,
    provisional: game.games <= PROVISIONAL_GAMES,
    streak: reason === null ? game.streak : 0,
    peak: reason === null && game.rating > peakBefore,
    fresh: true,
    headline,
    badges: unlocked.fresh,
  };
  return { state: unlocked.state, outcome };
}

/** Something that may have earned a badge. Kinds and fields are a stable interface: other parts of the game call this. */
export type ProgressEvent =
  /** A review of one of your own games is complete (not one still `pending`, and never a shared game). */
  | { readonly kind: "reviewFinished"; readonly accuracy: number; readonly grades: Readonly<Record<Grade, number>> }
  /** A practice puzzle (the daily one included) was answered for the first time this showing. */
  | { readonly kind: "puzzle"; readonly solved: boolean; readonly daily?: boolean }
  /** A Puzzle Rush run ended with `score` puzzles solved. */
  | { readonly kind: "puzzleRush"; readonly score: number; readonly mode?: RushMode }
  /** Nothing in particular: look whether what is stored has earned anything (after a sync, when Stats opens). */
  | { readonly kind: "check" };

export interface EventResult {
  /** The badges this event unlocked, in catalog order. */
  readonly unlocked: readonly Badge[];
  /** For a Puzzle Rush: the best before this run and now. */
  readonly rush?: { readonly previousBest: number; readonly best: number; readonly isBest: boolean; readonly runs: number };
}

const reviewOf = (e: Extract<ProgressEvent, { kind: "reviewFinished" }>): ReviewFacts => {
  const g = e.grades;
  return { accuracy: e.accuracy, greats: g.great, serious: g.mistake + g.blunder, decisions: g.great + g.best + g.good + g.inaccuracy + g.mistake + g.blunder };
};

export function applyEvent(state: ProgressState, world: World, event: ProgressEvent, now: number): { state: ProgressState; result: EventResult } {
  let next = state;
  let rush: EventResult["rush"];
  if (event.kind === "puzzleRush") {
    const mode = event.mode ?? "timed";
    const score = Math.max(0, Math.floor(event.score));
    const previousBest = next.rush[mode].best;
    next = withRush(next, mode, score);
    rush = { previousBest, best: next.rush[mode].best, isBest: score > previousBest, runs: next.rush[mode].runs };
  }
  const unlocked = unlock(next, world, event.kind === "reviewFinished" ? { review: reviewOf(event) } : {}, now);
  return { state: unlocked.state, result: { unlocked: unlocked.fresh, ...(rush ? { rush } : {}) } };
}

// What follows reads and writes the device's storage.

type Listener = (badges: readonly Badge[]) => void;
const listeners = new Set<Listener>();

/** Calls `listener` with every batch of badges as it is unlocked, except those a match shows in its own result. Returns how to stop. */
export function onUnlock(listener: Listener): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

function announce(badges: readonly Badge[]): void {
  if (badges.length === 0) return;
  for (const listener of listeners) {
    try {
      listener(badges);
    } catch (error) {
      console.error(error);
    }
  }
}

function store(before: ProgressState, after: ProgressState): void {
  if (after !== before) saveProgressState(after);
}

/**
 * A game of yours just ended (never an autoplayed or a shared one). Rates it unless it was rated
 * before or its deals had been seen, unlocks its badges, and answers with what the result shows.
 * `friends`: played at a friend table, which counts for badges but not for the rating.
 */
export function matchFinished(match: MatchState, level: BotLevel, options: { friends?: boolean } = {}): MatchOutcome {
  const state = loadProgressState();
  const { state: next, outcome } = finishMatch(state, readWorld(), match, level, Date.now(), options.friends === true);
  store(state, next);
  return outcome;
}

/** Notes an event and unlocks what it earned. `quiet` keeps it from the listeners (no toast) and from the day streak. */
export function recordEvent(event: ProgressEvent, options: { quiet?: boolean } = {}): EventResult {
  const state = loadProgressState();
  const { state: next, result } = applyEvent(state, readWorld(), event, Date.now());
  store(state, next);
  // What counts a day for the streak (a finished game is read from the history: see `habitsNow`).
  if (!options.quiet) {
    if (event.kind === "reviewFinished") noteActivity("review");
    else if (event.kind === "puzzle") noteActivity(event.daily ? "daily" : "puzzle");
    else if (event.kind === "puzzleRush") noteActivity("puzzle", new Date(), PUZZLES_A_DAY);
  }
  if (!options.quiet) announce(result.unlocked);
  return result;
}

/** The next game on these deals won't be rated: they have been seen ("Play same cards"). */
export function markUnrated(seed: number): void {
  const state = loadProgressState();
  store(state, withUnrated(state, seed));
}

/** Everything the profile card shows, brought up to date first (quietly). */
export interface Profile {
  readonly state: ProgressState;
  readonly world: World;
  readonly goals: readonly Goal[];
  /** The day streak (habits.ts). */
  readonly streak: Streak;
  /** Reviewed games by kind of decision (skills.ts). */
  readonly skills: SkillProfile;
  /** The last finished week, when a game was finished in it. */
  readonly recap: WeekRecap | null;
  /** The badges to go for next, with how far along each is. */
  readonly next: readonly BadgeProgress[];
}

export function profile(): Profile {
  recordEvent({ kind: "check" }, { quiet: true });
  const state = loadProgressState();
  const world = readWorld();
  const goals = weekGoals(world.history, state.days, world.today);
  const next = nextBadges(contextOf(state, world, {}), goals.filter((g) => g.done >= g.target).length);
  return { state, world, goals, streak: streak(), skills: skills(), recap: lastWeek(), next };
}

// The day streak and the skill profile (habits.ts, skills.ts)

function clearedAt(): number {
  try {
    const at = Number(localStorage.getItem(CLEARED_KEY));
    return Number.isFinite(at) && at > 0 ? at : 0;
  } catch {
    return 0;
  }
}

/**
 * What is kept for the streak and the skill profile, brought up to date: the days the rest of the
 * game already knows of are counted in (finished games from the history, the daily puzzle's days,
 * days with a few puzzles solved), which is also how a long-time player's streak starts from what
 * they have done rather than from zero.
 */
function habitsNow(now: Date): HabitsState {
  const stored = loadHabits();
  const history = loadHistory();
  const sources = { history, counted: countedUpTo(stored), daily: loadDaily(), puzzleDays: loadProgressState().days };
  const next = withBest(absorbed(stored, sources), dayOf(now));
  if (next !== stored) saveHabits(next);
  markCounted(history);
  return next;
}

function noteActivity(kind: ActivityKind, when: Date = new Date(), times = 1): Streak {
  const before = habitsNow(when);
  let next = before;
  for (let i = 0; i < times; i++) next = withActivity(next, kind, dayOf(when));
  // The run is counted as of now, which is `when` unless something from another day is being noted.
  const today = dayOf(new Date());
  next = withBest(next, today);
  if (next !== before) saveHabits(next);
  return streakOf(next, today);
}

/**
 * Something was done that makes a day count for the day streak: "game" (a game finished), "review"
 * (a review finished), "daily" (the daily puzzle answered, solved or not), "puzzle" (one practice
 * puzzle answered: the day counts at the third) or "today" (Today's deal finished). `when` is the
 * moment it was done (a Date or milliseconds; now when left out): it counts for the calendar day
 * this device showed then. Safe to call again for the same thing. Answers with the streak after it.
 *
 * Finished games, reviews, the daily puzzle and practice puzzles are noted by this module already
 * (from the history and from `recordEvent`); call this for anything else that should count.
 */
export function recordActivity(kind: ActivityKind, when: Date | number = new Date()): Streak {
  return noteActivity(kind, typeof when === "number" ? new Date(when) : when);
}

/**
 * The day streak as of now: `current` (days played in the run that is going, 0 when none is),
 * `best` (the longest run there has been), `playedToday`, and `days`, the last seven days oldest
 * first, each "counted", "forgiven" (a missed day the run went on over), "missed" or "today"
 * (today, not played yet). `streakName` and `streakLine` put it in words.
 */
export function streak(now: Date = new Date()): Streak {
  return streakOf(habitsNow(now), dayOf(now));
}

/**
 * The skill profile: for each kind of decision the decisions made, the points given up per
 * decision and the accuracy, with the strongest kind and the one to work on once there are
 * `MIN_GAMES` reviewed games and `MIN_DECISIONS` decisions of a kind. From your own reviewed games only.
 */
export function skills(): SkillProfile {
  return skillProfile(pruneSkillGames(loadHabits().skills, clearedAt()));
}

/** The last finished week in a few figures; null when no game was finished in it. */
export function lastWeek(now: Date = new Date()): WeekRecap | null {
  const habits = habitsNow(now);
  return weekRecap(loadHistory(), pruneSkillGames(habits.skills, clearedAt()), habits.days, dayOf(now));
}

/**
 * A review of one of your own games has finished (never a shared game's, and not one still `pending`).
 * Its tally by kind of decision is kept for the skill profile, in place of any earlier review of the
 * same game, and it counts for badges and for today's day. `at` is when the game ended.
 */
export function recordReview(match: MatchState, review: GameReview, at: number): EventResult {
  try {
    const tally = review.seat === 0 ? skillTally(review) : null;
    if (tally) {
      const code = encodeMatch(match);
      const key = gameKey(code);
      const ended = loadHistory().find((e) => e.code === code)?.at ?? at;
      const habits = loadHabits();
      const had = habits.skills[key];
      // The same figures as last time: nothing to write (and nothing for a sync to send).
      if (!had || had.at !== ended || had.g !== GRADING || JSON.stringify(had.t) !== JSON.stringify(tally)) {
        saveHabits({ ...habits, skills: withSkillGame(pruneSkillGames(habits.skills, clearedAt()), key, { at: ended, r: Date.now(), t: tally, g: GRADING }) });
      }
    }
  } catch (error) {
    console.error(error);
  }
  return recordEvent({ kind: "reviewFinished", accuracy: review.accuracy, grades: review.counts });
}
