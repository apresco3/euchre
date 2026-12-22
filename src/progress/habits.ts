import type { HistoryEntry } from "../game/history";
import { type DailyLog, type Day, addDays, dayKey, dayNumber, dayOf } from "../puzzles/daily";
import { type SkillGame, mergeSkillGames, parseSkillGames, pruneSkillGames } from "./skills";

/**
 * The day streak, and where the skill profile's tallies are kept.
 *
 * One streak for the whole game: a day counts when you did any one thing on it (finished a game,
 * finished a review, answered the daily puzzle, answered a few puzzles, finished Today's deal).
 *
 * The rules, all in `streakOf`:
 *   - Days are your own calendar days, written down as the date your device showed when the thing
 *     was done. They are never re-read in another time zone, so travelling doesn't move them.
 *   - Today never counts against you: until you play, it is simply still open.
 *   - One missed day is covered by itself, without anything to buy or collect, when the days around
 *     it were played, and at most once in any seven days. A covered day keeps the run going and adds
 *     nothing to its length.
 *   - Two missed days together, or a second miss within seven days of a covered one, and the next
 *     day you play starts a new run. The best run is kept for good.
 *   - A date later than today (the clock was wrong, or you flew back over the date line) is kept
 *     and simply not looked at until the calendar reaches it.
 *
 * Kept in localStorage (`euchre.habits`) and, for a signed-in player, in `user_state.habits`.
 * Merging two copies is a plain union (`mergeHabits`): doing it twice, or in either order, gives the
 * same answer, so nothing can be counted twice.
 */

const KEY = "euchre.habits";
const VERSION = 1;
export const HABITS_KEY = KEY;

/** The things that make a day count. `puzzle` is one puzzle answered: a day counts once there are a few. */
export const ACTIVITY_KINDS = ["game", "review", "daily", "puzzle", "today"] as const;
export type ActivityKind = (typeof ACTIVITY_KINDS)[number];

const BITS: Record<ActivityKind, number> = { game: 1, review: 2, daily: 4, puzzle: 8, today: 16 };
const ALL_BITS = 31;
/** What a day's dot says it was made of. */
const KIND_WORDS: Record<ActivityKind, string> = { game: "a game", review: "a review", daily: "the daily puzzle", puzzle: "puzzles", today: "Today's deal" };

/** Puzzles answered in a day for the day to count. */
export const PUZZLES_A_DAY = 3;
/** A covered day is at least this many days after the one before it: one in any seven days. */
export const COVER_EVERY = 7;
/** Days kept: the run is counted from these, so a run longer than this stops growing (the best is kept apart). */
export const HABIT_DAYS_KEPT = 800;
const TRIES_KEPT = 14;

export interface HabitsState {
  /** What was done on each day ("2026-12-21"), as the kinds' bits added up. A day listed here counts. */
  readonly days: Readonly<Record<string, number>>;
  /** Puzzles answered on the latest days, until there are enough for the day to count. */
  readonly tries: Readonly<Record<string, number>>;
  /** The longest run there has been, kept even when its days are no longer listed. */
  readonly best: number;
  /** One entry per reviewed game of your own (see skills.ts), by game key. */
  readonly skills: Readonly<Record<string, SkillGame>>;
}

export function emptyHabits(): HabitsState {
  return { days: {}, tries: {}, best: 0, skills: {} };
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const count = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= 0;

function newest(record: Readonly<Record<string, number>>, keep: number): Record<string, number> {
  return Object.fromEntries(
    Object.entries(record)
      .filter(([, n]) => n > 0)
      .sort(([a], [b]) => (a < b ? 1 : -1))
      .slice(0, keep),
  );
}

/** A day's key as the day it names; null for a date that doesn't exist. */
export function keyDay(key: string): Day | null {
  if (!DAY.test(key)) return null;
  const day = { y: Number(key.slice(0, 4)), m: Number(key.slice(5, 7)), d: Number(key.slice(8, 10)) };
  return dayKey(addDays(day, 0)) === key ? day : null;
}

/** Reads a stored (or synced) copy, keeping whatever of it is well formed. */
export function parseHabits(raw: unknown): HabitsState {
  const out = emptyHabits();
  if (!raw || typeof raw !== "object") return out;
  const h = raw as Partial<Record<keyof HabitsState, unknown>>;
  const days: Record<string, number> = {};
  const tries: Record<string, number> = {};
  if (h.days && typeof h.days === "object") {
    for (const [key, bits] of Object.entries(h.days as Record<string, unknown>)) if (keyDay(key) && count(bits)) days[key] = bits & ALL_BITS;
  }
  if (h.tries && typeof h.tries === "object") {
    for (const [key, n] of Object.entries(h.tries as Record<string, unknown>)) if (keyDay(key) && count(n)) tries[key] = Math.min(n, PUZZLES_A_DAY);
  }
  return { days: newest(days, HABIT_DAYS_KEPT), tries: newest(tries, TRIES_KEPT), best: count(h.best) ? h.best : 0, skills: parseSkillGames(h.skills) };
}

export function parseHabitsText(text: string | null): HabitsState {
  try {
    const raw = JSON.parse(text ?? "null") as { v?: unknown } | null;
    return raw && raw.v === VERSION ? parseHabits(raw) : emptyHabits();
  } catch {
    return emptyHabits();
  }
}

export function loadHabits(): HabitsState {
  try {
    return parseHabitsText(localStorage.getItem(KEY));
  } catch {
    return emptyHabits();
  }
}

/** Writes everything kept here; also how the copy merged from your account is put in place. */
export function saveHabits(state: HabitsState): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ v: VERSION, ...state }));
  } catch {
    // Storage unavailable or full: today just isn't kept.
  }
}

