import { type Card, cardKey } from "../engine/cards";
import { type HandState, type Seat, type Trick, teamOf } from "../engine/hand";
import { type CountPuzzle, nextCount } from "../puzzles/count";
import { type Words, countSteps, leftBower, lessonText, loadBestRun, pickedUpBy, recordRun, whereText } from "../puzzles/countRun";
import { countUse } from "../launch/uses";
import { type Placement, layoutTable } from "../table/layout";
import type { Table3D } from "../table/scene";
import { type Exits, exitHeader } from "./exits";
import { type Hud, SEAT_NAMES, SUIT_NAMES, cardText, el, suitSpan } from "./hud";
import { againIcon } from "./review";
import { playSound } from "./sound";
import { SpotFit } from "./spotFit";
import { cardName, describeTable } from "./tableText";

/**
 * Count trump: the first tricks of a hand you called are played out on the table, each left lying until
 * Next is pressed, then one question: could anyone else still have trump? (See puzzles/count.ts for what is asked and what the answer is.)
 * Until it is answered nothing here says how many have gone or which. It is an exercise of its own: only
 * the run of right answers is counted, and the practice rating is left alone.
 */

const HUMAN: Seat = 0;
/** Between cards, and before the first lead. A finished trick waits for the player, however long. */
const CARD_MS = 800;
const START_MS = 1500;
/** The question takes no answer for a moment after it comes up: a tap meant for Next is not one. */
const GUARD_MS = 450;
const TRICKS = ["First trick", "Second trick", "Third trick"];

function button(className: string, content: string | (string | Node)[], onClick: () => void): HTMLButtonElement {
  const b = el("button", className);
  b.type = "button";
  b.append(...(typeof content === "string" ? [content] : content));
  b.addEventListener("click", onClick);
  return b;
}

const lower = (card: Card) => cardName(card).toLowerCase();
const drawn = (words: Words) => words.map((w) => (typeof w === "string" ? w : cardText(w)));
const spoken = (words: Words) => words.map((w) => (typeof w === "string" ? w : lower(w))).join("");

