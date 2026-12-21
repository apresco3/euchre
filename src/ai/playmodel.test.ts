import { describe, expect, it } from "vitest";
import { type Card, effectiveSuit, parseCard } from "../engine/cards";
import { type HandState, type Seat, applyAction } from "../engine/hand";
import { createRng } from "../engine/rng";
import { handWith } from "../engine/testing";
import { observe } from "../engine/view";
import { type PlayContext, PLAY_MODEL, classifyPlay, playLikelihood } from "./playmodel";
import { sampleDeals } from "./sampler";

const cards = (s: string): Card[] => s.split(" ").map(parseCard);
const ctx = (over: Partial<PlayContext>): PlayContext => ({ trump: "hearts", seat: 1, maker: 0, prior: [], players: 4, trickNumber: 1, ...over });

describe("play model", () => {
  it("puts a play in its situation", () => {
    // A defender on lead with trump and an ace who leads the ace.
    expect(classifyPlay(cards("AS 9S 10H KC"), parseCard("AS"), ctx({}))).toEqual({ key: "Ldta+", kind: "A", alike: 1, legal: 4 });
    // Out of the suit led, an opponent winning, a trump in hand: threw a card away instead.
    const prior = [{ seat: 0 as Seat, card: parseCard("AC") }];
    expect(classifyPlay(cards("9S 10H KD"), parseCard("9S"), ctx({ prior }))).toEqual({ key: "Vro-", kind: "x", alike: 2, legal: 3 });
    // Following suit and losing with the higher of two cards.
    expect(classifyPlay(cards("KC 9C 10H"), parseCard("KC"), ctx({ prior }))).toEqual({ key: "F-o-", kind: "h", alike: 1, legal: 2 });
    // The left bower follows a trump lead, not its own suit.
    const trumpLed = [{ seat: 0 as Seat, card: parseCard("QH") }];
    expect(classifyPlay(cards("JD 9D 9H"), parseCard("JD"), ctx({ prior: trumpLed }))?.key).toBe("Fbo-");
    // A forced card says nothing.
    expect(classifyPlay(cards("KC 10H 9S"), parseCard("KC"), ctx({ prior }))).toBeNull();
    expect(playLikelihood(cards("KC 10H 9S"), parseCard("KC"), ctx({ prior }), 0)).toBe(1);
  });

  it("holds shares that add up to one in every situation", () => {
    for (const [key, row] of Object.entries(PLAY_MODEL)) {
      const total = Object.values(row).reduce((a, b) => a + b, 0);
      expect(total, key).toBeGreaterThan(0.99);
      expect(total, key).toBeLessThan(1.01);
    }
  });

  it("finds trumping an opponent's winner far likelier than throwing off with trump in hand", () => {
    const prior = [{ seat: 0 as Seat, card: parseCard("AC") }];
    const hand = cards("9S 10H KD");
    const ruff = playLikelihood(hand, parseCard("10H"), ctx({ prior }), 0);
    const duck = playLikelihood(hand, parseCard("9S"), ctx({ prior }), 0);
    expect(ruff).toBeGreaterThan(8 * duck);
    // With a floor, the unlikely play is only so unlikely.
    expect(playLikelihood(hand, parseCard("9S"), ctx({ prior }), 0.3)).toBeGreaterThan(0.1);
  });
});

describe("reading the cards played", () => {
  /** South (maker, hearts) leads the A♣; West, out of clubs, throws the 9♠ rather than trump in. */
  function westThrowsOff(): HandState {
    let s = handWith({
      dealer: 3,
      hands: ["JH AH KH AC 9C", "9S 10S QS KD 9D", "QC 10C JS AS KS", "QH 10D QD JC KC"],
      upcard: "9H",
      kitty: "10H JD AD",
    });
    s = applyAction(s, { type: "orderUp", alone: false });
    s = applyAction(s, { type: "discard", card: parseCard("10D") });
    s = applyAction(s, { type: "play", card: parseCard("AC") });
    s = applyAction(s, { type: "play", card: parseCard("9S") });
    return s;
  }
  const westTrumps = (deals: HandState[]) => deals.reduce((n, d) => n + d.hands[1]!.filter((c) => effectiveSuit(c, "hearts") === "hearts").length, 0) / deals.length;

  it("deals fewer trumps to a defender who declined to trump in", () => {
    const view = observe(westThrowsOff(), 2);
    const plain = westTrumps(sampleDeals(view, 400, createRng(4), { oversample: 8 }));
    const read = westTrumps(sampleDeals(view, 400, createRng(4), { oversample: 8, plays: { floor: 0.1 } }));
    expect(read).toBeLessThan(plain - 0.2);
  });

  it("leaves the deals alone when the plays are given no trust", () => {
    const view = observe(westThrowsOff(), 2);
    expect(sampleDeals(view, 50, createRng(4), { oversample: 8, plays: { floor: 1 } }).length).toBe(50);
    const untrusted = westTrumps(sampleDeals(view, 400, createRng(4), { oversample: 8, plays: { floor: 0.1, floors: [undefined, 1] } }));
    const plain = westTrumps(sampleDeals(view, 400, createRng(4), { oversample: 8 }));
    expect(Math.abs(untrusted - plain)).toBeLessThan(0.15);
  });
});
