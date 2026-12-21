import { type Card, RANKS, SUITS } from "./cards";
import { type Action, type Rules, type Seat, actionEquals, legalActions } from "./hand";
import { type MatchState, applyMatchAction, createMatch, nextHand } from "./match";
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
 */

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const VERSION = 0;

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
  if (match.winner === null) throw new Error("Only finished matches can be shared");
  const actions = matchHands(match).flatMap((hand) => hand.log.map(({ action }) => toChar(actionCode(action))));
  return encodeRecord(match.seed, matchHands(match)[0]!.dealer, match.rules, actions.join(""));
}

/** The record of a match given its parts: `actions` is one character per move (see actionChar). */
export function encodeRecord(seed: number, firstDealer: Seat, rules: Rules, actions: string): string {
  if (rules.pointsToWin < 1 || rules.pointsToWin > 63) throw new Error("Unsupported points to win");
  let out = toChar(VERSION);
  for (let i = 5; i >= 0; i--) out += toChar(Math.floor(seed / 2 ** (6 * i)) % 64);
  out += toChar(firstDealer | (rules.stickTheDealer ? 4 : 0));
  out += toChar(rules.pointsToWin);
  return out + actions;
}

/** One move as its character in a record, and back. */
export const actionChar = (action: Action): string => toChar(actionCode(action));
export const charAction = (char: string): Action => codeAction(fromChar(char));

/** Rebuilds a finished match, checking every action is legal. Throws RecordError if it isn't a valid record. */
export function decodeMatch(code: string): MatchState {
  if (code.length < 9) throw new RecordError("Too short");
  if (fromChar(code[0]!) !== VERSION) throw new RecordError("Made by a newer version");
  let seed = 0;
  for (let i = 1; i <= 6; i++) seed = seed * 64 + fromChar(code[i]!);
  if (seed > 0xffffffff) throw new RecordError("Bad seed");
  const flags = fromChar(code[7]!);
  const pointsToWin = fromChar(code[8]!);
  if (flags > 7 || pointsToWin < 1) throw new RecordError("Bad header");
  let match = createMatch({
    seed,
    firstDealer: (flags & 3) as Seat,
    rules: { stickTheDealer: (flags & 4) !== 0, pointsToWin },
  });
  for (const c of code.slice(9)) {
    if (match.winner !== null) throw new RecordError("Moves after the match ended");
    if (match.hand.phase === "done") match = nextHand(match);
    const action = codeAction(fromChar(c));
    if (!legalActions(match.hand).some((a) => actionEquals(a, action))) throw new RecordError("Illegal move");
    match = applyMatchAction(match, action);
  }
  if (match.winner === null) throw new RecordError("The match isn't finished");
  return match;
}
