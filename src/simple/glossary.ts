import { type Suit, parseCard, sameColorSuit } from "../engine/cards";
import type { Part, Shown } from "./lesson";

/** "Euchre words": what the words of the game mean, in the rules this page plays by. The basic ones come first. */

export interface Word {
  readonly word: string;
  readonly means: string;
  /** The cards that show it. */
  readonly cards: readonly Shown[];
  /** The same with real suits, or what comes of it. */
  readonly example: string;
}

const card = (key: string, caption?: string, more: Partial<Shown> = {}): Shown => ({ card: parseCard(key), ...(caption ? { caption } : {}), ...more });
const mark = { mark: true } as const;
const dim = { dim: true } as const;

/** The two suits that are not `suit`'s color. */
export const greenSuits = (suit: Suit): Suit[] => (suit === "hearts" || suit === "diamonds" ? ["spades", "clubs"] : ["hearts", "diamonds"]);
/** The suit turned down, or trump, in the examples for "next" and "green". */
const RED: Suit = "hearts";
const next = sameColorSuit(RED);
const green = greenSuits(RED);

export const WORDS: readonly Word[] = [
  {
    word: "Trick",
    means: "One card from each player. The best card wins the trick.",
    cards: [card("9H", "Left"), card("KH", "Partner"), card("AH", "Right", mark), card("10H", "You")],
    example: "Right wins this one with the ace. Every hand has 5 tricks.",
  },
  {
    word: "Lead",
    means: "To play the first card of a trick.",
    cards: [card("9H", "Left", mark)],
    example: "Left leads hearts. Whoever wins the trick leads the next one.",
  },
  {
    word: "Follow suit",
    means: "To play the suit that was led. If you have it, you must.",
    cards: [card("9H", "Left"), card("QH", "You", mark)],
    example: "Left led hearts and you have the queen of hearts, so you follow with it.",
  },
  {
    word: "Trump",
    means: "The strongest suit in the hand. It beats every other suit.",
    cards: [card("AH"), card("9S", "Trump", mark)],
    example: "If spades are trump, even the 9 of spades beats the ace of hearts.",
  },
  {
    word: "Right bower",
    means: "The jack of trump. It is the strongest card of all.",
    cards: [card("JS", "Right bower", mark), card("AS")],
    example: "If spades are trump, it is the jack of spades.",
  },
  {
    word: "Left bower",
    means: "The other jack of trump's color. It counts as trump and is the second strongest card.",
    cards: [card("JS"), card("JC", "Left bower", mark), card("AS")],
    example: "If spades are trump, it is the jack of clubs.",
  },
  {
    word: "Off-suit",
    means: "Any suit that isn't trump.",
    cards: [card("AH"), card("AD"), card("AC")],
    example: "If spades are trump, hearts, diamonds and clubs are off-suits.",
  },
  {
    word: "Order up",
    means: "To make the turned-up card's suit trump. The dealer picks that card up and throws one away.",
    cards: [card("10H", "Turned up", mark)],
    example: "The 10 of hearts is turned up. If you order it up, hearts are trump.",
  },
  {
    word: "Turned down",
    means: "When everyone passes on the turned-up card, it is turned down. Nobody can pick its suit as trump.",
    cards: [card("10H", "Turned down", dim)],
    example: "If the 10 of hearts is turned down, trump has to be another suit.",
  },
  {
    word: "Call trump",
    means: "To choose which suit is trump. Your side then has to win at least 3 tricks.",
    cards: [card("JS"), card("AS"), card("KS")],
    example: "If you call spades and win 3 or 4 tricks, your side gets 1 point.",
  },
  {
    word: "Stick the dealer",
    means: "If everyone else has passed on every suit, the dealer has to pick trump.",
    cards: [card("10H", "Turned down", dim)],
    example: "You deal, hearts are turned down and the others all pass. You must pick another suit.",
  },
  {
    word: "Go alone",
    means: "To call trump and play without your partner. It is also called a loner.",
    cards: [card("JS"), card("JC"), card("AS"), card("KS"), card("AH")],
    example: "Win all 5 tricks alone and your side gets 4 points.",
  },
  {
    word: "March",
    means: "When the side that called trump wins all 5 tricks.",
    cards: [],
    example: "A march is worth 2 points, or 4 if the caller went alone.",
  },
  {
    word: "Euchred",
    means: "When the side that called trump wins fewer than 3 tricks.",
    cards: [],
    example: "You call spades but win only 2 tricks. You are euchred, and the other side gets 2 points.",
  },
  {
    word: "Void",
    means: "A player who has no cards of a suit is void in it.",
    cards: [card("AH", "You"), card("9S", "Left", mark)],
    example: "Spades are trump and Left is void in hearts, so Left can trump your ace.",
  },
  {
    word: "Boss card",
    means: "The highest card left in a suit.",
    cards: [card("AH", "Played", dim), card("KH", "Boss", mark), card("QH")],
    example: "Once the ace of hearts has been played, the king is the boss.",
  },
  {
    word: "Next",
    means: "The other suit of the same color as the one turned down.",
    cards: [{ card: { suit: RED, rank: "10" }, caption: "Turned down", dim: true }, { card: { suit: next, rank: "A" }, caption: "Next", mark: true }],
    example: `If ${RED} are turned down, ${next} is next.`,
  },
  {
    word: "Green",
    means: "The two suits that are not trump's color.",
    cards: green.map((suit): Shown => ({ card: { suit, rank: "A" } })),
    example: `If ${RED} are trump, ${green.join(" and ")} are green.`,
  },
];

export const WORDS_TITLE = "Euchre words";
export const partsOf = ({ means, cards, example }: Word): Part[] => [means, ...(cards.length > 0 ? [cards] : []), example];
