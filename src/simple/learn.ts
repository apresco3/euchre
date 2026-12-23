import "./learn.css";
import { type Card, cardEquals, cardKey, parseCard } from "../engine/cards";
import { type Action, type HandState, actionEquals, applyAction } from "../engine/hand";
import { cardSvg } from "./cards";
import { type Lesson, type Move, type Small, type Step, boardRows, dealt } from "./course";
import { type Button, type Table, button, el, header, show, shownCards, icon } from "./screens";
import { YOU, capital, cardName, seatName } from "./words";
import type { Part } from "./lesson";

/**
 * Shows the lessons of course.ts, a step at a time. Nothing goes on before the right card is tapped, and a wrong
 * one is told why. The page around it (main.ts) lends its table, its buttons and its way back.
 */

/** What the page lends. */
export interface Lent {
  readonly press: (text: string, act: () => void, more?: Partial<Button>) => Button;
  readonly leave: () => Button;
  readonly say: (text: string) => void;
  readonly fit: () => void;
  readonly focusFirst: () => void;
  readonly wait: (ms: number) => Promise<void>;
  /** Whether the player is still here. */
  readonly here: () => boolean;
  readonly tableReady: () => Promise<boolean>;
  readonly showTable: (table: Table) => void;
  readonly tableOf: (id: string, state: HandState, top: string, line: string, more?: Partial<Table>) => Table;
  /** Says who called trump, large; false if the player has left. */
  readonly showCall: (table: Table) => Promise<boolean>;
}

/** Between two cards somebody else plays: long enough to read what is said of it. */
const readingTime = (text: string): number => Math.max(1500, 700 + 45 * text.length);

/** Your card is down this long before the next player is spoken of, and theirs comes this long after that. */
const AFTER_YOURS = 900;
const BEFORE_CARD = 800;

const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Runs a lesson from step `from`. `at` is told each step as it comes up; resolves when the last is done, or never if the player leaves. */
export async function runLesson(lesson: Lesson, from: number, at: (step: number) => void, lent: Lent): Promise<void> {
  for (let i = Math.min(from, lesson.steps.length - 1); i < lesson.steps.length; i++) {
    at(i);
    const step = lesson.steps[i]!;
    const share = i / lesson.steps.length;
    if (step.kind === "table") await playTable(`${lesson.name}:${i}`, step, lent);
    else await flat(step, share, i === lesson.steps.length - 1 ? "Done" : "Next", lent);
    if (!lent.here()) return new Promise(() => {});
  }
}

/* ---------- Screens without the table ---------- */

const partNode = (part: Part | Small): HTMLElement => {
  if (typeof part === "string") return el("p", "", part);
  if ("small" in part) return el("div", "row small", shownCards(part.small));
  if ("text" in part) return el("p", "trump-is", [icon(part.suit), part.text]);
  if ("aside" in part) return el("p", "aside", part.aside);
  if ("point" in part) return el("p", "point", part.point);
  return el("div", "row", shownCards(part));
};

function flat(step: Exclude<Step, { kind: "table" }>, share: number, last: string, lent: Lent): Promise<void> {
  return new Promise((done) => {
    const head = header("", lent.leave());
    head.lastElementChild!.replaceWith(el("h1", "", step.title));
    const bar = el("div", "steps");
    const fill = document.createElement("i");
    fill.style.width = `${Math.round(100 * share)}%`;
    bar.append(fill);
    bar.setAttribute("aria-hidden", "true");
    const on = button(lent.press(step.kind === "tell" && step.button ? step.button : last, done), "big end-button");
    /** Keeps its place while it is not to be pressed yet, so that nothing moves when it comes. */
    const later = (yes: boolean) => {
      on.classList.toggle("later", yes);
      on.disabled = yes;
    };
    const line = el("p", "say", "text" in step ? step.text : "");
    line.setAttribute("aria-live", "polite");
    const tell = (text: string, good?: boolean) => {
      line.textContent = text;
      line.className = `say${good === undefined ? "" : good ? " good" : " better-one"}`;
      lent.fit();
    };
    /** Holds Next back until the answer is right. */
    const answered = (right: string) => {
      tell(right, true);
      later(false);
      lent.focusFirst();
    };
    let body: HTMLElement[];
    let first: HTMLElement = on;
    switch (step.kind) {
      case "tell":
        body = step.parts.map(partNode);
        break;
      case "seats":
        body = [line, chairs()];
        break;
      case "board": {
        const { tap } = step;
        const [node, move] = board(step, tap ? (card, at) => {
          if (!on.classList.contains("later")) return;
          if (cardEquals(card, parseCard(tap.card))) {
            if (tap.jacks) move(tap.jacks, tap.card, () => answered(tap.right));
            else {
              at.classList.add("lit");
              answered(tap.right);
            }
          } else {
            at.classList.add("no");
            tell(tap.wrong, false);
          }
        } : null);
        body = [line, node];
        later(!!tap);
        const { moved } = step;
        if (moved) {
          // The jack waits until the line has been read: Next moves it first, and so does a tap on the jack.
          const go = () => {
            if (first.parentElement === null) return;
            first.replaceWith(on);
            move(step.jacks ?? 0, step.lit![0]!, () => tell(moved));
            lent.say(moved);
            lent.focusFirst();
          };
          first = button(lent.press("Move the Jack", go), "big end-button");
          node.querySelector(".lit")!.addEventListener("click", go);
        }
        break;
      }
      case "choose": {
        const row = el("div", "choices");
        const pick = (i: number, at: HTMLElement) => {
          if (!on.classList.contains("later")) return;
          if (i === step.answer) {
            at.classList.add("yes");
            answered(step.right);
          } else {
            at.classList.add("no");
            tell(step.wrong, false);
          }
        };
        const add = (b: Omit<Button, "press">, i: number) => {
          const node: HTMLElement = button({ ...b, press: () => pick(i, node) });
          row.append(node);
        };
        step.cards?.forEach((key, i) => add({ text: capital(cardName(parseCard(key))), card: parseCard(key) }, i));
        step.words?.forEach((text, i) => add({ text }, i));
        body = [line, row];
        later(true);
        break;
      }
    }
    show(el("main", "end explainer learn", [head, bar, el("div", "told", body), first]));
    lent.fit();
    lent.say(`${step.title}. ${"text" in step ? step.text : ""}`);
    lent.focusFirst();
  });
}

