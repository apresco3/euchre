import type { Card, Suit } from "../engine/cards";
import { playSound } from "./sound";
import { type Action, type Seat, type Trick, SEATS, teamOf } from "../engine/hand";
import { placeShown, placeSpoken, seatNumbersOn } from "./seatPlace";

/** The HTML layer over the table: names, scores, trump, bid buttons and results. */

/** Seat and team names. South is "You", or the sender's name in a shared game (see setPlayerName). */
export const SEAT_NAMES: string[] = ["You", "West", "Partner", "East"];
export const TEAM_NAMES: string[] = ["You & Partner", "West & East"];
let playerName: string | null = null;

/** Whether South is the person at the screen (not a shared game's player). */
export function playerIsYou(): boolean {
  return playerName === null;
}

/** Names South after the player of a shared game, or back to "You" with null. */
export function setPlayerName(name: string | null): void {
  playerName = name;
  SEAT_NAMES[0] = name ?? "You";
  TEAM_NAMES[0] = `${name ?? "You"} & Partner`;
}

/** "deal"/"deals" style agreement for a seat as the subject. */
export function verb(seat: number, plain: string, third: string): string {
  return seat === 0 && playerIsYou() ? plain : third;
}

/** "your"/"Sam's" for South. */
export function playerPossessive(): string {
  return playerName === null ? "your" : `${playerName}'s`;
}

export const SUIT_SYMBOLS: Record<Suit, string> = { spades: "♠", hearts: "♥", clubs: "♣", diamonds: "♦" };
export const SUIT_NAMES: Record<Suit, string> = { spades: "Spades", hearts: "Hearts", clubs: "Clubs", diamonds: "Diamonds" };
const RED_SUITS = new Set<Suit>(["hearts", "diamonds"]);

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

/** The line of keys under a question ("Keys: Y yes · N no · Esc leaves"): it breaks between keys, never inside one. */
export function keysLine(text: string): HTMLParagraphElement {
  const line = el("p", "retry-keys");
  const parts = text.split(" · ");
  parts.forEach((part, i) => line.append(el("span", "", i < parts.length - 1 ? `${part} ·` : part), " "));
  return line;
}

/** Suit symbol (text presentation, so it isn't drawn as an emoji) in its color. */
export function suitSpan(suit: Suit, extraClass = ""): HTMLSpanElement {
  const span = el("span", `suit ${RED_SUITS.has(suit) ? "red" : "black"} suit-${suit} ${extraClass}`, SUIT_SYMBOLS[suit] + "\uFE0E");
  span.setAttribute("aria-label", SUIT_NAMES[suit]);
  return span;
}

/** A card in running text, such as "J♣". */
export function cardText(card: Card): HTMLSpanElement {
  const span = el("span", "card-text", card.rank);
  span.append(suitSpan(card.suit));
  span.setAttribute("aria-label", `${card.rank} of ${SUIT_NAMES[card.suit]}`);
  return span;
}

/** A small flat picture of a card, for panels. */
export function miniCard(card: Card): HTMLSpanElement {
  const node = el("span", `mini-card ${RED_SUITS.has(card.suit) ? "red" : "black"} suit-${card.suit}`);
  node.append(el("span", "mini-rank", card.rank), el("span", "mini-suit", SUIT_SYMBOLS[card.suit] + "\uFE0E"));
  node.setAttribute("aria-label", `${card.rank} of ${SUIT_NAMES[card.suit]}`);
  return node;
}

export interface BidRequest {
  readonly round: 1 | 2;
  readonly dealer: Seat;
  /** Suits allowed in round 2. */
  readonly suits: readonly Suit[];
  readonly canPass: boolean;
  readonly upcard: Card;
  /**
   * Whose bid it is, when not the player's own: a review's retry of another seat's move, made from
   * that player's chair. The prompt then says whose bid it is and names the others from there.
   */
  readonly seat?: Seat;
}

export interface PanelButton {
  readonly id: string;
  readonly label: string;
  readonly primary?: boolean;
  /** A lesser choice: set in a quieter row under the main buttons. */
  readonly minor?: boolean;
  /**
   * The choice that throws something away for good: drawn in red, and deaf for the first moment after
   * the dialog opens, so a second tap meant for the button that opened it can't land here.
   */
  readonly danger?: boolean;
  /**
   * The heading this button goes under ("Study this game", "Play"): buttons that share one stand in a
   * row of their own under it, in the order given. Buttons with none go in the plain row.
   */
  readonly group?: string;
  /** For a button with a look of its own. */
  readonly className?: string;
}

export interface PanelOptions {
  /** The button Escape stands for, if any. */
  readonly escapeId?: string;
  readonly className?: string;
  /**
   * Puts "Close" in the dialog's top right corner, answering with this id. Every sheet leaves the same
   * way: Close top right, one level up top left (`backId`), the way forward bottom right in gold.
   */
  readonly closeId?: string;
  /** Puts a way one level up ("‹ Menu") in the top left corner, answering with this id. */
  readonly backId?: string;
  /** What the way up is called: the place it goes back to. */
  readonly backLabel?: string;
  /** On a phone held upright the dialog comes up from the bottom edge, its buttons where the thumb is. */
  readonly sheet?: boolean;
  /** A result that went your way: the headline is gold. */
  readonly tone?: PanelTone;
  /** The header's buttons stay in use above this dialog (the end of a match: see main.ts). */
  readonly menuLive?: boolean;
}

export type PanelTone = "good" | "bad" | "plain";

/** How long the bid buttons ignore a tap when they come up under a finger that has just tapped. */
const TAP_GUARD_MS = 230;
/** A tap counts as "just now" for this long before the buttons appear. */
const RECENT_TAP_MS = 600;

/** Answers the dialog a node sits in as if a button with this id had been pressed; for controls inside a dialog's body. */
export function choosePanel(from: Element, id: string): void {
  from.dispatchEvent(new CustomEvent("panel-choose", { detail: id, bubbles: true }));
}

/** Whether a key press is meant for a text field, or is a browser or system shortcut. */
export function typingOrShortcut(e: KeyboardEvent): boolean {
  const field = (e.target instanceof HTMLInputElement && e.target.type !== "checkbox") || e.target instanceof HTMLTextAreaElement;
  return e.metaKey || e.ctrlKey || e.altKey || field;
}

/**
 * How much larger than its designed size the interface is drawn: 1 up to a laptop screen, more on a big
 * monitor where fixed pixel sizes would look small. The stylesheet zooms the HUD, the dialogs, the review
 * and the replay bar by `--ui-scale`.
 */
let uiScale = 1;

export function getUiScale(): number {
  return uiScale;
}

/** Works the scale out from the window's size. Returns whether it changed. */
export function updateUiScale(width = window.innerWidth, height = window.innerHeight): boolean {
  // Sized for about 1536x864; phones and laptops stay at 1, and the growth past that is damped a little.
  const raw = Math.min(width / 1536, height / 864);
  const next = raw <= 1 ? 1 : Math.min(2, Math.round((1 + (raw - 1) * 0.8) * 20) / 20);
  const changed = next !== uiScale;
  uiScale = next;
  document.documentElement.style.setProperty("--ui-scale", String(next));
  return changed;
}

