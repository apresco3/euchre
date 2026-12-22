import { describe, expect, it, vi } from "vitest";
import { cardKey, parseCard } from "../engine/cards";
import { type Action, type HandState, actionEquals, applyAction, dealHand, legalActions } from "../engine/hand";
import { deckFor } from "../engine/match";
import { createRng } from "../engine/rng";
import { handWith } from "../engine/testing";
import { observe } from "../engine/view";
import { heuristicAction } from "../ai/heuristic";
import { interchangeable, reviewDecision } from "./analyze";
import { dominated } from "./dominated";

vi.setConfig({ testTimeout: 240_000 });

const play = (key: string): Action => ({ type: "play", card: parseCard(key) });

/** A hand from `seed` played by the rule-based player, with a random legal move now and then, up to the first card to follow with where one card can't beat a cheaper one. */
function spot(seed: number): HandState | null {
  const rng = createRng(seed * 31 + 7);
  let s = dealHand(deckFor(seed, 77), 3);
  while (s.phase !== "done") {
    const legal = legalActions(s);
    if (s.phase === "play" && s.trick!.plays.length > 0 && legal.length > 1 && dominated(observe(s, s.turn), legal).some((j) => j >= 0)) return s;
    s = applyAction(s, rng() < 0.3 ? legal[Math.floor(rng() * legal.length)]! : heuristicAction(observe(s, s.turn)));
  }
  return null;
}

describe("a card that cannot beat a cheaper one of its suit", () => {
  it("is found only where the trick ends the same way with either", () => {
    // Hearts are trump; West leads the ace of clubs and North plays the king.
    let s = handWith({ dealer: 3, hands: ["JC 9C QS 9S 9D", "AC KS JS 10S QD", "KC QC AS 10D KD", "JH JD AH KH QH"], upcard: "9H", kitty: "10C 10H AD" });
    for (const a of [{ type: "pass" }, { type: "pass" }, { type: "pass" }, { type: "orderUp", alone: false }] as Action[]) s = applyAction(s, a);
    s = applyAction(s, { type: "discard", card: s.hands[3]!.find((c) => cardKey(c) === "9H")! });
    s = applyAction(s, play("QS"));
    s = applyAction(s, play("KS"));
    // North must follow spades with the ace, which wins as things stand: nothing to compare.
    expect(dominated(observe(s, 2), legalActions(s)).every((j) => j < 0)).toBe(true);
  });

  it("is never named best, never rated above the cheaper card, and never costs the player who chose the cheaper one", () => {
    const options = { samples: 24, maxSamples: 48, playerSamples: 6 };
    let spots = 0;
    let pairs = 0;
    for (let seed = 1; spots < 40 && seed < 400; seed++) {
      const s = spot(seed);
      if (!s) continue;
      spots++;
      const legal = legalActions(s);
      const cheaper = dominated(observe(s, s.turn), legal);
      // Touching cards held together are one card in all but name: either may be named.
      const twins = interchangeable(observe(s, s.turn), legal);
      const at = (d: { values: readonly { action: Action; value: number }[] }, a: Action) => d.values.find((v) => actionEquals(v.action, a))!.value;
      legal.forEach((dear, i) => {
        const j = cheaper[i]!;
        if (j < 0 || twins[i] === twins[j]) return;
        pairs++;
        const cheap = legal[j]!;
        const played = reviewDecision(s, dear, s.log.length, options, seed);
        // The dearer card played: the review may find it as good, but it names the cheaper one, and never rates the dearer higher.
        const named = (best: Action) => legal.findIndex((a) => actionEquals(a, best));
        expect(actionEquals(played.best, dear)).toBe(false);
        expect(cheaper[named(played.best)] === -1 || twins[named(played.best)] === twins[cheaper[named(played.best)]!]).toBe(true);
        expect(at(played, dear)).toBeLessThanOrEqual(at(played, cheap) + 1e-9);
        // The cheaper card played, on the same deals: never given up more than the dearer would have.
        const saved = reviewDecision(s, cheap, s.log.length, options, seed);
        expect(actionEquals(saved.best, dear)).toBe(false);
        expect(at(saved, dear)).toBeLessThanOrEqual(at(saved, cheap) + 1e-9);
        if (saved.deals === played.deals) expect(saved.loss).toBeLessThanOrEqual(played.loss + 1e-9);
      });
    }
    expect(spots).toBe(40);
    expect(pairs).toBeGreaterThanOrEqual(30);
  });
});
