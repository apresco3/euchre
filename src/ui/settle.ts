import "./lab.css";
import "./settle.css";
import type { Card } from "../engine/cards";
import { encodePosition } from "../lab/index";
import { ANSWERS, FIGURES, answerById } from "../settle/answers";
import type { SettleAnswer, SettleFigures, SettleHandAnswer, SettleRuleAnswer, Sure } from "../settle/types";
import { el, miniCard } from "./hud";
import type { LabStart } from "./lab";
import { button, closeButton, copyLink, focusCell, inertBehind, scoreGrid, upButton } from "./labParts";
import { draftPosition, midSentence } from "./labModel";
import { foundText, inListOrder, labNote, optionLines, questionGroups, ruleFoundText, scoreLines, settleGrid, settleHash, situation, splitText, sureText, upcardLabel } from "./settleModel";

/**
 * "Settle it": hands and rules euchre players argue about, each with its answer and the figures behind
 * it. One page over the table, built as the Hand lab is (labParts.ts, lab.css): a list of questions, and
 * an answer. The questions, the words and the figures are in src/settle; how they are said is worked
 * out in settleModel.ts. Nothing is played out here: a hand can be taken to the lab for that.
 */

/** Whether the online part, which takes the messages, is built in. */
declare const __ONLINE__: boolean;

/** An answer as it was left for the lab, to come back to. */
interface SettlePlace {
  readonly id: string;
  readonly gridOpen: boolean;
  readonly cell: readonly [number, number] | null;
  readonly scroll: readonly number[];
}

export interface SettleStart {
  /** An answer to open on; one that isn't there opens the list. */
  readonly id?: string;
  /** Back from the lab. */
  readonly at?: SettlePlace;
}

export interface SettleOutcome {
  /** Left by the way one level up from the list. */
  readonly back: boolean;
  /** Left for the Hand lab: what to open it on, and where to come back to. */
  readonly lab?: { readonly start: LabStart; readonly at: SettlePlace };
}

export interface SettleHost {
  /** Where the page was opened from, when that is a place to go back to ("Menu", "the Hand lab"). */
  readonly backLabel?: string;
}

const ORDER = inListOrder(ANSWERS);
const GONE = "That question isn't here. These are the ones that are.";

function heading(level: "h3" | "h4", text: string): HTMLHeadingElement {
  return el(level, "lab-h", text);
}

/** How sure an answer is: a mark and always the words. */
function sureMark(sure: Sure): HTMLElement {
  return el("span", `settle-sure settle-sure-${sure}`, sureText(sure));
}

function cards(list: readonly Card[], className: string): HTMLElement {
  const row = el("span", className);
  row.append(...list.map((card) => miniCard(card)));
  return row;
}

class SettleView {
  private readonly root = el("div", "lab settle");
  private readonly header = el("header", "lab-header");
  private readonly body = el("div", "lab-body");
  private readonly footer = el("footer", "lab-footer settle-footer");
  private readonly uncover: () => void;
  private readonly focusBefore = document.activeElement;
  /** The answer on show, or null for the list. */
  private shown: SettleAnswer | null = null;
  private gridOpen = false;
  private cell: readonly [number, number] | null = null;
  private listScroll = 0;
  private closed = false;