/** The four cards of a trick in a cross, who played each, who led and who took it. */
export function trickView(trick: Trick): HTMLDivElement {
  const box = el("div", "trick-view");
  const cross = el("div", "peek-cross");
  for (const play of trick.plays) {
    const cell = el("div", `peek-seat peek-${play.seat}${play.seat === trick.winner ? " winner" : ""}`);
    const tags = [play.seat === trick.leader ? "led" : "", play.seat === trick.winner ? "won" : ""].filter(Boolean).join(", ");
    const name = el("div", "peek-name", SEAT_NAMES[play.seat]!);
    if (tags) name.append(el("span", "peek-tag", tags));
    cell.append(miniCard(play.card), name);
    cross.append(cell);
  }
  const winner = trick.winner!;
  const who = winner === 0 && playerIsYou() ? "You" : SEAT_NAMES[winner]!;
  box.append(cross, el("div", `peek-result team-${teamOf(winner)}`, `${who} took it`));
  return box;
}

export class Hud {
  readonly root = el("div", "hud");
  private readonly seats: HTMLDivElement[];
  private readonly bubbles: HTMLDivElement[];
  private readonly scoreRows: HTMLSpanElement[] = [];
  private readonly scoreTitle = el("div", "panel-title", "Score");
  private scoreBox: HTMLElement | null = null;
  private readonly trickRows: HTMLSpanElement[] = [];
  private readonly teamLabels: HTMLSpanElement[] = [];
  private readonly trumpBox = el("div", "panel trump-box");
  private readonly prompt = el("div", "prompt");
  private readonly note = el("div", "note");
  private timeLeft: number | null = null;
  /** The countdown in words, for a screen reader. */
  private readonly timeSaid = el("span", "seat-place-said");
  private readonly overlay = el("div", "overlay");
  private readonly peek = el("div", "peek");
  private readonly turnedDown = el("div", "chip turned-down");
  /** Opens the last-trick view; shown once a trick has been taken this hand. */
  readonly lastTrickButton = el("button", "chip chip-btn", "Last trick");
  /** In a game on cards played before: has the rest of the hand played for you (see GameController.skipHand). */
  readonly skipButton = el("button", "skip-btn");
  /** Beside it at the start of such a game: opens the list of hands to start from. */
  /** Goes back to the deal of this hand, or of the one before when you haven't moved in it. */
  readonly redoButton = el("button", "skip-btn redo-btn");
  readonly jumpButton = el("button", "skip-btn jump-btn", "Pick a hand");
  private readonly skipBar = el("div", "skip-bar");
  private readonly skipLine = el("div", "skip-line");
  private skipLineTimer = 0;
  readonly menu = el("div", "menu");
  /** Elements made inert while a dialog is open, and where focus goes back to after. */
  private inerted: Element[] = [];
  private focusBefore: Element | null = null;
  private onEscape: (() => void) | null = null;
  /** Whether a click beside the dialog closes it like Escape (only where the dialog named its way out). */
  private backdropCloses = false;
  private modalOpened = 0;
  /** The key listener of the bid prompt on screen, if any. */
  private bidKeys: ((e: KeyboardEvent) => void) | null = null;
  /** The bid prompt's buttons by their key, while it is up. */
  private bidTargets: Map<string, HTMLElement> | null = null;
  private noteTimer = 0;
  /** When the last tap or click anywhere began or ended, and until when the bid buttons are deaf to one (see askBid). */
  private lastPointer = -Infinity;
  private bidGuardUntil = 0;
  /** Told when the table is taken for something (see dismiss): the home page steps aside. */
  onDismiss: () => void = () => {};
  /** The chips under the score box: the card turned down, and "Last trick". */
  private readonly chips = el("div", "chips");
  private seatPoints: readonly { x: number; y: number }[] = [];
  private bubblePoints: readonly ({ x: number; y: number } | "above" | null)[] = [];
  private bottom: Seat = 0;
  private dealer: Seat | null = null;
  private seatBounds = { width: window.innerWidth, height: window.innerHeight };

  constructor(parent: HTMLElement) {
    const corner = el("div", "corner");
    const score = el("div", "panel score-box");
    this.scoreBox = score;
    this.timeSaid.setAttribute("role", "status");
    this.root.append(this.timeSaid);
    score.append(this.scoreTitle);
    TEAM_NAMES.forEach((name, team) => {
      const row = el("div", `score-row team-${team}`);
      const points = el("span", "points", "0");
      const tricks = el("span", "tricks", "");
      const label = el("span", "team-name", name);
      row.append(label, tricks, points);
      this.teamLabels.push(label);
      this.scoreRows.push(points);
      this.trickRows.push(tricks);
      score.append(row);
    });

    this.seats = SEATS.map((seat) => {
      const label = el("div", `seat seat-${seat}`);
      const dealer = el("span", "dealer-chip", "Dealer");
      dealer.title = "Dealer";
      // The seat number ("S1") is written for the eye; a screen reader gets it in full.
      const place = el("span", "seat-place");
      const short = el("span", "seat-place-tag");
      short.setAttribute("aria-hidden", "true");
      place.append(short, el("span", "seat-place-said"));
      label.append(el("span", "seat-name", SEAT_NAMES[seat]!), place, dealer, el("span", "caller-chip"), el("span", "seat-status"), el("span", "turn-tag"));
      return label;
    });
    // A tag that grows or shrinks (a name, a chip, a smaller letter beside a review) is placed for its new width, and
    // so are all of them when what they keep clear of does: the Menu can still be folding up when they are first placed.
    if (typeof ResizeObserver !== "undefined") {
      const sizes = new ResizeObserver(() => this.seatPoints.length > 0 && this.placeSeats());
      for (const node of [...this.seats, score, this.chips, this.menu]) sizes.observe(node);
    }
    this.bubbles = SEATS.map((seat) => el("div", `bubble bubble-${seat}`));

    this.trumpBox.hidden = true;
    this.turnedDown.hidden = true;
    this.lastTrickButton.hidden = true;
    this.lastTrickButton.title = "Show the last trick (or hold L)";
    const chips = this.chips;
    chips.append(this.turnedDown, this.lastTrickButton);
    // The name across the table steps aside for these (see placeSeats) as they come and go.
    new MutationObserver(() => this.placeSeats()).observe(chips, { attributes: true, childList: true, subtree: true, attributeFilter: ["hidden"] });
    corner.append(score, chips);
    this.note.setAttribute("role", "status");
    this.peek.addEventListener("click", () => this.hideLastTrick());
    this.overlay.addEventListener("keydown", (e) => this.overlayKey(e));
    // Escape works wherever the focus is, and so does a click beside a dialog that Escape would close.
    window.addEventListener("keydown", (e) => {
      if (e.key !== "Escape" || !this.modalOpen || !this.onEscape) return;
      e.preventDefault();
      this.onEscape();
    });
    this.overlay.addEventListener("pointerdown", (e) => {
      // Not in the dialog's first moment: a tap already on its way to the table when it came up isn't an answer.
      if (e.target === this.overlay && this.backdropCloses && performance.now() - this.modalOpened > 400) this.onEscape?.();
    });
    // The bid buttons can come up right where a finger has just tapped ("Next hand", a card, "Next puzzle"):
    // for a moment they take no tap, so that one can't land on Pass or on a call. Keys are never held back.
    const tapped = () => (this.lastPointer = performance.now());
    window.addEventListener("pointerdown", tapped, true);
    window.addEventListener("pointerup", tapped, true);
    this.prompt.addEventListener(
      "click",
      (e) => {
        // A click made by a key (or by pressBidKey) has no detail; one from a finger or the mouse counts its taps.
        if (e.detail === 0 || performance.now() >= this.bidGuardUntil) return;
        e.stopPropagation();
        e.preventDefault();
      },
      true,
    );
    this.skipButton.type = "button";
    this.jumpButton.type = "button";
    this.jumpButton.title = "Start these cards from a later hand";
    this.skipBar.setAttribute("role", "group");
    this.skipBar.setAttribute("aria-label", "Skip or redo a hand");
    this.redoButton.type = "button";
    this.redoButton.hidden = true;
    this.redoButton.setAttribute("aria-keyshortcuts", "R");
    this.skipBar.append(this.skipButton, this.redoButton, this.jumpButton);
    this.skipBar.hidden = true;
    this.skipLine.setAttribute("role", "status");
    this.skipLine.hidden = true;
    this.root.append(this.skipBar, this.skipLine);
    this.root.append(corner, this.trumpBox, this.menu, ...this.seats, ...this.bubbles, this.prompt, this.note, this.peek, this.overlay);
    parent.append(this.root);
  }