export class CountView {
  private readonly panel = el("aside", "review-panel practice-panel count-panel");
  private readonly view = el("section", "review-retry");
  private readonly meta = el("div", "practice-meta");
  private readonly live = el("div", "sr-only");
  /** What is said during the tricks where the answers will be ("Second trick"). */
  private readonly now = el("div", "count-now");
  private readonly fit: SpotFit;
  private puzzle!: CountPuzzle;
  /** The hand after each card, from before the first lead to the question. */
  private steps: HandState[] = [];
  /** What the table shows: a position, and a trick just finished that stays in the middle. */
  private shown!: HandState;
  private center: Trick | null = null;
  private playing = false;
  /** Goes on from the trick lying finished on the table; null while there is none. */
  private goOn: (() => void) | null = null;
  private askedAt = 0;
  /** How the question was answered; null until it is. */
  private right: boolean | null = null;
  /** Right answers in a row since this was opened, and the best run ever. */
  private run = 0;
  private best = loadBestRun();
  /** Goes up when the tricks are started over or this is left: what was waiting on the old showing does nothing. */
  private gen = 0;
  private settleAt = 0;
  private closed = false;
  private readonly keyHandler = (e: KeyboardEvent) => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.repeat || this.hud.modalOpen) return;
    const target = e.target;
    if (target instanceof HTMLInputElement || target instanceof HTMLSelectElement || target instanceof HTMLTextAreaElement) return;
    const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (key === "Escape") this.close();
    else if (key === "r") this.watch();
    else if (this.asking && key === "y") this.answer(true);
    else if (this.asking && key === "n") this.answer(false);
    // (On a button Enter is that button's.)
    else if ((key === "Enter" || key === " ") && !(target instanceof HTMLButtonElement)) this.forward();
    else return;
    e.preventDefault();
  };

  constructor(
    private readonly table: Table3D,
    private readonly hud: Hud,
    private readonly onClose: () => void,
    exits: Exits = {},
  ) {
    this.fit = new SpotFit(table, hud, this.panel);
    this.panel.setAttribute("aria-label", "Count trump");
    this.panel.dataset.mode = "retry";
    this.live.setAttribute("aria-live", "polite");
    this.view.setAttribute("aria-label", "Count trump");
    this.view.tabIndex = -1;
    this.panel.append(exitHeader("Count trump", this.meta, exits, () => this.close()), this.view, this.live);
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
    this.next();
    this.view.focus({ preventScroll: true });
  }

  private get asking(): boolean {
    return !this.playing && this.right === null;
  }

  /** The gold button: on from a finished trick, or to another hand once the question is answered. */
  private forward(): void {
    if (this.goOn) this.goOn();
    else if (this.right !== null && !this.playing) this.next();
  }

  /** Another hand. */
  private next(): void {
    if (this.closed) return;
    this.puzzle = nextCount(Math.floor(Math.random() * 2 ** 32));
    this.steps = countSteps(this.puzzle);
    this.right = null;
    this.watch();
  }

  // The tricks

  /** Plays the tricks out from the first lead. Asked again once the question is answered, it comes back to the answer. */
  private watch(): void {
    if (this.closed) return;
    this.table.setGlow([]);
    this.playing = true;
    this.goOn = null;
    void this.play(++this.gen);
  }

  private async play(gen: number): Promise<void> {
    const gone = () => this.closed || gen !== this.gen;
    // However fast the game is set to go, there is time here to see each card.
    const pace = Math.max(1, this.table.speed);
    const beat = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms * pace));
    const start = this.steps[0]!;
    this.showBids(start);
    this.show(start, null, 300);
    const taker = pickedUpBy(start);
    const pickedUp = start.log.some((e) => e.action.type === "orderUp");
    const upcard = start.upcard;
    if (pickedUp) this.now.replaceChildren(`${SEAT_NAMES[taker ?? HUMAN]} picked up the `, cardText(upcard));
    else this.now.replaceChildren("The ", cardText(upcard), " was turned down");
    this.render();
    this.say(`You called ${SUIT_NAMES[start.trump!].toLowerCase()}. ${pickedUp ? `${SEAT_NAMES[taker ?? HUMAN]} picked up the ${lower(upcard)}.` : `The ${lower(upcard)} was turned down.`} Watch the trump.`);
    await beat(START_MS);
    for (let i = 1; i < this.steps.length; i++) {
      if (gone()) return;
      const [before, after] = [this.steps[i - 1]!, this.steps[i]!];
      if (before.trick!.plays.length === 0) this.now.replaceChildren(TRICKS[before.tricks.length] ?? "Next trick");
      if (i === 1) this.hud.clearBids();
      playSound("card");
      if (after.tricks.length === before.tricks.length) {
        this.show(after, null, 380);
        await beat(CARD_MS);
        continue;
      }
      // The trick stays in the middle, its winner lit, until Next: only then does it go to their pile.
      const trick = after.tricks.at(-1)!;
      this.show(after, trick, 320);
      await beat(CARD_MS * 0.5);
      if (gone()) return;
      this.hud.setTurn(trick.winner!);
      this.table.setGlow([cardKey(trick.plays.find((p) => p.seat === trick.winner)!.card)]);
      this.say("Next to go on.");
      await new Promise<void>((resolve) => {
        this.goOn = resolve;
        this.render();
      });
      if (gone()) return;
      this.goOn = null;
      this.render();
      this.table.setGlow([]);
      playSound("collect");
      this.show(after, null, 520);
      await beat(600);
    }
    if (gone()) return;
    this.playing = false;
    this.askedAt = performance.now();
    this.render();
    this.say(this.right === null ? "Could anyone else still have trump? Y for yes, N for no, it's all gone. R to watch again." : this.answerSpoken());
  }

  /** Puts a position on the table, from your own chair with the other hands face down. */
  private show(s: HandState, center: Trick | null, duration: number): void {
    this.shown = s;
    this.center = center;
    const hud = this.hud;
    hud.setDealer(s.dealer);
    hud.setTurn(center ? null : s.turn, s.turn === HUMAN ? (s.trick!.plays.length === 0 ? "Your lead" : "Your turn") : "");
    hud.setTrump(s.trump, s.maker, s.alone);
    hud.setSittingOut(null);
    hud.setTurnedDown(s.log.some((e) => e.action.type === "orderUp") ? null : s.upcard);
    // A trick still in the middle isn't counted yet.
    const counted = center ? s.tricks.slice(0, -1) : s.tricks;
    const tricks = [0, 0];
    for (const t of counted) tricks[teamOf(t.winner!)]!++;
    hud.setTricks(tricks);
    describeTable(s, HUMAN, { counted: counted.length, readOnly: true });
    this.settleAt = performance.now() + duration * this.table.speed;
    void this.table.sync(this.layout(), { duration });
  }

  private layout(): Map<string, Placement> {
    this.table.setBottom(HUMAN);
    this.table.setRevealed(false);
    return layoutTable(this.shown, HUMAN, { hand: this.table.handFrame(), centerTrick: this.center });
  }

  /** Who called, beside their name, until the first card. */
  private showBids(s: HandState): void {
    this.hud.clearBids();
    this.hud.showBid(HUMAN, ["Called ", suitSpan(s.trump!)]);
  }

  // The question

  private answer(yes: boolean): void {
    if (!this.asking || performance.now() - this.askedAt < GUARD_MS) return;
    this.right = yes === this.puzzle.left;
    void countUse("lesson");
    this.run = this.right ? this.run + 1 : 0;
    this.best = recordRun(this.run);
    this.render();
    this.panel.classList.remove("rush-good", "rush-bad");
    void this.panel.offsetWidth;
    this.panel.classList.add(this.right ? "rush-good" : "rush-bad");
    this.say(this.answerSpoken());
    this.view.focus({ preventScroll: true });
  }

  private headline(): string {
    return `${this.right ? "Right" : "Not quite"}: ${this.puzzle.left ? "someone could" : "it's all gone"}`;
  }

  private answerSpoken(): string {
    const p = this.puzzle;
    const list = (cards: readonly Card[]) => (cards.length > 0 ? cards.map(lower).join(", ") : "none");
    const run = this.run > 0 ? ` ${this.run} in a row.` : "";
    return `${this.headline()}. Played: ${list(p.played)}. Yours: ${list(p.mine)}. Still out: ${list(p.out)}. ${spoken(whereText(p, SEAT_NAMES))} ${spoken(lessonText(p))}${run}`;
  }

  private say(text: string): void {
    this.live.textContent = text;
  }

  private render(): void {
    const p = this.puzzle;
    this.meta.replaceChildren(el("span", "practice-streak", this.run > 0 ? `${this.run} in a row` : ""));
    const body = el("div", "retry-body");
    const actions = el("nav", "retry-actions");
    actions.setAttribute("aria-label", "Count trump");
    const top = el("div", "retry-top practice-top");
    top.append(el("span", "practice-kind", `You called ${SUIT_NAMES[p.state.trump!].toLowerCase()}`));
    if (this.best > 0) top.append(el("span", "detail-count", `Best run ${this.best}`));
    body.append(top);
    const again = button("btn secondary", [againIcon(), "Watch again"], () => this.watch());
    again.title = "The same tricks from the first lead (R)";
    actions.append(again);
    const answered = this.right !== null && !this.playing;
    // Next is in one place throughout, and no answer is ever there: it can be tapped again and again.
    if (!this.asking) {
      const next = button("btn primary retry-next forward", ["Next ", el("span", "", "▶")], () => this.forward());
      next.title = answered ? "Another hand (Enter)" : "On from this trick (Enter)";
      next.disabled = this.playing && !this.goOn;
      actions.append(next);
    }
    if (answered) this.renderAnswer(body);
    else {
      const ask = el("div", "retry-ask");
      ask.append(el("strong", "", this.playing ? "Watch the trump as it falls." : "Could anyone else still have trump?"));
      const slot = el("div", "count-slot");
      if (this.playing) slot.append(this.now);
      else {
        const yes = button("btn secondary", "Yes", () => this.answer(true));
        yes.title = "Y";
        const no = button("btn secondary", "No, it's all gone", () => this.answer(false));
        no.title = "N";
        slot.append(yes, no);
      }
      body.append(ask, slot, el("p", "retry-keys", this.playing ? "Keys: Enter goes on · R starts over · Esc leaves" : "Keys: Y yes · N no · R watches again · Esc leaves"));
    }
    const hadFocus = this.view.contains(document.activeElement);
    this.view.replaceChildren(body, actions);
    if (hadFocus) this.view.focus({ preventScroll: true });
    // On an upright phone the answer, like the question, has the height it needs and no more: it is there to be read without scrolling.
    this.panel.classList.toggle("answered", answered);
    this.fit.set("ask");
  }

  private renderAnswer(body: HTMLElement): void {
    const p = this.puzzle;
    const box = el("div", `retry-feedback tone-${this.right ? "good" : "bad"}`);
    box.append(el("div", "retry-head", `${this.right ? "✓" : "✕"} ${this.headline()}`));
    // The seven trump, by where they are.
    const list = el("dl", "count-list");
    for (const [name, cards] of [["Played", p.played], ["Yours", p.mine], ["Still out", p.out]] as const) {
      const row = el("dd");
      if (cards.length === 0) row.append(el("span", "count-none", "None"));
      else row.append(...cards.map(cardText));
      list.append(el("dt", "", name), row);
    }
    box.append(list);
    // (With none still out the list has said it.)
    if (p.left) {
      const where = el("p", "retry-text");
      where.append(...drawn(whereText(p, SEAT_NAMES)));
      box.append(where);
    }
    const lesson = el("p", "retry-why");
    lesson.append(...drawn(lessonText(p)));
    box.append(lesson);
    const left = el("p", "practice-counted");
    left.append("The ", cardText(leftBower(p)), " is trump too: it is the left bower.");
    body.append(box, left);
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
    this.hud.setTurnedDown(null);
    this.table.setGlow([]);
    this.table.setHighlights(new Map());
    this.hud.clearBids();
    this.table.resize();
    this.onClose();
  }
}
