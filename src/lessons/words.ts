import { type Card, type Rank, type Suit, cardEquals, effectiveSuit, isLeftBower, sameColorSuit } from "../engine/cards";
import type { Seat } from "../engine/hand";
import type { RoundScore } from "./lessons";
import { suitCards } from "./suitCards";
import { type Asked, type Fact, type Lesson, type Opening, type Option, type PlayRef, type Question, YOU } from "./types";

/** Every word of the lessons, for someone who has never counted a card. Seats are You, Left, Partner and Right. */

const NAMES = ["You", "Left", "Partner", "Right"] as const;
const RANK_NAMES: Record<Rank, string> = { "9": "nine", "10": "ten", J: "jack", Q: "queen", K: "king", A: "ace" };
const NUMBERS = ["none", "one", "two", "three", "four", "five", "six", "seven"] as const;
const ORDER = ["first", "second", "third", "fourth", "fifth"] as const;

const name = (seat: Seat): string => NAMES[seat];
const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);
const cardName = (card: Card): string => `${RANK_NAMES[card.rank]} of ${card.suit}`;
const oneOf = (suit: Suit): string => suit.slice(0, -1);
const list = (items: readonly string[]): string => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`);

export const LESSON_NAMES: Record<Lesson, string> = {
  count: "Count trump",
  suits: "Track the off-suits",
  boss: "The boss card",
  turned: "The turned-up card",
};
export const ROUND_NAME = "Memory game";

/** What to do, before the first trick. */
export const LESSON_INTROS: Record<Lesson, string> = {
  count: "There are seven trump. Count them as they are played.",
  suits: "Watch which suit starts each trick, and who can't play it.",
  boss: "Watch the high cards. When the ace is gone, the king is the highest.",
  turned: "Look at the card that is turned up, and who takes it.",
};
export const ROUND_INTRO = "Watch the hand once. Then answer four questions.";

export function questionText({ ask }: Pick<Asked, "ask">): string {
  switch (ask.type) {
    case "trumpLeft":
      return "Could anyone else still have trump?";
    case "ledYet":
      return `Has anyone started a trick with ${ask.suit} yet?`;
    case "whoIsOut":
      return `Which of the others has no ${ask.suit}?`;
    case "highest":
      return `What is the highest ${oneOf(ask.suit)} that could still be played? Your own cards count.`;
    case "whichTurned":
      return "Which card was turned up at the start?";
    case "whatHappened":
      return "Who picked up the card that was turned up? It may not be who called trump.";
  }
}

export function optionText(option: Option): string {
  switch (option.type) {
    case "yes":
      return "Yes";
    case "no":
      return "No";
    case "seat":
      return name(option.seat);
    case "nobody":
      return "Nobody we know of";
    case "card":
      return capital(cardName(option.card));
    case "pickedUp":
      return `${name(option.seat)} picked it up`;
    case "turnedDown":
      return "It was turned down";
  }
}

/** All there was to see before the first trick: the turned-up card, who called, and what the player threw away. */
export function openingText(o: Opening): string {
  const card = cardName(o.upcard);
  const goes = o.caller === YOU ? "are" : "is";
  const called = `${name(o.caller)} called ${o.trump}`;
  const call = o.alone ? `${called} and ${goes} going alone` : called;
  if (o.leftLying) return `The ${card} was turned up. ${call}, so nobody picked it up.`;
  if (o.pickedUpBy === null) return `The ${card} was turned up. Nobody wanted it, so it was turned down. ${call}.`;
  const taken = o.pickedUpBy === o.caller ? (o.alone ? `${called}, picked it up and ${goes} going alone` : `${called} and picked it up`) : `${call}, so ${o.pickedUpBy === YOU ? "you" : name(o.pickedUpBy)} picked it up`;
  return `The ${card} was turned up. ${taken}.${o.yourDiscard ? ` You threw away the ${cardName(o.yourDiscard)}.` : ""}`;
}

const inTrick = (p: PlayRef): string => `the ${ORDER[p.trick]} trick`;

/** Why the right answer is right, in one sentence. It says nothing the player could not have seen. */
export function explanation(question: Pick<Question, "ask" | "options" | "right" | "proof" | "hand">): string {
  const { ask, options, right, proof, hand } = question;
  const answer = options[right]!;
  const { opening, state } = hand;
  const { trump } = opening;
  switch (ask.type) {
    case "trumpLeft":
      return trumpText(proof.plays.length, yours(proof.facts).length, answer.type === "yes");
    case "ledYet": {
      const first = proof.plays[0]!;
      if (answer.type === "yes") return `${name(first.seat)} started ${inTrick(first)} with the ${cardName(first.card)}.`;
      const jack = proof.plays.find((p) => isLeftBower(p.card, trump) && p.card.suit === ask.suit);
      if (jack) return `${name(jack.seat)} started ${inTrick(jack)} with the ${cardName(jack.card)}, but that jack counts as one of the ${trump} because ${trump} are trump.`;
      const suits = [...new Set(proof.plays.map((p) => effectiveSuit(p.card, trump)))];
      return `${suits.length === 1 ? `${proof.plays.length === 2 ? "Both" : "All the"} tricks` : "The tricks"} started with ${list(suits)}, not with ${ask.suit}.`;
    }
    case "whoIsOut": {
      const [lead, miss] = proof.plays as [PlayRef, PlayRef];
      if (answer.type === "seat") {
        const who = name(answer.seat);
        const threw = isLeftBower(miss.card, trump) && miss.card.suit === ask.suit ? `played the ${cardName(miss.card)}, which counts as trump` : `played a ${oneOf(effectiveSuit(miss.card, trump))}`;
        return `${capital(inTrick(lead))} started with ${ask.suit} and ${who} ${threw}, so ${who} is void in ${ask.suit}.`;
      }
      const led = state.tricks.some((t) => effectiveSuit(t.plays[0]!.card, trump) === ask.suit);
      if (!led) return `No trick has started with ${ask.suit} yet, so nobody has had to show if they are out.`;
      return `${capital(ask.suit)} has gone around and the others all played one, so any of them could have more.`;
    }
    case "highest":
      return highestText(question, ask.suit, (answer as { card: Card }).card);
    case "whichTurned":
    case "whatHappened": {
      const card = cardName(opening.upcard);
      const { pickedUpBy: taker, caller } = opening;
      if (opening.leftLying) return `The ${card} was turned up, and it stayed there because ${name(opening.dealer)} is sitting out.`;
      if (taker === null) return `The ${card} was turned up, and nobody wanted it, so it was turned down.`;
      if (taker === caller) return `The ${card} was turned up, and ${midName(taker)} dealt and picked it up.`;
      return `${name(caller)} called ${trump}, but the ${card} went to the dealer, and that was ${midName(taker)}.`;
    }
  }
}

const midName = (seat: Seat): string => (seat === YOU ? "you" : name(seat));
const yours = (facts: readonly Fact[]): readonly Card[] => facts.flatMap((f) => (f.type === "yourCards" ? f.cards : []));

function trumpText(played: number, mine: number, left: boolean): string {
  const down = played === 0 ? "No trump have been played" : `${capital(NUMBERS[played]!)} trump ${played === 1 ? "has" : "have"} been played`;
  if (!left) return mine === 0 ? "All seven trump have been played." : `${down} and you have the other ${mine === 1 ? "one" : NUMBERS[mine]}, so that is all seven.`;
  const out = 7 - played - mine;
  return `${down} and you have ${NUMBERS[mine]}, so ${NUMBERS[out]} of the seven could still be out there.`;
}

/** "Left played the ace and you threw away the king, so the queen is the highest club now." */
function highestText({ proof, hand }: Pick<Question, "proof" | "hand">, suit: Suit, card: Card): string {
  const trump = hand.opening.trump;
  const rank = (c: Card) => RANK_NAMES[c.rank];
  const mine = yours(proof.facts).length > 0;
  const all = suitCards(suit, trump);
  const higher = all.slice(0, all.findIndex((c) => cardEquals(c, card)));
  if (higher.length === 0) return mine ? `You have the ace of ${suit}, and nothing beats it in ${suit}.` : `Nobody has played the ace of ${suit} yet, so it is the highest.`;
  // By rank, each with what became of it; the same player's cards said together.
  const gone: { who: string; cards: string[] }[] = [];
  for (const c of higher) {
    const play = proof.plays.find((p) => cardEquals(p.card, c));
    const who = play ? `${midName(play.seat)} played` : proof.facts.some((f) => f.type === "yourDiscard" && cardEquals(f.card, c)) ? "you threw away" : "";
    const same = gone.find((g) => g.who === who);
    if (same) same.cards.push(`the ${rank(c)}`);
    else gone.push({ who, cards: [`the ${rank(c)}`] });
  }
  const parts = gone.map(({ who, cards }) => (who ? `${who} ${list(cards)}` : `${list(cards)} was turned down`));
  // Past where the jack would be: it is not missing, it is trump.
  const jack = suit === sameColorSuit(trump) && (card.rank === "10" || card.rank === "9") ? " (the jack is trump)" : "";
  return `${capital(list(parts))}, so ${mine ? "your" : "the"} ${rank(card)} is the highest ${oneOf(suit)} now${jack}.`;
}

/** What a card had to do with the answer, for a label next to it: "Left, first trick". */
export const playLabel = (p: PlayRef): string => `${name(p.seat)}, ${ORDER[p.trick]} trick`;

export const RIGHT = "That's right.";
export const WRONG = "Not quite.";
export const roundScoreText = ({ right, of }: RoundScore): string => (right === of ? `You got all ${NUMBERS[of]} right.` : right === 0 ? "You got none right this time." : `You got ${NUMBERS[right]} of ${NUMBERS[of]} right.`);

/** For a screen that explains a suit once trump is named: "There are five clubs, because the jack of clubs is trump." */
export function suitText(suit: Suit, trump: Suit): string {
  const count = NUMBERS[suitCards(suit, trump).length];
  if (suit === trump) return `There are ${count} trump: all six ${suit}, and the jack of ${sameColorSuit(trump)}.`;
  if (suit === sameColorSuit(trump)) return `There are only ${count} ${suit}, because the jack of ${suit} is trump.`;
  return `There are ${count} ${suit}.`;
}

/** "If everyone plays a club, only one club is left." */
export function afterOneTrickText(suit: Suit, trump: Suit): string {
  const left = suitCards(suit, trump).length - 4;
  const what = suit === trump ? "trump" : left === 1 ? oneOf(suit) : suit;
  return `If a trick starts with ${suit} and everyone plays ${suit === trump ? "trump" : `a ${oneOf(suit)}`}, only ${NUMBERS[left]} ${what} ${left === 1 ? "is" : "are"} left.`;
}