  /** Whether a dialog is open over the game. */
  get modalOpen(): boolean {
    return this.overlay.classList.contains("show");
  }

  /** Answers the dialog on screen as if its button with this id had been pressed; false when there is none. */
  answerPanel(id: string): boolean {
    const card = this.overlay.firstElementChild;
    if (!this.modalOpen || !card) return false;
    choosePanel(card, id);
    return true;
  }

  /** Screen y of the top of your hand: the bid buttons and notes sit just above it. */
  /** Adds a chip of the game's own under the score box. */
  addChip(chip: HTMLElement): void {
    this.chips.prepend(chip);
  }

  setHandTop(y: number): void {
    const edge = `${Math.round(y / uiScale)}px`;
    if (this.root.style.getPropertyValue("--hand-edge") === edge) return;
    this.root.style.setProperty("--hand-edge", edge);
    // The bid buttons have moved with it: the names and bids keep clear of them.
    if (this.prompt.classList.contains("show")) this.placeSeats();
  }

  /** Closes any dialog, bid prompt, note and trick view, e.g. when a new match starts. Their answers never come. */
  dismiss(): void {
    this.closeModal();
    this.closePrompt();
    this.onDismiss();
    this.hideLastTrick();
    this.hideSkipLine();
    this.setNote("");
  }

  /** Places seat labels and bubbles at these screen points. */
  positionSeats(
    points: readonly { x: number; y: number }[],
    bounds = { width: window.innerWidth, height: window.innerHeight },
    /** Centers for the bid bubbles, where they shouldn't hang under the names; "above" sets one over its name instead. */
    bubbles: readonly ({ x: number; y: number } | "above" | null)[] = [],
    /** The seat drawn at the bottom of the table (another's while their moves are reviewed). */
    bottom: Seat = 0,
  ): void {
    this.bottom = bottom;
    this.seatPoints = points;
    this.bubblePoints = bubbles;
    this.seatBounds = bounds;
    this.placeSeats();
  }