/** The state after something was done on `day`. One puzzle only counts the day once a few are in. */
export function withActivity(state: HabitsState, kind: ActivityKind, day: Day): HabitsState {
  const key = dayKey(day);
  const had = state.days[key] ?? 0;
  if (kind === "puzzle" && !(had & BITS.puzzle)) {
    const tried = (state.tries[key] ?? 0) + 1;
    if (tried < PUZZLES_A_DAY) return { ...state, tries: newest({ ...state.tries, [key]: tried }, TRIES_KEPT) };
  }
  if (had & BITS[kind]) return state;
  const { [key]: _counted, ...tries } = state.tries;
  return { ...state, tries: kind === "puzzle" ? tries : state.tries, days: newest({ ...state.days, [key]: had | BITS[kind] }, HABIT_DAYS_KEPT) };
}

const COUNTED_KEY = "euchre.habitsCounted";

/** The moment up to which games in the history have had their day counted on this device; 0 when none have (or the days are gone). */
export function countedUpTo(state: HabitsState): number {
  if (Object.keys(state.days).length === 0) return 0;
  try {
    const at = Number(localStorage.getItem(COUNTED_KEY));
    return Number.isFinite(at) && at > 0 ? at : 0;
  } catch {
    return 0;
  }
}

/** Notes that the days of these games are in the state just saved. */
export function markCounted(history: readonly HistoryEntry[]): void {
  try {
    const newestGame = history.reduce((at, e) => Math.max(at, e.at), 0);
    if (newestGame > (Number(localStorage.getItem(COUNTED_KEY)) || 0)) localStorage.setItem(COUNTED_KEY, String(newestGame));
  } catch {
    // Storage unavailable or full: they are simply read again next time.
  }
}

/** What the rest of the game already keeps, for days to be read from (see `absorbed`). */
export interface HabitSources {
  readonly history: readonly HistoryEntry[];
  readonly daily: DailyLog;
  /** Games up to this moment have had their day counted already (see `countedUpTo`). */
  readonly counted?: number;
  /** Puzzles solved at the first move, by day (progress/store.ts). */
  readonly puzzleDays: Readonly<Record<string, number>>;
}

/**
 * The state with every day the rest of the game knows of counted in: the days games in the history
 * ended on, the days the daily puzzle was answered, and days with a few puzzles solved. That is how
 * someone who has been playing all along doesn't start at zero, and it is safe to do again and again.
 * A game's day is read with the device's present time zone, once: read again after a journey it could
 * fall on the day before or after, and count that one too.
 */
export function absorbed(state: HabitsState, sources: HabitSources): HabitsState {
  const days: Record<string, number> = { ...state.days };
  let changed = false;
  const add = (key: string, bit: number) => {
    const had = days[key] ?? 0;
    if (had & bit) return;
    days[key] = had | bit;
    changed = true;
  };
  for (const e of sources.history) {
    if (e.at > (sources.counted ?? 0)) add(dayKey(dayOf(new Date(e.at))), BITS.game);
  }
  for (const key of Object.keys(sources.daily)) if (keyDay(key)) add(key, BITS.daily);
  for (const [key, n] of Object.entries(sources.puzzleDays)) if (n >= PUZZLES_A_DAY && keyDay(key)) add(key, BITS.puzzle);
  return changed ? { ...state, days: newest(days, HABIT_DAYS_KEPT) } : state;
}

export type DayStatus =
  /** Something was done that day. */
  | "counted"
  /** Nothing was done, and the run went on over it. */
  | "forgiven"
  /** Nothing was done. */
  | "missed"
  /** Today, with nothing done yet: still open. */
  | "today";

export interface StreakDay {
  /** "2026-12-21". */
  readonly key: string;
  readonly day: Day;
  readonly status: DayStatus;
  /** Whether this is today (a today already played is "counted"). */
  readonly today: boolean;
  /** What was done, in words ("a game, the daily puzzle"); empty when nothing was. */
  readonly did: string;
}

