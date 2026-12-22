import type { Suit } from "../engine/cards";
import type { Place } from "../lab/position";
import type { RuleSplit, SettleAnswer, SettleFigures, SettleGap, SettleGroup, SettleHandAnswer, SettleRuleAnswer, Sure } from "../settle/types";
import { type Draft, type GridCellView, PLACES, cardShort, count, discarding, gridFace, midSentence, percent, placeRole, placeShort, signed } from "./labModel";

/**
 * What "Settle it" says, worked out apart from the screen (settle.ts), as labModel.ts is for the Hand
 * lab: the order of the questions, a hand's situation in words, and every figure and the sentence round
 * it. The questions and answers themselves are in src/settle; nothing here knows any one of them.
 */

// The list

export interface QuestionGroup {
  readonly name: SettleGroup;
  readonly answers: readonly SettleAnswer[];
}

/** The questions by group; groups and questions in the order they were written. */
export function questionGroups(answers: readonly SettleAnswer[]): QuestionGroup[] {
  const groups = new Map<SettleGroup, SettleAnswer[]>();
  for (const a of answers) groups.set(a.group, [...(groups.get(a.group) ?? []), a]);
  return [...groups].map(([name, list]) => ({ name, answers: list }));
}

/** The questions in the order the list shows them, for the way from one answer to the next. */
export const inListOrder = (answers: readonly SettleAnswer[]): SettleAnswer[] => questionGroups(answers).flatMap((g) => g.answers);

const SURE: Record<Sure, string> = { clear: "Clear", lean: "Small edge", close: "Too close to call" };
export const sureText = (sure: Sure): string => SURE[sure];

/** The fragment of an answer's link, or of the list's. */
export const settleHash = (id: string | null): string => (id === null ? "#settle" : `#settle=${encodeURIComponent(id)}`);

// The hand

/** "S1", "S1 and S2", "S1, S2 and S3". */
const listed = (names: readonly string[]): string => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

/** "You're S1, first to act." */
export function seatText(place: Place): string {
  return `You're ${placeShort(place)}, ${place === 1 || place === 3 ? "" : "the "}${placeRole(place)}.`;
}

/** Another player by their place and what they are to you: "S3, your partner,". */
function player(place: Place, you: Place): string {
  if (place === you) return "You";
  const partner = (place - you + 4) % 4 === 2;
  const who = partner && place === 4 ? "the dealer and your partner" : partner ? "your partner" : place === 4 ? "the dealer" : "";
  return placeShort(place) + (who ? `, ${who},` : "");
}

/** What has happened so far, in a sentence or three: the bidding, then what is asked of you. */
export function biddingText(draft: Draft): string {
  const up = draft.upcard ? cardShort(draft.upcard) : "card";
  const before = listed(PLACES.slice(0, draft.place - 1).map(placeShort));
  const down = `Everyone passed and the ${up} was turned down.`;
  const { call } = draft;
  if (!call) {
    if (draft.round === 2) return down + (before ? ` In round 2, ${before} passed again.` : " Round 2 starts with you.");
    return draft.place === 1 ? "Nobody has bid yet." : draft.place === 4 ? "Everyone else passed." : `${before} passed.`;
  }
  const alone = call.alone ? ", alone" : "";
  const what = call.suit === "up" ? (call.by === 4 ? `picked up the ${up}` : `ordered up the ${up}`) : `called ${call.suit}`;
  const next = discarding(draft) ? "You have a card to throw away." : draft.played.length === 0 && draft.place === 1 ? "You lead." : "It's your turn to play.";
  return `${call.suit === "up" ? "" : `${down} `}${player(call.by, draft.place)} ${what}${alone}. ${next}`;
}

/** "You have 9, they have 6." Your score is first, always. */
export function scoreText(score: readonly [number, number]): string {
  return score[0] === 0 && score[1] === 0 ? "The score is 0–0." : `You have ${score[0]}, they have ${score[1]}.`;
}

export const situation = (draft: Draft): string => [seatText(draft.place), biddingText(draft), scoreText(draft.score)].join(" ");

/** The turned-up card's caption. */
export function upcardLabel(draft: Draft): string {
  if (draft.call) return draft.call.suit !== "up" ? "Turned down" : draft.call.by === 4 ? "Picked up" : "Ordered up";
  return draft.round === 2 ? "Turned down" : "Turned up";
}

// The figures

const SUIT_LABEL = /^(Spades|Hearts|Clubs|Diamonds)( alone)?$/;
/** An option as the screen names it: a dealer picks up rather than orders, and a suit is called. */
export function optionLabel(label: string, place: Place): string {
  if (place === 4) return label.replace(/^Order it up/, "Pick it up");
  const suit = SUIT_LABEL.exec(label);
  return suit ? `Call ${suit[1]!.toLowerCase() as Suit}${suit[2] ?? ""}` : label;
}

/** A gap in points smaller than this is about even, whatever its error (README, "Debated hands"). */
const EVEN_POINTS = 0.05;

export interface OptionLine {
  readonly name: string;
  readonly points: string;
  readonly error: string;
  readonly win: string;
  /** What marks the best option: "best"; "just ahead" where the lead is no real one; "" for the others. */
  readonly tag: string;
}

