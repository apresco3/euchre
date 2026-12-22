import type { BotLevel } from "../ai/search";
import type { HistoryEntry } from "../game/history";
import type { Streak, StreakDay } from "../progress/habits";
import type { SkillKind, SkillProfile } from "../progress/skills";
import type { GameRating } from "../progress/store";
import { type DailyResult, type Day, dayLabel, dayNumber, dayOf } from "../puzzles/daily";
import { CATEGORY_LABELS, type Category } from "../puzzles/types";
import type { TodayStatus } from "../today/index";
import { LEVEL_LABELS } from "./settings";

/**
 * What the home page says, worked out from what the game already keeps (no storage, no page: see
 * home.ts for both). Everything here is a fact about the player's own record, and a thing with no
 * record behind it is left out rather than shown as a zero or a dash: a new player's page is short.
 */

export interface HomeInput {
  readonly now: Date;
  /** The display name the player picked themselves (never one from a sign-in), or null. */
  readonly name: string | null;
  /** The bots a new game would be dealt against. */
  readonly level: BotLevel;
  /** The game under way, if there is one the player has moved in. */
  readonly game: { readonly scores: readonly [number, number]; readonly level: BotLevel; readonly hand: number } | null;
  readonly today: TodayStatus;
  /** Today's result in the daily puzzle, if it has been answered. */
  readonly daily: DailyResult | undefined;
  /** Finished games, newest first. */
  readonly history: readonly HistoryEntry[];
  readonly streak: Streak;
  readonly rating: GameRating;
  readonly skills: SkillProfile;
  /** The last day anything was done that counts for a day, if any. */
  readonly lastPlayed: Day | null;
  /** Whether accounts are built in, whether one is signed in on this device, and whether the offer was turned down. */
  readonly online: { readonly built: boolean; readonly signedIn: boolean; readonly dismissed: boolean };
}

export interface HomeChallenge {
  readonly id: "today" | "daily";
  readonly name: string;
  /** What it is, or how it went. */
  readonly note: string;
  readonly state: "new" | "playing" | "done";
  /** The state in a word or two, as it is written at the end of the row. */
  readonly status: string;
}

export interface HomeModel {
  readonly greeting: string;
  /** Nothing has been played yet at all. */
  readonly fresh: boolean;
  /** A line under the greeting for someone with nothing else there yet, or back after a while. */
  readonly welcome: string | null;
  /** "5-day streak", with what today has done for it; null when no run is going. */
  readonly streak: { readonly name: string; readonly note: string | null; readonly days: readonly StreakDay[] } | null;
  /** The game rating once a rated game has been played: its last change, and the line of the latest games when there are a few. */
  readonly rating: { readonly value: number; readonly change: number | null; readonly series: readonly number[] } | null;
  readonly play: { readonly label: string; readonly detail: string; readonly resumes: boolean };
  readonly level: BotLevel;
  /** "Dec 21". */
  readonly day: string;
  readonly challenges: readonly [HomeChallenge, HomeChallenge];
  readonly last: { readonly entry: HistoryEntry; readonly title: string; readonly detail: string; readonly won: boolean } | null;
  /** One thing to practice, from the reviews: the kind of decision that gives up the most. */
  readonly suggestion: { readonly text: string; readonly action: string; readonly set: Category } | null;
  /** Whether the row of places has "Friends" (the online part is built in). */
  readonly friends: boolean;
  /** Whether the quiet line about signing in is shown. */
  readonly signIn: boolean;
}

/** Each kind of decision as it reads after "Most to gain:". */
const SKILL_WORDS: Record<SkillKind, string> = {
  order: "ordering up",
  name: "naming trump",
  alone: "going alone",
  pass: "when to pass",
  discard: "the dealer's discard",
  lead: "your leads",
  follow: "playing out your own calls",
  defend: "defence",
};

/** Days away after which coming back is remarked on (kindly). */
const AWAY_DAYS = 14;
/** Rated games needed before their line is drawn. */
const SERIES_MIN = 4;
const SERIES_MAX = 20;

const signed = (n: number) => `${n > 0 ? "+" : n < 0 ? "\u2212" : ""}${Math.abs(n)}`;

/** The stand-ins the game itself uses for someone who hasn't given a name. */
const NO_NAME = /^(player|guest)( ?\d+)?$/i;

export function greetingFor(now: Date, given: string | null): string {
  const name = given && !NO_NAME.test(given) ? given : null;
  const hour = now.getHours();
  const part = hour >= 5 && hour < 12 ? "morning" : hour >= 12 && hour < 17 ? "afternoon" : "evening";
  // Alone, "Evening" is curt; with a name it is how a friend says it.
  return name ? `${part.charAt(0).toUpperCase()}${part.slice(1)}, ${name}` : `Good ${part}`;
}

