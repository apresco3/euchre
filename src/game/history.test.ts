import { describe, expect, it } from "vitest";
import { legalActions } from "../engine/hand";
import { type MatchState, applyMatchAction, createMatch, nextHand } from "../engine/match";
import { decodeMatch } from "../engine/record";
import { createRng } from "../engine/rng";
import { matchHands } from "../engine/timeline";
import { historyEntry, parseHistory, tallyMatch, totals, withEntry } from "./history";

function playOut(seed: number): MatchState {
  const rng = createRng(seed);
  let match = createMatch({ seed });
  while (match.winner === null) {
    if (match.hand.phase === "done") match = nextHand(match);
    const legal = legalActions(match.hand);
    match = applyMatchAction(match, legal[Math.floor(rng() * legal.length)]!);
  }
  return match;
}

describe("match history", () => {
  it("tallies a match so that the points add up to the score", () => {
    for (const seed of [1, 2, 3, 4, 5, 6]) {
      const match = playOut(seed);
      const t = tallyMatch(match);
      const played = matchHands(match).filter((h) => h.result?.kind === "played");
      expect(t.hands).toBe(played.length);
      expect(t.teamCalls).toBe(played.filter((h) => h.maker === 0 || h.maker === 2).length);
      expect(t.teamCallsMade + t.euchresAgainst).toBe(t.teamCalls);
      expect(t.yourCalls).toBe(played.filter((h) => h.maker === 0).length);
      expect(t.yourCallsMade).toBeLessThanOrEqual(t.yourCalls);
      expect(t.lonersMade).toBeLessThanOrEqual(t.lonersTried);
      // Euchres are worth two points each to the side that made them.
      expect(match.scores[0]).toBeGreaterThanOrEqual(t.euchresFor * 2);
      expect(match.scores[1]).toBeGreaterThanOrEqual(t.euchresAgainst * 2);
    }
  });

  it("makes entries that rebuild the match, lists each match once and caps the list", () => {
    const match = playOut(11);
    const entry = historyEntry(match, "strong", 1000);
    expect(decodeMatch(entry.code)).toEqual(match);
    expect(entry.won).toBe(match.winner === 0);
    expect(entry.scores).toEqual(match.scores);

    let list = withEntry([], entry);
    list = withEntry(list, historyEntry(match, "strong", 2000));
    expect(list).toHaveLength(1);
    for (let seed = 20; seed < 26; seed++) list = withEntry(list, historyEntry(playOut(seed), "expert", seed), 4);
    expect(list).toHaveLength(4);
    expect(list[0]!.at).toBe(25);
  });

  it("totals games, wins and the accuracy trend oldest first", () => {
    const a = { ...historyEntry(playOut(31), "expert", 1), accuracy: 80 };
    const b = historyEntry(playOut(32), "expert", 2);
    const c = { ...historyEntry(playOut(33), "casual", 3), accuracy: 90 };
    const sum = totals([c, b, a]);
    expect(sum.games).toBe(3);
    expect(sum.wins).toBe([a, b, c].filter((e) => e.won).length);
    expect(sum.reviewed).toBe(2);
    expect(sum.accuracy).toBe(85);
    expect(sum.trend).toEqual([80, 90]);
    expect(sum.tally.hands).toBe(a.tally.hands + b.tally.hands + c.tally.hands);
    expect(totals([]).accuracy).toBeNull();
  });

  it("survives storage round trips and drops junk", () => {
    const entry = { ...historyEntry(playOut(41), "casual", 5), accuracy: 91.2 };
    const text = JSON.stringify({ v: 1, entries: [entry, { code: 3 }, null, { ...entry, level: "godlike" }, { ...entry, tally: { hands: -1 } }] });
    expect(parseHistory(text)).toEqual([entry]);
    expect(parseHistory("nope")).toEqual([]);
    expect(parseHistory(null)).toEqual([]);
    expect(parseHistory('{"v":2,"entries":[]}')).toEqual([]);
  });

  it("reads back the mistakes kept with a review, and never without one", () => {
    const entry = historyEntry(playOut(31), "expert", 1);
    const read = (e: object) => parseHistory(JSON.stringify({ v: 1, entries: [e] }))[0]!;
    expect(read({ ...entry, accuracy: 80, mistakes: 3 }).mistakes).toBe(3);
    expect(read({ ...entry, mistakes: 3 }).mistakes).toBeUndefined();
    expect(read({ ...entry, accuracy: 80, mistakes: -1 }).mistakes).toBeUndefined();
  });
});