  /** Puts labels and bubbles at the last given points, kept on screen whatever their width is now. */
  private placeSeats(): void {
    // The HUD is zoomed by the interface scale, so screen points are brought into its own pixels.
    const z = uiScale;
    const bounds = { width: this.seatBounds.width / z, height: this.seatBounds.height / z };
    const inside = (x: number, node: HTMLElement) => {
      const margin = Math.min(Math.max(54, node.offsetWidth / 2 + 6), bounds.width / 2);
      return Math.max(margin, Math.min(bounds.width - margin, x));
    };
    // Every tag starts with its seat number; one that has no room for it lets it go (see the end).
    for (const label of this.seats) label.classList.remove("no-place");
    const boxOf = (node: HTMLElement | null) => {
      const b = node?.getBoundingClientRect();
      return b && b.width > 0 ? { left: b.left / z, right: b.right / z, top: b.top / z, bottom: b.bottom / z } : null;
    };
    // Lets the stylesheet keep the bid prompt clear of your hand on a phone. Set before the tags are
    // measured against the prompt, or a turned phone would compare them with where it used to be.
    const you = this.seatPoints[this.bottom];
    if (you) this.root.style.setProperty("--hand-top", `${Math.round(Math.min(you.y / z, bounds.height - 36))}px`);
    const header = boxOf(this.menu);
    // (A puzzle or a retry finds its buttons a place of their own, after this: see spotFit.ts.)
    const asked = this.prompt.classList.contains("show") && !document.body.classList.contains("retrying") ? boxOf(this.prompt) : null;
    /** Whether something this tall and wide, around this point, would lie under the bid buttons. */
    const underPrompt = (x: number, y: number, node: HTMLElement) =>
      asked !== null && x + node.offsetWidth / 2 > asked.left && x - node.offsetWidth / 2 < asked.right && y + node.offsetHeight / 2 > asked.top && y - node.offsetHeight / 2 < asked.bottom;
    const place = (point: { x: number; y: number }, who: number): void => {
      const p = { x: point.x / z, y: point.y / z };
      const label = this.seats[who]!;
      const bubble = this.bubbles[who]!;
      // Where the seat is drawn: 0 at the bottom, 1 left, 2 across, 3 right.
      const seat = (who - this.bottom + 4) % 4;
      label.dataset.place = String(seat);
      let y = Math.min(p.y, bounds.height - 36);
      // West's and East's labels grow outward as chips are added, so they don't spread over the cards beside them.
      // Yours sits left of your hand and grows leftward for the same reason.
      // The seat number is all outward growth, however narrow the tag: it never brings a name nearer the cards.
      const number = (label.querySelector(".seat-place") as HTMLElement).offsetWidth;
      const extra = seat !== 2 ? Math.max(0, label.offsetWidth - 96, number > 0 ? number + 4 : 0) / 2 : 0;
      // (Six cards, before your discard, reach further out than five.)
      const six = seat === 0 && label.querySelector(".turn-tag")!.textContent === "Your discard" ? 12 : 0;
      const wanted = p.x + (seat === 3 ? extra : -extra) - six;
      let x = inside(wanted, label);
      // Beside a review or a puzzle the table reaches the window's edge or the panel: a wide tag held on
      // screen there would lie over the cards beside it, so it goes above them.
      if ((seat === 1 || seat === 3) && !this.bubblePoints[who] && !this.bubblePoints.includes("above") && Math.abs(wanted - x) > 8) y -= 40;
      if (seat === 2) {
        // On a phone the chips under the score box reach the middle of the top edge, where the name across
        // the table is, and that name is wide once it carries the suit called: it moves over, clear of them.
        // Beside a panel on a phone held sideways the score box itself reaches that far.
        const half = label.offsetWidth / 2;
        const tall = label.offsetHeight / 2;
        for (const box of [this.scoreBox!.getBoundingClientRect(), this.chips.getBoundingClientRect()]) {
          if (box.width > 0 && y + tall > box.top / z && y - tall < box.bottom / z && x - half < box.right / z + 8) {
            x = Math.min(bounds.width - half - 6, box.right / z + 8 + half);
          }
        }
        // In a low, narrow window the header's buttons come as near from the other side.
        if (header && y - tall < header.bottom && x < header.left && x + half > header.left - 8) x = header.left - 8 - half;
      }
      // A name on a phone that the bid buttons would half cover goes level with the one across from it, if that is clear.
      if ((seat === 1 || seat === 3) && underPrompt(x, y, label)) {
        const level = (this.seatPoints[(who + 2) % 4]?.y ?? p.y * z) / z;
        if (level < y && !underPrompt(x, level, label)) y = level;
      }
      label.style.left = `${x}px`;
      label.style.top = `${y}px`;
      const at = this.bubblePoints[who];
      const own = at && at !== "above" ? { x: at.x / z, y: at.y / z } : null;
      if (at === "above") {
        // Over the name, or beside it where the score box is in the way (a phone held upright).
        const score = boxOf(this.scoreBox);
        const blocked = score !== null && y - 56 < score.bottom && inside(x, bubble) - bubble.offsetWidth / 2 < score.right;
        bubble.style.left = `${inside(blocked ? x + (label.offsetWidth + bubble.offsetWidth) / 2 + 4 : x, bubble)}px`;
        bubble.style.top = `${blocked ? y - bubble.offsetHeight / 2 : y - 56}px`;
      } else if (own) {
        // A long bid ("Order it up alone") grows toward the middle of the table, not back over the seat's cards.
        const grow = seat === 2 ? 0 : Math.max(0, bubble.offsetWidth / 2 - 18) * (seat === 1 ? 1 : -1);
        bubble.style.left = `${inside(own.x + grow, bubble)}px`;
        bubble.style.top = `${own.y - 16}px`;
      } else if (seat === 2) {
        // Partner's cards are right under their name, so their bubble goes beside it.
        const off = label.offsetWidth / 2 + bubble.offsetWidth / 2 + 8;
        // On its left where the header's buttons are on the right.
        const beside = header && y - bubble.offsetHeight / 2 < header.bottom && x + off + bubble.offsetWidth / 2 > header.left - 4;
        bubble.style.left = `${inside(beside ? x - off : x + off, bubble)}px`;
        bubble.style.top = `${y - bubble.offsetHeight / 2}px`;
      } else {
        // Under the name; over it where the bid buttons would cover it there.
        const over = seat === 0 || underPrompt(inside(x, bubble), y + 24 + bubble.offsetHeight / 2, bubble);
        bubble.style.left = `${inside(x, bubble)}px`;
        bubble.style.top = `${over ? y - (seat === 0 ? 56 : 24 + bubble.offsetHeight) : y + 24}px`;
      }
    };
    this.seatPoints.forEach(place);
    // A tag that touches anything else on the table gives up its seat number first, and is placed again without it.
    const numbered = this.seats.filter((label, who) => label.classList.contains("placed") && this.seatPoints[who]);
    if (numbered.length > 0) {
      const shown = (node: Element) => !(node as HTMLElement).hidden && node.getClientRects().length > 0;
      const things = [this.scoreBox, this.trumpBox, this.prompt.classList.contains("show") ? this.prompt : null, ...this.chips.children, ...this.menu.children, ...this.bubbles.filter((b) => b.classList.contains("show")), ...this.seats]
        .filter((node): node is HTMLElement => node !== null && shown(node))
        .map((node) => ({ node, box: node.getBoundingClientRect() }));
      const tight = numbered.filter((label) => {
        const a = label.getBoundingClientRect();
        return things.some(({ node, box: b }) => node !== label && a.left < b.right + 2 && b.left < a.right + 2 && a.top < b.bottom + 2 && b.top < a.bottom + 2);
      });
      for (const label of tight) {
        label.classList.add("no-place");
        const who = this.seats.indexOf(label);
        place(this.seatPoints[who]!, who);
      }
    }
    // Whatever moved it, a tag is never left hanging over the side of the screen.
    this.seats.forEach((label, who) => {
      if (!this.seatPoints[who]) return;
      const { left, right, width } = label.getBoundingClientRect();
      const over = width === 0 ? 0 : left < 0 ? 4 - left : right > this.seatBounds.width ? this.seatBounds.width - 4 - right : 0;
      if (over !== 0) label.style.left = `${parseFloat(label.style.left) + over / z}px`;
    });
    this.placeSkipLine();
    this.fitSkip();
  }

  /** Updates name labels after setPlayerName. */
  refreshNames(): void {
    this.teamLabels.forEach((l, team) => (l.textContent = TEAM_NAMES[team]!));
    this.seats.forEach((s, seat) => (s.querySelector(".seat-name")!.textContent = SEAT_NAMES[seat]!));
  }

  /**
   * What the box in the corner counts: the match score (with this hand's tricks beside it), or, for a
   * position that belongs to no match (a practice puzzle from the pack), this hand's tricks alone.
   */
  setScoreMode(mode: "match" | "tricks"): void {
    this.scoreTitle.textContent = mode === "tricks" ? "Tricks" : "Score";
    this.scoreBox?.classList.toggle("tricks-only", mode === "tricks");
  }

  setScores(scores: readonly number[]): void {
    scores.forEach((s, team) => (this.scoreRows[team]!.textContent = String(s)));
  }

  /** Tricks each team has taken this hand, or null to hide. */
  setTricks(tricks: readonly number[] | null): void {
    this.trickRows.forEach((row, team) => {
      row.textContent = tricks ? `${tricks[team]} ${tricks[team] === 1 ? "trick" : "tricks"}` : "";
    });
    // The score box is wider or narrower for it, and the name across the table keeps clear of that.
    this.placeSeats();
  }

  /** Puts the dealer chip on a seat's name; null takes it off every seat (a table with no hand on it). */
  setDealer(dealer: Seat | null): void {
    this.dealer = dealer;
    this.seats.forEach((s, seat) => s.classList.toggle("dealer", seat === dealer));
    this.refreshPlaces();
  }