/** "today", "yesterday", "3 days ago", "Dec 2": when a game ended, by the calendar. */
export function whenText(at: number, now: Date): string {
  const then = dayOf(new Date(at));
  const days = dayNumber(dayOf(now)) - dayNumber(then);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 7) return `${days} days ago`;
  return dayLabel(then);
}

/**
 * The days of the run, for its dots: as many gold ones as the number beside them says, with any day the
 * run was carried over between them. None for a run longer than the week shown, where they couldn't agree.
 */
function runDots(streak: Streak): StreakDay[] {
  const from = streak.days.map((d) => d.status).lastIndexOf("missed") + 1;
  const run = streak.days.slice(from).filter((d) => d.status === "counted" || d.status === "forgiven");
  while (run[0]?.status === "forgiven") run.shift();
  while (run.at(-1)?.status === "forgiven") run.pop();
  return run.filter((d) => d.status === "counted").length === streak.current ? run : [];
}

function todayChallenge(status: TodayStatus): HomeChallenge {
  const base = { id: "today", name: "Today's deal" } as const;
  if (status.state === "new") return { ...base, note: "Four hands, the same for everyone", state: "new", status: "Not played" };
  if (status.state === "playing") return { ...base, note: `Hand ${status.hand} of 4`, state: "playing", status: "In progress" };
  const bot = status.bot === null ? "" : `, the bot ${signed(status.bot)}`;
  return { ...base, note: `You ${signed(status.score)}${bot}`, state: "done", status: "Played" };
}

function dailyChallenge(result: DailyResult | undefined): HomeChallenge {
  const base = { id: "daily", name: "Daily puzzle" } as const;
  if (!result) return { ...base, note: "One position, one best move", state: "new", status: "Not played" };
  return { ...base, note: result.solved ? "Solved first try" : "Missed. A new one tomorrow", state: "done", status: "Played" };
}

/** The rating after each of the latest rated games, oldest first, ending at the rating now. */
function ratingSeries(rating: GameRating): number[] {
  const out = [rating.rating];
  let at = rating.rating;
  for (const game of rating.recent.slice(0, SERIES_MAX - 1)) {
    at -= game.d;
    out.unshift(at);
  }
  return out;
}

export function homeModel(input: HomeInput): HomeModel {
  const { now, streak, rating, history } = input;
  const today = dayOf(now);
  const last = history[0] ?? null;
  const mistakes = last?.mistakes;
  const fresh = history.length === 0 && streak.best === 0 && streak.current === 0 && rating.games === 0 && !input.game && input.today.state === "new" && !input.daily;
  const away = input.lastPlayed ? dayNumber(today) - dayNumber(input.lastPlayed) : 0;
  const welcome = fresh ? "The cards are shuffled. Pull up a chair." : away >= AWAY_DAYS ? "Good to see you again." : null;

  const game = input.game;
  const play = game
    ? { label: `Continue \u00b7 ${game.scores[0]}\u2013${game.scores[1]}`, detail: `${LEVEL_LABELS[game.level]} bots \u00b7 hand ${game.hand}`, resumes: true }
    : { label: "Play", detail: `${LEVEL_LABELS[input.level]} bots`, resumes: false };

  const work = input.skills.work;
  return {
    greeting: greetingFor(now, input.name),
    fresh,
    welcome,
    streak: streak.current > 0 ? { name: `${streak.current}-day streak`, note: streak.playedToday ? "today is in" : null, days: runDots(streak) } : null,
    rating:
      rating.games > 0
        ? { value: rating.rating, change: rating.recent[0]?.d ?? null, series: rating.recent.length + 1 >= SERIES_MIN ? ratingSeries(rating) : [] }
        : null,
    play,
    level: input.level,
    day: dayLabel(today),
    challenges: [todayChallenge(input.today), dailyChallenge(input.daily)],
    last: last
      ? {
          entry: last,
          won: last.won,
          title: `${last.won ? "Won" : "Lost"} ${last.scores[0]}\u2013${last.scores[1]}`,
          detail: [
            mistakes !== undefined ? (mistakes === 0 ? "No mistakes" : mistakes === 1 ? "1 mistake" : `${mistakes} mistakes`) : last.accuracy === undefined ? null : `${Math.round(last.accuracy)}% accuracy`,
            `${LEVEL_LABELS[last.level]} bots`,
            whenText(last.at, now),
          ]
            .filter(Boolean)
            .join(" \u00b7 "),
        }
      : null,
    suggestion: work ? { text: `Most to gain: ${SKILL_WORDS[work.kind]}.`, action: `${CATEGORY_LABELS[work.practice]} puzzles`, set: work.practice } : null,
    friends: input.online.built,
    signIn: input.online.built && !input.online.signedIn && !input.online.dismissed && history.length > 0,
  };
}