  private readonly keys = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      return this.up();
    }
    if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.defaultPrevented) return;
    const from = e.target instanceof Element ? e.target : null;
    if (this.shown) {
      if ((e.key !== "ArrowLeft" && e.key !== "ArrowRight") || from?.closest("table, input")) return;
      const next = this.beside(e.key === "ArrowRight" ? 1 : -1);
      if (next) this.show(next);
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const rows = [...this.body.querySelectorAll<HTMLElement>(".settle-row")];
      const at = rows.findIndex((row) => row === from);
      const to = at < 0 ? 0 : at + (e.key === "ArrowDown" ? 1 : -1);
      if (!rows[to]) return;
      e.preventDefault();
      rows[to].focus();
    }
  };

  constructor(
    private readonly host: SettleHost,
    start: SettleStart,
    private readonly done: (outcome: SettleOutcome) => void,
  ) {
    this.root.setAttribute("role", "dialog");
    this.root.setAttribute("aria-modal", "true");
    this.root.setAttribute("aria-labelledby", "settle-title");
    this.root.append(this.header, this.body, this.footer);
    document.body.append(this.root);
    this.uncover = inertBehind(this.root);
    window.addEventListener("keydown", this.keys);
    const id = start.at?.id ?? start.id;
    const answer = id ? answerById(id) : undefined;
    if (answer) this.show(answer, start.at);
    else this.list(id ? GONE : "");
  }

  /** The window changed size: the page lays itself out. */
  relayout(): void {}

  // Getting around

  private beside(step: 1 | -1): SettleAnswer | undefined {
    return this.shown ? ORDER[ORDER.indexOf(this.shown) + step] : undefined;
  }

  /** One level up: from an answer to the list, from the list to where the page was opened. */
  private up(): void {
    if (this.shown) {
      const id = this.shown.id;
      this.list();
      const row = this.body.querySelector<HTMLElement>(`[data-k="q-${CSS.escape(id)}"]`);
      row?.focus({ preventScroll: true });
      // Next and Previous may have gone past what was in view.
      row?.scrollIntoView({ block: "nearest" });
    } else this.close(this.host.backLabel !== undefined);
  }

  /** The address bar holds the answer on show, so the page can be bookmarked or sent as it is. */
  private address(hash: string): void {
    try {
      history.replaceState(null, "", location.pathname + location.search + hash);
    } catch {
      // The address stays as it is.
    }
  }

  private close(back: boolean, lab?: SettleOutcome["lab"]): void {
    if (this.closed) return;
    this.closed = true;
    window.removeEventListener("keydown", this.keys);
    this.uncover();
    this.root.remove();
    if (/^#settle\b/.test(location.hash)) this.address("");
    if (!lab && this.focusBefore instanceof HTMLElement && this.focusBefore.isConnected) this.focusBefore.focus();
    this.done({ back, ...(lab ? { lab } : {}) });
  }

  private frame(up: string | undefined, listing: boolean): HTMLElement {
    this.root.classList.toggle("settle-listing", listing);
    const title = el("h2", "lab-title", "Settle it");
    title.id = "settle-title";
    title.tabIndex = -1;
    const out = closeButton("the table", () => this.close(false));
    this.header.replaceChildren(...(up ? [upButton(up, () => this.up())] : []), title, out);
    return title;
  }

  // The list

  private list(notice = ""): void {
    this.shown = null;
    const title = this.frame(this.host.backLabel, true);
    const page = el("div", "settle-list");
    page.append(el("p", "settle-intro", "Hands and rules players argue about, settled by playing them out."));
    if (notice) {
      const note = el("p", "lab-notice", notice);
      note.setAttribute("role", "status");
      page.append(note);
    }
    const groups = el("div", "settle-groups");
    for (const group of questionGroups(ANSWERS)) {
      const box = el("section", "settle-group");
      const name = heading("h3", group.name);
      name.id = `settle-g-${group.name.toLowerCase().replace(/\W+/g, "-")}`;
      box.setAttribute("aria-labelledby", name.id);
      const list = el("ul", "settle-rows");
      for (const answer of group.answers) {
        const li = el("li");
        li.append(this.row(answer));
        list.append(li);
      }
      box.append(name, list);
      groups.append(box);
    }
    page.append(groups);
    this.body.replaceChildren(page);
    this.footer.hidden = true;
    this.body.scrollTop = this.listScroll;
    this.address(settleHash(null));
    title.focus({ preventScroll: true });
  }

  private row(answer: SettleAnswer): HTMLElement {
    const row = button("settle-row", [el("span", "settle-row-q", answer.question)], () => {
      this.listScroll = this.body.scrollTop;
      this.show(answer);
    }, `q-${answer.id}`);
    if (answer.kind === "hand") {
      const hand = el("span", "settle-row-hand");
      hand.append(cards(answer.draft.hand, "settle-minis"));
      if (answer.draft.upcard) hand.append(el("span", "settle-row-up", upcardLabel(answer.draft)), cards([answer.draft.upcard], "settle-minis"));
      // Said in full on the answer itself; five cards a row would drown the questions here.
      hand.setAttribute("aria-hidden", "true");
      row.append(hand);
    }
    const said = el("span", "settle-row-a");
    said.append(sureMark(answer.sure), " ", el("span", "settle-row-short", answer.answer));
    row.append(said);
    return row;
  }

  // An answer

  private show(answer: SettleAnswer, at?: SettlePlace): void {
    this.shown = answer;
    this.gridOpen = at?.gridOpen ?? false;
    this.cell = at?.cell ?? null;
    this.frame("all questions", false);
    const figures = answer.kind === "hand" ? FIGURES[answer.id] : undefined;

    const question = el("h3", "settle-q", answer.question);
    question.tabIndex = -1;
    const left = el("section", "lab-setup");
    left.setAttribute("aria-label", "The answer");
    left.append(question);
    if (answer.kind === "hand") left.append(this.hand(answer));
    const card = el("div", `lab-answer${answer.sure === "close" ? " lab-answer-close" : ""}`);
    card.append(sureMark(answer.sure), el("p", "settle-a", answer.answer), el("p", "settle-why", answer.why));
    left.append(card);
    if (__ONLINE__) left.append(button("link-btn settle-disagree", "Disagree? Tell us", () => void this.disagree(answer), "disagree"));
    if (answer.turns.length > 0) {
      const turns = el("div", "lab-block");
      const list = el("ul", "settle-turns");
      list.append(...answer.turns.map((text) => el("li", "", text)));
      turns.append(heading("h4", "When it changes"), list);
      left.append(turns);
    }

    const right = el("section", "lab-results");
    right.setAttribute("aria-label", "The figures");
    if (answer.kind === "rule") right.append(this.splits(answer));
    else if (figures) right.append(...this.figures(answer, figures));
    right.append(...this.onward(answer, figures));

    const cols = el("div", "lab-cols");
    cols.append(left, right);
    this.body.replaceChildren(cols);
    this.body.scrollTop = 0;
    this.drawFooter();
    this.address(settleHash(answer.id));
    if (!at) return question.focus({ preventScroll: true });
    this.scrollers().forEach((node, i) => (node.scrollTop = at.scroll[i] ?? 0));
    (this.body.querySelector<HTMLElement>('[data-k="lab"]') ?? question).focus({ preventScroll: true });
  }

  /** What scrolls: the page on a phone, each column where they are side by side. */
  private scrollers(): HTMLElement[] {
    return [this.body, ...this.body.querySelectorAll<HTMLElement>(".lab-setup, .lab-results")];
  }

  private hand(answer: SettleHandAnswer): HTMLElement {
    const { draft } = answer;
    const box = el("div", "settle-hand");
    const slots = el("div", "settle-slots");
    const slot = (name: string, list: readonly Card[]) => {
      const part = el("div", "settle-slot");
      const row = cards(list, "settle-cards");
      row.setAttribute("role", "group");
      row.setAttribute("aria-label", name);
      part.append(el("span", "settle-slot-name", name), row);
      return part;
    };
    slots.append(slot("Your hand", draft.hand));
    if (draft.upcard) slots.append(slot(upcardLabel(draft), [draft.upcard]));
    box.append(slots, el("p", "settle-situation", situation(draft)));
    return box;
  }

  private figures(answer: SettleHandAnswer, figures: SettleFigures): HTMLElement[] {
    const out: HTMLElement[] = [];
    if (figures.at) {
      const box = el("div", "lab-block");
      box.append(heading("h4", "What decides it: the score"), el("p", "lab-small settle-lead", "With everyone playing to the score, how many more games in 100 your side wins. These figures decide it, not the points below."));
      const list = el("ul", "settle-scores");
      for (const line of scoreLines(answer, figures)) {
        const li = el("li", `settle-score ${line.tone}${line.here ? " here" : ""}`);
        const text = el("span", "settle-score-text");
        text.append(el("strong", "", `At ${line.score}:`), ` ${line.says}`);
        if (line.here) text.append(" ", el("span", "lab-tag", "this hand"));
        li.append(text, " ", el("span", "lab-err", line.error));
        list.append(li);
      }
      box.append(list);
      out.push(box);
    }

    const box = el("div", "lab-block");
    box.append(heading("h4", figures.at ? "For comparison: points at 0–0" : "The options"));
    const table = el("table", "lab-options");
    const thead = el("thead");
    const top = el("tr");
    const names: readonly (readonly [string, string])[] = [["Option", "lab-o-name"], ["Points a hand", "lab-o-num"], ["Wins from 0–0", "lab-o-num"]];
    for (const [text, cls] of names) {
      const th = el("th", cls, text);
      th.scope = "col";
      top.append(th);
    }
    thead.append(top);
    const tbody = el("tbody");
    for (const line of optionLines(answer, figures)) {
      const tr = el("tr");
      const name = el("th", "lab-o-name");
      name.scope = "row";
      name.append(el("span", "lab-o-title", line.name));
      if (line.tag) name.append(el("span", "lab-tag", figures.at ? `${line.tag} at 0–0` : line.tag));
      const points = el("td", "lab-o-num");
      points.append(el("span", "lab-num", line.points), " ", el("span", "lab-err", line.error));
      const win = el("td", "lab-o-num");
      win.append(el("span", "lab-num", line.win));
      tr.append(name, points, win);
      tbody.append(tr);
    }
    table.append(thead, tbody);
    box.append(table, el("p", "lab-small", "Points are your side's average, and ± is one standard error. The last column is your side's chance to win the game when the hand is dealt at 0–0."));
    out.push(box);

    const grid = this.grid(answer, figures);
    if (grid) out.push(grid);
    out.push(this.found(foundText(answer, figures)));
    return out;
  }

  private grid(answer: SettleHandAnswer, figures: SettleFigures): HTMLElement | null {
    const view = settleGrid(answer, figures);
    if (!view) return null;
    const box = el("details", "lab-fold settle-fold");
    box.open = this.gridOpen;
    box.addEventListener("toggle", () => (this.gridOpen = box.open));
    const summary = el("summary", "lab-fold-head");
    summary.append(el("span", "lab-fold-title", "At every score"), el("span", "lab-fold-about", "which one wins more games"));
    const inner = el("div", "lab-fold-body");
    const { score } = answer.draft;
    const draw = (): void => {
      inner.replaceChildren(
        el("p", "lab-small settle-lead", `${view.first} against ${midSentence(view.second)}: how many more (+) or fewer (−) games in 100 you win. Your score is down the side, theirs across the top.`),
        ...scoreGrid({
          ...view,
          here: score,
          hereName: "the score of this hand",
          picked: this.cell ?? score,
          onPick: (us, them) => {
            this.cell = [us, them];
            draw();
            focusCell(inner, us, them);
          },
        }),
        el("p", "lab-caveat", "The bots played these hands for points at every score. Near the end of a game people play to the score, so trust it a little less where a side has 6 or more."),
      );
    };
    draw();
    box.append(summary, inner);
    return box;
  }

  private splits(answer: SettleRuleAnswer): HTMLElement {
    const box = el("div", "lab-block");
    box.append(heading("h4", "How often it's better"));
    const legend = el("ul", "lab-legend settle-legend");
    for (const [cls, text] of [["better", `better ${answer.against}`], ["same", "about the same"], ["worse", "worse"]] as const) {
      const li = el("li");
      li.append(el("span", `settle-key ${cls}`), text);
      legend.append(li);
    }
    const list = el("ul", "settle-splits");
    for (const split of answer.splits) {
      const li = el("li");
      const bar = el("span", "settle-bar");
      bar.setAttribute("aria-hidden", "true");
      for (const part of ["better", "same", "worse"] as const) {
        if (split[part] <= 0) continue;
        const fill = el("span", `settle-part ${part}`);
        fill.style.flexGrow = String(split[part]);
        bar.append(fill);
      }
      li.append(el("span", "settle-split-name", split.label), " ", bar, " ", el("span", "settle-split-text", splitText(split)));
      list.append(li);
    }
    box.append(legend, list, this.found(ruleFoundText(answer)));
    return box;
  }

  private found(text: string): HTMLElement {
    const p = el("p", "lab-small settle-found", text);
    p.prepend(el("strong", "", "How it was found. "));
    return p;
  }

  /** The hand in the lab, the link, and the question that belongs beside this one. */
  private onward(answer: SettleAnswer, figures: SettleFigures | undefined): HTMLElement[] {
    const box = el("div", "lab-block settle-onward");
    const row = el("div", "lab-watch");
    const status = el("span", "lab-copied");
    status.setAttribute("role", "status");
    const position = answer.kind === "hand" ? draftPosition(answer.draft) : null;
    if (position) row.append(button("btn secondary", "Try it in the Hand lab", () => this.toLab(answer as SettleHandAnswer, encodePosition(position, (answer as SettleHandAnswer).draft.seed), figures), "lab"));
    const url = `${location.origin}${location.pathname}${settleHash(answer.id)}`;
    row.append(button("btn secondary", "Copy link", () => void copyLink(url, url, status, "Link to this answer"), "copy"), status);
    box.append(row);
    if (position) box.append(el("p", "lab-small", labNote(figures)));
    const see = answer.see ? answerById(answer.see) : undefined;
    if (see) {
      const related = el("p", "settle-related", "Related: ");
      related.append(button("link-btn", see.question, () => this.show(see), "see"));
      box.append(related);
    }
    return [box];
  }

  private async disagree(answer: SettleAnswer): Promise<void> {
    if (!__ONLINE__) return;
    try {
      const { openFeedback } = await import("../launch/feedbackSheet");
      if (!this.closed) await openFeedback({ screen: `settle:${answer.id}`, place: "this answer", about: answer.question });
    } catch (error) {
      // Its files didn't download: the link is still there to try again.
      console.error(error);
    }
  }

  private toLab(answer: SettleHandAnswer, code: string, figures: SettleFigures | undefined): void {
    const at: SettlePlace = { id: answer.id, gridOpen: this.gridOpen, cell: this.cell, scroll: this.scrollers().map((node) => node.scrollTop) };
    // A hand decided by the score needs bots that play to it; the others were run for points.
    this.close(false, { start: { code, aware: figures?.at !== undefined }, at });
  }

  private drawFooter(): void {
    const step = (name: string, by: 1 | -1, cls: string): HTMLButtonElement => {
      const to = this.beside(by);
      const b = button(`btn ${cls}`, name, () => to && this.show(to), by > 0 ? "next" : "previous");
      b.disabled = !to;
      if (to) b.setAttribute("aria-label", `${name}: ${to.question}`);
      return b;
    };
    const where = el("span", "lab-foot-text", `${ORDER.indexOf(this.shown!) + 1} of ${ORDER.length}`);
    this.footer.replaceChildren(step("Previous", -1, "secondary"), where, step("Next", 1, "primary"));
    this.footer.hidden = false;
  }
}

/** Opens the page over the table. `done` is told how it was left. */
export function openSettle(host: SettleHost, start: SettleStart, done: (outcome: SettleOutcome) => void): SettleView {
  return new SettleView(host, start, done);
}
