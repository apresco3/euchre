import { type Seat, type Team, nextSeat, teamOf } from "../engine/hand";
import type { LeafValues } from "../ai/search";
import { EQUITY_DATA } from "./equityTable";

/**
 * Match equity: the chance of winning the game from a score, before a hand
 * is dealt, by who deals it.
 *
 * It comes from how hands end when Expert bots play each other (the share
 * of hands worth 1, 2 or 4 points to the dealing side and to the other
 * side), carried backwards from the winning score: the chance from 9–9 is
 * the chance of scoring on the next hand, the chance from 9–8 is built on
 * that, and so on down to 0–0. scripts/lab/equity.ts makes the numbers
 * (equityTable.ts) and README.md says how they were checked.
 *
 * A table is stored for the dealing side only: `dealing[x * target + y]` is
 * the chance that the side about to deal wins with x points to the other
 * side's y. The side not dealing has what is left.
 */

/** How one hand ends, as shares: points to the dealing side and to the other side (1, 2 and 4), and hands thrown in. */
export interface HandOdds {
  readonly dealer: readonly [number, number, number];
  readonly other: readonly [number, number, number];
  /** Everyone passed twice (only without stick the dealer). */
  readonly thrown?: number;
}

export interface EquityTable {
  readonly name: string;
  readonly target: number;
  /** Chance the dealing side wins, by its own score then the other side's. */
  readonly dealing: readonly number[];
  /** One standard error of each of those, from the number of hands behind the table. */
  readonly error: readonly number[];
  /** Hands of bot play behind the table. */
  readonly hands: number;
  /**
   * True for a table made from too few hands to rely on (under
   * FEW_HANDS): a stand-in until the real run is in. Anything that shows a
   * chance of winning from it has to say so.
   */
  readonly provisional: boolean;
}

/** A table from fewer hands than this is marked provisional: its 9–9 cell alone would be uncertain by more than half a point. */
export const FEW_HANDS = 8000;

const POINTS = [1, 2, 4] as const;

/**
 * Solves the table from how hands end. `odds(x, y)` is how a hand dealt by
 * the side with x points against y ends; a function of the score, so that
 * players who play to the score can have a table of their own.
 */
export function solveEquity(odds: (dealerScore: number, otherScore: number) => HandOdds, target: number): number[] {
  const v = new Array<number>(target * target).fill(0);
  /** Chance that the side with `mine` wins, when it is `dealing` the next hand or not. */
  const win = (mine: number, theirs: number, dealing: boolean): number => {
    if (mine >= target) return 1;
    if (theirs >= target) return 0;
    return dealing ? v[mine * target + theirs]! : 1 - v[theirs * target + mine]!;
  };
  /** The dealing side's chance from (x, y), leaving out hands thrown in; the next hand is dealt by the other side. */
  const scored = (x: number, y: number): number => {
    const o = odds(x, y);
    let total = 0;
    for (let k = 0; k < 3; k++) total += o.dealer[k]! * win(x + POINTS[k]!, y, false) + o.other[k]! * win(x, y + POINTS[k]!, false);
    return total;
  };
  // Every hand that is not thrown in adds points, so cells are solved from the highest total score down.
  for (let total = 2 * target - 2; total >= 0; total--) {
    for (let x = Math.min(target - 1, total); x >= 0 && total - x < target; x--) {
      const y = total - x;
      if (x > y) continue;
      const a = scored(x, y);
      const b = scored(y, x);
      const ta = odds(x, y).thrown ?? 0;
      const tb = odds(y, x).thrown ?? 0;
      // A thrown-in hand passes the deal at the same score: V(x,y) = a + ta·(1 − V(y,x)), and the same the other way.
      const vx = (a + ta * (1 - b - tb)) / (1 - ta * tb);
      v[x * target + y] = vx;
      v[y * target + x] = x === y ? vx : b + tb * (1 - vx);
    }
  }
  return v;
}

export type EquityName = keyof typeof EQUITY_DATA.tables;

const cache = new Map<string, EquityTable>();

