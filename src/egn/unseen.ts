import type { DecisionReview, GameReview, HandReview } from "../analysis/analyze";
import type { Seat } from "../engine/hand";
import type { MatchState } from "../engine/match";

/**
 * Moves of a game from elsewhere that can't be judged, because they turn on a card nobody saw: every bid
 * of a player whose hand had to be filled in, and what a dealer threw away. The cards such a player went
 * on to play are known, and are judged like any others.
 */
export const turnsOnUnseen = (match: Pick<MatchState, "outside">, handNumber: number, d: Pick<DecisionReview, "seat" | "before">): boolean =>
  d.before.phase !== "play" && (match.outside?.deals[handNumber - 1]?.guessed.includes(d.seat) ?? false);

/** A review without them, for every seat. */
export function withoutUnseen(review: GameReview, match: Pick<MatchState, "outside">, summarize: (seat: Seat, hands: HandReview[]) => GameReview): GameReview {
  if (!match.outside) return review;
  const hands = review.hands.map((hand): HandReview => {
    const seen = (ds: readonly DecisionReview[]) => ds.filter((d) => !turnsOnUnseen(match, hand.handNumber, d));
    const decisions = seen(hand.decisions);
    return { ...hand, decisions, ...(hand.others ? { others: seen(hand.others) } : {}), pointsLost: decisions.reduce((sum, d) => sum + d.loss, 0) };
  });
  return { ...summarize(review.seat, hands), ...(review.pending ? { pending: true } : {}) };
}

/** How many of `seat`'s moves in the game are left out so. */
export function unseenMoves(match: MatchState, seat: Seat = 0): number {
  return [...match.history, match.hand].reduce((n, hand, i) => {
    if (!match.outside?.deals[i]?.guessed.includes(seat)) return n;
    return n + hand.log.filter((e) => e.seat === seat && e.action.type !== "play").length;
  }, 0);
}