  /**
   * Writes each seat's number from the dealer on its tag ("West S1"); also called when the "Seat numbers"
   * setting changes. The dealer's is the gold tag, which is S4. They count from the real dealer whichever
   * chair the table is turned to.
   */
  refreshPlaces(): void {
    const dealer = this.dealer;
    this.seats.forEach((s, seat) => {
      const tag = placeShown(dealer, seat);
      s.classList.toggle("placed", tag !== null);
      s.querySelector(".seat-place-tag")!.textContent = tag ?? "";
      s.querySelector(".seat-place-said")!.textContent = tag !== null && dealer !== null ? `, ${placeSpoken(dealer, seat)}` : "";
      (s.querySelector(".dealer-chip") as HTMLElement).title = seatNumbersOn() ? "Dealer (S4, last to speak)" : "Dealer";
    });
    this.placeSeats();
  }

  /** The last seconds of a timed move, on the name of the player at the bottom; null when there is nothing to count. */
  setTimeLeft(seconds: number | null): void {
    if (seconds === this.timeLeft) return;
    const started = this.timeLeft === null;
    this.timeLeft = seconds;
    const tag = this.seats[0]!;
    tag.classList.toggle("time-short", seconds !== null);
    let clock = tag.querySelector<HTMLElement>(".time-left");
    if (seconds === null) clock?.remove();
    else {
      if (!clock) {
        clock = el("span", "time-left");
        tag.append(clock);
      }
      clock.textContent = `${seconds}s left`;
      // Said once, not every second.
      clock.setAttribute("aria-hidden", "true");
      if (started || (seconds > 0 && seconds <= 3)) playSound("tick");
      if (started) this.timeSaid.textContent = `${seconds} seconds left to move`;
    }
    if (seconds === null) this.timeSaid.textContent = "";
    this.placeSeats();
  }

  /** Lights up whose turn it is; `yours` is the tag beside your own name ("Your turn"). */
  setTurn(seat: Seat | null, yours = ""): void {
    this.seats.forEach((s, i) => {
      s.classList.toggle("active", i === seat);
      s.querySelector(".turn-tag")!.textContent = i === seat && i === 0 ? yours : "";
    });
    this.placeSeats();
  }

  /** The upcard the dealer turned down, kept in view for the rest of the hand; null to hide. */
  setTurnedDown(card: Card | null): void {
    this.turnedDown.hidden = card === null;
    this.turnedDown.replaceChildren(...(card ? ["Turned down ", cardText(card)] : []));
  }

  /** The four cards of a trick, who played each and who took it. */
  showLastTrick(trick: Trick, title = "Last trick"): void {
    const card = el("div", "panel peek-card");
    card.append(el("div", "panel-title", title), ...trickView(trick).children);
    this.peek.replaceChildren(card);
    this.peek.classList.add("show");
  }

  hideLastTrick(): void {
    this.peek.classList.remove("show");
    this.peek.replaceChildren();
  }

  get lastTrickShown(): boolean {
    return this.peek.classList.contains("show");
  }

  setSittingOut(seat: Seat | null): void {
    this.seats.forEach((s, i) => {
      s.classList.toggle("out", i === seat);
      s.querySelector(".seat-status")!.textContent = i === seat ? "sitting out" : "";
    });
    this.placeSeats();
  }

  setTrump(trump: Suit | null, maker: Seat | null, alone: boolean): void {
    this.trumpBox.hidden = trump === null;
    this.trumpBox.replaceChildren();
    // The caller's own label carries the suit too, so it shows where the trump box has no room for a name.
    this.seats.forEach((s, seat) => {
      const chip = s.querySelector(".caller-chip") as HTMLElement;
      const called = trump !== null && seat === maker;
      s.classList.toggle("caller", called);
      chip.replaceChildren(...(called ? [suitSpan(trump), alone ? "alone" : el("span", "caller-word", "called")] : []));
      if (called) chip.setAttribute("aria-label", `called ${SUIT_NAMES[trump]}${alone ? ", alone" : ""}`);
      else chip.removeAttribute("aria-label");
    });
    this.placeSeats();
    if (trump === null || maker === null) return;
    const big = suitSpan(trump, "trump-symbol");
    const text = el("div", "trump-text");
    text.append(el("div", "trump-label", `${SUIT_NAMES[trump]} are trump`));
    text.append(el("div", "trump-caller", `Called by ${maker === 0 && playerIsYou() ? "you" : SEAT_NAMES[maker]}${alone ? ", alone" : ""}`));
    this.trumpBox.append(big, text);
    this.placeSeats();
    this.trumpBox.setAttribute("aria-label", `${SUIT_NAMES[trump]} are trump`);
  }

  showBid(seat: Seat, content: string | (string | Node)[]): void {
    const bubble = this.bubbles[seat]!;
    bubble.replaceChildren(...(typeof content === "string" ? [content] : content));
    bubble.classList.add("show");
    this.placeSeats();
  }

  clearBids(): void {
    for (const b of this.bubbles) b.classList.remove("show");
  }

  /** Takes one seat's bid bubble down, e.g. yours when a prompt or note is about to cover it. */
  hideBid(seat: Seat): void {
    this.bubbles[seat]!.classList.remove("show");
  }

  /**
   * The quiet button beside your hand that plays the rest of the hand for you (null: none), and whether
   * the list of hands to start from is offered with it. `redo`: which hand can be gone back to.
   */
  setSkip(label: string | null, jump = false, short = label, redo: "this" | "last" | null = null): void {
    const again = redo === "last" ? "Redo last hand" : "Redo this hand";
    if (redo && this.redoButton.getAttribute("aria-label") !== again) {
      this.redoButton.replaceChildren(el("span", "skip-full", again), el("span", "skip-short", "Redo"));
      this.redoButton.setAttribute("aria-label", again);
      this.redoButton.title = `${again} from the deal (R)`;
    }
    this.redoButton.hidden = redo === null || label === null;
    if (label !== null && this.skipButton.getAttribute("aria-label") !== label) {
      // The short form is for a phone on which your name's line has no room for the whole of it (see fitSkip).
      this.skipButton.replaceChildren(el("span", "skip-full", label), el("span", "skip-short", short ?? label));
      this.skipButton.setAttribute("aria-label", label);
      this.skipButton.title = `${label} (F)`;
      this.skipButton.setAttribute("aria-keyshortcuts", "F");
    }
    const changed = this.jumpButton.hidden !== (!jump || label === null) || this.skipBar.hidden !== (label === null);
    this.jumpButton.hidden = !jump || label === null;
    this.skipBar.hidden = label === null;
    if (changed || label !== null) this.fitSkip();
  }

  /**
   * On your name's line (a phone held upright) the button must not touch your name tag, which grows with
   * the dealer's chip, the suit called and "Your turn": it gives up the hand list first, then goes to its short form.
   */
  private fitSkip(): void {
    const bar = this.skipBar;
    bar.classList.remove("no-jump", "short");
    if (bar.hidden || !this.root.classList.contains("name-above")) return;
    const you = this.seats[this.bottom]!;
    const touches = () => bar.getBoundingClientRect().left < you.getBoundingClientRect().right + 8;
    if (!touches()) return;
    bar.classList.add("no-jump");
    if (!touches()) return;
    bar.classList.add("short");
  }

