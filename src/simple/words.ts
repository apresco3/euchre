import { type Card, type Rank, type Suit, RANKS, SUITS, createDeck, effectiveSuit, isLeftBower, isRightBower } from "../engine/cards";
import { type Action, type HandResult, type HandState, type PlayedCard, type Seat, ledSuit, partnerOf, playableCards, teamOf } from "../engine/hand";
import type { CountPuzzle } from "../puzzles/count";

/** Every sentence the page says outside the reasons (why.ts), in the words of someone at a kitchen table. */

export const YOU: Seat = 0;

const NAMES = ["You", "Left", "Partner", "Right"] as const;
/** While learning to play, "left" and "right" are to be the bowers and nothing else: the others go by S1 to S4, counted from the dealer's left. Null for the usual names. */
let countedFrom: Seat | null = null;
export const nameSeats = (dealer: Seat | null): void => void (countedFrom = dealer);
const numbered = (seat: Seat, dealer: Seat): string => `S${((seat - dealer + 3) % 4) + 1}`;
export const seatName = (seat: Seat): string => (countedFrom !== null && teamOf(seat) !== teamOf(YOU) ? numbered(seat, countedFrom) : NAMES[seat]);
/** What is written at a seat: Partner's number too, where seats have them. */
export const seatTag = (seat: Seat): string => (countedFrom !== null && seat === partnerOf(YOU) ? `${NAMES[seat]} (${numbered(seat, countedFrom)})` : seatName(seat));

const RANK_NAMES: Record<Rank, string> = { "9": "nine", "10": "ten", J: "jack", Q: "queen", K: "king", A: "ace" };
const NUMBERS = ["no", "one", "two", "three", "four", "five", "six", "seven"] as const;

export const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);
/** A small count in words: "one", "two" ("no" for none). */
export const number = (n: number): string => NUMBERS[n] ?? String(n);
export const oneOf = (suit: Suit): string => suit.slice(0, -1);

/** "ace of spades". */
export const cardName = (card: Card): string => `${RANK_NAMES[card.rank]} of ${card.suit}`;

/** The same, but the two top trumps by the names every euchre player uses. */
export function trumpName(card: Card, trump: Suit | null): string {
  if (trump && isRightBower(card, trump)) return "right bower";
  if (trump && isLeftBower(card, trump)) return "left bower";
  return cardName(card);
}

