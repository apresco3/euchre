import { type Card, type Rank, type Suit, SUITS, effectiveSuit, isLeftBower } from "../engine/cards";
import type { HandState } from "../engine/hand";
import { createRng, mixSeed } from "../engine/rng";
import { observe } from "../engine/view";
import { type QuestionOptions, TRICKS, lessonQuestion, openingOf, watchHand } from "./lessons";
import { fateOf } from "./questions";
import { type Level, type Question, type WatchedHand, YOU } from "./types";

/**
 * Questions whose answer is put together and not chosen from a few: a card by its suit and its value, or
 * every suit that has gone around. Like the others they go by what the player saw and nothing else.
 */

/** What started a trick, from 0, and the suit that made it: the left bower is a trump. */
export interface Start {
  readonly trick: number;
  readonly card: Card;
  readonly suit: Suit;
}

export type Pick =
  /** The card turned up at the start; `down` when the question is of the card that was turned down. */
  | { readonly type: "card"; readonly card: Card; readonly down: boolean }
  /** The suits a trick has been started with, trump among them. */
  | { readonly type: "suits"; readonly starts: readonly Start[] };

export interface PickQuestion {
  readonly level: Level;
  readonly hand: WatchedHand;
  readonly pick: Pick;
}

/** One question in this many of "Track the off-suits" is of the card turned down. */
const DOWN_IN = 4;

const turnedDown = (state: HandState): boolean => fateOf(observe(state, YOU)) === "down";

/** The first hand of a seed that will do. `called` is asked before the first lead, `played` when the tricks are over. */
function handWhere(level: Level, seed: number, called: (state: HandState) => boolean, played: (state: HandState) => boolean): WatchedHand {
  for (let i = 0; ; i++) {
    const from = mixSeed(mixSeed(seed, 0xd0 + level), i);
    const state = watchHand(from, TRICKS[level], called);
    if (state && played(state)) return { seed: from, state, opening: openingOf(observe(state, YOU)) };
  }
}

function downQuestion(level: Level, seed: number): PickQuestion {
  const hand = handWhere(level, seed, turnedDown, () => true);
  return { level, hand, pick: { type: "card", card: hand.state.upcard, down: true } };
}

/** How many suits go around is drawn first, so that it can't be guessed. (All tricks in one suit is too rare to wait for.) */
const AROUND: Record<2 | 3, readonly number[]> = { 2: [2, 3], 3: [2, 3, 4] };

function suitsQuestion(level: 2 | 3, seed: number): PickQuestion {
  const counts = AROUND[level];
  const want = counts[Math.floor(createRng(mixSeed(seed, 0xa20))() * counts.length)]!;
  const hand = handWhere(level, seed, () => true, (state) => new Set(startsOf(state).map((s) => s.suit)).size === want);
  return { level, hand, pick: { type: "suits", starts: startsOf(hand.state) } };
}

export function startsOf({ tricks, trump }: HandState): Start[] {
  return tricks.map(({ plays }, trick) => ({ trick, card: plays[0]!.card, suit: effectiveSuit(plays[0]!.card, trump) }));
}

/**
 * The question of a lesson as it is practiced on its own: one to pick from a few (lessonQuestion), or one of
 * these. The memory round keeps to the first kind. The same options give the same question.
 */
export function practiceQuestion(options: Omit<QuestionOptions, "ask">): Question | PickQuestion {
  const { lesson, level, seed } = options;
  if (lesson === "suits" && createRng(mixSeed(seed, 0x91c))() < 1 / DOWN_IN) return downQuestion(level, seed);
  const question = lessonQuestion(options);
  if (level === 1) return question;
  const { hand, ask } = question;
  if (ask.type === "ledYet") return suitsQuestion(level, seed);
  if (ask.type === "whichTurned") return { level, hand, pick: { type: "card", card: hand.state.upcard, down: false } };
  return question;
}

/* ---------- Words, and marking ---------- */

const RANK_NAMES: Record<Rank, string> = { "9": "nine", "10": "ten", J: "jack", Q: "queen", K: "king", A: "ace" };
const ORDER = ["first", "second", "third", "fourth", "fifth"] as const;
export const rankName = (rank: Rank): string => RANK_NAMES[rank];
const cardName = ({ rank, suit }: Card): string => `${RANK_NAMES[rank]} of ${suit}`;
const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);
const list = (items: readonly string[]): string => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`);

type Of = { readonly pick: Pick };
export const pickText = ({ pick }: Of): string => (pick.type === "suits" ? "Which suits have gone around?" : pick.down ? "What card was turned down?" : "What card was turned up?");
/** Said when Check is pressed too soon. */
export const pickHint = ({ pick }: Of): string => (pick.type === "suits" ? "Tap each suit that has gone around." : "Pick its suit and its value.");

export interface Marked {
  readonly right: boolean;
  readonly text: string;
}

export function markCard({ pick, hand }: PickQuestion, picked: Card): Marked {
  if (pick.type !== "card") throw new Error("Not a card");
  const { card } = pick;
  const { dealer, pickedUpBy, leftLying } = hand.opening;
  const [suit, value] = [picked.suit === card.suit, picked.rank === card.rank];
  const right = suit && value;
  const down = pickedUpBy === null && !leftLying;
  const half = right ? "" : suit ? "The suit was right. " : value ? "The value was right. " : "";
  // (Of your own hand you know more than that.)
  return { right, text: `${half}It was the ${cardName(card)}.${down ? (dealer === YOU ? " It's out of play." : " It's out of play, and the dealer is probably short in that suit.") : ""}` };
}

/** "Clubs went around in the first trick, hearts in the second." A suit twice: "in the first and third". */
export function startsText(starts: readonly Start[], trump: Suit): string {
  const suits = [...new Set(starts.map((s) => s.suit))];
  const parts = suits.map((suit, i) => {
    const tricks = starts.filter((s) => s.suit === suit).map((s) => ORDER[s.trick]!);
    return `${suit}${i === 0 ? " went around" : ""} in the ${list(tricks)}${i === 0 ? ` trick${tricks.length > 1 ? "s" : ""}` : ""}`;
  });
  const left = starts.find((s) => isLeftBower(s.card, trump));
  return `${capital(parts.join(", "))}.${left ? ` The ${cardName(left.card)} is trump, so it counts as ${trump}.` : ""}`;
}

export function markSuits({ pick, hand }: PickQuestion, picked: readonly Suit[]): Marked & { readonly missed: readonly Suit[] } {
  if (pick.type !== "suits") throw new Error("Not suits");
  const around = SUITS.filter((s) => pick.starts.some((p) => p.suit === s));
  const missed = around.filter((s) => !picked.includes(s));
  const extra = SUITS.filter((s) => picked.includes(s) && !around.includes(s));
  const wrong = [...(missed.length > 0 ? [`You missed ${list(missed)}.`] : []), ...(extra.length > 0 ? [`${capital(list(extra))} didn't go around.`] : [])];
  return { right: wrong.length === 0, missed, text: [...wrong, startsText(pick.starts, hand.opening.trump)].join(" ") };
}
