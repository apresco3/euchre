import type { HandState } from "../engine/hand";
import type { Faith } from "../game/whatIf";

/** The words of "Play it out from here" that are worth holding to account in a test: they are where a lucky result could be dressed up as proof. */

/** A moment of a hand, in a few words that read after "from" and "at": "The lead to trick 2", "Bidding, round 1". */
export function momentOf(hand: HandState): string {
  switch (hand.phase) {
    case "bid1":
      return "Bidding, round 1";
    case "bid2":
      return "Bidding, round 2";
    case "discard":
      return "The discard";
    case "play":
      return hand.trick && hand.trick.plays.length > 0 ? `Trick ${hand.tricks.length + 1}` : `The lead to trick ${hand.tricks.length + 1}`;
    case "done":
      return "The end of the hand";
  }
}

/** Points with their sign, a true minus for the ones against: "+2", "−1", "0". */
export function signedPoints(points: number): string {
  return points > 0 ? `+${points}` : points < 0 ? `−${Math.abs(points)}` : "0";
}

/** The review's expected points for the move made this time and the move made in the game, at the choice where the two part. */
export interface Figures {
  readonly now: number;
  readonly was: number;
  readonly best: number;
  readonly nowIsBest: boolean;
  readonly wasIsBest: boolean;
  /** Deals the figures are averaged over, when the review says. */
  readonly deals: number | null;
}

/** Below this the review itself calls two moves equally good (its "Best" line). */
const LEVEL = 0.03;

/**
 * What the review's figures say beside how the playout came out (`came`: this time's points less the
 * game's). The figure is the measure and the playout one example of it: where they disagree the
 * sentence says the result was how the cards lay, and where they agree it still isn't called proof.
 */
export function figuresNote(f: Figures, came: number): string {
  const gap = f.now - f.was;
  const by = Math.abs(gap).toFixed(2);
  const over = f.deals ? `Over ${f.deals} ways the unseen cards could lie` : "Over many deals";
  if (Math.abs(gap) < LEVEL) return `${over} the review rates the two moves about the same: how this one came out is how these cards lay.`;
  if (gap > 0) {
    if (came > 0) return `${over} the review rates this move better, by ${by}. It came out better here too, which is one example of that and not the proof of it.`;
    if (came === 0) return `${over} the review rates this move better, by ${by}. On these cards it came out the same.`;
    return `${over} the review rates this move better, by ${by}. On these cards it came out worse: this was one of the deals where it doesn't pay.`;
  }
  if (came > 0) return `${over} the review rates this move worse, by ${by}. It came out better here because of how these cards lay, not because the move is better.`;
  if (came === 0) return `${over} the review rates this move worse, by ${by}. On these cards it came out the same.`;
  return `${over} the review rates this move worse, by ${by}, and it came out worse here too.`;
}

/** The line under every comparison: what one playout is and isn't. */
export function evenNote(faith: Faith): string {
  if (faith === "bots") return "Read this as a hand played against these bots from the same cards, not as what would have happened in that game.";
  if (faith === "same") return "A playout is one way the cards could fall. It is not the grade: a move is measured by its expected points over every way the unseen cards could lie.";
  return "One playout is one way the cards could fall: the other hands lay as they did in the game, and the bots answered what they could see. It is not the grade, and a result that came out well is no proof that the move was right.";
}
