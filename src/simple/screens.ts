import { type Card, type Suit, SUITS, cardKey } from "../engine/cards";
import { type Action, type HandState, type PlayedCard, type Seat, type Trick, SEATS } from "../engine/hand";
import { cardPicture, cardSvg, suitIcon } from "./cards";
import type { Part, Shown } from "./lesson";
import { MAX_CONTACT, MAX_MESSAGE } from "../launch/feedback";
import type { Mistake } from "./mistake";
import { type Note, TITLE, roomFor, sendText } from "./note";
import { SEVEN, YOU, calledText, capital, cardName, dealsText, sayText, seatMarks, seatName, sevenTrump, sortHand } from "./words";

/**
 * The page's screens. The start and the end are here, and a plain drawn table for a browser that cannot show
 * the game's own one (which is in real.ts, with the same two screens: a table to play on, a hand to look back at).
 */

export interface Button {
  readonly text: string;
  readonly suit?: Suit;
  /** An answer that is a card: shown as one, with `text` for its name. */
  readonly card?: Card;
  /** One of several cards to be picked, picked just now or not: a tap changes that. */
  readonly picked?: boolean;
  /** A smaller second line: what is chosen now. */
  readonly under?: string;
  /** Not known yet: its place is kept, so that nothing moves under a finger when it comes. */
  readonly waiting?: boolean;
  /** The less usual of two: the other one is the one to press. */
  readonly quiet?: boolean;
  readonly press: () => void;
}

/** Everything on the table at one moment. */
export interface Table {
  /** Which deal this is: another one's cards are put out rather than moved over from the last. */
  readonly id: string;
  /** The hand the rest is taken from, and a finished trick that is still lying in the middle. */
  readonly state: HandState;
  readonly center?: Trick | undefined;
  /** The cards are dealt out first. */
  readonly deal?: boolean | undefined;
  /** Top right: the score, or what this is instead of a game. */
  readonly top: string;
  readonly called: { readonly suit: Suit; readonly text: string } | string;
  /** Trump has just been named: who called it is said large in the middle, before it goes to their name. */
  readonly announce?: boolean | undefined;
  readonly tricks: string;
  /** The one thing to do, or what just happened. */
  readonly line: string;
  /** The line is praise for the move just made. */
  readonly good?: boolean | undefined;
  /** Whose move it is, to light up their name. */
  readonly turn: Seat | null;
  readonly plays: readonly PlayedCard[];
  /** A finished trick: who took it. */
  readonly taker?: Seat | undefined;
  readonly upcard: Card | null;
  readonly passed: readonly Seat[];
  /** The lone caller's partner. */
  readonly out: Seat | null;
  readonly hand: readonly Card[];
  readonly dim?: ((card: Card) => boolean) | undefined;
  /** Set when a card is wanted. */
  readonly tap?: ((card: Card) => void) | undefined;
  /** A card of the hand with a word on it. */
  readonly mark?: { readonly card: Card; readonly text: string } | undefined;
  /** The question is about something the marks at the names would give away: none are shown. */
  readonly hush?: boolean | undefined;
  readonly buttons?: readonly Button[] | undefined;
  /** Shows the cards that led up to the question once more. */
  readonly again?: Button | undefined;
  /** The answer will take a few lines: their room is kept from the start, so that the table stays where it is. */
  readonly long?: boolean | undefined;
  /** A small screen's cards are sized for a table with room for cards, or for a question with buttons. */
  readonly asking: boolean;
}

/** A table to play on, and to look back at. */
export interface View {
  /** How long a deal takes to see, in milliseconds. */
  readonly dealTime: number;
  showTable(table: Table, leave: Button): void;
  showLookBack(look: LookBack, leave: Button): void;
  /** Fits it to the window again. */
  refit(): void;
}

const page = () => document.getElementById("page")!;

export function el(tag: string, className = "", children: (Node | string)[] | string = ""): HTMLElement {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...(typeof children === "string" ? [children] : children));
  return node;
}

