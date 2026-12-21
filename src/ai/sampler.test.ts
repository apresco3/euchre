import { describe, expect, it } from "vitest";
import { cardKey, effectiveSuit } from "../engine/cards";
import { type Action, type HandState, type Seat, SEATS, applyAction, dealHand, legalActions } from "../engine/hand";
import { deckFor } from "../engine/match";
import { createRng } from "../engine/rng";
import { handWith } from "../engine/testing";
import { observe } from "../engine/view";
import { knownVoids, sampleDeal, sampleDeals } from "./sampler";

/** A random hand played forward a random number of steps. */
function randomState(seed: number): HandState {
  const rng = createRng(seed);
  let s = dealHand(deckFor(seed, 1), (seed % 4) as Seat);
  const steps = Math.floor(rng() * 30);
  for (let i = 0; i < steps && s.phase !== "done"; i++) {
    const a = legalActions(s);
    s = applyAction(s, a[Math.floor(rng() * a.length)]!);
  }
  return s;
}

describe("sampleDeal", () => {
  it("keeps what the player knows and deals every card exactly once", () => {
    for (let seed = 1; seed <= 400; seed++) {
      const real = randomState(seed);
      if (real.phase === "done") continue;
      const seat = real.turn;
      const view = observe(real, seat);
      const deal = sampleDeal(view, createRng(seed));

      expect(deal.hands[seat]!.map(cardKey)).toEqual(real.hands[seat]!.map(cardKey));
      expect(deal.hands.map((h) => h.length)).toEqual(real.hands.map((h) => h.length));
      expect(deal.kitty).toHaveLength(3);
      expect(!!deal.discarded).toBe(!!real.discarded);

      const played = [...deal.tricks, ...(deal.trick ? [deal.trick] : [])].flatMap((t) => t.plays.map((p) => p.card));
      const upcardElsewhere = view.pickedUp ? [] : [deal.upcard];
      const all = [...deal.hands.flat(), ...deal.kitty, ...played, ...upcardElsewhere, ...(deal.discarded ? [deal.discarded] : [])].map(cardKey);
      expect(all, `seed ${seed}`).toHaveLength(24);
      expect(new Set(all).size, `seed ${seed}`).toBe(24);

      // Nobody holds a suit they've shown they're out of.
      const voids = knownVoids(view);
      for (const s of SEATS) {
        for (const card of deal.hands[s]!) expect(voids[s]!.has(effectiveSuit(card, deal.trump ?? card.suit))).toBe(false);
      }
      // The real game continues the same way from the sampled deal.
      expect(legalActions(deal).length).toBe(legalActions(real).length);
    }
  });

  it("puts a picked-up upcard in the dealer's hand", () => {
    const s0 = handWith({
      dealer: 3,
      hands: ["JH JD AH KS 9C", "AS QS 10S 9S KD", "AC KC QC 10C AD", "QH 10H 9H KH QD"],
      upcard: "JS",
      kitty: "JC 10D 9D",
    });
    const s = [{ type: "orderUp", alone: false }, { type: "discard", card: { suit: "diamonds", rank: "Q" } }].reduce(
      (st, a) => applyAction(st, a as Action),
      s0,
    );
    for (let i = 0; i < 20; i++) {
      const deal = sampleDeal(observe(s, 0), createRng(i));
      expect(deal.hands[3]!.map(cardKey)).toContain("JS");
    }
  });

  it("is reproducible from its seed", () => {
    const view = observe(randomState(5), 0);
    expect(sampleDeals(view, 10, createRng(1))).toEqual(sampleDeals(view, 10, createRng(1)));
  });
});

describe("bid weighting", () => {
  it("gives a player who ordered up more trump than chance would", () => {
    // East deals; South passes, West orders up the upcard's suit. From North's
    // seat, West's hidden hand should lean toward trump.
    let s = dealHand(deckFor(11, 1), 3);
    s = applyAction(s, { type: "pass" });
    s = applyAction(s, { type: "orderUp", alone: false });
    const view = observe(s, 2);
    const trump = s.upcard.suit;
    const trumps = (deals: HandState[]) =>
      deals.reduce((n, d) => n + d.hands[1]!.filter((c) => effectiveSuit(c, trump) === trump).length, 0) / deals.length;
    const rng = createRng(3);
    const plain = trumps(Array.from({ length: 400 }, () => sampleDeal(view, rng)));
    const weighted = trumps(sampleDeals(view, 400, createRng(3), 8));
    expect(weighted).toBeGreaterThan(plain + 0.5);
  });
});
