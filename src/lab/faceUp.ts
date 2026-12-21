import type { Card } from "../engine/cards";
import { type HandState, teamOf } from "../engine/hand";
import { DoubleDummy, cardFromIndex, makerTricksSoFar, positionOf, teamPoints } from "../ai/solver";

/**
 * A deal solved with every card face up: what each card the player to move
 * could play leads to if all four then play perfectly, seeing every hand.
 *
 * This is for settling an argument after a hand, not for judging a play.
 * Nobody at the table sees the other hands, so the "best" card here can be
 * one no player could find, and a card that loses here can be the right
 * one on what was known. Anything that shows these numbers has to say so.
 */
export interface FaceUpLine {
  readonly card: Card;
  /** Tricks the side that named trump ends the hand with after this card, with perfect play all round. */
  readonly makerTricks: number;
  /** Hand points for the side of the player to move. */
  readonly points: number;
}

export interface FaceUpSolution {
  /** Always true: these figures come from seeing every card. */
  readonly seesEveryCard: true;
  /** Every legal card, best for the player to move first. */
  readonly lines: readonly FaceUpLine[];
}

/** Solves a hand in the play phase with all four hands known. */
export function solveFaceUp(state: HandState): FaceUpSolution {
  if (state.phase !== "play") throw new Error("A deal can be solved face up once trump is named and play has begun");
  const makers = teamOf(state.maker!);
  const team = teamOf(state.turn);
  const solver = new DoubleDummy(state.trump!, state.sittingOut, makers);
  const past = makerTricksSoFar(state);
  const lines: FaceUpLine[] = [...solver.evaluateMoves(positionOf(state)).entries()].map(([index, future]) => ({
    card: cardFromIndex(index),
    makerTricks: past + future,
    points: teamPoints(past + future, state.alone, makers, team),
  }));
  lines.sort((a, b) => b.points - a.points || (team === makers ? b.makerTricks - a.makerTricks : a.makerTricks - b.makerTricks));
  return { seesEveryCard: true, lines };
}
