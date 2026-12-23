import { type Lesson, type Level, type Opening, type Question, YOU } from "../lessons/types";
import { type PickQuestion, markCard, markSuits, rankName } from "../lessons/picks";
import { LESSON_NAMES, ROUND_NAME } from "../lessons/words";
import { type LessonPlace, type MemoryPlace, type Shown, newLesson, newMemory } from "../simple/lesson";
import { unpackLesson, unpackMemory } from "../simple/save";
import { RANKS, type Rank, SUITS, type Suit } from "../engine/cards";

/**
 * The lessons at the game's own table, apart from the page (ui/lesson.ts draws them): which there are, what
 * is kept of each on this device, and an answer that is put together. The questions, the answers and the
 * words are those of src/lessons and the simple page (src/simple/lesson.ts); only the two opponents are
 * called what they are called here.
 */

/** Count trump is a screen of its own (ui/count.ts); the rest are played here. */
export const TABLE_LESSONS = ["suits", "boss", "turned", "memory"] as const;
export type TableLesson = (typeof TABLE_LESSONS)[number];

export const TITLES: Record<TableLesson, string> = { suits: LESSON_NAMES.suits, boss: LESSON_NAMES.boss, turned: LESSON_NAMES.turned, memory: ROUND_NAME };

/** The line under each on the Practice sheet. */
export const NOTES: Record<"count" | TableLesson, string> = {
  count: "Watch the first tricks of a hand you called. Could anyone still have trump?",
  suits: "Which suits have gone around, and who is out of one?",
  boss: "What is the highest card left in a suit?",
  turned: "Which card was it, and who has it now?",
  memory: "Watch one hand, then answer four questions about it",
};

/** The words of the lessons name the seats Left and Right; at this table they are West and East (SEAT_NAMES). */
export const atTable = (text: string, names: readonly string[]): string => text.replace(/\bLeft\b/g, names[1]!).replace(/\bRight\b/g, names[3]!);

/** Whether the question is of the turned-up card: then nothing on the table may tell who dealt or called. */
export const aboutTurned = (question: Question | PickQuestion): boolean => ("pick" in question ? question.pick.type === "card" : question.ask.type === "whichTurned" || question.ask.type === "whatHappened");

/** "West called spades", and whether alone. */
export const calledText = ({ caller, trump, alone }: Opening, names: readonly string[]): string => `${caller === YOU ? "You" : names[caller]} called ${trump}${alone ? ", going alone" : ""}.`;

/* ---------- An answer put together ---------- */

export type Choice = { readonly suit: Suit } | { readonly rank: Rank };

/** A card by its suit and its value, or any number of the four suits. */
export class Built {
  readonly choices: readonly Choice[];
  /** One card, not a number of suits. */
  readonly one: boolean;
  private readonly suits = new Set<Suit>();
  private rank: Rank | null = null;

  constructor(private readonly question: PickQuestion) {
    this.one = question.pick.type === "card";
    this.choices = [...SUITS.map((suit) => ({ suit })), ...(this.one ? [...RANKS].reverse().map((rank) => ({ rank })) : [])];
  }

  get ready(): boolean {
    return this.suits.size > 0 && (!this.one || this.rank !== null);
  }

  has = (c: Choice): boolean => ("rank" in c ? this.rank === c.rank : this.suits.has(c.suit));

  pick(c: Choice): void {
    if ("rank" in c) this.rank = c.rank;
    else if (this.one) {
      this.suits.clear();
      this.suits.add(c.suit);
    } else if (!this.suits.delete(c.suit)) this.suits.add(c.suit);
  }

  label = (c: Choice): string => ("rank" in c ? rankName(c.rank) : c.suit);

  mark(): { readonly right: boolean; readonly text: string; readonly shown: Shown[] } {
    const { pick } = this.question;
    if (pick.type === "card") return { ...markCard(this.question, { suit: [...this.suits][0]!, rank: this.rank! }), shown: [{ card: pick.card, mark: true }] };
    const marked = markSuits(this.question, [...this.suits]);
    return { right: marked.right, text: marked.text, shown: pick.starts.map(({ card, suit, trick }) => ({ card, caption: `Trick ${trick + 1}`, mark: marked.missed.includes(suit) })) };
  }
}

/* ---------- What is kept ---------- */

const KEY = "euchre.lessons";
const VERSION = 1;

export interface Kept {
  /** The lessons whose explanation has been gone through. */
  readonly seen: readonly TableLesson[];
  readonly at: Partial<Record<Lesson, LessonPlace>>;
  readonly memory: MemoryPlace | null;
}

const NOTHING: Kept = { seen: [], at: {}, memory: null };

export function parseLessons(text: string | null): Kept {
  try {
    const raw = JSON.parse(text ?? "null") as { v?: unknown; seen?: unknown; at?: Record<string, unknown>; memory?: unknown } | null;
    if (raw?.v !== VERSION) return NOTHING;
    const at: Partial<Record<Lesson, LessonPlace>> = {};
    for (const name of ["suits", "boss", "turned"] as const) {
      const place = unpackLesson(JSON.stringify(raw.at?.[name] ?? null));
      if (place) at[name] = place;
    }
    return { seen: TABLE_LESSONS.filter((l) => Array.isArray(raw.seen) && raw.seen.includes(l)), at, memory: unpackMemory(JSON.stringify(raw.memory ?? null)) };
  } catch {
    return NOTHING;
  }
}

export function loadLessons(): Kept {
  try {
    return parseLessons(localStorage.getItem(KEY));
  } catch {
    return NOTHING;
  }
}

export function saveLessons(change: Partial<Kept>): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ v: VERSION, ...loadLessons(), ...change }));
  } catch {
    // Storage unavailable: the lesson goes on, and starts at the beginning next time.
  }
}

const seed = (): number => crypto.getRandomValues(new Uint32Array(1))[0]!;
export const lessonAt = (name: Exclude<TableLesson, "memory">): LessonPlace => loadLessons().at[name] ?? newLesson(seed());
export const memoryAt = (): MemoryPlace => loadLessons().memory ?? newMemory(seed());

/** On to another question, made at the level the answers so far have led to. */
export const nextLesson = (at: LessonPlace): LessonPlace => ({ ...at, seed: (at.seed + 1) >>> 0, asked: at.level as Level, answered: false });