export function button({ text, suit, card, picked, under, waiting, quiet, press }: Button, className = "big"): HTMLButtonElement {
  const node = document.createElement("button");
  node.type = "button";
  if (card) {
    node.className = "pick";
    node.innerHTML = cardSvg(card);
    node.setAttribute("aria-label", text);
    node.addEventListener("click", press);
    if (picked !== undefined) {
      node.setAttribute("aria-pressed", String(picked));
      node.addEventListener("click", () => node.setAttribute("aria-pressed", String(node.getAttribute("aria-pressed") !== "true")));
    }
    return node;
  }
  node.className = quiet ? `${className} quiet` : className;
  if (suit) node.insertAdjacentHTML("afterbegin", suitIcon(suit));
  node.append(text);
  if (under) {
    node.append(el("span", "heard-only", ": "), el("span", "under", under));
    node.setAttribute("aria-label", `${text}: ${under}`);
  }
  if (waiting) node.style.visibility = "hidden";
  node.addEventListener("click", press);
  return node;
}

export const header = (top: string, leave: Button): HTMLElement => el("header", "", [button(leave, "back"), el("p", "score", top)]);
/** The top of a screen without a table: what stands at its left is one thing (.ways), so that the title can be in the middle of the page. */
export const titled = (title: string, leave: Button): HTMLElement => el("header", "titled", [el("div", "ways", [button(leave, "back")]), el("h1", "", title)]);

/** Puts a screen up in place of the last. */
export function show(screen: HTMLElement): void {
  page().replaceChildren(screen);
}

export function showStart(buttons: readonly Button[], links: readonly Button[]): void {
  show(el("main", "start", [el("h1", "", "Euchre"), ...buttons.map((b) => button(b)), el("div", "links", links.map((b) => button(b, "link")))]));
}

/** Before the first start of all: whether they know the game. */
export function showPlayed(question: string, answers: readonly Button[]): void {
  show(el("main", "start played", [el("h1", "", "Euchre"), el("p", "asks", question), ...answers.map((b) => button(b))]));
}

/** How a verdict looks: a tick and green for a good one, another mark and colour for one that could be better. */
export const verdictClass = (good: boolean | undefined): string => (good === undefined ? "" : good ? "good" : "better-one");

/** The reason for a move, or the button that asks for it. */
export const whyNode = (why: string | Button): HTMLElement => el("p", "why", typeof why === "string" ? why : [button(why, "ask")]);

export function showEnd(title: string, buttons: readonly Button[], leave: Button): void {
  show(el("main", "end", [header("", leave), el("h1", "", title), ...buttons.map((b) => button(b))]));
}

/** A box to tick, with its words beside it. `change` says whether it took the tap: one it didn't leaves the box as it was. */
export interface Tick {
  readonly text: string;
  readonly on: boolean;
  readonly change: (on: boolean) => boolean;
}
function tickBox({ text, on, change }: Tick): HTMLElement {
  const box = document.createElement("input");
  box.type = "checkbox";
  box.checked = on;
  box.addEventListener("change", () => {
    if (!change(box.checked)) box.checked = !box.checked;
  });
  return el("label", "tick", [box, el("span", "", text)]);
}

/** A question before going on: a few answers, the one of `last` time with a tick, and under them a box with a line on it. */
export function showQuestion(title: string, answers: readonly Button[], last: number, tick: Tick, aside: string, leave: Button): void {
  const nodes = answers.map((b, i) => {
    const node = button(i === last ? { ...b, text: `✓ ${b.text}` } : b);
    if (i === last) node.setAttribute("aria-label", `${b.text}, as last time${b.under ? `: ${b.under}` : ""}`);
    return node;
  });
  show(el("main", "end question", [header("", leave), el("h1", "", title), ...nodes, el("div", "ticks", [tickBox(tick), el("p", "aside", aside)])]));
}