/** A stored table: "blind" (the default: players who play every hand for points) and any other the data file holds. */
export function equityTable(name: EquityName = "blind"): EquityTable {
  let table = cache.get(name);
  if (!table) {
    const data = EQUITY_DATA.tables[name];
    table = { name, target: EQUITY_DATA.target, dealing: data.dealing.map((n) => n / EQUITY_SCALE), error: data.error.map((n) => n / EQUITY_SCALE), hands: data.hands, provisional: data.hands < FEW_HANDS };
    cache.set(name, table);
  }
  return table;
}

/** Stored chances are whole numbers out of this. */
export const EQUITY_SCALE = 10000;

/** The table for a game's rules: games to 10 only, and without stick the dealer the table made for that. */
export function tableFor(rules: { readonly stickTheDealer: boolean; readonly pointsToWin: number }, scoreAware = false): EquityTable {
  if (rules.pointsToWin !== EQUITY_DATA.target) throw new Error(`Win probability is worked out for games to ${EQUITY_DATA.target} only`);
  if (!rules.stickTheDealer) return equityTable("noStick");
  return equityTable(scoreAware && "aware" in EQUITY_DATA.tables ? ("aware" as EquityName) : "blind");
}

/** The chance that a side with `us` points against `them` wins, before a hand that they deal (`weDeal`) or the others do. */
export function winProbability(table: EquityTable, us: number, them: number, weDeal: boolean): number {
  const { target, dealing } = table;
  if (us >= target) return 1;
  if (them >= target) return 0;
  return weDeal ? dealing[us * target + them]! : 1 - dealing[them * target + us]!;
}

/** One standard error of winProbability, from the table's own sampling error (0 once the game is over). */
export function winProbabilityError(table: EquityTable, us: number, them: number, weDeal: boolean): number {
  const { target, error } = table;
  if (us >= target || them >= target) return 0;
  return weDeal ? error[us * target + them]! : error[them * target + us]!;
}

/**
 * The chance of winning after a hand worth `points` to us (negative: to
 * them; 0: thrown in), from `us`–`them` before it, the next hand being
 * dealt by us (`weDealNext`) or by them.
 */
export function winAfter(table: EquityTable, us: number, them: number, points: number, weDealNext: boolean): number {
  return winProbability(table, us + Math.max(0, points), them + Math.max(0, -points), weDealNext);
}

/** Hand points for the deciding team for each outcome code (the order of OUTCOME_KEYS in rollout.ts; 8 is a hand thrown in). */
const CODE_POINTS = [-2, 1, 2, 4, 2, -1, -2, -4, 0] as const;

/**
 * What each way the hand in progress can end is worth to each team at this
 * score, for bots that play to the score (SearchOptions.leaf).
 *
 * The values are win probabilities put on the scale of hand points: scoring
 * one point is +1 and giving one up is −1, as ever, and everything else is
 * placed between and beyond those by what it does to the chance of winning
 * the game. At 0–0 that is close to the plain points (a march about 2, a
 * euchre about −2); at 9 points a march is worth exactly what one point is,
 * and at 9–9 being euchred costs no more than losing a point. The bots'
 * margins (a call must beat a pass by 0.25) are in points and keep their
 * meaning on this scale.
 *
 * `scores` is by team (0 South/North, 1 West/East); `dealer` deals the hand
 * in progress, so the next is dealt from their left.
 */
export function leafValues(table: EquityTable, scores: readonly [number, number], dealer: Seat): LeafValues {
  const nextDealer = teamOf(nextSeat(dealer));
  return ([0, 1] as const).map((team: Team) => {
    const us = scores[team];
    const them = scores[1 - team]!;
    const w = CODE_POINTS.map((points) => winAfter(table, us, them, points, nextDealer === team));
    const up = w[1]!;
    const down = w[5]!;
    const unit = (up - down) / 2;
    // A score from which a point either way changes nothing can't be put on the scale: play for points.
    if (!(unit > 1e-9)) return [...CODE_POINTS];
    const middle = (up + down) / 2;
    return w.map((x) => (x - middle) / unit);
  });
}
