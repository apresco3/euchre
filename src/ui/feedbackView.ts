import "./feedbackView.css";
import type { Grade } from "../analysis/analyze";
import type { Action, HandState } from "../engine/hand";
import type { Graded, Tally } from "../game/feedback";
import { TALLIES, tallyOf } from "../game/feedback";
import type { Table3D } from "../table/scene";
import { cardKey } from "../engine/cards";
import { GRADE_COLORS, GRADE_GLYPHS } from "./grades";
import { type Hud, cardText, el, suitSpan } from "./hud";

/** What the table shows of feedback as you play (game/feedback.ts): the count under the score, the mark on a card just played, and the sheet behind the count. */

const SIGNS: Record<Tally, string> = { right: "★", miss: "?", blunder: "??", forced: "→" };
const COLORS: Record<Tally, string> = { right: GRADE_COLORS.best, miss: GRADE_COLORS.mistake, blunder: GRADE_COLORS.blunder, forced: GRADE_COLORS.forced };
const WORDS: Record<Tally, string> = { right: "right", miss: "missed", blunder: "blundered", forced: "forced" };
const NAMES: Record<Grade, string> = { great: "Great move", best: "Best", good: "Good", inaccuracy: "Small miss", mistake: "Miss", blunder: "Blunder", forced: "Forced" };

/** How long the grade stays up: longer when there is something to look at. */
const SAID_MS = { fine: 1700, slip: 4500 } as const;

const short = (action: Action): (string | Node)[] => {
  switch (action.type) {
    case "pass":
      return ["Pass"];
    case "orderUp":
      return [action.alone ? "Alone" : "Order up"];
    case "callTrump":
      return ["Call ", suitSpan(action.suit), ...(action.alone ? [" alone"] : [])];
    case "discard":
    case "play":
      return [cardText(action.card)];
  }
};

export class FeedbackView {
  readonly chip = el("button", "chip chip-btn feedback");
  private readonly live = el("div", "sr-only");
  private timer = 0;
  private markTimer = 0;
  private counts: Record<Tally, number> = { right: 0, miss: 0, blunder: 0, forced: 0 };

  constructor(
    hud: Hud,
    private readonly table: Table3D,
    onOpen: () => void,
  ) {
    this.chip.type = "button";
    this.chip.hidden = true;
    this.live.setAttribute("aria-live", "polite");
    this.chip.addEventListener("click", onOpen);
    hud.addChip(this.chip);
    hud.root.append(this.live);
  }

  /** Shows the count, or nothing. */
  show(counts: Record<Tally, number> | null): void {
    this.chip.hidden = counts === null;
    if (!counts) {
      this.quiet();
      return;
    }
    this.counts = counts;
    if (this.timer === 0) this.draw();
  }

  private draw(): void {
    this.chip.className = "chip chip-btn feedback";
    this.chip.style.removeProperty("--grade");
    this.chip.replaceChildren(
      ...TALLIES.map((t) => {
        const node = el("span", `feedback-tally${this.counts[t] === 0 ? " none" : ""}`);
        const sign = el("span", "feedback-sign", SIGNS[t]);
        sign.style.setProperty("--grade", COLORS[t]);
        sign.setAttribute("aria-hidden", "true");
        node.append(sign, String(this.counts[t]));
        return node;
      }),
    );
    this.chip.setAttribute("aria-label", `Your moves: ${TALLIES.map((t) => `${this.counts[t]} ${WORDS[t]}`).join(", ")}. Details`);
    this.chip.title = "How your moves have been. Tap for why";
  }