/** What can be set: one choice of a few, and a box. Gives what puts the mark on another choice, there and then. */
export function showSettings(title: string, question: string, choices: readonly Button[], tick: Tick, leave: Button): (chosen: number) => void {
  const nodes = choices.map((b) => button(b));
  show(el("main", "end list settings", [titled(title, leave), el("p", "asks", question), ...nodes, tickBox(tick)]));
  return (chosen) =>
    nodes.forEach((node, i) => {
      const { text, under } = choices[i]!;
      // (The words themselves come first in the button: see button().)
      node.firstChild!.textContent = i === chosen ? `✓ ${text}` : text;
      node.classList.toggle("quiet", i !== chosen);
      node.setAttribute("aria-label", under ? `${text}: ${under}` : text);
      node.setAttribute("aria-pressed", String(i === chosen));
    });
}

/** A box to write in, a line for how to be reached, what goes with it, and Send. Gives what puts a changed note on it. */
export function showNote(first: Note, attached: string, on: { readonly write: (more: { message?: string; contact?: string }) => void; readonly send: () => void }, leave: Button): (note: Note) => void {
  const head = titled(TITLE, leave);
  const message = document.createElement("textarea");
  message.maxLength = MAX_MESSAGE;
  message.value = first.draft.message;
  message.addEventListener("input", () => on.write({ message: message.value }));
  const contact = document.createElement("input");
  contact.type = "text";
  contact.maxLength = MAX_CONTACT;
  contact.value = first.draft.contact;
  contact.autocomplete = "off";
  contact.autocapitalize = "off";
  contact.spellcheck = false;
  contact.addEventListener("input", () => on.write({ contact: contact.value }));
  const field = (label: string, input: HTMLElement, className: string) => el("label", `field ${className}`, [el("span", "", label), input]);
  const problem = el("p", "problem");
  problem.setAttribute("role", "alert");
  const send = button({ text: "", press: () => undefined });
  send.type = "submit";
  const form = el("form", "", [field("What works? What is confusing?", message, "message"), field("How to reach you (optional)", contact, "contact"), el("p", "attached", attached), problem, send]) as HTMLFormElement;
  form.noValidate = true;
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    on.send();
  });
  const root = el("main", "end note-page", [head, form]);
  // Which of the two stays where there is room for one only.
  for (const input of [message, contact]) input.addEventListener("focus", () => root.classList.toggle("reaching", input === contact));

  // The phone's keyboard lies over the page without making it any smaller: the page is kept to what can be seen.
  const seen = window.visualViewport;
  const keepInSight = () => {
    if (!root.isConnected) {
      seen?.removeEventListener("resize", keepInSight);
      seen?.removeEventListener("scroll", keepInSight);
      return;
    }
    // (Magnified with two fingers, it is for the player to move about in.)
    if (!seen || seen.scale > 1.01) return;
    root.style.height = `${seen.height}px`;
    root.style.top = `${seen.offsetTop}px`;
    root.dataset.room = roomFor(seen.height, innerHeight);
  };
  const put = (note: Note) => {
    message.readOnly = contact.readOnly = note.sending;
    if (problem.textContent !== note.problem) problem.textContent = note.problem;
    send.textContent = sendText(note);
    // (Not `disabled`, which would drop the focus.)
    if (note.sending) send.setAttribute("aria-disabled", "true");
    else send.removeAttribute("aria-disabled");
  };
  show(root);
  seen?.addEventListener("resize", keepInSight);
  seen?.addEventListener("scroll", keepInSight);
  keepInSight();
  put(first);
  return put;
}

/** What there is to learn, and apart from it the game that puts it together. */
export function showList(title: string, lessons: readonly Button[], last: Button | null, leave: Button): void {
  const head = titled(title, leave);
  show(el("main", "end list", [head, ...lessons.map((b) => button(b)), ...(last ? [button(last, "big last")] : [])]));
}

/** All the words at once, each a button to what it means. */
export function showWords(title: string, words: readonly Button[], leave: Button): void {
  const head = titled(title, leave);
  show(el("main", "end words", [head, el("div", "word-list", words.map((b) => button(b, "word")))]));
}

