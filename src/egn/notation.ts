import { type Card, type Rank, type Suit, cardEquals, sameColorSuit } from "../engine/cards";

/**
 * Euchre Game Notation (.egn), the open format euchre apps swap games in:
 * https://github.com/NextSuit-Labs/euchre-game-notation. A file is JSON: who
 * played, then each deal's dealer, turned-up card, calls and cards in the
 * order they fell. Who won what, and usually the cards nobody saw, are left
 * for the reader to work out (read.ts).
 *
 * Seats are numbered from 0 clockwise, as ours are, starting from any player.
 */

export const FILE_TYPE = "Euchre Game Notation";
export const VERSION = "1.7";

export interface EgnFile {
  readonly fileType: typeof FILE_TYPE;
  readonly version: string;
  readonly metadata: {
    readonly gameId?: string;
    readonly title?: string;
    readonly description?: string;
    readonly players: readonly string[];
    readonly initialScore: readonly [number, number];
    readonly finalScore?: readonly [number, number];
    readonly date?: string;
    readonly ruleset?: Readonly<Record<string, unknown>>;
  };
  readonly deals: readonly EgnDeal[];
}

export interface EgnDeal {
  readonly dealNumber: number;
  readonly initialState: { readonly dealer: number; readonly upCard: string; readonly playerCards?: readonly (readonly string[])[] };
  readonly phases: readonly (EgnBidding | EgnPlay)[];
}
export type Notes = Record<string, string[]>;
export interface EgnBidding {
  readonly type: "EUCHRE_BIDDING";
  readonly calls: readonly string[];
  readonly isAlone: boolean;
  readonly discard?: string;
  readonly callAnnotations?: Notes;
}
export interface EgnPlay {
  readonly type: "TRICK_PLAY";
  readonly tricks: readonly (readonly string[])[];
  readonly playAnnotations?: Notes;
}
/** The place a note about the dealer's discard goes among the notes on the calls. */
export const DISCARD_NOTE = "16";

/** A file that can't be used, and why, in words for the player. */
export class EgnError extends Error {}

const RANK_OF: Record<string, Rank> = { "9": "9", N: "9", T: "10", J: "J", Q: "Q", K: "K", A: "A" };
const SUIT_OF: Record<string, Suit> = { s: "spades", h: "hearts", c: "clubs", d: "diamonds" };

export const suitOf = (letter: string): Suit | null => SUIT_OF[letter.toLowerCase()] ?? null;
export const suitLetter = (suit: Suit): string => suit[0]!;
export const cardText = (card: Card): string => (card.rank === "10" ? "T" : card.rank) + suitLetter(card.suit);

/** A card as the file has it, or null for one it doesn't name ("Xx") or that this deck lacks. The bowers may be written R and L once trump is known. */
export function readCard(text: unknown, trump: Suit | null = null): Card | null {
  if (typeof text !== "string") return null;
  if (trump && text === "R") return { suit: trump, rank: "J" };
  if (trump && text === "L") return { suit: sameColorSuit(trump), rank: "J" };
  if (text.length !== 2) return null;
  const rank = RANK_OF[text[0]!.toUpperCase()];
  const suit = suitOf(text[1]!);
  return rank && suit ? { suit, rank } : null;
}

export const holds = (cards: readonly Card[], card: Card): boolean => cards.some((c) => cardEquals(c, card));
