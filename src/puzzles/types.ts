import type { Seat } from "../engine/hand";

/**
 * What a practice puzzle is and how its kinds are named. Kept apart from the code that rebuilds a
 * puzzle's position (puzzle.ts), so Stats can show practice figures without loading the analysis.
 */

export const CATEGORIES = ["bidding", "loners", "discards", "leads", "defence", "makers"] as const;
export type Category = (typeof CATEGORIES)[number];

export const CATEGORY_LABELS: Record<Category, string> = {
  bidding: "Bidding",
  loners: "Loners",
  discards: "Discards",
  leads: "Leads",
  defence: "Defence",
  makers: "Making it",
};

/** What each category asks, in a few words. */
export const CATEGORY_NOTES: Record<Category, string> = {
  bidding: "Call, order up or pass",
  loners: "Going alone, and hands played alone",
  discards: "The dealer's discard",
  leads: "What to lead",
  defence: "Following when they called",
  makers: "Following when your side called",
};

/** 1 easy, 2 medium, 3 hard. */
export type Level = 1 | 2 | 3;
export const LEVEL_NAMES: Record<Level, string> = { 1: "Easy", 2: "Medium", 3: "Hard" };

export interface PuzzleOption {
  /** The move, as `actionToken` writes it. */
  readonly a: string;
  /** Expected hand points for South's team. */
  readonly v: number;
  /** How the hand ends after it: shares in the order of the review's outcomes (OUTCOME_ORDER in puzzle.ts). */
  readonly o?: readonly number[];
}

export interface PuzzleData {
  readonly id: string;
  /** The deal: hand `hand` of the match with this seed, dealt by `dealer`. */
  readonly seed: number;
  readonly hand: number;
  readonly dealer: Seat;
  /** The moves made before the decision, by whoever's turn it was. */
  readonly acts: string;
  readonly opts: readonly PuzzleOption[];
  readonly best: string;
  /**
   * The move to beat: in a generated puzzle the routine one (what the simple rule-based player
   * does), in one of the player's own the move they made in the game.
   */
  readonly obvious: string;
  /** How far the best move is ahead of that one, and the standard error of that figure. */
  readonly loss: number;
  readonly err: number;
  /** Deals of the hidden cards the options were scored on. */
  readonly deals: number;
  readonly cat: Category;
  readonly level: Level;
  /** Generated puzzles: whether the Expert bot's own search found the best move here. */
  readonly botFound?: boolean;
  /** The player's own mistake: when the game was played. */
  readonly at?: number;
  /**
   * The player's own mistake: the match score when the hand was dealt, South's team first. Left out
   * of the pack's puzzles (they come from no match) and of mistakes stored before it was kept.
   */
  readonly score?: readonly [number, number];
}
