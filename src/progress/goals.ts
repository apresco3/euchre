import type { HistoryEntry } from "../game/history";
import { type Day, addDays, dayKey, dayOf } from "../puzzles/daily";

/**
 * The week's goals: three small things to do between Monday and Sunday (your own local days).
 * They are counted from what is already kept (finished games, their reviews, puzzles solved by day);
 * a week that isn't met costs nothing, and the next one starts from zero.
 */

export interface Goal {
  readonly id: "games" | "reviews" | "puzzles";
  readonly label: string;
  readonly done: number;
  readonly target: number;
}

export const GOAL_TARGETS = { games: 5, reviews: 3, puzzles: 15 } as const;

/** The seven days of the week `day` is in, Monday first. */
export function weekOf(day: Day): Day[] {
  const weekday = new Date(Date.UTC(day.y, day.m - 1, day.d)).getUTCDay();
  const monday = addDays(day, -((weekday + 6) % 7));
  return Array.from({ length: 7 }, (_, i) => addDays(monday, i));
}

export function weekGoals(history: readonly HistoryEntry[], puzzleDays: Readonly<Record<string, number>>, today: Day): Goal[] {
  const keys = new Set(weekOf(today).map(dayKey));
  const games = history.filter((e) => keys.has(dayKey(dayOf(new Date(e.at)))));
  const puzzles = [...keys].reduce((n, key) => n + (puzzleDays[key] ?? 0), 0);
  return [
    { id: "games", label: "Finish 5 games", done: games.length, target: GOAL_TARGETS.games },
    { id: "reviews", label: "Review 3 of them", done: games.filter((e) => e.accuracy !== undefined).length, target: GOAL_TARGETS.reviews },
    { id: "puzzles", label: "Solve 15 puzzles first try", done: puzzles, target: GOAL_TARGETS.puzzles },
  ];
}

export const goalsMet = (goals: readonly Goal[]): boolean => goals.every((g) => g.done >= g.target);
