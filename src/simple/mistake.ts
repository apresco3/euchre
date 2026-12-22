import type { DecisionReview, OptionValue } from "../analysis/analyze";
import { type Action, type HandState, actionEquals } from "../engine/hand";
import { SHAKY_CALL } from "./why";

/** Which moves are worth a word, and which one thing to say after a hand. */
/**
 * Whether a pass is best only as a way to go alone later in the bidding: a clever wait that this page
 * could not explain in a sentence.
 */
export function waitsToGoAlone(pass: OptionValue): boolean {
  return pass.action.type === "pass" && (pass.outcomes?.loner ?? 0) >= 0.2;
}

export interface Mistake {
  readonly before: HandState;
  readonly step: number;
  readonly chosen: Action;
  readonly better: Action;
  readonly values: readonly OptionValue[];
  /** Points given up, for choosing the costliest. */
  readonly loss: number;
}

/**
 * What a move has to have cost, in the review's points, before anything is said about it. The review's
 * own line for calling a move an Inaccuracy is 0.12; these are well past it, a bid further than a card
 * because the review's figures for bids are good to about 0.14 (README, "How the bots and the review work").
 */
export const SAY_FROM = { play: 0.25, bid: 0.35 } as const;
/** And the loss still has to be there with this many standard errors taken off. */
const SURE = 2;
const SURE_FROM = 0.1;

/**
 * The mistake in a decision, if it was one beyond doubt; null otherwise. The review judges a move
 * only on what the player could see, and so does this. Where the match score alone makes a move wrong
 * (or right) nothing is said: that takes figures to explain.
 */
export function mistakeIn(d: DecisionReview): Mistake | null {
  if (d.provisional || d.grade === "forced" || d.values.length < 2) return null;
  const mine = d.values.find((v) => actionEquals(v.action, d.chosen));
  if (!mine) return null;
  const best = d.values.find((v) => actionEquals(v.action, d.best)) ?? d.values.reduce((a, b) => (b.value > a.value ? b : a));
  if (actionEquals(best.action, d.chosen) || waitsToGoAlone(best)) return null;
  // A call that is rarely euchred is not one to talk a player out of, whatever passing might have led to.
  if (best.action.type === "pass" && (mine.outcomes?.euchred ?? 0) < SHAKY_CALL) return null;
  const loss = best.value - mine.value;
  const points = (best.points ?? best.value) - (mine.points ?? mine.value);
  const least = d.before.phase === "bid1" || d.before.phase === "bid2" ? SAY_FROM.bid : SAY_FROM.play;
  const doubt = SURE * (d.lossError ?? 0);
  if (Math.min(loss, points) < least || Math.min(loss, points) - doubt < SURE_FROM) return null;
  return { before: d.before, step: d.step, chosen: d.chosen, better: best.action, values: d.values, loss };
}

/** How far ahead of the other choices, taken together, a move has to be before it is praised. */
const PRAISE_FROM = 0.25;

/**
 * Whether a move earns a "Good move": it was the best there was, and it mattered. Where anything would have
 * done about as well, or something else was a little better, nothing is said, or praise comes to mean nothing.
 */
export function goodMove(d: DecisionReview): boolean {
  if (d.provisional || (d.grade !== "great" && d.grade !== "best")) return false;
  const mine = d.values.find((v) => actionEquals(v.action, d.chosen));
  const rest = d.values.filter((v) => v !== mine);
  if (!mine || rest.length === 0) return false;
  return mine.value - rest.reduce((sum, v) => sum + v.value, 0) / rest.length >= PRAISE_FROM;
}

/** The one thing to say about a hand: its costliest mistake, the earlier of two that cost the same. */
export function worstMistake(decisions: readonly DecisionReview[]): Mistake | null {
  return decisions
    .map(mistakeIn)
    .filter((m) => m !== null)
    .reduce<Mistake | null>((worst, m) => (worst && worst.loss >= m.loss ? worst : m), null);
}
