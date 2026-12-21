import { describe, expect, it } from "vitest";
import { applyMatchAction, createMatch, nextHand } from "../engine/match";
import { legalActions } from "../engine/hand";
import { matchFacts } from "../progress/badges";
import { matchHeadline } from "../progress/coach";
import { didWell } from "./summary";

/** A match played to the end by picking among the legal moves with a small seeded generator. */
function randomMatch(seed: number) {
  let state = seed >>> 0;
  const random = () => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 2 ** 32);
  let match = createMatch({ seed });
  while (match.winner === null) {
    if (match.hand.phase === "done") match = nextHand(match);
    const legal = legalActions(match.hand);
    // Going alone often enough that lone hands made and stopped both turn up.
    const alone = legal.filter((a) => "alone" in a && a.alone);
    const pick = alone.length > 0 && random() < 0.25 ? alone : legal;
    match = applyMatchAction(match, pick[Math.floor(random() * pick.length)]!);
  }
  return match;
}

/** What a line is about, for the purpose of not saying it twice. */
function subjects(line: string): Set<string> {
  const found = new Set<string>();
  if (/\blone\b|\balone\b/i.test(line)) found.add("loner");
  // A lone hand stopped is a euchre.
  if (/\beuchre[ds]?\b|stopped/i.test(line)) found.add("euchre");
  if (/\bmarch|all five tricks (in one hand|once|twice|\w+ times)/i.test(line)) found.add("march");
  return found;
}

describe("the line about something you did well", () => {
  it("never says again what the coach's line has said", () => {
    const seen = new Set<string>();
    let shown = 0;
    for (let seed = 1; seed <= 400; seed++) {
      const match = randomMatch(seed);
      const coach = matchHeadline(matchFacts(match));
      const well = didWell(match, coach);
      if (!well) continue;
      shown++;
      seen.add(well.replace(/\b(once|twice|\w+ times|\d+)\b/g, "N"));
      // "Euchred three times" in the coach's line is about your own calls going down: another subject than euchres of theirs.
      const said = subjects(coach.replace(/^Euchred .*/, ""));
      for (const subject of subjects(well)) expect(said.has(subject), `${coach} / ${well}`).toBe(false);
    }
    // The games are varied enough to have reached most of the lines.
    expect(shown).toBeGreaterThan(50);
    expect(seen.size).toBeGreaterThanOrEqual(4);
  });

  it("is only ever a count of what happened", () => {
    for (let seed = 1; seed <= 60; seed++) {
      const match = randomMatch(seed);
      const well = didWell(match);
      const hands = [...match.history, match.hand].filter((h) => h.result?.kind === "played");
      const euchres = hands.filter((h) => h.result?.kind === "played" && h.result.makers === 1 && h.result.scoringTeam === 0).length;
      if (well?.startsWith("Your side euchred them")) expect(euchres).toBeGreaterThan(0);
      if (well === null) expect(euchres).toBe(0);
    }
  });
});
