import { describe, expect, it } from "vitest";
import {
  cardKey,
  cardStrength,
  createDeck,
  effectiveSuit,
  isLeftBower,
  isRightBower,
  parseCard,
  sameColorSuit,
} from "./cards";

const c = parseCard;

describe("createDeck", () => {
  it("has 24 distinct cards, six in each suit", () => {
    const deck = createDeck();
    expect(deck).toHaveLength(24);
    expect(new Set(deck.map(cardKey)).size).toBe(24);
    for (const suit of ["spades", "hearts", "clubs", "diamonds"]) {
      expect(deck.filter((card) => card.suit === suit)).toHaveLength(6);
    }
  });
});

describe("card keys", () => {
  it("round-trip", () => {
    for (const card of createDeck()) expect(parseCard(cardKey(card))).toEqual(card);
    expect(cardKey(c("10S"))).toBe("10S");
  });
  it("reject nonsense", () => {
    expect(() => parseCard("8S")).toThrow();
    expect(() => parseCard("AX")).toThrow();
  });
});

describe("bowers", () => {
  it("pairs suits by color", () => {
    expect(sameColorSuit("hearts")).toBe("diamonds");
    expect(sameColorSuit("clubs")).toBe("spades");
  });
  it("identifies the right and left bower", () => {
    expect(isRightBower(c("JH"), "hearts")).toBe(true);
    expect(isLeftBower(c("JD"), "hearts")).toBe(true);
    expect(isLeftBower(c("JS"), "hearts")).toBe(false);
  });
  it("counts the left bower as trump", () => {
    expect(effectiveSuit(c("JD"), "hearts")).toBe("hearts");
    expect(effectiveSuit(c("JD"), "spades")).toBe("diamonds");
    expect(effectiveSuit(c("JD"), null)).toBe("diamonds");
  });
});

describe("cardStrength", () => {
  const trumpOrder = ["JH", "JD", "AH", "KH", "QH", "10H", "9H"];
  it("ranks trump right bower, left bower, A, K, Q, 10, 9", () => {
    const strengths = trumpOrder.map((k) => cardStrength(c(k), "hearts", "clubs"));
    expect([...strengths].sort((a, b) => b - a)).toEqual(strengths);
  });
  it("lets any trump beat the led suit", () => {
    expect(cardStrength(c("9H"), "hearts", "clubs")).toBeGreaterThan(cardStrength(c("AC"), "hearts", "clubs"));
  });
  it("ranks the led suit A, K, Q, J, 10, 9 and other suits can't win", () => {
    const led = ["AC", "KC", "QC", "JC", "10C", "9C"].map((k) => cardStrength(c(k), "hearts", "clubs"));
    expect([...led].sort((a, b) => b - a)).toEqual(led);
    expect(cardStrength(c("AS"), "hearts", "clubs")).toBe(-1);
  });
});