function chairs(): HTMLElement {
  const box = el("div", "chairs", [el("span", "felt-square"), ...([0, 1, 2, 3] as const).map((seat) => el("b", seat % 2 === 0 ? "ours" : "", seatName(seat)))]);
  box.setAttribute("role", "img");
  box.setAttribute("aria-label", "A square table. You and Partner sit across from each other, and so do Left and Right.");
  return box;
}

/** The pack laid out. Where a jack is to move, it lies where it was until the second thing given sets it off; `settle` makes room before it is seen to go. */
function board(step: Extract<Step, { kind: "board" }>, tap: ((card: Card, at: HTMLElement) => void) | null): [HTMLElement, (to: 0 | 1 | 2, jack: string, settle: () => void) => void] {
  const { trump, jacks = 0, lit = [], moved } = step;
  const make = (n: 0 | 1 | 2, marked: readonly string[] = lit) =>
    boardRows(trump, n).map(({ suit, cards }) => {
      const row = el("div", suit === trump ? "trump" : "", cards.map((card) => {
        const node = tap ? document.createElement("button") : document.createElement("span");
        node.className = `card${marked.includes(cardKey(card)) ? " lit" : ""}`;
        node.dataset.card = cardKey(card);
        node.innerHTML = cardSvg(card);
        node.setAttribute("aria-label", cardName(card));
        if (tap) {
          (node as HTMLButtonElement).type = "button";
          node.addEventListener("click", () => tap(card, node));
        } else node.setAttribute("role", "img");
        return node;
      }));
      return row;
    });
  const rows = el("div", "rows", make(moved ? ((jacks - 1) as 0 | 1) : jacks));
  const move = (to: 0 | 1 | 2, moving: string, settle: () => void) => {
    // (Measured from the board's own corner: the line above may grow by a row, and that is no move of a card.)
    const was = place(rows);
    rows.replaceChildren(...make(to, [moving]));
    settle();
    if (still()) return;
    const now = place(rows);
    for (const node of rows.querySelectorAll<HTMLElement>("[data-card]")) {
      const [a, b] = [was.get(node.dataset.card!), now.get(node.dataset.card!)];
      if (!a || !b || (Math.abs(a.x - b.x) < 1 && Math.abs(a.y - b.y) < 1)) continue;
      const from = `translate(${a.x - b.x}px, ${a.y - b.y}px) scale(${a.width / b.width})`;
      const jack = node.dataset.card === moving;
      if (jack) node.style.zIndex = "1";
      node.style.transformOrigin = "0 0";
      node.animate({ transform: [from, `${from}${jack ? " scale(1.15)" : ""}`, "none"], offset: [0, 0.2, 1] }, { duration: 1500, easing: "ease-in-out", fill: "backwards" });
    }
  };
  return [rows, move];
}
const place = (rows: HTMLElement): Map<string, { x: number; y: number; width: number }> => {
  const corner = rows.getBoundingClientRect();
  return new Map([...rows.querySelectorAll<HTMLElement>("[data-card]")].map((n) => {
    const { x, y, width } = n.getBoundingClientRect();
    return [n.dataset.card!, { x: x - corner.x, y: y - corner.y, width }];
  }));
};