  /**
   * How a skipped hand came out, in a line that goes away by itself; `undo` (when the hand can still be
   * played instead) is offered beside it for as long as it is up.
   */
  showSkipLine(text: string, undo: (() => void) | null, ms: number): void {
    clearTimeout(this.skipLineTimer);
    const said = el("span", "skip-line-text", text);
    this.skipLine.replaceChildren(said);
    if (undo) {
      const back = el("button", "link-btn", "Play it instead");
      back.type = "button";
      back.addEventListener("click", undo);
      this.skipLine.append(back);
    }
    this.skipLine.hidden = false;
    this.placeSkipLine();
    this.skipLine.classList.remove("flash");
    void this.skipLine.offsetWidth; // restart the animation
    this.skipLine.classList.add("flash");
    this.skipLineTimer = window.setTimeout(() => this.hideSkipLine(), ms);
  }

  /** Takes the offer to play a skipped hand off its line; the line itself stays its time. */
  endSkipUndo(): void {
    this.skipLine.querySelector("button")?.remove();
  }

  /** The line sits in the corner under the menu (and the trump, once there is one), no wider than leaves partner's name clear. */
  private placeSkipLine(): void {
    if (this.skipLine.hidden) return;
    const root = this.root.getBoundingClientRect();
    const shown = (node: HTMLElement) => node.getClientRects().length > 0 && getComputedStyle(node).visibility !== "hidden";
    // On a phone held sideways East's cards start just under the trump: the line goes under the score instead.
    const left = root.height < 540 && root.width > root.height && shown(this.trumpBox) && this.scoreBox !== null;
    const over = left ? [this.scoreBox!, ...(this.chips.children as HTMLCollectionOf<HTMLElement>)] : [this.menu, this.trumpBox];
    const above = over.filter(shown).map((node) => node.getBoundingClientRect().bottom);
    this.skipLine.style.top = `${Math.round((Math.max(0, ...above) - root.top) / uiScale + 8)}px`;
    this.skipLine.classList.toggle("left", left);
    const partner = this.seats[(this.bottom + 2) % 4]!;
    const room = shown(partner) ? (root.right - partner.getBoundingClientRect().right) / uiScale - 16 : 240;
    this.skipLine.style.maxWidth = `${Math.round(Math.max(110, Math.min(left ? 215 : 240, room)))}px`;
  }

  hideSkipLine(): void {
    clearTimeout(this.skipLineTimer);
    this.skipLine.hidden = true;
    this.skipLine.replaceChildren();
  }

  /** A short instruction under your hand, such as "Choose a card to discard". */
  setNote(text: string | (string | Node)[]): void {
    clearTimeout(this.noteTimer);
    this.note.replaceChildren(...(typeof text === "string" ? [text] : text));
    this.note.classList.toggle("show", this.note.textContent !== "");
  }

  /** Takes a note down if it is still the one showing. */
  clearNote(text: string): void {
    if (this.note.textContent === text) this.setNote("");
  }

  /** A note that goes away by itself, then `after` (if any) takes its place. */
  flashNote(text: string | (string | Node)[], after: string = "", ms = 2200): void {
    this.setNote(text);
    this.note.classList.remove("flash");
    void this.note.offsetWidth; // restart the animation
    this.note.classList.add("flash");
    this.noteTimer = window.setTimeout(() => this.setNote(after), ms);
  }

  /** Shows a note and resolves at the next tap, click or key press on the table. */
  waitForTap(text: string): Promise<void> {
    this.setNote(text);
    return new Promise((resolve) => {
      const done = (e: Event) => {
        if (this.modalOpen) return;
        if (e instanceof KeyboardEvent && e.key !== " " && e.key !== "Enter") return;
        if (e.target instanceof Element && e.target.closest("button, input, label, .peek")) return;
        window.removeEventListener("pointerup", done);
        window.removeEventListener("keydown", done);
        if (this.note.textContent === text) this.setNote("");
        resolve();
      };
      window.addEventListener("pointerup", done);
      window.addEventListener("keydown", done);
    });
  }

  /** Where the name of the seat drawn at this place is on screen, for what belongs beside it. Null when it isn't shown. */
  seatBox(seat: Seat): DOMRect | null {
    const box = this.seats[seat]!.getBoundingClientRect();
    return box.width > 0 ? box : null;
  }

  /** Where the bid buttons are on screen, while they are up. */
  askedBox(): DOMRect | null {
    return this.prompt.classList.contains("show") ? this.prompt.getBoundingClientRect() : null;
  }

  private closePrompt(): void {
    this.prompt.classList.remove("show", "alone");
    this.prompt.replaceChildren();
    for (const seat of this.seats) seat.classList.remove("out-preview");
    this.placeSeats();
    if (this.bidKeys) window.removeEventListener("keydown", this.bidKeys);
    this.bidKeys = null;
    this.bidTargets = null;
  }

  /** Takes the bid prompt down unanswered (its promise never resolves), e.g. when a retry in the review is left. */
  cancelBid(): void {
    this.closePrompt();
  }

  /** Presses the bid prompt's button for a key, as the key itself would; false when there is no prompt or no such button. */
  pressBidKey(key: string): boolean {
    const target = this.bidTargets?.get(key.toLowerCase());
    if (!target || this.prompt.offsetParent === null) return false;
    target.click();
    return true;
  }

  /**
   * Screen y of the top of the first round's bid buttons: where they are, or, while they aren't up, where
   * they will be. The upcard is laid clear of it from the deal on, so it needn't move when they come.
   */
  bidTop(): number {
    const { prompt } = this;
    if (prompt.classList.contains("show")) return prompt.getBoundingClientRect().top;
    // Laid out for a moment as askBid makes them, and gone again before anything is drawn.
    const row = el("div", "prompt-buttons");
    row.dataset.count = "2";
    row.append(el("button", "btn secondary", "Pass"), el("button", "btn secondary", "Pick it up alone"));
    const alone = el("div", "alone-toggle");
    const text = el("span", "alone-text");
    text.append(el("span", "alone-name", "Go alone"), el("span", "alone-hint", "Partner sits out · 4 points for all five"));
    alone.append(text, el("span", "alone-switch"));
    const title = el("div", "prompt-title");
    title.append("Pick up the ", cardText({ rank: "10", suit: "hearts" }), "?");
    const was = [...prompt.childNodes];
    prompt.replaceChildren(title, el("div", "prompt-sub", "Hearts would be trump"), row, alone);
    prompt.classList.add("show");
    const { top } = prompt.getBoundingClientRect();
    prompt.classList.remove("show");
    prompt.replaceChildren(...was);
    return top;
  }

