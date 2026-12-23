import { describe, expect, it } from "vitest";
import { type Card, cardKey, parseCard } from "../engine/cards";
import { type HandState, type Seat, applyAction, dealHand, legalActions } from "../engine/hand";
import { deckFor } from "../engine/match";
import { handWith } from "../engine/testing";
import { observe } from "../engine/view";
import { blindTricks } from "./blind";
import { heuristicAction } from "./heuristic";
import { BOT_LEVELS, chooseAction, evaluateActions } from "./search";

/** South, first to act, alone in spades on both bowers, the king, the ace of hearts and a losing nine of diamonds. */
function alone(): HandState {
  let s = handWith({ dealer: 3, hands: ["JS JC KS AH 9D", "10S KH 10D KC 9C", "AS QS 9H 10H QD", "QH JH KD AC QC"], upcard: "9S", kitty: "JD AD 10C" });
  s = applyAction(s, { type: "orderUp", alone: true });
  return s.phase === "discard" ? applyAction(s, { type: "discard", card: parseCard("9S") }) : s;
}
const play = (text: string) => ({ type: "play", card: parseCard(text) }) as const;

describe("lone hands against defenders who can't see", () => {
  it("counts tricks between none and five for any card in any hand, never fewer than the makers have", () => {
    for (let seed = 1; seed <= 60; seed++) {
      let s = dealHand(deckFor(seed, 21), (seed % 4) as Seat);
      s = applyAction(s, { type: "orderUp", alone: seed % 2 === 0 });
      while (s.phase !== "done") {
        if (s.phase === "play")
          for (const a of legalActions(s)) {
            const tricks = blindTricks(s, (a as { card: Card }).card);
            expect(tricks).toBeGreaterThanOrEqual(s.tricks.filter((t) => t.winner! % 2 === s.maker! % 2).length);
            expect(tricks).toBeLessThanOrEqual(5);
          }
        s = applyAction(s, heuristicAction(observe(s, s.turn)));
      }
      const last = s.result!;
      expect(last.kind).toBe("played");
    }
  });

  it("sweeps with the loser kept for last, not with the loser led first", () => {
    const s = alone();
    // East's king of diamonds goes on the third trump or the ace of hearts: nobody can know the nine is coming.
    expect(blindTricks(s, parseCard("JS"))).toBeGreaterThan(blindTricks(s, parseCard("9D")));
  });

  it("has a lone Expert keep the loser for last", () => {
    for (let seed = 1; seed <= 10; seed++) {
        let s = alone();
        const led: string[] = [];
        while (s.phase !== "done") {
          const mine = s.turn === 0;
          const action = mine ? chooseAction(observe(s, 0), { ...BOT_LEVELS.expert, seed: seed * 97 + s.log.length }).action : heuristicAction(observe(s, s.turn));
          if (mine && s.trick!.plays.length === 0 && action.type === "play") led.push(cardKey(action.card));
          s = applyAction(s, action);
        }
        expect(led).toHaveLength(5);
        expect(led[4]).toBe("9D");
      }
  });

  it("goes back to the solver alone once a trick is lost, and for everyone but the lone caller", () => {
    const s = alone();
    const view = observe(applyAction(s, play("JS")), 1);
    const values = (sweep: number) => evaluateActions(view, { samples: 40, seed: 3, sweep });
    expect(values(1)).toEqual(values(0));
    const caller = (sweep: number) => evaluateActions(observe(s, 0), { samples: 40, seed: 3, sweep });
    expect(caller(1)).not.toEqual(caller(0));
  });
});
