import "./tableText.css";
import { type Card, cardKey } from "../engine/cards";
import { type HandState, type LoggedAction, type Seat, type Trick, teamOf } from "../engine/hand";
import { sortHand } from "../table/layout";
import type { Table3D } from "../table/scene";
import { placesSpoken, seatNumbersOn } from "./seatPlace";
import { SEAT_NAMES, SUIT_NAMES, TEAM_NAMES, playerIsYou, verb } from "./hud";

/**
 * The table in words, for a screen reader: the cards are drawn on a canvas, which says nothing.
 *
 * A visually hidden section holds what the player can see: who deals and the upcard, trump and who
 * called it, the bids, the trick on the table by player, the tricks taken and the score, and the hand
 * as real buttons in the order of the number keys (a card that may not be played says so, and choosing
 * it gives the same refusal a click does). A polite live region says the bids, the cards, who takes
 * each trick and how the hand ended, a few at a time.
 *
 * Only what the player may see goes in: of the four hands it reads the viewer's own and no other, and of
 * the cards put away only the upcard, which everyone saw. It changes nothing about the look.
 *
 * `attachTableText(table)` is called once; after that whoever puts a position on the table says so
 * with `describeTable` (the game, a friends' table, a puzzle or retry, the replay).
 */

const RANK_NAMES: Record<Card["rank"], string> = { "9": "Nine", "10": "Ten", J: "Jack", Q: "Queen", K: "King", A: "Ace" };

/** "Jack of spades". */
export function cardName(card: Card): string {
  return `${RANK_NAMES[card.rank]} of ${SUIT_NAMES[card.suit].toLowerCase()}`;
}

const lower = (card: Card) => cardName(card).toLowerCase();

export interface TableTextOptions {
  /** The match score, the viewer's side first; left out where there is none (a puzzle from the pack). */
  readonly scores?: readonly number[] | null;
  /**
   * How many of the hand's finished tricks have gone to their piles. The last one may still lie in the
   * middle while its winner's card is lit: until it is gathered it is read as the trick on the table and
   * neither it nor the hand's result is counted, as on the score box.
   */
  readonly counted?: number;
  /** A position only looked at (a game being watched, the replay): the hand is a list, not buttons. */
  readonly readOnly?: boolean;
}

/** A seat's name as the table shows it ("You" for South at your own table), and the verb that goes with it. */
const who = (seat: Seat, _viewer?: Seat): string => SEAT_NAMES[seat]!;
const does = (seat: Seat, _viewer: Seat, plain: string, third: string): string => verb(seat, plain, third);

/** How many cards a full trick has: three in a lone hand. */
const trickSize = (hand: HandState) => (hand.sittingOut === null ? 4 : 3);

function trickText(trick: Trick, viewer: Seat): string {
  return trick.plays.map((p, i) => `${who(p.seat, viewer)} ${i === 0 ? "led" : "played"} the ${lower(p.card)}`).join(", ");
}

