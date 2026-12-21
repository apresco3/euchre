import type { Suit } from "../engine/cards";
import { type Action, type Seat, SEATS } from "../engine/hand";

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

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

/** Suit symbol (text presentation, so it isn't drawn as an emoji) in its color. */
export function suitSpan(suit: Suit, extraClass = ""): HTMLSpanElement {
  const span = el("span", `suit ${RED_SUITS.has(suit) ? "red" : "black"} ${extraClass}`, SUIT_SYMBOLS[suit] + "\uFE0E");
  span.setAttribute("aria-label", SUIT_NAMES[suit]);
  return span;
}

export interface BidRequest {
  readonly round: 1 | 2;
  readonly isDealer: boolean;
  /** Suits allowed in round 2. */
  readonly suits: readonly Suit[];
  readonly canPass: boolean;
  readonly upcardSuit: Suit;
}

export class Hud {
  readonly root = el("div", "hud");
  private readonly seats: HTMLDivElement[];
  private readonly bubbles: HTMLDivElement[];
  private readonly scoreRows: HTMLSpanElement[] = [];
  private readonly trickRows: HTMLSpanElement[] = [];
  private readonly teamLabels: HTMLSpanElement[] = [];
  private readonly trumpBox = el("div", "panel trump-box");
  private readonly prompt = el("div", "prompt");
  private readonly note = el("div", "note");
  private readonly overlay = el("div", "overlay");
  readonly menu = el("div", "menu");
  private seatPoints: readonly { x: number; y: number }[] = [];
  private seatBounds = { width: window.innerWidth, height: window.innerHeight };