/** The options of a hand, most points first. */
export function optionLines(answer: SettleHandAnswer, figures: SettleFigures): OptionLine[] {
  const sorted = [...figures.options].sort((a, b) => b.points - a.points || b.win - a.win);
  const lead = sorted.length > 1 ? sorted[0]!.points - sorted[1]!.points : Infinity;
  const slim = answer.sure === "close" || lead < EVEN_POINTS;
  return sorted.map((o, i) => ({
    name: optionLabel(o.label, answer.draft.place),
    points: signed(o.points),
    error: `±${o.error.toFixed(2)}`,
    win: percent(o.win),
    tag: i > 0 || sorted.length < 2 ? "" : slim ? "just ahead" : "best",
  }));
}

export interface ScoreLine {
  readonly score: string;
  /** "order it up wins 13.4 more games in 100", "too close to call". */
  readonly says: string;
  readonly error: string;
  readonly tone: GridCellView["tone"];
  /** The score of the hand asked about. */
  readonly here: boolean;
  readonly spoken: string;
}

/** A hand run score by score: which option wins more games at each. */
export function scoreLines(answer: SettleHandAnswer, figures: SettleFigures): ScoreLine[] {
  const [first, second] = figures.pair.map((label) => midSentence(optionLabel(label, answer.draft.place))) as [string, string];
  return (figures.at ?? []).map(({ score, win, error }) => {
    // As the lab calls it: better only when the 95% range clears zero, and never on less than one game in 100.
    const tone = Math.abs(win) < Math.max(1, 1.96 * error) ? "close" : win > 0 ? "first" : "second";
    const says = tone === "close" ? "too close to call" : `${tone === "first" ? first : second} wins ${Math.abs(win).toFixed(1)} more games in 100`;
    const at = `${score[0]}–${score[1]}`;
    const here = score[0] === answer.draft.score[0] && score[1] === answer.draft.score[1];
    return { score: at, says, error: `±${error.toFixed(1)}`, tone, here, spoken: `At ${at}: ${says}` };
  });
}

export type GridFaceView = Pick<GridCellView, "us" | "them" | "text" | "tone" | "strength" | "spoken">;
export interface SettleGrid {
  readonly first: string;
  readonly second: string;
  readonly cells: readonly (readonly GridFaceView[])[];
}

/** The score grid from its stored figures, as the lab draws one; null for a hand without. */
export function settleGrid(answer: SettleHandAnswer, figures: SettleFigures): SettleGrid | null {
  const { grid } = figures;
  if (!grid) return null;
  const [first, second] = figures.pair.map((label) => optionLabel(label, answer.draft.place)) as [string, string];
  const cells = grid.gap.map((row, us) =>
    row.map((gap, them): GridFaceView => {
      const verdict = grid.verdict[us]?.[them];
      const tone = verdict === "F" ? "first" : verdict === "S" ? "second" : "close";
      const says = tone === "close" ? "too close to call" : `${midSentence(tone === "first" ? first : second)} wins ${Math.abs(gap).toFixed(1)} more games in 100`;
      return { us, them, tone, ...gridFace(tone, gap), spoken: `You ${us}, they ${them}: ${says}` };
    }),
  );
  return { first, second, cells };
}

const sideOf = (gap: SettleGap): -1 | 0 | 1 => (Math.abs(gap.points) < EVEN_POINTS ? 0 : gap.points > 0 ? 1 : -1);

/** Whether the choice comes out the same way at other tables, in a sentence or two. */
export function tablesText(answer: SettleHandAnswer, figures: SettleFigures): string {
  const [first, second] = figures.pair.map((label) => midSentence(optionLabel(label, answer.draft.place))) as [string, string];
  const { tables } = figures;
  const mine = sideOf(figures.gap);
  const odd = ([["with Strong bots", tables.strong], ["with Casual bots", tables.casual]] as const).filter(([, gap]) => sideOf(gap) !== mine);
  const says = (gap: SettleGap): string => {
    const side = sideOf(gap);
    return side === 0 ? `${first} and ${second} come out about even` : `${side > 0 ? first : second} comes out ahead by ${Math.abs(gap.points).toFixed(2)} points a hand`;
  };
  if (odd.length === 0) return mine === 0 ? "With Strong or Casual bots it's about even too." : "Tables of Strong and of Casual bots agree.";
  const agrees = odd.length === 1 ? ` A table of ${odd[0]![1] === tables.strong ? "Casual" : "Strong"} bots agrees.` : "";
  return odd.map(([where, gap]) => `${where.replace(/^w/, "W")}, ${says(gap)}.`).join(" ") + agrees;
}

/** One line on how it was found. */
export function foundText(answer: SettleHandAnswer, figures: SettleFigures): string {
  const how = `Every option was played out on the same ${count(figures.deals)} deals of the cards you can't see, with Expert bots in all four seats.`;
  const tables = tablesText(answer, figures);
  return figures.at ? `${how} On points at 0–0: ${midSentence(tables)}` : `${how} ${tables}`;
}
export const ruleFoundText = (answer: SettleRuleAnswer): string => `${count(answer.hands)} different hands tried, with Expert bots in all four seats.`;

/** "Better on 46%, about the same on 43%, worse on 11%"; a share of nothing is left out. */
export function splitText(split: RuleSplit): string {
  const parts = [split.better > 0 ? `better on ${split.better}%` : "", split.same > 0 ? `about the same on ${split.same}%` : "", split.worse > 0 ? `worse on ${split.worse}%` : ""].filter(Boolean);
  return parts.join(", ").replace(/^./, (c) => c.toUpperCase());
}

/** What the lab will do with the hand, beside the button that opens it there. */
export function labNote(figures: SettleFigures | undefined): string {
  return figures?.at
    ? "It runs with Everyone plays to the score turned on, as it was here. Its figures can differ a little from these."
    : "It runs the hand again, so its figures can differ a little from these. Change a card or the score and run it again.";
}
