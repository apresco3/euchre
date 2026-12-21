import { describe, expect, it } from "vitest";
import { cardKey, effectiveSuit } from "../engine/cards";
import { type Action, type HandState, type Seat, SEATS, applyAction, dealHand, legalActions } from "../engine/hand";
import { deckFor } from "../engine/match";
import { createRng } from "../engine/rng";
import { handWith } from "../engine/testing";
import { observe } from "../engine/view";
import { bidWeight, knownVoids, sampleDeal, sampleDeals } from "./sampler";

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

  /** West deals and turns down the J♠; everyone passes twice round to South, third to speak in round 2. */
  function passedOut(): HandState {
    let s = handWith({
      dealer: 1,
      hands: ["10C 9C KH QH KC", "9H QD 10D AD AH", "QS JD 10H AS KS", "JH KD 9S JC AC"],
      upcard: "JS",
      kitty: "QC 10S 9D",
    });
    for (let i = 0; i < 6; i++) s = applyAction(s, { type: "pass" });
    return s;
  }
  const distinct = (deals: HandState[]) => new Set(deals.map((d) => d.hands.map((h) => h.map(cardKey).sort().join(" ")).join("|"))).size;

  it("returns many different deals after a long auction when asked to spread them", () => {
    // Six passes leave few of the first candidates fitting: without more, the same few deals come back again and again.
    const view = observe(passedOut(), 0);
    let plain = 0;
    let spread = 0;
    for (let seed = 1; seed <= 10; seed++) {
      plain += distinct(sampleDeals(view, 40, createRng(seed)));
      spread += distinct(sampleDeals(view, 40, createRng(seed), { oversample: 8, spread: 6, maxOversample: 256 }));
    }
    expect(plain / 10).toBeLessThan(30);
    expect(spread / 10).toBeGreaterThan(36);
  });

  it("reads a round-2 pass by seat and suit when asked to", () => {
    // Clubs is "next" (the J♠ was turned down). The table bots sitting across from the dealer (East here) pass
    // with good clubs far more often than those sitting against the dealer (North), who name next on little.
    const view = observe(passedOut(), 0);
    const holder = (deals: HandState[], seat: Seat) => deals.filter((d) => d.hands[seat]!.some((c) => cardKey(c) === "JC")).length / deals.length;
    const plain = sampleDeals(view, 600, createRng(2), { oversample: 16 });
    const bySuit = sampleDeals(view, 600, createRng(2), { oversample: 16, trust: { floor: 0, bySuit: true } });
    expect(holder(bySuit, 3)).toBeGreaterThan(holder(plain, 3) + 0.04);
    expect(holder(bySuit, 2)).toBeLessThan(holder(plain, 2) - 0.04);
  });

  it("never rules a deal out when the bidding is given a floor", () => {
    const state = passedOut();
    const view = observe(state, 0);
    // The deal as it really was: East passed twice holding J♣ A♣.
    expect(bidWeight(view, state, { floor: 0.1 })).toBeGreaterThan(bidWeight(view, state));
    expect(bidWeight(view, state, { floor: 0.1 })).toBeGreaterThanOrEqual(0.1 ** 5);
    expect(bidWeight(view, state, { floor: 1 })).toBeCloseTo(1);
  });
});
