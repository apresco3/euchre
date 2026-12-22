import type { Grade } from "../analysis/analyze";
import type { HandState } from "../engine/hand";
import type { Earlier, EarlierHand, Skip, SkipKind } from "../game/skip";
import { earlierHands } from "../game/skip";
import { SEAT_NAMES, SUIT_NAMES, el, playerIsYou, suitSpan } from "./hud";

/** The words for skipped hands (game/skip.ts): the line after one, and the list of hands to start from. */

/** The grades the list shows (your worst in a hand, when it was an Inaccuracy or worse). Kept here so the table's first download doesn't take the analysis with it. */
const GRADE_WORDS: Partial<Record<Grade, string>> = { inaccuracy: "Inaccuracy", mistake: "Mistake", blunder: "Blunder" };

/** "West alone, 4 points": who named trump and how it came out, as short as it can be said. */
export function skipResult(hand: HandState): string {
  const result = hand.result;
  if (!result || result.kind !== "played") return "thrown in";
  const who = hand.maker === 0 && playerIsYou() ? "You" : SEAT_NAMES[hand.maker!]!;
  const points = `${result.points} ${result.points === 1 ? "point" : "points"}`;
  return `${who}${result.alone ? " alone" : " called"}, ${result.scoringTeam !== result.makers ? "euchred" : points}`;
}

/** "Hand 2, as last time: West alone, 4 points · 0–6": the line a skipped hand leaves, with the score after it. */
export function skipLine(handNumber: number, hand: HandState, scores: readonly number[], how: SkipKind): string {
  return `Hand ${handNumber}, ${how === "same" ? "as last time" : "finished for you"}: ${skipResult(hand)} · ${scores[0]}–${scores[1]}`;
}

/** Under the result of a game that is practice: why it isn't counted. */
export function practiceNote(skipped: readonly Skip[]): string {
  const tried = skipped.find((s) => s.how === "retry");
  const n = skipped.filter((s) => s.how === "same" || s.how === "bot").length;
  const why = tried ? `you carried on from hand ${tried.hand} of an earlier game` : n === 0 ? "you went back and played a hand again" : `${n === 1 ? "1 hand was" : `${n} hands were`} skipped`;
  return `Practice: ${why}, so this game isn't kept in Stats or counted for your rating, badges or goals.`;
}

/** What the review says on a hand that was skipped. */
export function skippedNote(skip: { readonly from: number; readonly how: Skip["how"] }): string {
  if (skip.how === "redo") return "You went back and played this hand again: this is the last go";
  if (skip.how === "retry") return "Played on from a moment of the earlier game: your moves from there are graded";
  const how = skip.how === "same" ? "played as last time" : "finished by a bot in your seat";
  return skip.from > 0 ? `Skipped part-way: the rest was ${how}` : `Skipped: ${how}`;
}

/** One row of the list: the hand's number and the score when it was dealt, who called what, how it came out, your worst grade. */
function handRow(row: EarlierHand, pick: (hand: number) => void): HTMLButtonElement {
  const button = el("button", "hand-pick");
  button.type = "button";
  const end = row.end;
  const called = el("span", "hand-pick-call");
  if (end.trump !== null && end.maker !== null) {
    const who = end.maker === 0 && playerIsYou() ? "You" : SEAT_NAMES[end.maker]!;
    called.append(`${who} `, suitSpan(end.trump), end.alone ? " alone" : "");
    called.setAttribute("aria-label", `${who} called ${SUIT_NAMES[end.trump].toLowerCase()}${end.alone ? " alone" : ""}`);
  }
  const result = end.result;
  let how = "";
  if (result?.kind === "played") {
    const ours = result.scoringTeam === 0;
    how = `${result.scoringTeam !== result.makers ? "Euchre · " : ""}${ours ? "you" : "they"} +${result.points}`;
  } else if (end.phase !== "done") how = "not finished";
  const grade = el("span", `hand-pick-grade${row.grade ? ` grade-${row.grade}` : ""}`, row.grade ? (GRADE_WORDS[row.grade] ?? "") : "");
  // Who called and how it came out: two columns of the table where it has the width, one line under the hand's number on a phone.
  const went = el("span", "hand-pick-how");
  went.append(called, el("span", "hand-pick-result", how));
  button.append(el("span", "hand-pick-number", `Hand ${row.hand}`), el("span", "hand-pick-score", `${row.scores[0]}–${row.scores[1]}`), went, grade);
  button.addEventListener("click", () => pick(row.hand));
  return button;
}

/**
 * The hands of the earlier game, to pick the one to start from: a block for a dialog (Hud.showPanel).
 * `pick` is called with the hand's number.
 */
export function handPicker(earlier: Earlier, pick: (hand: number) => void): HTMLDivElement {
  const list = el("div", "hand-picks");
  list.setAttribute("role", "group");
  list.setAttribute("aria-label", "Hands of the earlier game");
  const head = el("div", "hand-pick hand-pick-head");
  head.setAttribute("aria-hidden", "true");
  const went = el("span", "hand-pick-how");
  went.append(el("span", "", "Called"), el("span", "", "Result"));
  head.append(el("span", "", "Start at"), el("span", "", "Score"), went, el("span", "", ""));
  list.append(head, ...earlierHands(earlier).map((row) => handRow(row, pick)));
  return list;
}