export interface Streak {
  /** Days played in the run that is going (covered days aren't added); 0 when none is. */
  readonly current: number;
  /** The longest run there has been. */
  readonly best: number;
  /** The last seven days, oldest first; the last is today. */
  readonly days: readonly StreakDay[];
  /** Whether today is in. */
  readonly playedToday: boolean;
}

function didWords(bits: number): string {
  return ACTIVITY_KINDS.filter((k) => bits & BITS[k])
    .map((k) => KIND_WORDS[k])
    .join(", ");
}

/** The streak as of `today`, from the days kept. See the rules at the top of this file. */
export function streakOf(state: Pick<HabitsState, "days" | "best">, today: Day): Streak {
  const end = dayNumber(today);
  const played = new Map<number, number>();
  for (const [key, bits] of Object.entries(state.days)) {
    const day = keyDay(key);
    // Dates after today wait until the calendar reaches them.
    if (day && bits > 0 && dayNumber(day) <= end) played.set(dayNumber(day), bits);
  }
  const status = new Map<number, DayStatus>();
  let run = 0;
  let best = 0;
  let covered = -Infinity;
  const first = played.size > 0 ? Math.min(...played.keys()) : end;
  for (let n = first; n <= end; n++) {
    if (played.has(n)) {
      run++;
      best = Math.max(best, run);
      status.set(n, "counted");
    } else if (n === end) {
      status.set(n, "today");
    } else if (run > 0 && n - covered >= COVER_EVERY && (played.has(n + 1) || n + 1 === end)) {
      covered = n;
      status.set(n, "forgiven");
    } else {
      run = 0;
      status.set(n, "missed");
    }
  }
  const days: StreakDay[] = [];
  for (let n = end - 6; n <= end; n++) {
    const day = addDays(today, n - end);
    days.push({ key: dayKey(day), day, status: status.get(n) ?? "missed", today: n === end, did: didWords(played.get(n) ?? 0) });
  }
  return { current: run, best: Math.max(best, state.best), days, playedToday: played.has(end) };
}

/** The state with its best run brought up to date (it only ever grows). */
export function withBest(state: HabitsState, today: Day): HabitsState {
  const best = streakOf(state, today).best;
  return best > state.best ? { ...state, best } : state;
}

/**
 * This device's copy and the account's as one: every day either side has with everything done on
 * it, the fuller count of puzzles on a day still short of a few, the longer best run, and each
 * reviewed game once (the later review of a game stands). Games that ended at or before `clearedAt`
 * were cleared from the history and their tallies go with them.
 */
export function mergeHabits(local: HabitsState, remote: HabitsState | null, clearedAt = 0): HabitsState {
  if (!remote) return clearedAt > 0 ? { ...local, skills: pruneSkillGames(local.skills, clearedAt) } : local;
  const days: Record<string, number> = { ...local.days };
  for (const [key, bits] of Object.entries(remote.days)) days[key] = (days[key] ?? 0) | bits;
  const tries: Record<string, number> = { ...local.tries };
  for (const [key, n] of Object.entries(remote.tries)) tries[key] = Math.max(tries[key] ?? 0, n);
  // A day that counts for puzzles on one side needs no count on the other.
  for (const key of Object.keys(tries)) if ((days[key] ?? 0) & BITS.puzzle) delete tries[key];
  return {
    days: newest(days, HABIT_DAYS_KEPT),
    tries: newest(tries, TRIES_KEPT),
    best: Math.max(local.best, remote.best),
    skills: mergeSkillGames(local.skills, remote.skills, clearedAt),
  };
}

/** How many of a week's days (any seven keys) were played. */
export function daysPlayed(state: Pick<HabitsState, "days">, keys: readonly string[]): number {
  return keys.filter((key) => (state.days[key] ?? 0) > 0).length;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "4-day streak": the run as it is named everywhere. Empty when none is going. */
export function streakName(streak: Pick<Streak, "current">): string {
  return streak.current > 0 ? `${streak.current}-day streak` : "";
}

/** The line under the dots. It never says a run was lost: after a gap there is simply a new one to start. */
export function streakLine(streak: Streak): string {
  const best = streak.best > streak.current ? ` Your best is ${plural(streak.best, "day")}.` : "";
  if (streak.current === 0) {
    if (streak.best === 0) return "Finish a game, a review or the daily puzzle and the day counts.";
    return streak.playedToday ? `A new run starts today.${best}` : `A new run starts with whatever you play today.${best}`;
  }
  const covered = streak.days.some((d) => d.status === "forgiven");
  if (!streak.playedToday) return covered ? `A day off is covered. Anything you play today keeps it going.${best}` : `Anything you play today adds a day.${best}`;
  if (covered) return `Today is in, and the day off is covered.${best}`;
  if (streak.current === 1) return `Today is in: a new run has started.${best}`;
  return streak.best > streak.current ? `Today is in.${best}` : streak.current >= 3 ? "Today is in. This is your best run yet." : "Today is in.";
}