  /** Shows the bid buttons and resolves with your choice. Each button has a key: P, O, the suit's initial; A for alone. */
  askBid(req: BidRequest): Promise<Action> {
    return new Promise((resolve) => {
      this.closePrompt();
      const me = req.seat ?? 0;
      // Your first-round pass would sit half under the second-round prompt.
      this.hideBid(me);
      const keys = new Map<string, HTMLElement>();
      // "Go alone" is a switch: a real checkbox underneath (keyboard, screen readers, the A key), drawn
      // as a pill with a sliding knob. It starts off for every bid.
      const alone = el("input", "alone-input");
      alone.type = "checkbox";
      alone.id = "alone";
      alone.setAttribute("role", "switch");
      const aloneLabel = el("label", "alone-toggle");
      aloneLabel.htmlFor = "alone";
      const aloneText = el("span", "alone-text");
      aloneText.append(el("span", "alone-name", "Go alone"), el("span", "alone-hint", "Partner sits out · 4 points for all five"));
      const aloneSwitch = el("span", "alone-switch");
      aloneSwitch.setAttribute("aria-hidden", "true");
      aloneSwitch.append(el("span", "alone-knob"));
      aloneLabel.append(aloneText, alone, aloneSwitch);
      aloneLabel.title = "Key: A";
      keys.set("a", alone);
      /** Words that change with the switch, both laid in the same place so that nothing moves when it is thrown. */
      const swap = (off: string | (string | Node)[], on: string) => {
        const box = el("span", "alone-swap");
        const a = el("span", "alone-swap-off");
        a.append(...(typeof off === "string" ? [off] : off));
        const b = el("span", "alone-swap-on", on);
        b.setAttribute("aria-hidden", "true");
        box.append(a, b);
        return box;
      };
      /** Told the switch's state after each change (the button whose words say what will happen). */
      const onAlone: ((on: boolean) => void)[] = [];
      // Your partner's name dims while it is on: a look at your own choice, on this screen only.
      const partnerTag = this.seats[(me + 2) % 4]!;
      alone.addEventListener("change", () => {
        const on = alone.checked;
        this.prompt.classList.toggle("alone", on);
        aloneLabel.classList.toggle("on", on);
        partnerTag.classList.toggle("out-preview", on);
        for (const tell of onAlone) tell(on);
        playSound("tick");
      });

      const done = (action: Action) => {
        this.closePrompt();
        resolve(action);
      };
      const button = (content: string | (string | Node)[], cls: string, key: string, action: () => Action) => {
        const b = el("button", `btn ${cls}`);
        b.append(...(typeof content === "string" ? [content] : content));
        b.addEventListener("click", () => done(action()));
        b.title = `Key: ${key.toUpperCase()}`;
        b.setAttribute("aria-keyshortcuts", key.toUpperCase());
        keys.set(key, b);
        return b;
      };

      const title = el("div", "prompt-title");
      const sub = el("div", "prompt-sub");
      const row = el("div", "prompt-buttons");
      const isDealer = req.dealer === me;
      const suit = SUIT_NAMES[req.upcard.suit];
      // Another seat's bid, made from their chair: "As West: order the K♣ up to East (partner)?"
      const as = me === 0 ? "" : `As ${SEAT_NAMES[me]}: `;
      const start = (word: string) => (as ? as + word.toLowerCase() : word);
      if (req.round === 1) {
        // A narrow space keeps the question mark off the chip's edge.
        if (isDealer) title.append(start("Pick up the "), cardText(req.upcard), "\u202F?");
        else {
          const partner = req.dealer === (me + 2) % 4;
          const name = req.dealer === 0 && playerIsYou() ? "you" : SEAT_NAMES[req.dealer];
          const to = me === 0 ? (partner ? "your partner" : `${name} (opponent)`) : `${name} (${partner ? "partner" : "opponent"})`;
          title.append(start("Order the "), cardText(req.upcard), ` up to ${to}?`);
        }
        sub.textContent = isDealer && me === 0 && playerIsYou() ? `You're the dealer. ${suit} would be trump` : `${suit} would be trump`;
        // Pass is always the first button, in both rounds, and each kind has the same color every time: the colors tell the answers apart, and never lean toward one.
        row.append(button("Pass", "bid-pass", "p", () => ({ type: "pass" })));
        const call = isDealer ? "Pick it up" : "Order it up";
        const go = button([swap(call, `${call} alone`)], "bid-call", "o", () => ({ type: "orderUp", alone: alone.checked }));
        onAlone.push((on) => (on ? go.setAttribute("aria-label", `${call} alone`) : go.removeAttribute("aria-label")));
        row.append(go);
      } else {
        title.textContent = req.canPass ? start("Name trump or pass") : as ? `${as}the dealer must name trump` : "You're the dealer: you must name trump";
        sub.append(swap(["The ", cardText(req.upcard), ` was turned down, so ${suit.toLowerCase()} can't be called`], "Naming trump alone: your partner sits out"));
        sub.setAttribute("aria-live", "polite");
        onAlone.push((on) => {
          sub.querySelector(".alone-swap-off")!.toggleAttribute("aria-hidden", on);
          sub.querySelector(".alone-swap-on")!.toggleAttribute("aria-hidden", !on);
        });
        if (req.canPass) row.append(button("Pass", "bid-pass", "p", () => ({ type: "pass" })));
        for (const suit of req.suits) {
          const symbol = suitSpan(suit);
          // The suit's name is the button's text; the symbol beside it needn't be read out too.
          symbol.removeAttribute("aria-label");
          symbol.setAttribute("aria-hidden", "true");
          row.append(button([symbol, ` ${SUIT_NAMES[suit]}`], "suit-btn", suit[0]!, () => ({ type: "callTrump", suit, alone: alone.checked })));
        }
      }
      // How many there are decides how they are laid out on a narrow screen (see style.css).
      row.dataset.count = String(row.childElementCount);
      this.prompt.setAttribute("role", "group");
      this.prompt.setAttribute("aria-label", me === 0 ? "Your bid" : `${SEAT_NAMES[me]}'s bid`);
      this.prompt.append(title, sub, row, aloneLabel);
      this.prompt.classList.add("show");
      // A seat number the prompt would touch makes way for it.
      this.placeSeats();
      const now = performance.now();
      this.bidGuardUntil = now - this.lastPointer < RECENT_TAP_MS ? now + TAP_GUARD_MS : 0;
      this.bidTargets = keys;
      this.bidKeys = (e) => {
        const target = keys.get(e.key.toLowerCase());
        if (!target || e.repeat || typingOrShortcut(e) || this.modalOpen || this.prompt.offsetParent === null) return;
        e.preventDefault();
        target.click();
      };
      window.addEventListener("keydown", this.bidKeys);
    });
  }

  /** A centered progress panel. Returns an updater and a way to close it. */
  showProgress(title: string, onCancel: () => void): { update: (fraction: number, text: string) => void; close: () => void } {
    const card = el("div", "panel result");
    const bar = el("div", "progress");
    const fill = el("div", "progress-fill");
    bar.append(fill);
    const text = el("p", "", "");
    const cancel = el("button", "btn secondary", "Cancel");
    const row = el("div", "prompt-buttons");
    row.append(cancel);
    card.append(el("h2", "", title), bar, text, row);
    this.openModal(card);
    this.onEscape = () => cancel.click();
    const close = () => {
      if (this.overlay.firstChild === card) this.closeModal();
    };
    cancel.addEventListener("click", () => {
      close();
      onCancel();
    });
    return {
      update: (fraction, message) => {
        fill.style.width = `${Math.round(fraction * 100)}%`;
        text.textContent = message;
      },
      close,
    };
  }

