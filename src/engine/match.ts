import { type Card, createDeck } from "./cards";
import {
  type Action,
  type HandState,
  type Rules,
  type Seat,
  type Team,
  DEFAULT_RULES,
  applyAction,
  dealHand,
  nextSeat,
} from "./hand";
import { createKeyedRng, createRng, mixSeed, shuffle } from "./rng";

/**
 * A secret the hands of a match are dealt from, in place of its seed, from hand `from` on.
 *
 * The seed is 32 bits: small enough that anyone who has seen one whole deal can try every seed until
 * one gives that deal (seconds of work), and then knows every other hand of the match. That is nobody's
 * business in a game of your own. But at a friends' table each player's own cards over a hand or two are
 * enough to search with too, and once finished hands are shown to people watching (src/online: "Everyone's
 * cards") the hands still to come must not follow from them. So a friends' match has a key from its first
 * hand and a match shown that way is given one; every other match has none and is dealt from its seed.
 */
export interface DealKey {
  /** 22 characters of the record's alphabet (engine/record.ts), 132 random bits. */
  readonly secret: string;
  /** The first hand dealt from it (1-based). The ones before came from the seed. */
  readonly from: number;
}

/**
 * A game played somewhere else and brought in (src/egn): its cards come from here and not from the seed.
 * It may start part-way and need not be finished; `winner` is null then, with nothing left to play.
 */
export interface OutsideGame {
  /** The score it starts at, by team. */
  readonly start: readonly [number, number];
  readonly deals: readonly OutsideDeal[];
}
export interface OutsideDeal {
  readonly dealer: Seat;
  /** All 24 cards in the order dealHand takes them. */
  readonly deck: readonly Card[];
  /** Seats whose hand holds a card nobody saw, filled in with one that fits: their moves that turn on it are not judged. */
  readonly guessed: readonly Seat[];
}

export interface MatchState {
  readonly rules: Rules;
  /** Seeds every shuffle, so a match replays exactly from its seed and actions. */
  readonly seed: number;
  /** At a friends' table, or once the match has been shown with everyone's cards: what its hands are dealt from (see DealKey). */
  readonly key?: DealKey;
  /** Set for a game played somewhere else. */
  readonly outside?: OutsideGame;
  /** Points for team 0 (South/North) and team 1 (West/East). */
  readonly scores: readonly [number, number];
  /** Hands dealt so far, counting the one in progress (1-based). */
  readonly handNumber: number;
  readonly hand: HandState;
  /** Finished hands, oldest first. */
  readonly history: readonly HandState[];
  readonly winner: Team | null;
}

export interface NewMatchOptions {
  readonly seed: number;
  readonly rules?: Rules;
  /** Who deals the first hand. Left out, it is drawn from the seed. */
  readonly firstDealer?: Seat;
  readonly key?: DealKey | undefined;
}

export const KEY_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/** Whether this is a well-formed key: for ones read from storage or sent by another browser. */
export function soundKey(raw: unknown): raw is DealKey {
  const key = raw as Partial<DealKey> | null;
  return !!key && typeof key === "object" && typeof key.secret === "string" && /^[A-Za-z0-9_-]{22}$/.test(key.secret) && Number.isInteger(key.from) && key.from! >= 1 && key.from! < 4096;
}

/** The number of the first hand not dealt yet. */
export const nextToDeal = (match: MatchState): number => match.handNumber + 1;

/** A new secret for the hands from number `from` on. */
export function newDealKey(from: number): DealKey {
  return { secret: [...crypto.getRandomValues(new Uint8Array(22))].map((b) => KEY_ALPHABET[b & 63]!).join(""), from };
}

/** The match with every hand not yet dealt coming from a new secret. One that has a key already, or is over, stays as it is. */
export function sealDeals(match: MatchState): MatchState {
  if (match.key || match.winner !== null) return match;
  return { ...match, key: newDealKey(nextToDeal(match)) };
}

/** The first dealer of a match that doesn't name one: any seat, fixed by the seed. */
export function firstDealerFor(seed: number): Seat {
  return (mixSeed(seed >>> 0, 0xdea1e4) & 3) as Seat;
}

export function createMatch({ seed, rules = DEFAULT_RULES, firstDealer = firstDealerFor(seed), key }: NewMatchOptions): MatchState {
  return {
    rules,
    seed: seed >>> 0,
    ...(key ? { key } : {}),
    scores: [0, 0],
    handNumber: 1,
    hand: dealHand(deckFor(seed, 1, key), firstDealer, rules),
    history: [],
    winner: null,
  };
}

/** The first hand of a game played somewhere else; its moves are applied, and its hands dealt, as any match's are. */
export function createOutside(outside: OutsideGame, rules: Rules, seed: number): MatchState {
  const first = outside.deals[0];
  if (!first) throw new Error("A game needs a hand");
  return { rules, seed: seed >>> 0, outside, scores: outside.start, handNumber: 1, hand: dealHand(first.deck, first.dealer, rules), history: [], winner: null };
}

/** The deck hand `handNumber` of this match is dealt from. */
export function deckOf(match: Pick<MatchState, "seed" | "key" | "outside">, handNumber: number): readonly Card[] {
  if (!match.outside) return deckFor(match.seed, handNumber, match.key);
  const deal = match.outside.deals[handNumber - 1];
  if (!deal) throw new Error("The game has no such hand");
  return deal.deck;
}

/** The shuffled deck for a given hand of a match. */
export function deckFor(seed: number, handNumber: number, key?: DealKey | undefined) {
  if (key && handNumber >= key.from) {
    // 22 characters of six bits, laid out in the eight words of a cipher key.
    const words = new Array<number>(8).fill(0);
    [...key.secret].forEach((c, i) => (words[i >> 2]! |= KEY_ALPHABET.indexOf(c) << (8 * (i % 4))));
    return shuffle(createDeck(), createKeyedRng(words, handNumber));
  }
  return shuffle(createDeck(), createRng(mixSeed(seed, handNumber)));
}

/** Applies an action to the current hand, adding the points when the hand ends. */
export function applyMatchAction(match: MatchState, action: Action): MatchState {
  if (match.winner !== null) throw new Error("The match is over");
  const hand = applyAction(match.hand, action);
  const result = hand.result;
  if (result === null || result.kind === "thrownIn") return { ...match, hand };

  const scores: [number, number] = [...match.scores];
  scores[result.scoringTeam] += result.points;
  const winner = scores[result.scoringTeam] >= match.rules.pointsToWin ? result.scoringTeam : null;
  return { ...match, hand, scores, winner };
}

/** Deals the next hand once the current one is done; the deal passes to the left. */
export function nextHand(match: MatchState): MatchState {
  if (match.hand.phase !== "done") throw new Error("The current hand is not finished");
  if (match.winner !== null) throw new Error("The match is over");
  const handNumber = match.handNumber + 1;
  const dealer = match.outside?.deals[handNumber - 1]?.dealer ?? nextSeat(match.hand.dealer);
  return {
    ...match,
    handNumber,
    hand: dealHand(deckOf(match, handNumber), dealer, match.rules),
    history: [...match.history, match.hand],
  };
}
