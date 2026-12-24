import { type Card, RANKS, SUITS, createDeck } from "./cards";
import { type Action, type Rules, SEATS, type Seat, actionEquals, legalActions } from "./hand";
import { type DealKey, KEY_ALPHABET, type MatchState, type OutsideDeal, applyMatchAction, createMatch, createOutside, nextHand, soundKey } from "./match";
import { matchHands } from "./timeline";

/**
 * A finished match as a short, URL-safe string, for sharing a game by link.
 *
 * The shuffles all come from the seed, so the record only needs the seed,
 * the rules, the first dealer and every action in order. Each action fits
 * in one character. A typical match is 200–300 characters.
 *
 * Layout: version, seed (6 chars), first dealer and rule flags (1 char),
 * points to win (1 char), then one char per action.
 *
 * A match with a deal key (engine/match.ts) is version 1: the key (22 chars) and the hand it starts
 * from (2 chars) stand before the actions. Every other match is still packed as version 0.
 *
 * A game played somewhere else (OutsideGame) is version 2: the score it starts at (2 chars), how many
 * hands it has (2 chars) and each one's deal (15 chars) stand there instead. It may be unfinished.
 */

const ALPHABET = KEY_ALPHABET;
const VERSION = 0;
const KEYED = 1;
const OUTSIDE = 2;
/** Characters before the actions, without a key and with one. */
const HEADER = 9;
const KEYED_HEADER = HEADER + 24;

const toChar = (n: number) => ALPHABET[n]!;
function fromChar(c: string): number {
  const n = ALPHABET.indexOf(c);
  if (n < 0 || c.length !== 1) throw new RecordError("Unexpected character");
  return n;
}

export class RecordError extends Error {}

const cardCode = (c: Card) => SUITS.indexOf(c.suit) * 6 + RANKS.indexOf(c.rank);
function codeCard(n: number): Card {
  return { suit: SUITS[Math.floor(n / 6)]!, rank: RANKS[n % 6]! };
}

// Action codes: 0–23 play a card, 24–47 discard a card, 48 pass,
// 49/50 order up (alone), 51–54 call a suit, 55–58 call a suit alone.
export function actionCode(a: Action): number {
  switch (a.type) {
    case "play":
      return cardCode(a.card);
    case "discard":
      return 24 + cardCode(a.card);
    case "pass":
      return 48;
    case "orderUp":
      return a.alone ? 50 : 49;
    case "callTrump":
      return (a.alone ? 55 : 51) + SUITS.indexOf(a.suit);
  }
}

export function codeAction(n: number): Action {
  if (n < 24) return { type: "play", card: codeCard(n) };
  if (n < 48) return { type: "discard", card: codeCard(n - 24) };
  if (n === 48) return { type: "pass" };
  if (n === 49 || n === 50) return { type: "orderUp", alone: n === 50 };
  if (n <= 58) {
    const alone = n >= 55;
    return { type: "callTrump", suit: SUITS[n - (alone ? 55 : 51)]!, alone };
  }
  throw new RecordError("Unknown action");
}

export function encodeMatch(match: MatchState): string {
  if (match.winner === null && !(match.outside && match.hand.phase === "done")) throw new Error("Only finished matches can be shared");
  const actions = matchHands(match).flatMap((hand) => hand.log.map(({ action }) => toChar(actionCode(action))));
  if (match.outside) return encodeOutside(match, actions.join(""));
  return encodeRecord(match.seed, matchHands(match)[0]!.dealer, match.rules, actions.join(""), match.key);
}

/** The record of a match given its parts: `actions` is one character per move (see actionChar). */
export function encodeRecord(seed: number, firstDealer: Seat, rules: Rules, actions: string, key?: DealKey | undefined): string {
  if (rules.pointsToWin < 1 || rules.pointsToWin > 63) throw new Error("Unsupported points to win");
  let out = toChar(key ? KEYED : VERSION);
  for (let i = 5; i >= 0; i--) out += toChar(Math.floor(seed / 2 ** (6 * i)) % 64);
  out += toChar(firstDealer | (rules.stickTheDealer ? 4 : 0) | (rules.toScore ? 8 : 0) | (rules.leadLeftOfLoner ? 16 : 0));
  out += toChar(rules.pointsToWin);
  if (key) out += packKey(key);
  return out + actions;
}

const two = (n: number) => toChar(n >> 6) + toChar(n & 63);
const DECK = createDeck();
/** 24! arrangements fit in 14 characters. */
const DECK_CHARS = 14;

/** A deck's order as a number (each card's place among those left), then a character for who deals and whose cards were guessed. */
function packDeal(deal: OutsideDeal): string {
  const left = DECK.map((_, i) => i);
  let n = 0n;
  for (const card of deal.deck) {
    const at = left.indexOf(cardCode(card));
    n = n * BigInt(left.length) + BigInt(at);
    left.splice(at, 1);
  }
  let out = "";
  for (let i = 0; i < DECK_CHARS; i++, n >>= 6n) out = toChar(Number(n & 63n)) + out;
  return out + toChar(deal.dealer | (deal.guessed.reduce<number>((bits, seat) => bits | (1 << seat), 0) << 2));
}