  constructor(parent: HTMLElement) {
    const score = el("div", "panel score-box");
    score.append(el("div", "panel-title", "Score"));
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
      label.append(el("span", "seat-name", SEAT_NAMES[seat]!), el("span", "dealer-chip", "D"), el("span", "caller-chip"), el("span", "seat-status"));
      return label;
    });
    this.bubbles = SEATS.map((seat) => el("div", `bubble bubble-${seat}`));

    this.trumpBox.hidden = true;
    this.root.append(score, this.trumpBox, this.menu, ...this.seats, ...this.bubbles, this.prompt, this.note, this.overlay);
    parent.append(this.root);
  }

  /** Places seat labels and bubbles at these screen points. */
  positionSeats(points: readonly { x: number; y: number }[], bounds = { width: window.innerWidth, height: window.innerHeight }): void {
    this.seatPoints = points;
    this.seatBounds = bounds;
    this.placeSeats();
  }

  /** Puts labels and bubbles at the last given points, kept on screen whatever their width is now. */
  private placeSeats(): void {
    const bounds = this.seatBounds;
    const inside = (x: number, node: HTMLElement) => {
      const margin = Math.min(Math.max(54, node.offsetWidth / 2 + 6), bounds.width / 2);
      return Math.max(margin, Math.min(bounds.width - margin, x));
    };
    this.seatPoints.forEach((p, seat) => {
      const label = this.seats[seat]!;
      const bubble = this.bubbles[seat]!;
      const y = Math.min(p.y, bounds.height - 36);
      const x = inside(p.x, label);
      label.style.left = `${x}px`;
      label.style.top = `${y}px`;
      bubble.style.left = `${inside(x, bubble)}px`;
      bubble.style.top = `${seat === 0 ? y - 56 : y + 24}px`;
    });
    // Lets the stylesheet keep the bid prompt clear of your hand on a phone.
    const you = this.seatPoints[0];
    if (you) this.root.style.setProperty("--hand-top", `${Math.round(Math.min(you.y, bounds.height - 36))}px`);
  }

  /** Updates name labels after setPlayerName. */
  refreshNames(): void {
    this.teamLabels.forEach((l, team) => (l.textContent = TEAM_NAMES[team]!));
    this.seats.forEach((s, seat) => (s.querySelector(".seat-name")!.textContent = SEAT_NAMES[seat]!));
  }

  setScores(scores: readonly number[]): void {
    scores.forEach((s, team) => (this.scoreRows[team]!.textContent = String(s)));
  }

  /** Tricks each team has taken this hand, or null to hide. */
  setTricks(tricks: readonly number[] | null): void {
    this.trickRows.forEach((row, team) => {
      row.textContent = tricks ? `${tricks[team]} ${tricks[team] === 1 ? "trick" : "tricks"}` : "";
    });
  }

  setDealer(dealer: Seat): void {
    this.seats.forEach((s, seat) => s.classList.toggle("dealer", seat === dealer));
    this.placeSeats();
  }

  setTurn(seat: Seat | null): void {
    this.seats.forEach((s, i) => s.classList.toggle("active", i === seat));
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
      chip.replaceChildren(...(called ? [suitSpan(trump), alone ? "alone" : "called"] : []));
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

  /** A short instruction under your hand, such as "Choose a card to discard". */
  setNote(text: string): void {
    this.note.textContent = text;
    this.note.classList.toggle("show", text !== "");
  }

  /** Shows the bid buttons and resolves with your choice. */
  askBid(req: BidRequest): Promise<Action> {
    return new Promise((resolve) => {
      this.prompt.replaceChildren();
      const alone = el("input");
      alone.type = "checkbox";
      alone.id = "alone";
      const aloneLabel = el("label", "alone-toggle");
      aloneLabel.htmlFor = "alone";
      aloneLabel.append(alone, " Go alone");

      const done = (action: Action) => {
        this.prompt.classList.remove("show");
        this.prompt.replaceChildren();
        resolve(action);
      };
      const button = (content: string | (string | Node)[], cls: string, action: () => Action) => {
        const b = el("button", `btn ${cls}`);
        b.append(...(typeof content === "string" ? [content] : content));
        b.addEventListener("click", () => done(action()));
        return b;
      };

      const title = el("div", "prompt-title");
      const row = el("div", "prompt-buttons");
      if (req.round === 1) {
        title.append(req.isDealer ? "Pick up the " : "Order up ", suitSpan(req.upcardSuit), req.isDealer ? "?" : " as trump?");
        row.append(
          button("Pass", "secondary", () => ({ type: "pass" })),
          button(req.isDealer ? "Pick it up" : "Order it up", "primary", () => ({ type: "orderUp", alone: alone.checked })),
        );
      } else {
        title.textContent = req.canPass ? "Name trump or pass" : "You're the dealer: you must name trump";
        for (const suit of req.suits) {
          row.append(button([suitSpan(suit), ` ${SUIT_NAMES[suit]}`], "suit-btn", () => ({ type: "callTrump", suit, alone: alone.checked })));
        }
        if (req.canPass) row.append(button("Pass", "secondary", () => ({ type: "pass" })));
      }
      this.prompt.append(title, row, aloneLabel);
      this.prompt.classList.add("show");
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
    this.overlay.replaceChildren(card);
    this.overlay.classList.add("show");
    const close = () => {
      this.overlay.classList.remove("show");
      this.overlay.replaceChildren();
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

  /** A centered panel with buttons; resolves with the chosen button's id. */
  showPanel(title: string, lines: (string | Node)[], buttons: { id: string; label: string; primary?: boolean }[]): Promise<string> {
    return new Promise((resolve) => {
      const card = el("div", "panel result");
      card.append(el("h2", "", title));
      for (const line of lines) {
        const p = el("p");
        p.append(line);
        card.append(p);
      }
      const row = el("div", "prompt-buttons");
      for (const b of buttons) {
        const node = el("button", `btn ${b.primary ? "primary" : "secondary"}`, b.label);
        node.addEventListener("click", () => {
          this.overlay.classList.remove("show");
          this.overlay.replaceChildren();
          resolve(b.id);
        });
        row.append(node);
      }
      card.append(row);
      this.overlay.replaceChildren(card);
      this.overlay.classList.add("show");
      (row.querySelector(".primary") as HTMLButtonElement | null)?.focus();
    });
  }
}
