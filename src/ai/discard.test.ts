import { describe, expect, it } from "vitest";
import { type Card, type Suit, cardEquals, cardKey, createDeck, effectiveSuit } from "../engine/cards";
import { type HandState, type Seat, SEATS, applyAction, dealHand, legalActions } from "../engine/hand";
import { createRng, mixSeed, shuffle } from "../engine/rng";
import { type PlayerView, observe } from "../engine/view";
import { handWith } from "../engine/testing";
import { bestDiscard, handValue } from "./heuristic";
import { DISCARD_SOFTNESS, type DiscardTrust, type KnownCards, type SamplingOptions, bidWeight, knownVoids, sampleDeals } from "./sampler";
import { EXPERT_SAMPLING } from "./search";

/** A hand in which the player `caller` places after the dealer orders up, played at random until `tricks` are in and it is `me`'s turn (null if that never comes). */
function late(seed: number, caller: number, me: Seat, tricks: number): HandState | null {
  const rng = createRng(mixSeed(seed, 5));
  const dealer = 3 as Seat;
  let s = dealHand(shuffle(createDeck(), createRng(seed)), dealer);
  for (let i = 1; i < caller; i++) s = applyAction(s, { type: "pass" });
  s = applyAction(s, { type: "orderUp", alone: false });
  s = applyAction(s, { type: "discard", card: bestDiscard(s.hands[dealer]!, s.trump!) });
  while (s.phase === "play" && !(s.tricks.length === tricks && s.turn === me)) {
    const a = legalActions(s);
    s = applyAction(s, a[Math.floor(rng() * a.length)]!);
  }
  return s.phase === "play" ? s : null;
}

const playedBy = (view: PlayerView, seat: Seat): Card[] => [...view.tricks, ...(view.trick ? [view.trick] : [])].flatMap((t) => t.plays.filter((p) => p.seat === seat).map((p) => p.card));

/** Every split of the unseen cards that fits what `view` shows, each once, with the discard named. */
function everyDeal(view: PlayerView, known?: KnownCards): { hands: Card[][]; discarded: Card; kitty: Card[] }[] {
  const seen = [...view.hand, ...SEATS.flatMap((s) => playedBy(view, s))];
  const pool = createDeck().filter((c) => !seen.some((x) => cardEquals(x, c)));
  const voids = knownVoids(view);
  const slots = [...SEATS.filter((s) => s !== view.seat).map((s) => ({ seat: s as Seat | null, room: view.handSizes[s]! })), { seat: null, room: 3 }, { seat: null, room: 1 }];
  const filled = slots.map(() => [] as Card[]);
  const out: { hands: Card[][]; discarded: Card; kitty: Card[] }[] = [];
  const pinnedTo = (c: Card) => SEATS.find((s) => known?.holds?.[s]?.some((x) => cardEquals(x, c)));
  const step = (i: number): void => {
    if (i === pool.length) {
      const hands: Card[][] = [[], [], [], []];
      slots.forEach((s, k) => s.seat !== null && (hands[s.seat] = [...filled[k]!]));
      out.push({ hands, kitty: [...filled[3]!], discarded: filled[4]![0]! });
      return;
    }
    const card = pool[i]!;
    slots.forEach((s, k) => {
      if (filled[k]!.length === s.room) return;
      if (s.seat !== null && voids[s.seat]!.has(effectiveSuit(card, view.trump!))) return;
      // The turned-up card was picked up: it is the dealer's, in hand or thrown.
      if (cardEquals(card, view.upcard) && s.seat !== view.dealer && k !== 4) return;
      const owner = pinnedTo(card);
      if (owner !== undefined && owner !== s.seat) return;
      filled[k]!.push(card);
      step(i + 1);
      filled[k]!.pop();
    });
  };
  step(0);
  return out;
}

/** The chance a dealer with these six cards throws `card`, written out from the description in sampler.ts. */
function chance(six: readonly Card[], card: Card, trump: Suit, floor: number, softness: number): number {
  const worth = (c: Card) => handValue(six.filter((x) => !cardEquals(x, c)), trump);
  const best = Math.max(...six.map(worth));
  const odds = (c: Card) => Math.exp((worth(c) - best) / softness);
  return floor / 6 + ((1 - floor) * odds(card)) / six.reduce((sum, c) => sum + odds(c), 0);
}

/** What the dealer holds and threw, as a key. */
const dealerKey = (view: PlayerView, d: { hands: readonly (readonly Card[])[]; discarded: Card | null }) => `${d.hands[view.dealer]!.map(cardKey).sort().join(" ")} / ${cardKey(d.discarded!)}`;

/** How far the sampler's shares of each (dealer's hand, discard) are from the true ones worked out by counting: the worst gap in standard errors. */
function compare(view: PlayerView, trust: DiscardTrust, bids: boolean, known?: KnownCards, draws = 16000) {
  const want = new Map<string, number>();
  let total = 0;
  const floor = 0.05;
  for (const d of everyDeal(view, known)) {
    const six = [...d.hands[view.dealer]!, ...playedBy(view, view.dealer), d.discarded];
    let w = chance(six, d.discarded, view.trump!, trust.floors?.[view.dealer] ?? trust.floor, DISCARD_SOFTNESS[trust.styles?.[view.dealer] ?? "expert"]);
    if (bids) w *= bidWeight(view, { ...d, dealer: view.dealer, upcard: view.upcard } as unknown as HandState, { floor });
    const key = dealerKey(view, d);
    want.set(key, (want.get(key) ?? 0) + w);
    total += w;
  }
  const got = new Map<string, number>();
  const rng = createRng(17);
  const batch = 200;
  for (let i = 0; i < draws; i += batch) for (const d of sampleDeals(view, batch, rng, { oversample: 24, trust: { floor: bids ? floor : 1 }, discard: trust, known })) got.set(dealerKey(view, d), (got.get(dealerKey(view, d)) ?? 0) + 1);
  let worst = 0;
  for (const key of new Set([...want.keys(), ...got.keys()])) {
    const p = (want.get(key) ?? 0) / total;
    const q = (got.get(key) ?? 0) / draws;
    if (p * draws > 20) worst = Math.max(worst, Math.abs(p - q) / Math.sqrt((p * (1 - p)) / draws));
  }
  return { worst, kinds: want.size };
}