function unpackDeal(text: string): OutsideDeal {
  let n = 0n;
  for (const c of text.slice(0, DECK_CHARS)) n = n * 64n + BigInt(fromChar(c));
  const places: number[] = [];
  for (let size = 1; size <= DECK.length; size++, n /= BigInt(size - 1)) places.unshift(Number(n % BigInt(size)));
  if (n !== 0n) throw new RecordError("Bad deal");
  const left = DECK.map((_, i) => i);
  const deck = places.map((at) => codeCard(left.splice(at, 1)[0]!));
  const bits = fromChar(text[DECK_CHARS] ?? "");
  return { dealer: (bits & 3) as Seat, deck, guessed: SEATS.filter((seat) => bits & (4 << seat)) };
}

function encodeOutside(match: MatchState, actions: string): string {
  const { start } = match.outside!;
  // The hands that are there: a game cut short may have been brought in with more.
  const deals = match.outside!.deals.slice(0, matchHands(match).length);
  if (start.some((s) => s < 0 || s > 63)) throw new Error("Unsupported score");
  const head = encodeRecord(match.seed, deals[0]!.dealer, match.rules, "");
  return toChar(OUTSIDE) + head.slice(1) + toChar(start[0]) + toChar(start[1]) + two(deals.length) + deals.map(packDeal).join("") + actions;
}

/** A deal key as 24 characters, and back. */
export const packKey = (key: DealKey): string => key.secret + toChar(key.from >> 6) + toChar(key.from & 63);
export function unpackKey(text: string): DealKey {
  const key = { secret: text.slice(0, 22), from: fromChar(text[22] ?? "") * 64 + fromChar(text[23] ?? "") };
  if (text.length !== 24 || !soundKey(key)) throw new RecordError("Bad key");
  return key;
}

/** One move as its character in a record, and back. */
export const actionChar = (action: Action): string => toChar(actionCode(action));
export const charAction = (char: string): Action => codeAction(fromChar(char));

/** Rebuilds a finished match, checking every action is legal. Throws RecordError if it isn't a valid record. */
export function decodeMatch(code: string): MatchState {
  if (code.length < 9) throw new RecordError("Too short");
  const version = fromChar(code[0]!);
  if (version !== VERSION && version !== KEYED && version !== OUTSIDE) throw new RecordError("Made by a newer version");
  let seed = 0;
  for (let i = 1; i <= 6; i++) seed = seed * 64 + fromChar(code[i]!);
  if (seed > 0xffffffff) throw new RecordError("Bad seed");
  const flags = fromChar(code[7]!);
  const pointsToWin = fromChar(code[8]!);
  if (flags > (version === OUTSIDE ? 31 : 15) || pointsToWin < 1) throw new RecordError("Bad header");
  let header = version === KEYED ? KEYED_HEADER : HEADER;
  const key = version === KEYED ? unpackKey(code.slice(HEADER, KEYED_HEADER)) : undefined;
  const rules: Rules = { stickTheDealer: (flags & 4) !== 0, pointsToWin, ...(flags & 8 ? { toScore: true } : {}), ...(flags & 16 ? { leadLeftOfLoner: true } : {}) };
  let match: MatchState;
  if (version === OUTSIDE) {
    const digit = (at: number) => fromChar(code[HEADER + at] ?? "");
    const count = digit(2) * 64 + digit(3);
    const from = HEADER + 4;
    header = from + count * (DECK_CHARS + 1);
    if (count < 1 || code.length < header) throw new RecordError("Too short");
    const start: [number, number] = [digit(0), digit(1)];
    if (start.some((s) => s >= pointsToWin)) throw new RecordError("Bad header");
    match = createOutside({ start, deals: Array.from({ length: count }, (_, i) => unpackDeal(code.slice(from + i * (DECK_CHARS + 1), from + (i + 1) * (DECK_CHARS + 1)))) }, rules, seed);
  } else match = createMatch({ seed, key, firstDealer: (flags & 3) as Seat, rules });
  for (const c of code.slice(header)) {
    if (match.winner !== null) throw new RecordError("Moves after the match ended");
    if (match.hand.phase === "done") {
      if (match.outside && match.handNumber >= match.outside.deals.length) throw new RecordError("Moves after the last hand");
      match = nextHand(match);
    }
    const action = codeAction(fromChar(c));
    if (!legalActions(match.hand).some((a) => actionEquals(a, action))) throw new RecordError("Illegal move");
    match = applyMatchAction(match, action);
  }
  if (match.outside ? match.hand.phase !== "done" || match.handNumber !== match.outside.deals.length : match.winner === null) throw new RecordError("The match isn't finished");
  return match;
}