/** Cards with what is to be said of each under it. */
export const shownCards = (cards: readonly Shown[]): HTMLElement[] =>
  cards.map(({ card, beside, caption, mark, dim }) => el("figure", `shown${mark ? " marked" : ""}${dim ? " gone" : ""}`, [beside?.length ? el("div", "several", [card, ...beside].map(cardPicture)) : cardPicture(card), ...(caption ? [el("figcaption", "", caption)] : [])]));

/** The screen before a lesson. */
export function showExplainer(title: string, parts: readonly Part[], on: Button, leave: Button): void {
  const head = titled(title, leave);
  const body = parts.map((part) => {
    if (typeof part === "string") return el("p", "", part);
    if ("text" in part) return el("p", "trump-is", [icon(part.suit), part.text]);
    if ("aside" in part) return el("p", "aside", part.aside);
    if ("point" in part) return el("p", "point", part.point);
    return el("div", "row", shownCards(part));
  });
  show(el("main", "end explainer", [head, el("div", "told", body), button(on)]));
}

/** How a hand of the memory game went: a mark for each question, and a small stir of the cards' suits if it went very well. */
export function showScore(title: string, marks: readonly boolean[], text: string, fine: boolean, on: Button, leave: Button): void {
  const row = el("p", "marks", marks.map((right) => el("span", right ? "good" : "better-one")));
  row.setAttribute("aria-hidden", "true");
  const stir = el("div", "stir", SUITS.map(icon));
  stir.setAttribute("aria-hidden", "true");
  show(el("main", `end score-end${fine ? " fine" : ""}`, [header("", leave), ...(fine ? [stir] : []), el("h1", "", title), row, ...(text ? [el("p", "text", text)] : []), button(on)]));
}

/** The seven trump as cards, strongest first, the two jacks by name. */
export function showSeven(on: Button, leave: Button): void {
  const [right, left, ...rest] = sevenTrump(SEVEN.suit);
  const jack = (card: Card, [name, what]: readonly [string, string]) => el("figure", "", [cardPicture(card), el("figcaption", "", [el("b", "", name), el("span", "", what)])]);
  const head = titled(SEVEN.title, leave);
  show(
    el("main", "end seven", [
      head,
      el("p", "example", SEVEN.example),
      el("div", "trumps", [el("div", "row", [jack(right!, SEVEN.right), jack(left!, SEVEN.left)]), el("div", "row", rest.map(cardPicture))]),
      el("p", "matters", SEVEN.why),
      button(on),
    ]),
  );
}

/** A seat's name for the drawn table, the dealer's marked. */
const nameNode = (state: HandState, seat: Seat, tag = "span"): HTMLElement => {
  const { dealer } = seatMarks(state, seat);
  return el(tag, `name${dealer ? " dealer" : ""}`, [seatName(seat), ...(dealer ? [el("span", "deals", " dealer")] : [])]);
};

/** The table on the screen now; it stays up, and changes piece by piece, for as long as a hand is played on it. */
let table: { root: HTMLElement; parts: Record<string, HTMLElement>; seats: HTMLElement[] } | null = null;

const PLACES = ["you", "left", "partner", "right"] as const;

function newTable(leave: Button): NonNullable<typeof table> {
  const parts = {
    header: header("", leave),
    called: el("p", "called"),
    tricks: el("p", "tricks"),
    line: el("p", "line"),
    middle: el("div", "middle"),
    announce: el("div", "announce"),
    buttons: el("div", "buttons"),
    hand: el("div", "hand"),
  };
  parts.hand.setAttribute("role", "group");
  parts.hand.setAttribute("aria-label", "Your cards");
  const seats = PLACES.map((place) => el("div", `seat ${place}`));
  const root = el("main", "table", [
    el("div", "facts", [parts.header, parts.called, parts.tricks, parts.line]),
    el("div", "felt", [...seats, parts.middle, parts.announce]),
    parts.buttons,
    parts.hand,
  ]);
  show(root);
  return { root, parts, seats };
}

