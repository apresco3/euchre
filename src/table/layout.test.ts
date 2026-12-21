import { describe, expect, it } from "vitest";
import { cardKey } from "../engine/cards";
import { applyAction, dealHand, legalActions } from "../engine/hand";
import { deckFor } from "../engine/match";
import { layoutTable, turnedState } from "./layout";

describe("turnedState", () => {
  // A hand played a few moves in: someone has called and a card or two is on the table.
  let s = dealHand(deckFor(7, 1), 2);
  for (let i = 0; i < 9 && s.phase !== "done"; i++) {
    const legal = legalActions(s);
    s = applyAction(s, legal.find((a) => a.type !== "pass") ?? legal[0]!);
  }

  it("leaves the player's own view alone", () => {
    expect(turnedState(s, 0)).toBe(s);
  });

  it("seats the chosen player at the bottom and the others round from there", () => {
    const t = turnedState(s, 1);
    expect(t.hands[0]).toBe(s.hands[1]);
    expect(t.hands[1]).toBe(s.hands[2]);
    expect(t.hands[3]).toBe(s.hands[0]);
    expect(t.dealer).toBe((s.dealer + 3) % 4);
    expect(t.maker).toBe(s.maker === null ? null : (s.maker + 3) % 4);
    const plays = [...s.tricks, ...(s.trick ? [s.trick] : [])].flatMap((x) => x.plays);
    const turned = [...t.tricks, ...(t.trick ? [t.trick] : [])].flatMap((x) => x.plays);
    expect(turned.map((p) => p.seat)).toEqual(plays.map((p) => (p.seat + 3) % 4));
    expect(turned.map((p) => cardKey(p.card))).toEqual(plays.map((p) => cardKey(p.card)));
  });

  it("puts that player's cards where the player's own would be", () => {
    const mine = layoutTable(s, 0);
    const theirs = layoutTable(turnedState(s, 2), 0);
    // Partner's hand, seen from partner's chair, lies as near the viewer as the player's own does from theirs.
    const z = (layout: typeof mine, seat: number) => Math.min(...s.hands[seat]!.map((c) => layout.get(cardKey(c))!.position.z));
    expect(z(theirs, 2)).toBeGreaterThan(3);
    expect(z(mine, 2)).toBeLessThan(-3);
    expect(theirs.size).toBe(mine.size);
  });
});
