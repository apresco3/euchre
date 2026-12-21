import { describe, expect, it } from "vitest";
import { legalActions } from "./hand";
import { type MatchState, applyMatchAction, createMatch, nextHand } from "./match";
import { createRng } from "./rng";
import { buildTimeline, handStart } from "./timeline";

function randomMatch(seed: number): MatchState {
  const rng = createRng(seed);
  let match = createMatch({ seed });
  while (true) {
    if (match.hand.phase === "done") {
      if (match.winner !== null) return match;
      match = nextHand(match);
      continue;
    }
    const legal = legalActions(match.hand);
    match = applyMatchAction(match, legal[Math.floor(rng() * legal.length)]!);
  }
}

describe("buildTimeline", () => {
  it("has a frame for every deal and every action, ending at the final position", () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const match = randomMatch(seed);
      const { hands, frames } = buildTimeline(match);
      const all = [...match.history, match.hand];
      expect(hands).toHaveLength(all.length);
      expect(frames).toHaveLength(all.reduce((n, h) => n + h.log.length + 1, 0));
      expect(frames.at(-1)!.state).toEqual(match.hand);
      expect(frames.at(-1)!.scores).toEqual(match.scores);
      hands.forEach((h, i) => expect(h.states.at(-1)).toEqual(all[i]));
    }
  });

  it("keeps the score until a hand is scored", () => {
    const { frames } = buildTimeline(randomMatch(9));
    for (let i = 1; i < frames.length; i++) {
      const [a, b] = [frames[i - 1]!, frames[i]!];
      const changed = a.scores[0] !== b.scores[0] || a.scores[1] !== b.scores[1];
      expect(changed).toBe(b.state.result?.kind === "played" && b.step > 0);
    }
  });

  it("finds the start of each hand", () => {
    const timeline = buildTimeline(randomMatch(4));
    timeline.frames.forEach((f, i) => {
      const s = handStart(timeline, i);
      expect(timeline.frames[s]!.hand).toBe(f.hand);
      expect(timeline.frames[s]!.step).toBe(0);
    });
  });
});
