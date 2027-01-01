import { type Card, type Suit, cardEquals } from "../engine/cards";
import { type HandState, applyAction } from "../engine/hand";
import { createMatch } from "../engine/match";
import { suitCards } from "../lessons/suitCards";
import type { Asked, Fact, Lesson, Level, Opening, Question, WatchedHand } from "../lessons/types";
import { SEVEN, cardName, list, seatName, sevenTrump } from "./words";

/** The lessons as the simple page puts them: what is said around a question, what shows the answer, and what is remembered. */

/** The lessons whose questions come from src/lessons; "Count trump" has its own. */
export const TAUGHT = ["suits", "boss", "turned"] as const satisfies readonly Lesson[];
export type Taught = (typeof TAUGHT)[number];
export type Studied = Taught | "memory";

/* ---------- The screen before a lesson ---------- */

/** A card shown on such a screen, or as what proves an answer. */
export interface Shown {
  readonly card: Card;
  /** Others of which the same is to be said. */
  readonly beside?: readonly Card[];
  /** Whose it was, or what became of it. */
  readonly caption?: string;
  /** The one it is about. */
  readonly mark?: boolean;
  /** Gone. */
  readonly dim?: boolean;
}

/** A line, a row of cards, a line that matters less, the point of it all, or which suit is trump. */
export type Part = string | readonly Shown[] | { readonly aside: string } | { readonly point: string } | { readonly suit: Suit; readonly text: string };

/** What comes before a lesson: a screen, or a few of them with one idea each. */
export interface Explainer {
  readonly title: string;
  readonly steps: readonly (readonly Part[])[];
}

const hearts = suitCards("hearts", "spades");
const [ace, king, queen, jack, ten, nine] = hearts as [Card, Card, Card, Card, Card, Card];
const turned: Card = { suit: "hearts", rank: "K" };

/** The trick in which hearts goes around, in "Track the off-suits". You win it and lead next; the two that are left, the ace and the nine, are yours. */
const AROUND: readonly Shown[] = [
  { card: ten, caption: "Left" },
  { card: jack, caption: "Partner" },
  { card: queen, caption: "Right" },
  { card: king, caption: "You", mark: true },
];

export const EXPLAINERS: Record<"count" | Studied, Explainer> = {
  count: { title: SEVEN.title, steps: [[SEVEN.example, SEVEN.why]] },
  suits: {
    title: "Track the off-suits",
    steps: [
      [
        "An off-suit is any suit that isn't trump. Each one has 6 cards.",
        { suit: "spades", text: "Spades are trump here." },
        "So hearts is an off-suit:",
        hearts.map((card) => ({ card })),
        { aside: "The one in trump's color, clubs, has 5, because its jack is trump." },
      ],
      [
        "Hearts has gone around once: all four players had one.",
        AROUND,
        "Only 2 are left, so most players are now void. Void means they have none left.",
        hearts.map((card) => ({ card, dim: AROUND.some((p) => cardEquals(p.card, card)) })),
      ],
      [
        "Use that. Say you lead your ace of hearts next.",
        [{ card: ace, caption: "You" }, { card: { suit: "spades", rank: "9" }, caption: "Left", mark: true }],
        "If the others still have trump, your ace can get trumped.",
      ],
      [
        "But if their trump is gone, even your low heart can win.",
        [{ card: nine, caption: "You", mark: true }, { card: { suit: "diamonds", rank: "A" }, caption: "Left" }, { card: { suit: "clubs", rank: "K" }, caption: "Partner" }, { card: { suit: "diamonds", rank: "Q" }, caption: "Right" }],
        "Nobody can follow, and nobody can trump.",
        { point: "So remember which suits have gone around, and who didn't follow." },
      ],
    ],
  },
  boss: {
    title: "The boss card",
    steps: [
      [
        "The boss is the highest card left in a suit.",
        [{ card: ace, caption: "Played", dim: true }, { card: king, caption: "Boss", mark: true }, { card: queen }, { card: jack }],
        "Once the ace is played, the king is the boss.",
        "A boss card wins its suit unless someone trumps it.",
      ],
    ],
  },
  turned: {
    title: "The turned-up card",
    steps: [
      [
        "Every hand starts with a card turned up. Remember it.",
        [{ card: turned, caption: "Picked up", mark: true }, { card: turned, caption: "Turned down", dim: true }],
        "If the dealer picked it up, you know one of their cards.",
        "If it was turned down, it is out of play. The dealer didn't want it, so they probably have few of that suit.",
      ],
    ],
  },
  memory: {
    title: "Memory game",
    steps: [
      [
        "Watch one hand. Then answer 4 questions about it:",
        [{ card: turned, caption: "Turned up" }, { card: queen, caption: "Off-suits" }, { card: { suit: "spades", rank: "J" }, caption: "Trump" }, { card: ace, caption: "Boss" }],
        "Get as many right in a row as you can.",
      ],
    ],
  },
};

