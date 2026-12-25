/**
 * The few numbers of the review's grading that things outside the analysis
 * need (Stats, the history, Practice's store), with nothing else attached,
 * so that reading them does not load the analysis.
 */

/**
 * Changes whenever the same game could grade differently than before. What
 * is kept of a review carries the number it was made with: a game's
 * accuracy in the history, its tally by kind of decision, and the player's
 * own mistakes as puzzles. 1 (or no mark): every move graded on plain
 * expected points. 2: the match score counts (scoreScale.ts). 3: a turned-down card is read by
 * what each seat holds in its suit (ai/holding.ts), and a play about to be flagged gets more deals
 * while they leave it in doubt (AnalysisOptions.maxDoubtSamples; a doubtful bid has since got
 * more as well, which makes the same figures surer and is no new grading). 4: after another player
 * has picked up, the card they threw is read as a dealer would throw it (SamplingOptions.discard).
 * 5: the bots bid better (ai/bidmodel.ts), and the review plays hands on with them and reads their bids card by card.
 * 6: they play their lone hands better (ai/blind.ts), and what the review knows of their play and of the
 * worth of each score was counted again from the new bots' games.
 * 7: trump led to a partner who ordered up is rated at what it comes to at the table (ai/partnerLead.ts), and is no
 * longer marked down where it is right; and Strong and Casual bots don't waste a card when they slip.
 */
export const GRADING = 7;

/** Whether something kept from a review was made with the grading in use now. */
export const currentGrading = (mark: unknown): boolean => mark === GRADING;

/**
 * 0-100 accuracy for play that gives up `meanLoss` points per decision on
 * average (counting only decisions with a real choice). 100 is giving up
 * nothing. The scale is set so that random legal play lands around 35, the
 * rule-based bot in the high 80s and the table's search bots at 98 to 99
 * (measured with `RUN=accuracy npm run arena`).
 */
export function accuracyFor(meanLoss: number): number {
  return 100 * Math.exp(-Math.pow(Math.max(0, meanLoss) / ACCURACY_SCALE, ACCURACY_POWER));
}
export const ACCURACY_SCALE = 0.24;
export const ACCURACY_POWER = 1.5;