  /**
   * A centered dialog with buttons; resolves with the chosen button's id. Text lines become paragraphs; blocks go in as they are.
   * A block may say how the dialog around it is drawn (`data-sheet="bottom"`, `data-tone="good"`), so that
   * every caller that shows it (the hand result, at this table and at a friend's) gets the same dialog.
   */
  showPanel(title: string, lines: (string | Node)[], buttons: PanelButton[], options: PanelOptions = {}): Promise<string> {
    return new Promise((resolve) => {
      const asked = (name: string) => lines.map((l) => (l instanceof HTMLElement ? l.dataset[name] : undefined)).find((v) => v !== undefined);
      const sheet = options.sheet === true || asked("sheet") === "bottom";
      const tone = options.tone ?? asked("tone");
      const card = el("div", `panel result ${options.className ?? ""}${sheet ? " bottom-sheet" : ""}${tone === "good" ? " tone-good" : ""}`);
      const choose = (id: string) => {
        if (this.overlay.firstChild === card) this.closeModal();
        resolve(id);
      };
      const heading = el("h2", "", title);
      if (options.closeId !== undefined || options.backId !== undefined) {
        // Close top right, one level up top left: the same on every sheet.
        const head = el("div", "panel-head");
        const corner = (cls: string, id: string | undefined, content: (string | Node)[], label: string) => {
          const side = el("div", `panel-head-side ${cls}`);
          if (id !== undefined) {
            const b = el("button", "panel-head-btn");
            b.type = "button";
            b.append(...content);
            b.setAttribute("aria-label", label);
            b.addEventListener("click", () => choose(id));
            side.append(b);
          }
          return side;
        };
        const back = options.backLabel ?? "Back";
        const chevron = el("span", "panel-head-x");
        chevron.setAttribute("aria-hidden", "true");
        chevron.innerHTML = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.600" stroke-linecap="round" stroke-linejoin="round"><path d="M14.500 6L8.500 12l6 6"/></svg>';
        const cross = el("span", "panel-head-x");
        cross.setAttribute("aria-hidden", "true");
        cross.innerHTML = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.600" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>';
        head.append(corner("left", options.backId, [chevron, back], `Back to ${back}`), heading, corner("right", options.closeId, [cross, "Close"], "Close"));
        card.append(head);
      } else card.append(heading);
      for (const line of lines) {
        if (line instanceof HTMLDivElement) {
          card.append(line);
          continue;
        }
        const p = el("p");
        p.append(line);
        card.append(p);
      }
      const row = el("div", "prompt-buttons");
      card.addEventListener("panel-choose", (e) => choose((e as CustomEvent<string>).detail));
      const minor = el("div", "panel-minor");
      const groups = new Map<string, HTMLDivElement>();
      const groupBox = el("div", "btn-groups");
      const opened = performance.now();
      for (const b of buttons) {
        const node = el("button", b.minor ? "link-btn" : `btn ${b.primary ? "primary" : "secondary"}${b.danger ? " danger" : ""}${b.className ? ` ${b.className}` : ""}`, b.label);
        node.addEventListener("click", () => {
          if (b.danger && performance.now() - opened < 500) return;
          choose(b.id);
        });
        let into: HTMLElement = b.minor ? minor : row;
        if (b.group !== undefined && !b.minor) {
          let groupRow = groups.get(b.group);
          if (!groupRow) {
            const group = el("div", "btn-group");
            group.setAttribute("role", "group");
            group.setAttribute("aria-label", b.group);
            groupRow = el("div", "prompt-buttons");
            group.append(el("div", "btn-group-title", b.group), groupRow);
            groups.set(b.group, groupRow);
            groupBox.append(group);
          }
          into = groupRow;
        }
        into.append(node);
      }
      if (groups.size > 0) card.append(groupBox);
      if (row.childElementCount > 0) card.append(row);
      if (minor.childElementCount > 0) card.append(minor);
      this.openModal(card, options.menuLive === true);
      // A dialog with one way out lets Escape take it.
      const escapeId = options.escapeId ?? (buttons.length === 1 ? buttons[0]!.id : undefined);
      this.onEscape = escapeId === undefined ? null : () => choose(escapeId);
      this.backdropCloses = options.escapeId !== undefined;
      if (!this.chatting) (card.querySelector(".prompt-buttons .primary") as HTMLButtonElement | null)?.focus();
    });
  }

  /** Whether the player is writing to a friends' table: a dialog that comes up then (a hand's result) leaves them the keyboard. */
  private get chatting(): boolean {
    return document.activeElement?.matches(".chat-dock .chat-field") === true;
  }

  /** Puts a dialog up: everything behind it stops taking clicks and keys until it closes. (But for the chat of a friends' table, which lies over it.) */
  private openModal(card: HTMLElement, menuLive = false): void {
    if (!this.modalOpen) {
      this.focusBefore = document.activeElement;
      const behind = [...document.body.children, ...this.root.children].filter((n) => n !== this.root && n !== this.overlay && !n.classList.contains("chat-dock") && !n.hasAttribute("inert"));
      for (const node of behind) node.setAttribute("inert", "");
      this.inerted = behind;
    }
    // The header over this dialog, when it stays in use: it is lifted above the dimmed table.
    this.root.classList.toggle("menu-live", menuLive);
    if (this.inerted.includes(this.menu)) this.menu.toggleAttribute("inert", !menuLive);
    this.hideLastTrick();
    this.onEscape = null;
    this.backdropCloses = false;
    card.setAttribute("role", "dialog");
    card.setAttribute("aria-modal", "true");
    card.tabIndex = -1;
    const heading = card.querySelector("h2");
    if (heading) {
      heading.id = "dialog-title";
      card.setAttribute("aria-labelledby", heading.id);
    }
    this.overlay.replaceChildren(card);
    this.modalOpened = performance.now();
    this.overlay.classList.add("show");
    if (!this.chatting) card.focus();
  }

  private closeModal(): void {
    if (!this.modalOpen) return;
    this.overlay.classList.remove("show");
    this.root.classList.remove("menu-live");
    this.overlay.replaceChildren();
    this.onEscape = null;
    for (const node of this.inerted) node.removeAttribute("inert");
    this.inerted = [];
    if (this.focusBefore instanceof HTMLElement && this.focusBefore.isConnected) this.focusBefore.focus();
    this.focusBefore = null;
  }

  /** Keeps Tab inside the open dialog. */
  private overlayKey(e: KeyboardEvent): void {
    if (e.key !== "Tab") return;
    const items = [...this.overlay.querySelectorAll<HTMLElement>("button, input, select, textarea, a[href]")].filter((n) => !n.hasAttribute("disabled"));
    const first = items[0];
    const last = items.at(-1);
    if (!first || !last) {
      e.preventDefault();
      return;
    }
    const at = document.activeElement;
    if (e.shiftKey && (at === first || !this.overlay.contains(at) || at === this.overlay.firstChild)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && (at === last || !this.overlay.contains(at))) {
      e.preventDefault();
      first.focus();
    }
  }
}