/** The position in a few plain sentences, from one seat. Reads that seat's hand and no other. */
export function tableFacts(hand: HandState, viewer: Seat, options: TableTextOptions = {}): string[] {
  const facts: string[] = [];
  const counted = Math.min(options.counted ?? hand.tricks.length, hand.tricks.length);
  const played = hand.log.some((e) => e.action.type === "play");
  const bidding = hand.phase === "bid1" || hand.phase === "bid2";
  facts.push(`${who(hand.dealer, viewer)} ${does(hand.dealer, viewer, "deal", "deals")}.`);
  if (seatNumbersOn()) facts.push(`${placesSpoken(hand.dealer, SEAT_NAMES)}.`);

  const orderedUp = hand.log.some((e) => e.action.type === "orderUp");
  if (hand.phase === "bid1") facts.push(`Upcard: ${lower(hand.upcard)}.`);
  else if (!orderedUp) facts.push(`The ${lower(hand.upcard)} was turned down.`);
  else if (!played && hand.sittingOut !== hand.dealer) facts.push(`${who(hand.dealer, viewer)} picked up the ${lower(hand.upcard)}.`);

  if (hand.trump !== null && hand.maker !== null) {
    facts.push(`${SUIT_NAMES[hand.trump]} are trump, called by ${who(hand.maker, viewer).replace(/^You$/, "you")}${hand.alone ? ", alone" : ""}.`);
    if (hand.sittingOut !== null) facts.push(`${who(hand.sittingOut, viewer)} ${does(hand.sittingOut, viewer, "sit", "sits")} out.`);
  } else if (bidding) {
    const passes = hand.log.filter((e) => e.action.type === "pass").map((e) => who(e.seat, viewer));
    if (passes.length > 0) facts.push(`Passed so far: ${passes.join(", ")}.`);
  }

  // The trick on the table: the one being played, or the one just finished and not yet gathered.
  const waiting = counted < hand.tricks.length ? hand.tricks[counted]! : null;
  const number = counted + 1;
  if (waiting) facts.push(`Trick ${number}: ${trickText(waiting, viewer)}. ${who(waiting.winner!, viewer)} ${does(waiting.winner!, viewer, "take", "takes")} it.`);
  else if (hand.phase === "play" && hand.trick) {
    if (hand.trick.plays.length > 0) facts.push(`Trick ${number}: ${trickText(hand.trick, viewer)}.`);
    else facts.push(`Trick ${number}: ${who(hand.turn, viewer)} ${does(hand.turn, viewer, "lead", "leads")}.`);
  }

  if (hand.phase !== "done" && !waiting) {
    const doing = bidding ? "bid" : hand.phase === "discard" ? "discard" : "play";
    facts.push(hand.turn === 0 && playerIsYou() ? `Your turn to ${doing}.` : `${who(hand.turn, viewer)} to ${doing}.`);
  }

  if (hand.phase === "play" || hand.phase === "done") {
    const tricks = [0, 0];
    for (const t of hand.tricks.slice(0, counted)) tricks[teamOf(t.winner!)]!++;
    facts.push(`Tricks taken: ${TEAM_NAMES[0]} ${tricks[0]}, ${TEAM_NAMES[1]} ${tricks[1]}.`);
  }
  if (options.scores) facts.push(`Score: ${TEAM_NAMES[0]} ${options.scores[0]}, ${TEAM_NAMES[1]} ${options.scores[1]}.`);
  return facts;
}

/** One bid, discard or card, said as it happens. A discard is named only to the player who made it. */
export function moveText(hand: HandState, index: number, viewer: Seat): string {
  const { seat, action } = hand.log[index]!;
  const name = who(seat, viewer);
  const say = (plain: string, third: string) => `${name} ${does(seat, viewer, plain, third)}`;
  switch (action.type) {
    case "pass":
      return say("pass", "passes");
    case "orderUp": {
      const suit = `${SUIT_NAMES[hand.upcard.suit]} are trump`;
      const alone = action.alone ? ", alone" : "";
      if (seat === hand.dealer) return `${say("pick", "picks")} up the ${lower(hand.upcard)}${alone}. ${suit}`;
      return `${say("order", "orders")} up the ${lower(hand.upcard)} to ${who(hand.dealer, viewer).replace(/^You$/, "you")}${alone}. ${suit}`;
    }
    case "callTrump":
      return `${say("call", "calls")} ${SUIT_NAMES[action.suit].toLowerCase()}${action.alone ? ", alone" : ""}`;
    case "discard":
      return seat === viewer ? `${say("discard", "discards")} the ${lower(action.card)}` : say("discard", "discards");
    case "play": {
      const before = hand.log.slice(0, index).filter((e) => e.action.type === "play").length;
      const lead = before % trickSize(hand) === 0;
      return `${lead ? say("lead", "leads") : say("play", "plays")} the ${lower(action.card)}`;
    }
  }
}

/** How a hand ended, in a sentence, with the score if there is one. */
export function resultText(hand: HandState, scores?: readonly number[] | null): string {
  const result = hand.result;
  if (!result) return "";
  if (result.kind === "thrownIn") return "Everyone passed. The deal moves on.";
  const makers = TEAM_NAMES[result.makers]!;
  const scorers = TEAM_NAMES[result.scoringTeam]!;
  const points = `${result.points} ${result.points === 1 ? "point" : "points"}`;
  const how =
    result.scoringTeam !== result.makers
      ? `${makers} took ${result.makerTricks} and were euchred: ${scorers} score ${points}`
      : result.makerTricks === 5
        ? `${makers} took all five${result.alone ? ", alone" : ""}: ${points}`
        : `${makers} made it with ${result.makerTricks} tricks: ${points}`;
  return `Hand over. ${how}.${scores ? ` Score ${scores[0]} to ${scores[1]}.` : ""}`;
}