/** "a", "a and b", "a, b and c". */
export function list(items: readonly string[], joiner = "and"): string {
  return items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} ${joiner} ${items.at(-1)}`;
}

/** Who dealt, for the top of the table while nobody has called: "Left deals". */
export const dealsText = (dealer: Seat): string => (dealer === YOU ? "You deal" : `${seatName(dealer)} deals`);

/** What is marked at a seat's name. Your own name is there only for that: the hand in front says it is you. */
export function seatMarks({ dealer, maker, trump }: Pick<HandState, "dealer" | "maker" | "trump">, seat: Seat): { dealer: boolean; called: boolean; named: boolean } {
  const called = trump !== null && maker === seat;
  return { dealer: dealer === seat, called, named: seat !== YOU || dealer === seat || called };
}

/** "Partner called hearts". */
export function calledText(state: Pick<HandState, "maker" | "trump" | "alone">): string {
  return `${seatName(state.maker!)} called ${state.trump}${state.alone ? ", alone" : ""}`;
}

/** The tricks each side has in the hand so far; nothing until trump is named. */
export function tricksText({ trump, tricks }: Pick<HandState, "trump" | "tricks">): string {
  if (!trump) return "";
  const ours = tricks.filter((t) => t.winner !== null && teamOf(t.winner) === teamOf(YOU)).length;
  return `Tricks: You ${ours}, Them ${tricks.length - ours}`;
}

/** Who takes the turned-up card, once it has been ordered up. */
export const pickUpText = (dealer: Seat): string => `${seatName(dealer)} ${dealer === YOU ? "pick" : "picks"} it up.`;

/** What a bot just did in the bidding. */
export function bidText(seat: Seat, action: Action, state: Pick<HandState, "dealer" | "upcard">): string {
  const who = seatName(seat);
  // "You call", "Left calls".
  const s = seat === YOU ? "" : "s";
  if (action.type === "pass") return `${who} pass${seat === YOU ? "" : "es"}.`;
  if (action.type === "callTrump") return `${who} call${s} ${action.suit}${action.alone ? ` and go${seat === YOU ? "" : "es"} alone` : ""}.`;
  if (action.type !== "orderUp") return "";
  const { suit } = state.upcard;
  if (action.alone) return `${who} call${s} ${suit} and go${seat === YOU ? "" : "es"} alone.`;
  if (seat === state.dealer) return `${who} call${s} ${suit} and pick${s} it up.`;
  return `${who} call${s} ${suit}. ${pickUpText(state.dealer)}`;
}

/** The question put to the player when it is their bid, and when they have a card to throw away. */
export function questionText(state: HandState): string {
  const { suit } = state.upcard;
  if (state.phase === "bid1") {
    if (state.dealer === YOU) return `${capital(suit)} is turned up. Do you want to pick it up?`;
    return `${capital(suit)} is turned up. Do you want it as trump?`;
  }
  if (state.phase === "bid2") {
    return state.dealer === YOU && state.rules.stickTheDealer ? "Everyone passed. You have to pick trump." : `${capital(suit)} is out. Do you want to pick trump?`;
  }
  if (state.phase === "discard") return "Pick a card to throw away.";
  return state.trick && state.trick.plays.length === 0 ? "You go first. Tap a card." : "Your turn. Tap a card.";
}

export const ALONE_QUESTION = "Go alone, without Partner. Which suit?";

export const COUNT_QUESTION = "Could anyone else still have trump?";

/** What is said with the seven trump, before the first count. */
export const SEVEN = {
  title: "The 7 trump",
  suit: "spades",
  example: "In this example, spades are trump.",
  right: ["Right bower", "the strongest"],
  left: ["Left bower", "the other black jack"],
  why: "There are 7 trump in every hand. Keeping track of them can make the difference between a good player and a great one.",
} as const;

/** Every trump there is, strongest first: the jack of the other suit of the same color is the second. */
export const sevenTrump = (trump: Suit): Card[] => sortHand(createDeck().filter((c) => effectiveSuit(c, trump) === trump), trump);

/** The answer to "Count trump": where the seven are, and what to make of it. */
export function countText({ played, mine, out, theirs, left, best, state }: CountPuzzle): string {
  if (!left) return `${capital(number(played.length))} trump have been played and you have the last ${number(mine.length)}. Nobody can trump your cards now. Don't waste ${mine.length === 1 ? "it" : "them"}.`;
  const down = `${number(played.length)} ${played.length === 1 ? "has" : "have"} been played`;
  const name = (c: Card) => `the ${trumpName(c, state.trump)}`;
  const unseen = out.length > 2 ? `the other ${number(out.length)}` : list(out.map(name));
  // The turned card Partner was seen to pick up is none of theirs to pull out.
  const lesson = theirs.length === 0 ? " Only Partner can, so the other side can't trump your cards." : best ? ` Lead your ${trumpName(mine[0]!, state.trump)} to pull trump out.` : "";
  return `There are seven trump. ${capital(down)} and you have ${number(mine.length)}. Someone could still have ${unseen}.${lesson}`;
}

/** When the player wants to hear about mistakes, and how each is put. */
export const TELLS = ["move", "hand", "game"] as const;
export type Tell = (typeof TELLS)[number];
export const tellText = (tell: Tell): string => (tell === "game" ? "At the end of the game" : `After each ${tell}`);
/** When that is, for whoever doesn't know what a hand is. */
export const TELL_WHEN: Readonly<Record<Tell, string>> = { move: "as soon as it happens", hand: "once all 5 tricks are played", game: "when a team has 10 points" };

/** Why a dimmed card cannot be played, or null when it can. */
export function refusal(state: HandState, card: Card): string | null {
  if (state.phase !== "play" || !state.trick || !state.trump) return null;
  const hand = state.hands[state.turn]!;
  if (playableCards(hand, state.trick, state.trump).some((c) => c.suit === card.suit && c.rank === card.rank)) return null;
  const led = ledSuit(state.trick, state.trump)!;
  if (isLeftBower(card, state.trump)) return `That jack is trump. You have to follow ${led}.`;
  if (led === state.trump && hand.some((c) => isLeftBower(c, led)) && !hand.some((c) => c.suit === led)) return `You have to follow ${led}. Your ${cardName({ rank: "J", suit: hand.find((c) => isLeftBower(c, led))!.suit })} is a trump.`;
  return `You have to follow ${led}.`;
}

