import type { Draft } from "../ui/labModel";

/** How sure an answer is: "clear", "lean" (real but worth little) or "close" (too close to call). */
export type Sure = "clear" | "lean" | "close";
export type SettleGroup = "Ordering up" | "Round 2" | "Going alone" | "Donating" | "Leading" | "Playing the score";

/** An option's figures, for your side, on the hand's 10,000 deals at 0–0. */
export interface SettleOption {
  /** "Order it up", "Diamonds", "Lead the Q♠": as the Hand lab names it. */
  readonly label: string;
  /** Points a hand, and one standard error. */
  readonly points: number;
  readonly error: number;
  /** Chance of winning the game from 0–0, 0 to 1. */
  readonly win: number;
}
/** The first option of the question's pair minus the second. */
export interface SettleGap {
  readonly points: number;
  readonly error: number;
}
/** The figures of one hand, made by scripts/lab/settleFigures.ts from scripts/lab/results/settleIt.json. */
export interface SettleFigures {
  readonly deals: number;
  readonly options: readonly SettleOption[];
  /** The names of the pair the gap is between. */
  readonly pair: readonly [string, string];
  readonly gap: SettleGap;
  /** The same gap at a Strong and at a Casual table, and with the table's own bots playing it out at full strength. */
  readonly tables: { readonly strong: SettleGap; readonly casual: SettleGap; readonly full: SettleGap };
  /**
   * At every score, [ours][theirs]: the first option's chance of winning the game minus the second's, in
   * percentage points, and which of them it favours ("F" first, "S" second, "." too close to call; one
   * string of ten for each of our scores). Absent for a hand run score by score (`at`).
   */
  readonly grid?: { readonly gap: readonly (readonly number[])[]; readonly verdict: readonly string[] };
  /** Everyone playing to the score: the pair's gap in percentage points of the chance to win, by score. */
  readonly at?: readonly { readonly score: readonly [number, number]; readonly win: number; readonly error: number }[];
}

/** A question about one hand. */
export interface SettleHandAnswer {
  readonly kind: "hand";
  readonly id: string;
  readonly group: SettleGroup;
  /** "Order on two trump from first seat?" */
  readonly question: string;
  /** The hand, ready for the Hand lab. */
  readonly draft: Draft;
  /** What to do, in a few words: "Pass." */
  readonly answer: string;
  readonly sure: Sure;
  /** One or two sentences: why. */
  readonly why: string;
  /** When it changes: another card, another score, other players. */
  readonly turns: readonly string[];
  /** Another question's id that belongs beside it. */
  readonly see?: string;
}

/** Shares of positions where doing it is better, about the same, or worse; 0 to 100. */
export interface RuleSplit {
  readonly label: string;
  readonly better: number;
  readonly same: number;
  readonly worse: number;
}
/** A rule of thumb tried on many random hands. */
export interface SettleRuleAnswer {
  readonly kind: "rule";
  readonly id: string;
  readonly group: SettleGroup;
  readonly question: string;
  readonly answer: string;
  readonly sure: Sure;
  readonly why: string;
  readonly turns: readonly string[];
  /** Different hands tried. */
  readonly hands: number;
  /** What "better" is measured against: "than any other lead". */
  readonly against: string;
  readonly splits: readonly RuleSplit[];
  readonly see?: string;
}
export type SettleAnswer = SettleHandAnswer | SettleRuleAnswer;