/** What a screen of an explainer says, for someone who does not see it. */
export const partsText = (parts: readonly Part[]): string => parts.flatMap((p) => (typeof p === "string" ? [p] : "text" in p ? [p.text] : "aside" in p ? [p.aside] : "point" in p ? [p.point] : proofText(p as readonly Shown[]) ? [`${proofText(p as readonly Shown[])}.`] : [])).join(" ");

/* ---------- The hand before the first trick ---------- */

/** "The ace of hearts is turned up." */
export const turnedUpText = ({ upcard }: Pick<Opening, "upcard">): string => `The ${cardName(upcard)} is turned up.`;

/** What became of it, and of the card the player threw away for it. */
export function fateText({ pickedUpBy, leftLying, yourDiscard, upcard, dealer }: Opening): string {
  if (leftLying) return `Nobody picked it up, because ${seatName(dealer)} sits this one out.`;
  if (pickedUpBy === null) return "Nobody wanted it, so it was turned down.";
  if (!yourDiscard) return `${seatName(pickedUpBy)} picked it up.`;
  return cardEquals(yourDiscard, upcard) ? "You picked it up, then threw it away." : `You picked it up and threw away the ${cardName(yourDiscard)}.`;
}

/** Both in one, where there is less time for it: before a puzzle. */
export const openingLine = (opening: Opening): string => `The ${cardName(opening.upcard)} was turned up. ${fateText(opening)}`;

/** The hand as it was dealt, with the card turned up; after everyone had passed on it, if they did; and just after the call. */
export function openingSteps({ seed, state }: WatchedHand): { dealt: HandState; passed: HandState | null; called: HandState } {
  const dealt = createMatch({ seed }).hand;
  let at = dealt;
  let passed: HandState | null = null;
  for (const { action } of state.log) {
    if (at.trump !== null) break;
    at = applyAction(at, action);
    if (at.phase === "bid2") passed ??= at;
  }
  return { dealt, passed, called: at };
}

/* ---------- The question, and what shows the answer ---------- */

/** While this is asked the names carry no marks: the dealer's and the caller's would half answer it. */
export const givenAway = ({ ask }: Pick<Asked, "ask">): boolean => ask.type === "whichTurned" || ask.type === "whatHappened";

/** The most cards that have room for a name under each. */
const NAMED = 4;

/** The cards to show with the answer, and nothing that was not there to be seen. */
export function proofCards({ ask, proof, options, right, hand }: Question): Shown[] {
  const { trump, upcard, pickedUpBy, leftLying, yourDiscard } = hand.opening;
  const has = (cards: readonly Card[], card: Card) => cards.some((c) => cardEquals(c, card));
  const played = hand.state.tricks.flatMap((t) => t.plays.map((p) => p.card));
  const answer = options[right]!;
  if (ask.type === "trumpLeft") {
    const mine = proof.facts.flatMap((f: Fact) => (f.type === "yourCards" ? f.cards : []));
    // What has been played is faint and what is yours is marked: the rest could still be out there.
    return sevenTrump(trump).map((card) => ({ card, mark: has(mine, card), dim: has(played, card) }));
  }
  if (ask.type === "highest") {
    const gone = [...played, ...(yourDiscard ? [yourDiscard] : []), ...(pickedUpBy === null && !leftLying ? [upcard] : [])];
    return suitCards(ask.suit, trump).map((card) => ({ card, mark: answer.type === "card" && cardEquals(answer.card, card), dim: has(gone, card) }));
  }
  if (ask.type === "whichTurned" || ask.type === "whatHappened") {
    return [{ card: upcard, caption: leftLying ? "Nobody took it" : pickedUpBy === null ? "Turned down" : `${seatName(pickedUpBy)} picked it up`, mark: true }];
  }
  const { plays } = proof;
  // The one card that settles it: the last, where there is one at all.
  const settles = answer.type === "yes" || answer.type === "seat";
  return plays.map((p, i) => ({ card: p.card, ...(plays.length <= NAMED ? { caption: seatName(p.seat) } : {}), mark: settles && i === plays.length - 1 }));
}