  /** Says how a move just made was, for a moment. `marked`: the card still lies in the trick, and wears the grade there. */
  say({ grade, action }: Graded, marked: number): void {
    const slip = tallyOf(grade) === "miss" || tallyOf(grade) === "blunder";
    window.clearTimeout(this.timer);
    this.chip.className = "chip chip-btn feedback";
    void this.chip.offsetWidth;
    this.chip.classList.add("said");
    this.chip.style.setProperty("--grade", GRADE_COLORS[grade]);
    this.chip.style.setProperty("--grade-ink", grade === "blunder" ? "#fff" : "#14181a");
    const sign = el("span", "feedback-sign", GRADE_GLYPHS[grade]);
    sign.setAttribute("aria-hidden", "true");
    const words = el("span");
    words.append(`${NAMES[grade]}: `, ...short(action), ...(slip ? [" · Why?"] : []));
    this.chip.replaceChildren(sign, words);
    this.chip.setAttribute("aria-label", `${words.textContent!.replace("\uFE0E", "")}`);
    this.live.textContent = `${NAMES[grade]}.`;
    this.timer = window.setTimeout(() => {
      this.timer = 0;
      this.draw();
    }, slip ? SAID_MS.slip : SAID_MS.fine);
    if (marked > 0 && action.type === "play") {
      window.clearTimeout(this.markTimer);
      this.table.setMarkers(new Map([[cardKey(action.card), { color: parseInt(GRADE_COLORS[grade].slice(1), 16), sign: GRADE_GLYPHS[grade], label: NAMES[grade] }]]));
      this.markTimer = window.setTimeout(() => this.unmark(), marked);
    }
  }

  /** Takes the mark off the table's cards. */
  unmark(): void {
    if (this.markTimer === 0) return;
    window.clearTimeout(this.markTimer);
    this.markTimer = 0;
    this.table.setMarkers(new Map());
  }

  private quiet(): void {
    window.clearTimeout(this.timer);
    this.timer = 0;
    this.unmark();
  }
}

/** The sheet behind the count: the numbers, and the latest slips with what was better and why. Resolves with "off" if feedback is to stop. */
export async function openFeedbackSheet(hud: Hud, counts: Record<Tally, number>, graded: readonly Graded[]): Promise<"back" | "off"> {
  const { actionLabel, insightOf } = await import("./review");
  const list = el("dl", "feedback-counts");
  for (const [t, name] of [["right", "Right"], ["miss", "Missed something better"], ["blunder", "Blunders"], ["forced", "Forced (only one choice)"]] as const) list.append(el("dt", "", name), el("dd", "", String(counts[t])));
  const slips = graded.filter((g) => tallyOf(g.grade) === "miss" || tallyOf(g.grade) === "blunder").reverse();
  const told = slips.filter((g) => g.review).slice(0, 3);
  const blocks = told.map(({ review, grade, hand }) => {
    const d = review!;
    const block = el("div", "feedback-slip");
    block.style.setProperty("--grade", GRADE_COLORS[grade]);
    const head = el("div", "feedback-slip-head");
    head.append(...actionLabel(d.chosen, d.before), ". Better: ", ...actionLabel(d.best, d.before), ".");
    const why = insightOf(d, d.chosen);
    block.append(el("div", "feedback-slip-where", `Hand ${hand}, ${place(d.before)}`), head);
    if (why) block.append(el("div", "", why));
    return block;
  });
  const lines: (string | Node)[] = [list, ...blocks];
  if (slips.length === 0) lines.push("Nothing missed so far.");
  else if (slips.length > told.length) lines.push("The review after the game goes through every move.");
  lines.push(el("p", "feedback-slip-where", "Moves are judged only on what you could know at the time. Close calls count as right."));
  const choice = await hud.showPanel("Your moves so far", lines, [{ id: "back", label: "Back to the game", primary: true }, { id: "off", label: "Turn this off", minor: true }], { escapeId: "back" });
  return choice === "off" ? "off" : "back";
}

const place = (s: HandState): string => (s.phase === "bid1" ? "first round of bidding" : s.phase === "bid2" ? "second round of bidding" : s.phase === "discard" ? "your discard" : `trick ${s.tricks.length + 1}`);
