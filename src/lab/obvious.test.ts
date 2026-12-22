import { describe as suite, expect, it, vi } from "vitest";
import { cardKey, parseCard } from "../engine/cards";
import type { Action } from "../engine/hand";
import { heuristicAction } from "../ai/heuristic";
import { BOT_LEVELS, chooseAction, evaluateActions } from "../ai/search";
import { evaluatePosition, prepare } from "./evaluate";
import { type LabPosition, requirePosition } from "./position";

vi.setConfig({ testTimeout: 240_000 });

/**
 * Plays nobody should get wrong, and hands that have tripped other
 * simulators up. A simulator that names the king of trump to take a trick
 * the nine would take loses a player's trust for good, whatever else it
 * gets right.
 */

const cards = (s: string) => s.split(" ").map(parseCard);
const pass: Action = { type: "pass" };
const order: Action = { type: "orderUp", alone: false };
const played = (a: Action) => (a.type === "play" ? cardKey(a.card) : a.type);
/** What each kind of player does in a spot, over a few seeds. */
function picks(position: LabPosition): { expert: Set<string>; strong: Set<string>; rules: string } {
  const view = requirePosition(position).view;
  const seeds = [1, 2, 3, 4, 5, 6, 7, 8];
  return {
    expert: new Set(seeds.map((seed) => played(chooseAction(view, { ...BOT_LEVELS.expert, seed }).action))),
    strong: new Set(seeds.map((seed) => played(chooseAction(view, { ...BOT_LEVELS.strong, seed }).action))),
    rules: played(heuristicAction(view)),
  };
}
const named = (position: LabPosition, deals = 16) => {
  const r = evaluatePosition(position, { seed: 3, deals, strength: "fast" });
  return { byPoints: played(r.options[r.bestByPoints]!.action), byWin: played(r.options[r.bestByWin]!.action), r };
};