function showTable(t: Table, leave: Button): void {
  if (!table || !table.root.isConnected) table = newTable(leave);
  const { root, parts, seats } = table;
  root.classList.toggle("asking", t.asking);
  parts.header!.querySelector(".score")!.textContent = t.top;
  if (typeof t.called === "string") parts.called!.textContent = t.called;
  else if (parts.called!.textContent !== t.called.text) {
    parts.called!.innerHTML = suitIcon(t.called.suit);
    parts.called!.append(t.called.text);
  }
  parts.called!.classList.toggle("deals", typeof t.called === "string");
  parts.tricks!.textContent = t.tricks;
  parts.announce!.replaceChildren(...(t.announce ? announcement(t.state) : []));
  parts.announce!.hidden = !t.announce;
  if (parts.line!.textContent !== t.line) parts.line!.textContent = t.line;
  parts.line!.classList.toggle("yours", t.turn === YOU);
  parts.line!.classList.toggle("good", t.good === true);
  parts.line!.classList.toggle("wordy", t.line.length > 40);

  for (const seat of SEATS) {
    const played = t.plays.find((p) => p.seat === seat)?.card;
    const note = t.out === seat ? "Sitting out" : t.passed.includes(seat) ? "Passed" : "";
    const node = seats[seat]!;
    node.classList.toggle("turn", t.turn === seat);
    node.classList.toggle("takes", t.taker === seat);
    node.classList.toggle("loses", t.taker !== undefined && t.taker !== seat);
    const key = `${played ? cardKey(played) : ""}|${note}|${t.hush ? "" : t.state.dealer}`;
    if (node.dataset.shows === key) continue;
    node.dataset.shows = key;
    const place = played ? cardPicture(played) : el("span", `space${note ? " note" : ""}`, note);
    node.replaceChildren(t.hush ? el("span", "name", seatName(seat)) : nameNode(t.state, seat), place);
  }

  const up = t.upcard ? cardKey(t.upcard) : "";
  if (parts.middle!.dataset.shows !== up) {
    parts.middle!.dataset.shows = up;
    parts.middle!.replaceChildren(...(t.upcard ? [cardPicture(t.upcard)] : []));
  }

  const buttons = [...(t.buttons ?? []), ...(t.again ? [{ ...t.again, quiet: true }] : [])];
  parts.buttons!.replaceChildren(...buttons.map((b) => button(b)));
  parts.buttons!.hidden = buttons.length === 0;
  parts.buttons!.classList.toggle("cards", !!buttons[0]?.card);
  parts.buttons!.classList.toggle("picking", buttons[0]?.picked !== undefined);
  parts.buttons!.classList.toggle("many", buttons.length > 2 && !buttons[0]?.card);

  parts.hand!.classList.toggle("yours", !!t.tap);
  root.style.setProperty("--n", String(Math.max(5, t.hand.length)));
  const old = new Map([...parts.hand!.children].map((n) => [(n as HTMLElement).dataset.card, n as HTMLButtonElement]));
  const cards = t.hand.map((card) => {
    const key = cardKey(card);
    let node = old.get(key);
    if (!node) {
      node = document.createElement("button");
      node.type = "button";
      node.dataset.card = key;
      node.innerHTML = cardSvg(card);
    }
    const dim = !!t.tap && !!t.dim?.(card);
    node.className = `card${dim ? " dim" : ""}`;
    node.setAttribute("aria-label", capital(cardName(card)) + (dim ? ", can't be played now" : ""));
    if (t.tap && !dim) node.removeAttribute("aria-disabled");
    else node.setAttribute("aria-disabled", "true");
    node.onclick = () => t.tap?.(card);
    return node;
  });
  if (cards.length !== parts.hand!.children.length || cards.some((c, i) => parts.hand!.children[i] !== c)) parts.hand!.replaceChildren(...cards);
  fit();
}

