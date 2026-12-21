import { describe, expect, it } from "vitest";
import { legalActions } from "../engine/hand";
import { type MatchState, applyMatchAction, createMatch, nextHand } from "../engine/match";
import { createRng } from "../engine/rng";
import { deserializeMatch, savedLevel, serializeMatch } from "./save";

/** Plays `steps` random legal actions (dealing new hands as needed), stopping early if the match ends. */
function playRandom(seed: number, steps: number): MatchState {
  const rng = createRng(seed);
  let match = createMatch({ seed, firstDealer: 1 });
  for (let i = 0; i < steps && match.winner === null; i++) {
    if (match.hand.phase === "done") match = nextHand(match);
    const legal = legalActions(match.hand);
    match = applyMatchAction(match, legal[Math.floor(rng() * legal.length)]!);
  }
  return match;
}

describe("saved matches", () => {
  it("restores a match in progress exactly, at any point", () => {
    for (const steps of [0, 1, 5, 9, 26, 57, 120]) {
      const match = playRandom(77 + steps, steps);
      if (match.winner !== null) continue;
      expect(deserializeMatch(serializeMatch(match))).toEqual(match);
    }
  });

  it("keeps the bot level, and reads saves from before levels as expert", () => {
    const match = playRandom(31, 20);
    const text = serializeMatch(match, "casual");
    expect(savedLevel(text)).toBe("casual");
    expect(deserializeMatch(text)).toEqual(match);
    expect(savedLevel(serializeMatch(match))).toBe("expert");
    expect(savedLevel(JSON.stringify({ ...JSON.parse(text), level: "grandmaster" }))).toBe("expert");
  });

  it("refuses finished matches, illegal moves and junk", () => {
    const finished = playRandom(5, 5000);
    expect(finished.winner).not.toBeNull();
    expect(deserializeMatch(serializeMatch(finished))).toBeNull();

    const saved = JSON.parse(serializeMatch(playRandom(9, 12)));
    saved.actions[3] = { type: "play", card: { suit: "spades", rank: "2" } };
    expect(deserializeMatch(JSON.stringify(saved))).toBeNull();
    expect(deserializeMatch("not json")).toBeNull();
    expect(deserializeMatch('{"v":1,"seed":1,"firstDealer":0,"rules":{},"actions":[null]}')).toBeNull();
  });
});
