import { type Card, cardKey, createDeck } from "../engine/cards";
import { type HandState, type Seat, type Trick, teamOf } from "../engine/hand";
import { countUse } from "../launch/uses";
import { isRight, memoryRound } from "../lessons/lessons";
import { type PickQuestion, pickHint, pickText, practiceQuestion } from "../lessons/picks";
import type { Question, WatchedHand } from "../lessons/types";
import { explanation, optionText, questionText } from "../lessons/words";
import { countSteps } from "../puzzles/countRun";
import { EXPLAINERS, type LessonPlace, type MemoryPlace, type Part, type Shown, answerLesson, answerMemory, fateText, memoryText, nextRound, openingSteps, partsText, proofCards, turnedUpText } from "../simple/lesson";
import { type Placement, deckPlacement, layoutTable } from "../table/layout";
import type { Table3D } from "../table/scene";
import { type Exits, exitHeader } from "./exits";
import { type Hud, SEAT_NAMES, el, miniCard, suitSpan } from "./hud";
import { Built, TITLES, type TableLesson, aboutTurned, atTable, calledText, lessonAt, loadLessons, memoryAt, nextLesson, saveLessons } from "./lessonModel";
import { againIcon } from "./review";
import { playSound } from "./sound";
import { SpotFit } from "./spotFit";
import { describeTable } from "./tableText";

/**
 * The lessons at the table: what one is about, then a hand to watch from your own chair (the card turned
 * up, the call, the tricks one at a time, each left lying until Next), then a question about it, answered
 * from memory. The Memory game asks four about one hand. Like Count trump (ui/count.ts) they touch neither
 * the practice rating nor anything else that is counted.
 */

const HUMAN: Seat = 0;
const CARD_MS = 800;
/** A question takes no answer for a moment after it comes up: a tap meant for Next is not one. */
const GUARD_MS = 450;
const TRICKS = ["First trick", "Second trick", "Third trick", "Fourth trick"];

function button(className: string, content: string | (string | Node)[], onClick: () => void): HTMLButtonElement {
  const b = el("button", className);
  b.type = "button";
  b.append(...(typeof content === "string" ? [content] : content));
  b.addEventListener("click", onClick);
  return b;
}

const said = (text: string) => atTable(text, SEAT_NAMES);

interface Verdict {
  readonly right: boolean;
  readonly text: string;
  readonly shown: readonly Shown[];
}

/** What the panel shows: a body, and the way on when there is one. */
interface Screen {
  readonly body: readonly Node[];
  readonly next?: { readonly text: string; readonly go: () => void; readonly wait?: boolean };
  readonly again?: { readonly text: string; readonly go: () => void };
  /** Keys that answer, in order: 1, 2, 3… */
  readonly answers?: readonly (() => void)[];
  /** The panel is there to be read: no taller than it needs, as after an answer. */
  readonly answered?: boolean;
}

