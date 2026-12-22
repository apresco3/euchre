import { leafValues, tableFor } from "../lab/equity";
import type { PlayerView } from "../engine/view";
import { type SearchOptions, chooseAction } from "./search";

/** What a table bot is asked with: its search and, for one that plays to the match score, the score. */
export interface BotOptions extends SearchOptions {
  /**
   * The match score, by team, when the hand was dealt. The bot then plays to win the game and not for
   * the hand's points. Games to 10 only. Left out, every hand is played for its points.
   */
  readonly scores?: readonly [number, number];
}

/**
 * A table bot's move. Apart from search.ts because the page loads that for the levels alone, and the
 * match-equity table this needs belongs in the bots' worker and not in the first download.
 */
export function botMove(view: PlayerView, { scores, ...options }: BotOptions): ReturnType<typeof chooseAction> {
  return chooseAction(view, scores ? { ...options, leaf: leafValues(tableFor(view.rules), scores, view.dealer) } : options);
}