// --- The page's part ---------------------------------------------------------------------------

interface Shown {
  readonly hand: HandState;
  readonly viewer: Seat;
  readonly counted: number;
  readonly options: TableTextOptions;
}

let table: Table3D | null = null;
let section: HTMLElement | null = null;
let factList: HTMLUListElement;
let handTitle: HTMLElement;
let handList: HTMLOListElement;
let log: HTMLElement;
let shown: Shown | null = null;
const buttons = new Map<string, HTMLElement>();

/** What is waiting to be said, and how much each matters: 0 a pass or a card, 1 trump or a trick, 2 the hand's end. */
let queue: { text: string; weight: number }[] = [];
let flushTimer = 0;
let firstQueued = 0;

function make<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

/**
 * Puts the hidden section on the page (once) and ties it to the table: which cards may be played, and
 * what choosing one does, are the table's own.
 */
export function attachTableText(to: Table3D): void {
  if (typeof document === "undefined") return;
  table = to;
  to.onInteractive = renderHand;
  if (section) return;
  section = make("section", "table-text");
  section.setAttribute("aria-label", "The table in words");
  factList = make("ul");
  handTitle = make("h3", "", "Your hand");
  handTitle.id = "table-text-hand";
  handList = make("ol");
  handList.setAttribute("aria-labelledby", handTitle.id);
  log = make("div");
  log.setAttribute("role", "log");
  log.setAttribute("aria-live", "polite");
  log.setAttribute("aria-label", "What just happened");
  section.append(make("h2", "", "The table"), factList, handTitle, handList, log);
  section.hidden = true;
  // Before the bid buttons, so the hand is read (and reached with Tab) first and the bid after it;
  // inside the HUD, so a dialog over the game hides it from the keyboard like everything else there.
  const hud = document.querySelector(".hud");
  const prompt = hud?.querySelector(":scope > .prompt");
  if (hud && prompt) hud.insertBefore(section, prompt);
  else (hud ?? document.body).append(section);
  handList.addEventListener("focusin", (e) => table?.setFocused((e.target as HTMLElement).dataset.card ?? null));
  handList.addEventListener("focusout", () => table?.setFocused(null));
}

function sameDeal(a: HandState, b: HandState): boolean {
  return a.dealer === b.dealer && cardKey(a.upcard) === cardKey(b.upcard) && a.log.length <= b.log.length && a.log.every((e, i) => sameMove(e, b.log[i]!));
}

function sameMove(a: LoggedAction, b: LoggedAction): boolean {
  if (a.seat !== b.seat || a.action.type !== b.action.type) return false;
  return !("card" in a.action) || !("card" in b.action) || cardKey(a.action.card) === cardKey(b.action.card);
}

/**
 * Says what is on the table now, from `viewer`'s chair (null: nothing is). When the position follows on
 * from the one before by a move or two, those moves are also said aloud.
 */
export function describeTable(hand: HandState | null, viewer: Seat = 0, options: TableTextOptions = {}): void {
  if (!section) return;
  if (!hand) {
    shown = null;
    section.hidden = true;
    queue = [];
    return;
  }
  const counted = Math.min(options.counted ?? hand.tricks.length, hand.tricks.length);
  const before = shown;
  shown = { hand, viewer, counted, options };
  section.hidden = false;

  const follows = before !== null && before.viewer === viewer && sameDeal(before.hand, hand);
  if (follows) {
    const added = hand.log.length - before.hand.log.length;
    // A jump of several moves (a replay scrubbed, a table caught up on) is not read out move by move.
    if (added <= 2) {
      for (let i = before.hand.log.length; i < hand.log.length; i++) {
        const type = hand.log[i]!.action.type;
        say(moveText(hand, i, viewer), type === "orderUp" || type === "callTrump" ? 1 : 0);
      }
    }
    for (const trick of hand.tricks.slice(before.counted, counted)) say(`${who(trick.winner!, viewer)} ${does(trick.winner!, viewer, "take", "takes")} the trick`, 1);
    const over = (s: Shown) => s.hand.phase === "done" && s.counted === s.hand.tricks.length;
    if (over(shown) && !over(before)) say(resultText(hand, options.scores), 2);
  } else {
    queue = [];
    if (hand.log.length === 0) say(`New hand. ${who(hand.dealer, viewer)} ${does(hand.dealer, viewer, "deal", "deals")}. Upcard: ${lower(hand.upcard)}`, 1);
  }

  factList.replaceChildren(...tableFacts(hand, viewer, options).map((fact) => make("li", "", fact)));
  renderHand();
}