export class LessonView {
  private readonly panel = el("aside", "review-panel practice-panel count-panel lesson-panel");
  private readonly view = el("section", "review-retry");
  private readonly meta = el("div", "practice-meta");
  private readonly live = el("div", "sr-only");
  private readonly fit: SpotFit;
  private screen: Screen = { body: [] };
  private shown: HandState | null = null;
  private center: Trick | null = null;
  /** Goes up whenever something else begins: what was waiting then does nothing. */
  private gen = 0;
  private settleAt = 0;
  private askedAt = 0;
  private closed = false;
  private place: LessonPlace | null = null;
  private memory: MemoryPlace | null = null;
  private readonly keyHandler = (e: KeyboardEvent) => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.repeat || this.hud.modalOpen) return;
    const target = e.target;
    if (target instanceof HTMLInputElement || target instanceof HTMLSelectElement || target instanceof HTMLTextAreaElement) return;
    const { next, again, answers } = this.screen;
    if (e.key === "Escape") this.close();
    else if (e.key.toLowerCase() === "r" && again) again.go();
    else if (/^[1-9]$/.test(e.key) && answers?.[Number(e.key) - 1]) answers[Number(e.key) - 1]!();
    // (On a button Enter is that button's.)
    else if ((e.key === "Enter" || e.key === " ") && next && !next.wait && !(target instanceof HTMLButtonElement)) next.go();
    else return;
    e.preventDefault();
  };

  constructor(
    private readonly lesson: TableLesson,
    private readonly table: Table3D,
    private readonly hud: Hud,
    private readonly onClose: () => void,
    exits: Exits = {},
  ) {
    const title = TITLES[lesson];
    this.fit = new SpotFit(table, hud, this.panel);
    this.panel.setAttribute("aria-label", title);
    this.panel.dataset.mode = "retry";
    this.live.setAttribute("aria-live", "polite");
    this.view.setAttribute("aria-label", title);
    this.view.tabIndex = -1;
    this.panel.append(exitHeader(title, this.meta, exits, () => this.close()), this.view, this.live);
    document.body.classList.add("reviewing", "retrying", "practicing");
    document.body.append(this.panel);
    // The table makes room for the panel: measure again before anything is laid out.
    table.resize();
    table.setHighlights(new Map());
    table.setGlow([]);
    table.setInteractive(new Set(), null);
    // What has been played is what is asked about: no look back at the last trick, but the whole hand again.
    table.setPeekable(new Set());
    hud.lastTrickButton.hidden = true;
    hud.hideLastTrick();
    hud.cancelBid();
    hud.setNote("");
    hud.setScores([0, 0]);
    hud.setScoreMode("tricks");
    window.addEventListener("keydown", this.keyHandler);
    if (loadLessons().seen.includes(lesson)) this.begin();
    else this.explain(0, "Start", () => {
      saveLessons({ seen: [...loadLessons().seen, lesson] });
      this.begin();
    });
    this.view.focus({ preventScroll: true });
  }

  /** From the start of the hand that is up. */
  private begin(): void {
    void (this.lesson === "memory" ? this.playMemory() : this.playLesson(this.lesson));
  }

  // What it is about

  private explain(step: number, last: string, on: () => void): void {
    this.gen++;
    this.clearTable();
    const { steps } = EXPLAINERS[this.lesson];
    const parts = steps[step]!;
    const more = step + 1 < steps.length;
    this.draw({
      body: parts.map((p) => this.part(p)),
      next: more ? { text: "Next", go: () => this.explain(step + 1, last, on) } : { text: last, go: on },
      ...(step > 0 ? { again: { text: "Back", go: () => this.explain(step - 1, last, on) } } : {}),
      answered: true,
    });
    this.say(said(partsText(parts)));
  }

  private part(p: Part): HTMLElement {
    if (typeof p === "string") return el("p", "retry-text", said(p));
    if ("aside" in p) return el("p", "lesson-aside", said(p.aside));
    if ("point" in p) return el("p", "lesson-point", said(p.point));
    if ("text" in p) {
      const line = el("p", "retry-text");
      line.append(suitSpan(p.suit), ` ${said(p.text)}`);
      return line;
    }
    return this.cards(p);
  }

  private cards(list: readonly Shown[]): HTMLElement {
    const row = el("div", "lesson-cards");
    for (const s of list) {
      const box = el("figure", `lesson-card${s.mark ? " mark" : ""}${s.dim ? " dim" : ""}`);
      box.append(miniCard(s.card));
      if (s.caption) box.append(el("figcaption", "", said(s.caption)));
      row.append(box);
    }
    return row;
  }

  // The hand

  /** Resolves when Next is pressed; never, if something else has begun by then. */
  private untilNext(line: string | (string | Node)[], text = "Next"): Promise<void> {
    return new Promise((go) => this.draw({ body: this.watching(line), next: { text, go }, again: this.aboutIt() }));
  }

  /** What the lesson is about, once more; the hand starts over after it. */
  private aboutIt(): NonNullable<Screen["again"]> {
    return { text: "What's this?", go: () => this.explain(0, "Go on", () => this.begin()) };
  }

  private watching(line: string | (string | Node)[]): Node[] {
    const now = el("div", "count-now lesson-now");
    now.append(...(typeof line === "string" ? [line] : line));
    const slot = el("div", "count-slot");
    slot.append(now);
    return [slot];
  }

  /** Shows a hand up to its question. False if something else began meanwhile. */
  private async watch(hand: WatchedHand): Promise<boolean> {
    const gen = ++this.gen;
    const gone = () => this.closed || gen !== this.gen;
    const pace = Math.max(1, this.table.speed);
    const beat = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms * pace));
    const { opening } = hand;
    const steps = countSteps(hand);
    this.table.setGlow([]);
    this.hud.clearBids();
    this.show(openingSteps(hand).dealt, null, 400);
    this.table.setGlow([cardKey(opening.upcard)]);
    const up = turnedUpText(opening);
    this.say(up);
    await this.untilNext(up);
    if (gone()) return false;
    this.table.setGlow([]);
    this.show(steps[0]!, null, 450);
    this.hud.showBid(opening.caller, ["Called ", suitSpan(opening.trump), ...(opening.alone ? [" alone"] : [])]);
    playSound("card");
    const call = `${calledText(opening, SEAT_NAMES)} ${said(fateText(opening))}`;
    this.say(call);
    await this.untilNext(call);
    if (gone()) return false;
    this.hud.clearBids();
    for (let i = 1; i < steps.length; i++) {
      const [before, after] = [steps[i - 1]!, steps[i]!];
      const line = TRICKS[before.tricks.length]!;
      if (before.trick!.plays.length === 0) this.draw({ body: this.watching(line), next: { text: "Next", go: () => {}, wait: true }, again: this.aboutIt() });
      playSound("card");
      if (after.tricks.length === before.tricks.length) {
        this.show(after, null, 380);
        await beat(CARD_MS);
        if (gone()) return false;
        continue;
      }
      // The trick stays in the middle, its winner lit, until Next.
      const trick = after.tricks.at(-1)!;
      this.show(after, trick, 320);
      await beat(CARD_MS * 0.5);
      if (gone()) return false;
      this.hud.setTurn(trick.winner!);
      this.table.setGlow([cardKey(trick.plays.find((p) => p.seat === trick.winner)!.card)]);
      this.say("Next to go on.");
      await this.untilNext(line);
      if (gone()) return false;
      this.table.setGlow([]);
      playSound("collect");
      this.show(after, null, 520);
      if (i < steps.length - 1) await beat(600);
      if (gone()) return false;
    }
    return true;
  }

  // The question

  /** Asks, and resolves with how it was answered. */
  private ask(question: Question | PickQuestion, top = ""): Promise<Verdict> {
    // Who dealt and who called would half answer a question about the turned-up card.
    if (aboutTurned(question)) this.hush();
    this.askedAt = performance.now();
    const early = () => performance.now() - this.askedAt < GUARD_MS;
    const line = said("pick" in question ? pickText(question) : questionText(question));
    this.say(line);
    // (Not in the Memory game: that is the game.)
    const watch: Pick<Screen, "again"> = this.memory ? {} : { again: { text: "Watch again", go: () => this.begin() } };
    return new Promise((give) => {
      if (!("pick" in question)) {
        const picks = question.options.map((_, i) => () => {
          if (!early()) give({ right: isRight(question, i), text: explanation(question), shown: proofCards(question) });
        });
        const slot = el("div", "count-slot lesson-slot");
        slot.append(...question.options.map((o, i) => button("btn secondary", o.type === "card" ? [miniCard(o.card)] : said(optionText(o)), picks[i]!)));
        this.draw({ body: [this.heading(top, line), slot], answers: picks, ...watch });
        return;
      }
      const built = new Built(question);
      const check = button("btn primary lesson-check", "Check", () => {
        if (built.ready) give(built.mark());
        else {
          hint.textContent = pickHint(question);
          this.say(pickHint(question));
        }
      });
      const hint = el("p", "lesson-aside", built.one ? "Pick its suit and its value." : "Pick every suit a trick started with.");
      const slot = el("div", `lesson-picks${built.one ? " one" : ""}`);
      const buttons = built.choices.map((c) => {
        const b = button("btn secondary", "rank" in c ? c.rank : [suitSpan(c.suit), ...(built.one ? [] : [` ${built.label(c)}`])], () => {
          if (early()) return;
          built.pick(c);
          buttons.forEach((n, i) => n.setAttribute("aria-pressed", String(built.has(built.choices[i]!))));
        });
        b.dataset.kind = "rank" in c ? "value" : "suit";
        b.setAttribute("aria-label", built.label(c));
        b.setAttribute("aria-pressed", "false");
        return b;
      });
      slot.append(...buttons, check);
      this.draw({ body: [this.heading(top, line), slot, hint], ...watch });
    });
  }

  private heading(top: string, line: string): HTMLElement {
    const ask = el("div", "retry-ask");
    if (top) ask.append(el("span", "detail-count", top));
    ask.append(el("strong", "", line));
    return ask;
  }

  /** Whether it was right and why, with the cards that show it. */
  private answer(state: HandState, v: Verdict, next: NonNullable<Screen["next"]>, again?: Screen["again"]): void {
    void countUse("lesson");
    this.show(state, null, 200);
    const box = el("div", `retry-feedback tone-${v.right ? "good" : "bad"}`);
    const text = said(v.text);
    const title = v.right ? "Right" : "Not quite";
    box.append(el("div", "retry-head", `${v.right ? "✓" : "✕"} ${title}`), el("p", "retry-text", text));
    if (v.shown.length > 0) box.append(this.cards(v.shown));
    this.draw({ body: [box], next, ...(again ? { again } : {}), answered: true });
    this.panel.classList.remove("rush-good", "rush-bad");
    void this.panel.offsetWidth;
    this.panel.classList.add(v.right ? "rush-good" : "rush-bad");
    this.say(`${title}. ${text}`);
    this.view.focus({ preventScroll: true });
  }

  private async playLesson(name: Exclude<TableLesson, "memory">): Promise<void> {
    let at = (this.place ??= lessonAt(name));
    const keep = () => {
      this.place = at;
      saveLessons({ at: { ...loadLessons().at, [name]: at } });
    };
    keep();
    const question = practiceQuestion({ lesson: name, level: at.asked, seed: at.seed });
    if (!(await this.watch(question.hand))) return;
    const gen = this.gen;
    const verdict = await this.ask(question);
    if (this.closed || gen !== this.gen) return;
    at = answerLesson(at, verdict.right);
    keep();
    const on = () => {
      at = nextLesson(at);
      keep();
      this.begin();
    };
    this.answer(question.hand.state, verdict, { text: "Next one", go: on }, { text: "Watch again", go: () => this.begin() });
  }

  private async playMemory(): Promise<void> {
    let at = (this.memory ??= memoryAt());
    const keep = () => {
      this.memory = at;
      saveLessons({ memory: at });
      this.meta.replaceChildren(el("span", "practice-streak", at.right > 1 ? `${at.right} in a row` : ""));
    };
    keep();
    const round = memoryRound(at);
    const of = round.questions.length;
    if (at.marks.length < of && !(await this.watch(round.hand))) return;
    const gen = this.gen;
    const gone = () => this.closed || gen !== this.gen;
    while (at.marks.length < of) {
      const n = at.marks.length + 1;
      const verdict = await this.ask(round.questions[n - 1]!, `Question ${n} of ${of}`);
      if (gone()) return;
      at = answerMemory(at, verdict.right);
      keep();
      await new Promise<void>((go) => this.answer(round.hand.state, verdict, { text: n < of ? "Next question" : "See how you did", go }));
      if (gone()) return;
    }
    const { title, text } = memoryText(at);
    const marks = el("div", "lesson-marks");
    marks.setAttribute("aria-hidden", "true");
    marks.append(...at.marks.map((right) => el("span", right ? "good" : "bad", right ? "✓" : "✕")));
    this.draw({
      body: [el("div", "lesson-score", title), marks, el("p", "retry-text", text)],
      next: {
        text: "Next hand",
        go: () => {
          at = nextRound(at);
          keep();
          this.begin();
        },
      },
      answered: true,
    });
    this.say(`${title}. ${text}`);
  }

  // The table

  /** Puts a position on the table, from your own chair with the other hands face down. The card turned down is never named: it may be asked about. */
  private show(s: HandState, center: Trick | null, duration: number): void {
    this.shown = s;
    this.center = center;
    const hud = this.hud;
    hud.setDealer(s.dealer);
    hud.setTurn(center || !s.trick ? null : s.turn);
    hud.setTrump(s.trump, s.maker, s.alone);
    hud.setSittingOut(s.sittingOut);
    hud.setTurnedDown(null);
    const counted = center ? s.tricks.slice(0, -1) : s.tricks;
    const tricks = [0, 0];
    for (const t of counted) tricks[teamOf(t.winner!)]!++;
    hud.setTricks(tricks);
    describeTable(s, HUMAN, { counted: counted.length, readOnly: true });
    this.settleAt = performance.now() + duration * this.table.speed;
    void this.table.sync(this.layout(), { duration });
  }

  /** Takes who dealt and who called off the table, and out of its description. */
  private hush(): void {
    this.hud.setDealer(null);
    this.hud.setTrump(null, null, false);
    this.hud.setTurn(null);
    describeTable(null);
  }

  /** Nothing on the table but the deck, while the lesson is explained. */
  private clearTable(): void {
    this.shown = null;
    this.center = null;
    this.table.setGlow([]);
    this.hud.clearBids();
    this.hud.setTricks(null);
    this.hud.setSittingOut(null);
    this.hush();
    void this.table.sync(this.layout(), { duration: 300 });
  }

  private layout(): Map<string, Placement> {
    this.table.setBottom(HUMAN);
    this.table.setRevealed(false);
    if (this.shown) return layoutTable(this.shown, HUMAN, { hand: this.table.handFrame(), centerTrick: this.center });
    const pack = new Map<string, Placement>();
    createDeck().forEach((card: Card, i) => {
      const at = deckPlacement(HUMAN, i);
      pack.set(cardKey(card), { ...at, position: at.position.clone().setX(0).setZ(0) });
    });
    return pack;
  }

  // The panel

  private say(text: string): void {
    this.live.textContent = text;
  }

  private draw(screen: Screen): void {
    if (this.closed) return;
    this.screen = screen;
    const body = el("div", "retry-body");
    body.append(...screen.body);
    const actions = el("nav", "retry-actions");
    actions.setAttribute("aria-label", TITLES[this.lesson]);
    const { again, next } = screen;
    if (again) actions.append(button("btn secondary", again.text === "Watch again" ? [againIcon(), again.text] : again.text, again.go));
    if (next) {
      const b = button("btn primary retry-next forward", [`${next.text} `, el("span", "", "▶")], next.go);
      b.disabled = next.wait === true;
      actions.append(b);
    }
    const hadFocus = this.view.contains(document.activeElement);
    this.view.replaceChildren(body, actions);
    if (hadFocus) this.view.focus({ preventScroll: true });
    this.panel.classList.toggle("answered", screen.answered === true);
    this.fit.set("ask");
  }

  /** Re-lays what is shown, e.g. after a resize: cards on their way go on to where they now belong. */
  relayout(): void {
    if (this.closed) return;
    const speed = this.table.speed;
    const left = speed > 0 ? Math.max(this.settleAt - performance.now(), this.fit.moving ? 90 : 0) / speed : 0;
    void this.table.sync(this.layout(), left > 20 ? { duration: left } : { instant: true });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.gen++;
    this.fit.release();
    window.removeEventListener("keydown", this.keyHandler);
    this.panel.remove();
    document.body.classList.remove("reviewing", "retrying", "practicing");
    this.hud.setScoreMode("match");
    this.hud.setTurn(null);
    this.hud.setSittingOut(null);
    this.table.setGlow([]);
    this.table.setHighlights(new Map());
    this.hud.clearBids();
    this.table.resize();
    this.onClose();
  }
}