/** One card to compare: under "You played", or "Better". */
function side(label: string, action: Action, state: HandState, better: boolean): HTMLElement {
  const what =
    action.type === "play" || action.type === "discard"
      ? cardPicture(action.card)
      : el("span", "said", [...(action.type === "pass" ? [] : [icon(action.type === "callTrump" ? action.suit : state.upcard.suit)]), sayText(action, state)]);
  return el("figure", `side${better ? " better" : ""}`, [el("figcaption", "", label), what]);
}

export function icon(suit: Suit): Element {
  const holder = el("span");
  holder.innerHTML = suitIcon(suit);
  return holder.firstElementChild!;
}

/** "Left called", and under it the suit; for the eye, as the page says it in words of its own. */
export function announcement({ maker, trump, alone }: HandState): HTMLElement[] {
  return [el("span", "", `${seatName(maker!)} called`), el("b", "", [icon(trump!), trump!]), ...(alone ? [el("span", "", "alone")] : [])];
}

/** What was on the table: the cards of the trick with whose they were, or the turned-up card. */
function onTable(state: HandState): HTMLElement | null {
  const figure = (label: HTMLElement, card: Card) => el("figure", "", [cardPicture(card), label]);
  if (state.phase === "bid1") return el("div", "row", [figure(el("figcaption", "", `Turned up. ${dealsText(state.dealer)}.`), state.upcard)]);
  if (state.phase === "bid2") return el("p", "", `Everyone had passed on ${state.upcard.suit}. ${dealsText(state.dealer)}.`);
  if (state.phase !== "play" || !state.trick) return null;
  if (state.trick.plays.length === 0) return el("p", "", "You were going first.");
  return el("div", "row", state.trick.plays.map((p) => figure(nameNode(state, p.seat, "figcaption"), p.card)));
}

export interface LookBack {
  readonly id: string;
  /** The hand as it is now, for when there is no moment to show. */
  readonly state: HandState;
  readonly top: string;
  /** What there is to say first, right under the cards; `good` for a right answer, false for one that could be better. */
  readonly title: string;
  readonly good?: boolean | undefined;
  /** As for a table. */
  readonly long?: boolean | undefined;
  /** The cards that show why the answer is right. */
  readonly proof?: readonly Shown[] | undefined;
  /** A line under the title when there is no moment to show. */
  readonly text?: string | undefined;
  readonly moment?:
    | {
        readonly heading: string;
        readonly mistake: Mistake;
        /** The reason, or the button that asks for it. */
        readonly why: string | Button;
        /** The move made was right: it stands alone. */
        readonly right: boolean;
      }
    | undefined;
  readonly buttons: readonly Button[];
}

/** After a hand, and after a puzzle: what happened, one moment to look at again, and where to go next. */
function showLookBack({ top, title, good, text, proof, moment, buttons }: LookBack, leave: Button): void {
  const body: HTMLElement[] = [];
  const said = el("h1", verdictClass(good), title);
  if (moment) {
    const { mistake: m, right } = moment;
    const hand = m.before.hands[m.before.turn]!;
    const table = onTable(m.before);
    const row = el("div", "row", sortHand(hand, m.before.trump).map(cardPicture));
    const verb = m.better.type === "play" ? "You played" : m.better.type === "discard" ? "You threw" : "You said";
    const pair = right ? [side(verb, m.better, m.before, true)] : [side(verb, m.chosen, m.before, false), side("Better", m.better, m.before, true)];
    const called = m.before.trump ? [el("p", "called", [icon(m.before.trump), calledText(m.before)])] : [];
    body.push(el("div", "moment", [...called, ...(table ? [table] : []), el("p", "", "Your hand"), row]), el("div", "verdict", [said, ...(moment.heading ? [el("h2", verdictClass(false), moment.heading)] : []), el("div", "pair", pair), whyNode(moment.why)]));
  } else body.push(...(proof ? [el("div", "proof", shownCards(proof))] : []), said, el("p", "text", text ?? ""));
  const root = el("main", `lookback${moment ? "" : " short"}`, [
    header(top, leave),
    el("div", "body", body),
    el("div", "buttons", buttons.map((b) => button(b))),
  ]);
  show(root);
  fit();
}

