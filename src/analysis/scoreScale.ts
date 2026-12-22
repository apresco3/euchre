import { type Rules, type Seat, nextSeat, teamOf } from "../engine/hand";
import type { MatchState } from "../engine/match";
import { matchHands } from "../engine/timeline";
import { tableFor, winAfter } from "../lab/equity";

/**
 * The match score in the review's grades.
 *
 * A hand's playouts end in hand points. What those points do to the chance
 * of winning the game depends on the score: at 9 a march wins no more than
 * a point does, and against a side at 6 a lone hand of theirs is the game.
 * So every sampled deal's result is read off the match-equity table (the
 * Hand lab's, src/lab/equity.ts) for the score, who deals next and the
 * rules, and the options are compared on the chance of winning.
 *
 * The grades keep their lines in points. The win chance a move gave up is
 * turned back into points at the going rate: what one point is worth at
 * that score (half the gap between scoring a point and giving one up). For
 * most of a game that makes the figure the plain expected points to within
 * a few hundredths. Two limits keep it sensible at the edges:
 *
 * - RATE_MIN: when the game is all but decided a point is worth almost
 *   nothing, and dividing by almost nothing would turn a thousandth of win
 *   chance into a blunder. A point is never counted as worth less than this.
 * - RATE_MAX: at the very end a point is worth a large share of the game
 *   (half of it at 9–9). Counted in full, a slip there would grade as it
 *   does at 0–0 though it costs many times more of the game; with no limit
 *   at all, or a low one, every figure's sampling noise would be multiplied
 *   with it. A point is never counted as worth more than this either.
 */
export const RATE_MIN = 0.03;
export const RATE_MAX = 0.2;

/** The match score when a hand was dealt, by team (0 is South and North). */
export type Scores = readonly [number, number];

export interface ScoreScale {
  /** The deciding side's score, then the other side's, when the hand was dealt. */
  readonly us: number;
  readonly them: number;
  /** Whether the deciding side deals the hand after this one. */
  readonly weDealNext: boolean;
  /** The chance of winning the game if this hand scores nothing. */
  readonly level: number;
  /** What one point is worth here in chance of winning: half the gap between scoring one and giving one up. */
  readonly point: number;
  /** The rate the grades count a point at: `point`, kept between RATE_MIN and RATE_MAX. */
  readonly rate: number;
  /** The chance of winning the game after a hand worth `points` to the deciding side (negative: to the other side). */
  win(points: number): number;
  /** That chance on the scale of points: 0 for a hand that scores nothing, and one point about ±1 where the rate is not at a limit. */
  worth(points: number): number;
}

/** What a point counts for in the grades when it is worth `point` of the game. */
export function rateFor(point: number): number {
  return Math.min(RATE_MAX, Math.max(RATE_MIN, point));
}

/**
 * The scale for one hand: `scores` as the hand was dealt, by team, for the
 * player in `seat`. Null where the review has no equity for the game (one
 * not played to 10, such as Today's deal) or the game is already over: the
 * review then grades on plain points.
 */
export function scoreScale(rules: Rules, scores: Scores, dealer: Seat, seat: Seat): ScoreScale | null {
  let table;
  try {
    table = tableFor(rules);
  } catch {
    return null;
  }
  const team = teamOf(seat);
  const us = scores[team];
  const them = scores[1 - team]!;
  const whole = (n: number) => Number.isInteger(n) && n >= 0 && n < rules.pointsToWin;
  if (!whole(us) || !whole(them)) return null;
  const weDealNext = teamOf(nextSeat(dealer)) === team;
  const win = (points: number) => winAfter(table, us, them, points, weDealNext);
  const level = win(0);
  const point = (win(1) - win(-1)) / 2;
  const rate = rateFor(point);
  // A hand ends in one of a handful of ways: work each out once.
  const known = new Map<number, number>();
  const worth = (points: number) => {
    let w = known.get(points);
    if (w === undefined) known.set(points, (w = (win(points) - level) / rate));
    return w;
  };
  return { us, them, weDealNext, level, point, rate, win, worth };
}

/** The match score when hand `handNumber` (from 1) was dealt. */
export function scoresBefore(match: Pick<MatchState, "history" | "hand">, handNumber: number): [number, number] {
  const scores: [number, number] = [0, 0];
  matchHands(match as MatchState)
    .slice(0, handNumber - 1)
    .forEach((hand) => {
      const r = hand.result;
      if (r?.kind === "played") scores[r.scoringTeam] += r.points;
    });
  return scores;
}
