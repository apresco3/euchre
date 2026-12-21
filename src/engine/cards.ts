export const SUITS = ["spades", "hearts", "clubs", "diamonds"] as const;
export type Suit = (typeof SUITS)[number];

/** Natural rank order, low to high. */
export const RANKS = ["9", "10", "J", "Q", "K", "A"] as const;
export type Rank = (typeof RANKS)[number];

export interface Card {
  readonly suit: Suit;
  readonly rank: Rank;
}

/** The 24-card euchre deck, 9 through ace in each suit. */
export function createDeck(): Card[] {
  return SUITS.flatMap((suit) => RANKS.map((rank) => ({ suit, rank })));
}

const SAME_COLOR: Record<Suit, Suit> = {
  spades: "clubs",
  clubs: "spades",
  hearts: "diamonds",
  diamonds: "hearts",
};

/** The other suit of the same color ("next" suit). */
export function sameColorSuit(suit: Suit): Suit {
  return SAME_COLOR[suit];
}

export function cardEquals(a: Card, b: Card): boolean {
  return a.suit === b.suit && a.rank === b.rank;
}

/** Short id such as "JH" or "10S". */
export function cardKey(card: Card): string {
  return card.rank + card.suit[0]!.toUpperCase();
}

const KEY_SUITS: Record<string, Suit> = { S: "spades", H: "hearts", C: "clubs", D: "diamonds" };

/** Parses a key produced by cardKey, e.g. "JH" or "10S". */
export function parseCard(key: string): Card {
  const suit = KEY_SUITS[key.slice(-1)];
  const rank = key.slice(0, -1) as Rank;
  if (!suit || !RANKS.includes(rank)) throw new Error(`Bad card key: ${key}`);
  return { suit, rank };
}

export function isRightBower(card: Card, trump: Suit): boolean {
  return card.rank === "J" && card.suit === trump;
}

export function isLeftBower(card: Card, trump: Suit): boolean {
  return card.rank === "J" && card.suit === SAME_COLOR[trump];
}

/** The suit a card counts as: the left bower belongs to trump. */
export function effectiveSuit(card: Card, trump: Suit | null): Suit {
  return trump !== null && isLeftBower(card, trump) ? trump : card.suit;
}

/**
 * How strongly a card competes in a trick. Higher wins.
 * Trump beats the led suit; cards of any other suit score -1 and cannot win.
 */
export function cardStrength(card: Card, trump: Suit, led: Suit): number {
  if (isRightBower(card, trump)) return 200;
  if (isLeftBower(card, trump)) return 199;
  const rankIndex = RANKS.indexOf(card.rank);
  if (card.suit === trump) return 100 + rankIndex;
  if (card.suit === led) return rankIndex;
  return -1;
}