export const drawnTable: View = { dealTime: 1100, showTable, showLookBack, refit: fit };

/** The phone's own text size, as a factor of the usual one: 1 is normal. */
export function textScale(): number {
  const probe = el("span", "probe", "x");
  document.body.append(probe);
  const size = parseFloat(getComputedStyle(probe).fontSize);
  probe.remove();
  // On an iPhone the probe is in the system's text style, which is 17 px at the normal setting; elsewhere in the browser's own, 16.
  const usual = CSS.supports("font", "-apple-system-body") && CSS.supports("-webkit-touch-callout", "none") ? 17 : 16;
  return Math.min(1.5, Math.max(1, size / usual || 1));
}

const RATIO = 1.4;
/** The smallest cards to put up with before the text gives way instead (it never goes below its usual size). */
const LEAST = { table: 58, look: 40 } as const;
const MOST = 150;

/**
 * Makes everything fit without scrolling: text as large as the phone asks for, cards as large as the
 * room that leaves. Only when cards would get too small to read does enlarged text come back towards
 * its usual size.
 */
export function fit(): void {
  const root = page().firstElementChild as HTMLElement | null;
  if (!root) return;
  const wanted = textScale();
  for (let t = wanted; ; t = Math.max(1, t - 0.05)) {
    document.documentElement.style.setProperty("--t", t.toFixed(3));
    if (fitCards(root) || t <= 1) return;
  }
}

/** Sizes the cards for the text as it is now; false if they came out too small, or something still sticks out. */
function fitCards(root: HTMLElement): boolean {
  const set = (name: string, px: number) => root.style.setProperty(name, `${Math.floor(px)}px`);
  const boxes = [root, ...root.querySelectorAll<HTMLElement>(".body, .moment, .buttons, .big, .said, .told")];
  const fits = () => boxes.every((box) => box.scrollHeight <= box.clientHeight + 1 && box.scrollWidth <= box.clientWidth + 1);
  if (root.classList.contains("table")) {
    const felt = root.querySelector<HTMLElement>(".felt")!;
    const hand = root.querySelector<HTMLElement>(".hand")!;
    const n = Number(root.style.getPropertyValue("--n")) || 5;
    const low = innerHeight < 500 && innerWidth > innerHeight;
    set("--h", Math.min(130, (hand.clientWidth - 8) / n - 6, (innerHeight * (low ? 0.36 : 0.19)) / RATIO));
    set("--c", 20);
    const name = Math.max(...[...root.querySelectorAll<HTMLElement>(".seat .name")].map((n) => n.offsetHeight)) + 4;
    const [w, h] = [felt.clientWidth, felt.clientHeight];
    const asking = root.classList.contains("asking");
    const tall = low ? (asking ? h - 2 * name - 8 : h - name - 8) : asking ? h - 2 * name - 12 : (h - 2 * name - 16) / 2;
    const wide = low ? w / 4 - 10 : w / 3 - 10;
    const c = Math.min(MOST, tall / RATIO, wide);
    set("--c", Math.max(40, c));
    return c >= LEAST.table && fits();
  }
  if (root.classList.contains("seven") || root.classList.contains("explainer")) {
    // (On a phone on its side six side by side leave something at the edges.)
    for (let c = innerHeight < 500 && innerWidth > innerHeight ? Math.min(MOST, innerWidth / 7.4) : MOST; c >= (root.classList.contains("learn") ? 26 : LEAST.look); c -= 2) {
      set("--c", c);
      if (fits()) return c >= LEAST.table;
    }
    return false;
  }
  if (root.classList.contains("lookback")) {
    for (let c = MOST; c >= 32; c -= 2) {
      set("--c", c);
      if (fits()) return c >= LEAST.look;
    }
    return false;
  }
  return fits();
}
