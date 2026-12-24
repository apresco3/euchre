import { type HandState, applyAction, dealHand } from "./hand";
import { type MatchState, deckOf } from "./match";

/**
 * A match as a flat list of moments, for replaying it: each hand as dealt,
 * then the hand after every action. Rebuilt from the seed and the actions,
 * so it needs nothing but the match record.
 */

export interface ReplayHand {
  readonly handNumber: number;
  /** Every state from deal to finish: states[i] is the hand before log[i]. */
  readonly states: readonly HandState[];
  /** The match score when this hand was dealt. */
  readonly startScores: readonly [number, number];
}

export interface ReplayFrame {
  /** Index into Timeline.hands. */
  readonly hand: number;
  /** Actions taken so far in this hand. */
  readonly step: number;
  readonly state: HandState;
  /** The match score at this moment. */
  readonly scores: readonly [number, number];
}

export interface Timeline {
  readonly hands: readonly ReplayHand[];
  readonly frames: readonly ReplayFrame[];
}

/** Replays a hand from its deal, returning every intermediate state. */
export function replayHand(match: Pick<MatchState, "seed" | "rules" | "key" | "outside">, handNumber: number, finished: HandState): HandState[] {
  const states = [dealHand(deckOf(match, handNumber), finished.dealer, match.rules)];
  for (const { action } of finished.log) states.push(applyAction(states.at(-1)!, action));
  return states;
}

/** All hands of a match in order, finished or not. */
export function matchHands(match: MatchState): HandState[] {
  return [...match.history, match.hand];
}

/** The match score when hand `handNumber` (from 1) was dealt. */
export function scoresBefore(match: Pick<MatchState, "history" | "hand" | "outside">, handNumber: number): [number, number] {
  const scores: [number, number] = [...(match.outside?.start ?? [0, 0])];
  matchHands(match as MatchState)
    .slice(0, handNumber - 1)
    .forEach((hand) => {
      const r = hand.result;
      if (r?.kind === "played") scores[r.scoringTeam] += r.points;
    });
  return scores;
}

export function buildTimeline(match: MatchState): Timeline {
  const hands: ReplayHand[] = [];
  const frames: ReplayFrame[] = [];
  let scores: [number, number] = [...(match.outside?.start ?? [0, 0])];
  matchHands(match).forEach((finished, h) => {
    const states = replayHand(match, h + 1, finished);
    const startScores = scores;
    hands.push({ handNumber: h + 1, states, startScores });
    states.forEach((state, step) => {
      const r = state.result;
      if (r?.kind === "played") {
        const after: [number, number] = [...startScores];
        after[r.scoringTeam] += r.points;
        scores = after;
      }
      frames.push({ hand: h, step, state, scores: r?.kind === "played" ? scores : startScores });
    });
  });
  return { hands, frames };
}

/** Index of the first frame of the hand `frames[i]` is in. */
export function handStart(timeline: Timeline, i: number): number {
  const frame = timeline.frames[i]!;
  return i - frame.step;
}