/** The same said for someone who does not see them. */
export const proofText = (shown: readonly Shown[]): string => list(shown.filter((s) => s.caption).map((s) => `${s.caption}: ${cardName(s.card)}`));

/* ---------- How it goes ---------- */

/** How hard the questions are just now, and how many in a row went well (or, below nothing, badly). */
export interface Progress {
  readonly level: Level;
  readonly row: number;
}
const UP = 3;
const DOWN = 2;

/** Harder after a few in a row that went well, easier after two that did not. The player is not told. */
export function stepLevel({ level, row }: Progress, well: boolean, least: Level = 1): Progress {
  const now = well ? Math.max(0, row) + 1 : Math.min(0, row) - 1;
  if (now >= UP) return { level: Math.min(3, level + 1) as Level, row: 0 };
  if (now <= -DOWN) return { level: Math.max(least, level - 1) as Level, row: 0 };
  return { level, row: now };
}

/** A lesson as it is remembered: the question that is up, and whether it has been answered once already. */
export interface LessonPlace extends Progress {
  readonly seed: number;
  /** The level the question that is up was made at: with the seed, all it takes to have it again. */
  readonly asked: Level;
  readonly answered: boolean;
}

/** At level 1 a hand has hardly ever run out of trump: the memory game starts above it. */
export const MEMORY_FROM: Level = 2;

export interface MemoryPlace extends Progress {
  /** The hand that is up: round `n` of `run`. */
  readonly run: number;
  readonly n: number;
  /** How each question of it answered so far went. */
  readonly marks: readonly boolean[];
  /** Questions right in a row, over the hands. */
  readonly right: number;
  readonly best: number;
  /** The best there was when this hand began. */
  readonly before: number;
}

export const newLesson = (seed: number): LessonPlace => ({ level: 1, row: 0, seed, asked: 1, answered: false });
export const newMemory = (run: number): MemoryPlace => ({ level: MEMORY_FROM, row: 0, run, n: 0, marks: [], right: 0, best: 0, before: 0 });

/** After an answer. Only the first one to a question counts for anything. */
export const answerLesson = (place: LessonPlace, right: boolean): LessonPlace => (place.answered ? place : { ...place, ...stepLevel(place, right), answered: true });
export function answerMemory(place: MemoryPlace, right: boolean): MemoryPlace {
  const row = right ? place.right + 1 : 0;
  return { ...place, marks: [...place.marks, right], right: row, best: Math.max(place.best, row) };
}
/** On to the next hand: harder after a few without a mistake, easier after two with no more than half right. */
export function nextRound(place: MemoryPlace): MemoryPlace {
  const right = place.marks.filter(Boolean).length;
  const step = right === place.marks.length ? stepLevel(place, true, MEMORY_FROM) : right * 2 <= place.marks.length ? stepLevel(place, false, MEMORY_FROM) : { level: place.level, row: 0 };
  return { ...place, ...step, n: place.n + 1, marks: [], before: place.best };
}

/** How a hand of the memory game went: "You got 3 of 4", and the run. */
export function memoryText({ marks, right, best, before }: MemoryPlace): { title: string; text: string; fine: boolean } {
  const got = marks.filter(Boolean).length;
  const all = got === marks.length;
  const record = best > before;
  const text =
    best === 0 ? "" : record && best > 1 ? `Your best yet: ${best} right in a row.` : right > 1 ? `${right} right in a row. Your best is ${best}.` : `Your best is ${best} right in a row.`;
  // The first few of all are always the best so far: that alone is nothing to celebrate.
  return { title: `You got ${got} of ${marks.length}`, text, fine: all || (record && before > 0) };
}