/** "Partner takes it." */
export const takesText = (seat: Seat): string => (seat === YOU ? "You take it." : `${seatName(seat)} takes it.`);

export const scoreText = (scores: readonly [number, number]): string => `You ${scores[0]}, Them ${scores[1]}`;

/** How a hand came out for the player's side: tricks, and who got what. */
export function resultText(result: HandResult): string {
  if (result.kind === "thrownIn") return "Everyone passed. No points.";
  const ours = teamOf(YOU);
  const calledIt = result.makers === ours;
  const tricks = calledIt ? result.makerTricks : 5 - result.makerTricks;
  const euchre = result.makerTricks < 3;
  const got = `You got ${tricks === 5 ? "all five tricks" : tricks === 1 ? "one trick" : `${number(tricks)} tricks`}`;
  const points = `${result.points} ${result.points === 1 ? "point" : "points"} for ${result.scoringTeam === ours ? "you" : "them"}.`;
  if (euchre) return calledIt ? `${got}, so you were euchred. ${points}` : `${got} and euchred them. ${points}`;
  return `${got}. ${points}`;
}

/** The same for a hand played over again, which counts for nothing. */
export function againText(now: HandResult, before: HandResult): string {
  const tricks = (r: HandResult) => (r.kind === "thrownIn" ? 0 : r.makers === teamOf(YOU) ? r.makerTricks : 5 - r.makerTricks);
  const [a, b] = [tricks(now), tricks(before)];
  const got = `This time you got ${a === 5 ? "all five tricks" : a === 1 ? "one trick" : `${number(a)} tricks`}.`;
  return a === b ? `${got} The same as before.` : `${got} The first time you got ${b === 5 ? "all five" : b === 0 ? "none" : number(b)}.`;
}

export function finalText(scores: readonly [number, number]): string {
  return scores[0] > scores[1] ? `You won ${scores[0]} to ${scores[1]}` : `They won ${scores[1]} to ${scores[0]}`;
}

/** A bid as a thing said, for "You said" and "Better". */
export function sayText(action: Action, state: Pick<HandState, "upcard" | "dealer">): string {
  if (action.type === "pass") return "Pass";
  if (action.type === "orderUp") return action.alone ? `${capital(state.upcard.suit)}, alone` : capital(state.upcard.suit);
  if (action.type === "callTrump") return action.alone ? `${capital(action.suit)}, alone` : capital(action.suit);
  return capital(cardName(action.card));
}

/** The hand in the order a person would hold it: trump on the left, best first, and the colours apart where they can be. */
export function sortHand(hand: readonly Card[], trump: Suit | null): Card[] {
  const suits: Suit[] = SUITS.filter((s) => hand.some((c) => effectiveSuit(c, trump) === s));
  const order = arrange(suits, trump);
  const power = (c: Card) => (trump && isRightBower(c, trump) ? 20 : trump && isLeftBower(c, trump) ? 19 : RANKS.indexOf(c.rank));
  return [...hand].sort((a, b) => order.indexOf(effectiveSuit(a, trump)) - order.indexOf(effectiveSuit(b, trump)) || power(b) - power(a));
}

const isRed = (s: Suit) => s === "hearts" || s === "diamonds";
function arrange(suits: readonly Suit[], trump: Suit | null): Suit[] {
  const left = [...suits];
  const out: Suit[] = [];
  const take = (s: Suit) => out.push(...left.splice(left.indexOf(s), 1));
  const reds = left.filter(isRed).length;
  if (trump && left.includes(trump)) take(trump);
  else if (left.length) take(left.find((s) => isRed(s) === reds * 2 > left.length)!);
  while (left.length) take(left.find((s) => isRed(s) !== isRed(out.at(-1)!)) ?? left[0]!);
  return out;
}

/** The cards of a trick in the order they lie, for the screen reader: "Left: ace of spades". */
export const playText = ({ seat, card }: PlayedCard): string => `${seatName(seat)}: ${cardName(card)}`;

export const isPartner = (seat: Seat): boolean => seat === partnerOf(YOU);