/** The hand as buttons, in the order of the number keys; kept in place from one position to the next so the focus stays put. */
function renderHand(): void {
  if (!section || !shown) return;
  const { hand, viewer, options } = shown;
  const own = viewer === 0 && playerIsYou();
  handTitle.textContent = own ? "Your hand" : `${SEAT_NAMES[viewer]}'s hand`;
  const cards = sortHand(hand.hands[viewer] ?? [], hand.trump);
  const focusedKey = document.activeElement instanceof HTMLElement && handList.contains(document.activeElement) ? (document.activeElement.dataset.card ?? null) : null;
  const focusedIndex = focusedKey === null ? -1 : [...handList.children].findIndex((li) => (li.firstElementChild as HTMLElement | null)?.dataset.card === focusedKey);
  const out = hand.sittingOut === viewer && hand.trump !== null;
  const choosing = table?.choosing === true && !options.readOnly;

  const items: HTMLLIElement[] = [];
  const keep = new Set<string>();
  cards.forEach((card, i) => {
    const key = cardKey(card);
    keep.add(key);
    let node = buttons.get(key);
    const wantButton = !options.readOnly;
    if (!node || (node instanceof HTMLButtonElement) !== wantButton) {
      node = wantButton ? make("button") : make("span");
      if (node instanceof HTMLButtonElement) {
        node.type = "button";
        node.addEventListener("click", () => table?.activate(key));
      }
      node.dataset.card = key;
      buttons.set(key, node);
    }
    const refused = out || (choosing && !table!.playable(key));
    const why = out ? ", sitting out" : refused ? ", can't be played" : "";
    node.textContent = `${cardName(card)}${why}`;
    if (node instanceof HTMLButtonElement) {
      node.setAttribute("aria-disabled", String(refused));
      // The number key that plays it.
      node.setAttribute("aria-keyshortcuts", String(i + 1));
    }
    const li = (node.parentElement as HTMLLIElement | null) ?? make("li");
    if (node.parentElement !== li) li.append(node);
    items.push(li);
  });
  for (const key of [...buttons.keys()]) if (!keep.has(key)) buttons.delete(key);
  // Only touch the list when its cards or their order changed: moving a button drops the focus on it.
  const same = items.length === handList.children.length && items.every((li, i) => handList.children[i] === li);
  if (!same) {
    handList.replaceChildren(...items);
    if (focusedKey !== null) {
      // The card that had the focus is still here: back on it. It was played: on to the one that took its place.
      const next = buttons.get(focusedKey) ?? (items[Math.min(focusedIndex, items.length - 1)]?.firstElementChild as HTMLElement | undefined);
      if (next instanceof HTMLButtonElement) next.focus();
      else table?.setFocused(null);
    }
  }
}

/** Queues a line for the live region. Lines are said a few at a time; when many pile up (Instant speed) the cards and passes give way to the tricks and results. */
function say(text: string, weight: number): void {
  if (!text) return;
  const now = performance.now();
  if (queue.length === 0) firstQueued = now;
  queue.push({ text, weight });
  clearTimeout(flushTimer);
  // A hand's end is said at once (a dialog is about to cover the game); otherwise after a short quiet, a second at most.
  const wait = weight >= 2 ? 0 : Math.max(0, Math.min(280, firstQueued + 1000 - now));
  flushTimer = window.setTimeout(flush, wait);
}

function flush(): void {
  if (queue.length === 0 || !section) return;
  let lines = queue;
  queue = [];
  if (lines.length > 3) {
    const heavy = lines.filter((l) => l.weight > 0);
    lines = heavy.length > 0 ? heavy : lines.slice(-2);
  }
  log.append(make("div", "", `${lines.map((l) => l.text).join(". ")}.`.replace(/\.\.$/, ".")));
  // The log keeps the last few lines; older ones have been said.
  while (log.childElementCount > 5) log.firstElementChild!.remove();
}

/** For tests and checks: what has been said and not yet cleared, newest last. */
export function spokenLines(): string[] {
  return section ? [...log.children].map((n) => n.textContent ?? "") : [];
}