/* ---------- On the table ---------- */

const keyOf = (a: Action): string => (a.type === "play" || a.type === "discard" ? cardKey(a.card) : a.type);

async function playTable(id: string, step: Extract<Step, { kind: "table" }>, lent: Lent): Promise<void> {
  if (!(await lent.tableReady())) return;
  const { start, before } = dealt(step.deal);
  let state = before.reduce(applyAction, start);
  const { title, plain = false } = step;
  // Before there is any word of trump, nothing on the table says what it is.
  const bare: Partial<Table> = plain ? { called: "\u00a0", tricks: "", hush: true } : {};
  const put = (s: HandState, line: string, more: Partial<Table> = {}) => lent.showTable(lent.tableOf(id, s, title, line, { long: true, ...bare, ...more }));
  for (const [i, move] of step.moves.entries()) {
    const mine = state.turn === YOU;
    const text = move.say ?? "";
    if (move.first) {
      const first = move.first;
      await untilNext(first, (buttons) => put(state, first, { buttons, asking: false }), lent);
      if (!lent.here()) return;
    }
    if (mine) {
      if (!(await yours(state, move, text, put, lent))) return;
    } else if (state.phase === "bid1" || state.phase === "bid2") {
      // Said first, so that it is clear whose turn it is, and then seen.
      put(applyAction(state, move.do), text, { asking: true });
      lent.say(text);
      await lent.wait(readingTime(text));
    } else {
      // Whose turn it is and why is said first, and then the card goes down: never on the heels of the one before.
      put(state, text);
      lent.say(text);
      await lent.wait(i === 0 ? readingTime(text) : BEFORE_CARD);
      if (!lent.here()) return;
      const next = applyAction(state, move.do);
      if (next.tricks.length === state.tricks.length) {
        put(next, text, { asking: false });
        await lent.wait(i === 0 ? BEFORE_CARD : readingTime(text));
      }
    }
    if (!lent.here()) return;
    const last = state;
    state = applyAction(state, move.do);
    if (move.do.type === "orderUp" || move.do.type === "callTrump") {
      if (!(await lent.showCall(lent.tableOf(id, state, title, "\u00a0", { long: true, upcard: last.phase === "bid1" ? last.upcard : null, asking: true })))) return;
    }
    if (state.tricks.length > last.tricks.length) {
      const trick = state.tricks.at(-1)!;
      const lying: Partial<Table> = { plays: trick.plays, center: trick, asking: false };
      // The last card is seen lying there before anything is made of the trick.
      put(state, mine ? "\u00a0" : text, lying);
      await lent.wait(mine ? AFTER_YOURS : readingTime(text));
      if (!lent.here()) return;
      await untilNext(move.then ?? "", (buttons) => put(state, move.then ?? "", { ...lying, taker: trick.winner!, good: trick.winner! % 2 === 0, buttons }), lent);
    } else if (move.then) await untilNext(move.then, (buttons) => put(state, move.then!, { buttons }), lent);
    else if (mine && state.phase === "play") {
      // Your own card lands, and lies there a moment, before anyone else plays.
      put(state, "\u00a0", { asking: false });
      await lent.wait(AFTER_YOURS);
    }
    if (!lent.here()) return;
  }
}

function untilNext(text: string, put: (buttons: Button[]) => void, lent: Lent): Promise<void> {
  return new Promise((on) => {
    put([lent.press("Next", on)]);
    lent.say(text);
    lent.focusFirst();
  });
}

/** Waits for the move that is wanted. Any other is told why not, and the hand stays as it is. */
function yours(state: HandState, move: Move, text: string, put: (s: HandState, line: string, more?: Partial<Table>) => void, lent: Lent): Promise<boolean> {
  return new Promise((done) => {
    const answer = (action: Action) => {
      if (!lent.here()) return done(false);
      if (actionEquals(action, move.do)) return done(true);
      const why = move.not?.[keyOf(action)] ?? move.not?.else ?? "Not that one. Try another.";
      asked(why);
    };
    const asked = (line: string) => {
      const more: Partial<Table> = { turn: YOU };
      if (state.phase === "play" || state.phase === "discard") put(state, line, { ...more, asking: state.phase === "discard", tap: (card) => lent.press("", () => answer({ type: state.phase === "discard" ? "discard" : "play", card })).press() });
      else put(state, line, { ...more, asking: true, buttons: [lent.press("Pick it up", () => answer({ type: "orderUp", alone: false }), { suit: state.upcard.suit }), lent.press("No, pass", () => answer({ type: "pass" }))] });
      lent.say(line);
      lent.focusFirst();
    };
    asked(text);
  });
}