const voidSeats = (view: PlayerView) => SEATS.filter((s) => s !== view.seat && knownVoids(view)[s]!.size > 0);
/** The first view, over seeds, that has what is asked. */
function find(tricks: number, fits: (view: PlayerView, state: HandState) => boolean, from = 1): { view: PlayerView; state: HandState } {
  for (let seed = from; ; seed++) {
    const state = late(seed, 1 + (seed % 3), (seed % 3) as Seat, tricks);
    if (state && fits(observe(state, state.turn), state)) return { view: observe(state, state.turn), state };
  }
}
const upcardOut = (view: PlayerView) => SEATS.some((s) => playedBy(view, s).some((c) => cardEquals(c, view.upcard)));

describe("a discard the sampler reads", () => {
  // Late positions with at most one other player out of a suit (with more the dealing itself is a little uneven, discard or no
  // discard), few enough unseen cards to count every deal of them.
  const cases: [string, () => PlayerView, DiscardTrust, boolean][] = [
    ["nobody out of a suit, the turned-up card played", () => find(3, (v) => voidSeats(v).length === 0 && upcardOut(v)).view, { floor: 0.02 }, false],
    ["the turned-up card still out, and thrown now and then", () => find(3, (v) => voidSeats(v).length === 0 && !upcardOut(v)).view, { floor: 0.5 }, false],
    ["the dealer out of a side suit", () => find(3, (v) => voidSeats(v).join() === "3" && !knownVoids(v)[3]!.has(v.trump!)).view, { floor: 0.05, styles: [undefined, undefined, undefined, "strong"] }, false],
    ["the dealer out of trump", () => find(3, (v) => voidSeats(v).join() === "3" && knownVoids(v)[3]!.has(v.trump!)).view, { floor: 0.1 }, false],
    ["the bids read too", () => find(3, (v) => voidSeats(v).join() === "3" && !upcardOut(v)).view, { floor: 0.02, floors: [undefined, undefined, undefined, 0.2] }, true],
  ];
  for (const [name, make, trust, bids] of cases)
    it(`gives the shares that counting every deal gives: ${name}`, () => {
      const { worst, kinds } = compare(make(), trust, bids);
      expect(kinds).toBeGreaterThan(3);
      expect(worst).toBeLessThan(5);
    });

  it("keeps cards known to be held out of the discard", () => {
    const { view, state } = find(3, (v) => voidSeats(v).length === 0);
    const holds: Card[][] = [[], [], [], [state.hands[3]![0]!]];
    const { worst } = compare(view, { floor: 0.3 }, false, { holds });
    expect(worst).toBeLessThan(5);
  });

  it("changes nothing where no other player picked up, and is fixed by the seed", () => {
    // Round 2 called: the turned-up card was turned down.
    let s = dealHand(shuffle(createDeck(), createRng(8)), 3);
    for (let i = 0; i < 4; i++) s = applyAction(s, { type: "pass" });
    const suit = (["hearts", "spades"] as const).find((x) => x !== s.upcard.suit)!;
    s = applyAction(s, { type: "callTrump", suit, alone: false });
    const view = observe(s, s.turn);
    expect(sampleDeals(view, 30, createRng(4), { discard: { floor: 0.02 } })).toEqual(sampleDeals(view, 30, createRng(4)));

    // The dealer's own view: they know what they threw.
    const own = find(1, (v) => v.seat !== 3).state;
    const dealers = observe({ ...own, turn: 3 }, 3);
    expect(sampleDeals(dealers, 30, createRng(4), { discard: { floor: 0.02 } })).toEqual(sampleDeals(dealers, 30, createRng(4)));

    const others = observe(own, own.turn);
    expect(sampleDeals(others, 30, createRng(4), EXPERT_SAMPLING)).toEqual(sampleDeals(others, 30, createRng(4), EXPERT_SAMPLING));
  });

  it("no longer has the dealer bury trump", () => {
    // Third seat ordered the 9♠ to the dealer; first seat is on lead (the hand this was found on).
    let s = handWith({ dealer: 3, hands: ["QS AH KH 10D 9C", "KC AD 10H QH AC", "JC JS AS 10C JH", "9D 9H JD QD KD"], upcard: "9S", kitty: "10S QC KS" });
    s = applyAction(applyAction(applyAction(s, { type: "pass" }), { type: "pass" }), { type: "orderUp", alone: false });
    s = applyAction(s, { type: "discard", card: s.hands[3]!.find((c) => cardKey(c) === "9D" || cardKey(c) === "9H")! });
    const view = observe(s, 0);
    const buried = (options: SamplingOptions) => {
      const deals = Array.from({ length: 10 }, (_, k) => sampleDeals(view, 100, createRng(k), options)).flat();
      return deals.filter((d) => effectiveSuit(d.discarded!, "spades") === "spades").length / deals.length;
    };
    expect(buried({ ...EXPERT_SAMPLING, discard: undefined })).toBeGreaterThan(0.12);
    expect(buried(EXPERT_SAMPLING)).toBeLessThan(0.02);
  });
});