suite("plays nobody should get wrong", () => {
  // The dealer (S4) picked up the Q♠ on S1's order and holds 9♠ K♠ Q♠ A♥ K♦.
  const dealer = { position: 4 as const, upcard: parseCard("QS"), bids: [order], discard: parseCard("9D"), hand: cards("9S KS QS AH KD") };

  it("takes a trick last to play with the cheapest card that takes it", () => {
    // Clubs led and nobody can beat the ace but a trump: the nine does it, the king and queen do it no better.
    const spot: LabPosition = { ...dealer, tricks: [cards("AC 10C KC")] };
    const who = picks(spot);
    expect([...who.expert]).toEqual(["9S"]);
    expect([...who.strong]).toEqual(["9S"]);
    expect(who.rules).toBe("9S");
    const job = prepare(spot, { seed: 1 });
    const at = (key: string) => job.actions.findIndex((a) => played(a) === key);
    expect(job.dominatedBy[at("KS")]).toBe(at("9S"));
    expect(job.dominatedBy[at("QS")]).toBe(at("9S"));
    expect(job.dominatedBy[at("9S")]).toBe(-1);
    expect(job.scored[at("KS")]).toBe(false);
    const lab = named(spot);
    expect(lab.byPoints).toBe("9S");
    expect(lab.byWin).toBe("9S");
  });

  it("does not trump or overtake partner's winning ace last to play", () => {
    // S2, the dealer's partner, has the trick with the A♣; the dealer is out of clubs and could trump it.
    const spot: LabPosition = { ...dealer, tricks: [cards("9C AC 10C")] };
    const who = picks(spot);
    for (const card of [...who.expert, ...who.strong, who.rules]) expect(["AH", "KD"]).toContain(card);
    const lab = named(spot, 48);
    expect(["AH", "KD"]).toContain(lab.byPoints);
    expect(["AH", "KD"]).toContain(lab.byWin);
  });

  it("follows with the lowest of cards that can't win", () => {
    const spot: LabPosition = { position: 3, upcard: parseCard("QS"), bids: [order], hand: cards("9H 10H QH 9D 10D"), tricks: [cards("AH KH")] };
    const who = picks(spot);
    expect([...who.expert]).toEqual(["9H"]);
    expect([...who.strong]).toEqual(["9H"]);
    expect(who.rules).toBe("9H");
    const job = prepare(spot, { seed: 1 });
    expect(job.played.filter(Boolean)).toHaveLength(1);
    expect(named(spot).byWin).toBe("9H");
  });

  it("never names the dearer of two cards that are the same card", () => {
    // K♠ and Q♠ in one hand, on lead: one set of figures, and the queen is the one named if either is.
    const spot: LabPosition = { position: 1, upcard: parseCard("9H"), bids: [order], hand: cards("KS QS 9C 9D 10D") };
    const job = prepare(spot, { seed: 1 });
    const at = (key: string) => job.actions.findIndex((a) => played(a) === key);
    expect(job.sameAs[at("QS")]).toBe(at("KS"));
    expect(job.played[at("QS")]).toBe(false);
    const { r } = named(spot);
    expect(r.options[at("QS")]!.points).toEqual(r.options[at("KS")]!.points);
    expect(r.options[at("QS")]!.sameAs).toBe(at("KS"));
    expect([r.bestByPoints, r.bestByWin]).not.toContain(at("KS"));
  });

  it("does not lead trump at random from a hopeless hand on defence", () => {
    // The dealer picked up the A♠; first to act holds one small trump and nothing else.
    const spot: LabPosition = { position: 1, upcard: parseCard("AS"), bids: [pass, pass, pass, order], hand: cards("9S 9H 10H 9D 10D") };
    const who = picks(spot);
    for (const card of [...who.expert, who.rules]) expect(card).not.toBe("9S");
    // Strong looks at 16 deals, and all five cards are worth nearly the same: about one time in ten the trump
    // comes out ahead by luck. What it must not do is think it the better lead, which more deals settle.
    const { view } = requirePosition(spot);
    for (const level of ["expert", "strong"] as const) {
      const values = evaluateActions(view, { ...BOT_LEVELS[level], samples: 1500, seed: 1 });
      const trump = values.find((v) => played(v.action) === "9S")!.value;
      for (const v of values) if (played(v.action) !== "9S") expect(v.value).toBeGreaterThan(trump);
    }
  });
});

suite("hands that have tripped simulators up", () => {
  it("copes with all four jacks in one hand", () => {
    const spot: LabPosition = { position: 1, upcard: parseCard("9S"), hand: cards("JS JC JH JD AS") };
    const { r } = named(spot, 24);
    // Both bowers and the ace: ordering up cannot be euchred, and whatever is done the hand is worth points.
    expect(r.options[1]!.outcomes.euchred).toBe(0);
    for (const o of r.options) expect(o.points.mean).toBeGreaterThan(0);
    const view = requirePosition(spot).view;
    for (const seed of [1, 2, 3]) expect(["pass", "orderUp"]).toContain(chooseAction(view, { ...BOT_LEVELS.expert, seed }).action.type);
    // Round 2: every suit but the one turned down is a legal call that gets scored.
    const second = named({ position: 1, round: 2, upcard: parseCard("9S"), hand: cards("JS JC JH JD AS") }, 8).r;
    expect(second.options.filter((o) => o.scored)).toHaveLength(7);
  });

  it("does not go alone from first seat on four trump and an ace when the right bower is turned up", () => {
    // The right goes to the dealer: a lone hand loses a trick to it at once.
    const spot: LabPosition = { position: 1, upcard: parseCard("JS"), hand: cards("AS KS QS 10S AH") };
    const view = requirePosition(spot).view;
    for (const seed of [1, 2, 3, 4, 5, 6]) expect(chooseAction(view, { ...BOT_LEVELS.expert, seed }).action).toEqual(order);
    const { r } = named(spot, 48);
    expect(r.options[2]!.outcomes.loner).toBeLessThan(0.2);
    expect(r.options[1]!.points.mean).toBeGreaterThan(r.options[0]!.points.mean);
    expect(r.bestByPoints).toBe(1);
  });
});
