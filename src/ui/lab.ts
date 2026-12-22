import "./lab.css";
import { type Card, RANKS, SUITS, type Suit, cardEquals, cardKey } from "../engine/cards";
import { type HandState, type Seat, teamOf } from "../engine/hand";
import type { BotLevel } from "../ai/search";
import { type BidLooseness, LAB_ENGINE, LabCodeError, type LabPosition, type LabResult, type LabRun, type Place, type SamplePlayout, decodePosition, encodePosition, replayPlayout, startLab, validatePosition } from "../lab/index";
import { bidLabel } from "../game/controller";
import type { Table3D } from "../table/scene";
import { type Hud, SEAT_NAMES, SUIT_NAMES, SUIT_SYMBOLS, TEAM_NAMES, cardText, el, miniCard, playerIsYou, setPlayerName, suitSpan } from "./hud";
import {
  type Answer,
  type Draft,
  EXAMPLES,
  type FieldGroup,
  type OptionContext,
  PLACES,
  QUICK_SCORES,
  WIN_HIDDEN,
  answer,
  answerByPoints,
  callGroups,
  cardShort,
  compareView,
  count,
  discarding,
  draftLine,
  draftOf,
  draftPosition,
  emptyDraft,
  gridView,
  groupOf,
  handSize,
  missing,
  newSeed,
  optionName,
  optionRows,
  parseLabText,
  percent,
  pickedUp,
  placeRole,
  placeShort,
  positionFromDecision,
  randomDraft,
  rivalByPoints,
  sampleLine,
  shareLine,
  signed,
  whereIs,
  winChanceReady,
  midSentence,
} from "./labModel";
import { seenLayout } from "./spot";
import { cardName, describeTable } from "./tableText";

/**
 * The Hand lab: set up a hand, run every option on thousands of deals of the hidden cards, and read
 * what came of it in points and in the chance of winning the game. One screen over the table; a few
 * sample deals can be stepped through on the table itself, every hand face up.
 *
 * Every figure and sentence comes from labModel.ts; the numbers from src/lab. This file lays them out.
 */

export interface LabHost {
  readonly hud: Hud;
  readonly table: Table3D;
  /** Stops whatever has the table (it is saved) so that sample deals can be laid on it. */
  readonly takeTable: () => void;
  /** Where the lab was opened from, when that is a place to go back to ("Menu", "the review"). */
  readonly backLabel?: string;
  /** A fixed number of workers (a development aid); by default it goes by the device. */
  readonly workers?: number;
}

export interface LabStart {
  /** A position code from a link (#lab=CODE): shown and run at once, as a decision brought over is. */
  readonly code?: string;
  /**
   * A decision brought over from a review: the hand just before it, whose move it was, the match score
   * by team when the hand was dealt, and the bots at that table. Only what that player could see goes in.
   */
  readonly from?: { readonly before: HandState; readonly seat: Seat; readonly scores: readonly number[]; readonly level: BotLevel | null };
}

export interface LabOutcome {
  /** Sample deals were laid on the table: the caller puts back what was there. */
  readonly borrowed: boolean;
  /** Left by the way one level up. */
  readonly back: boolean;
}

type Mode = "quick" | "careful";
/** How long each kind of run goes on by itself: deals at most, and how well the gap to the best option has to be known (one standard error, in chance of winning and in points). */
const MODES: Record<Mode, { strength: "fast" | "full"; maxDeals: number; minDeals: number; target: { win: number; points: number }; more: number; name: string; about: string }> = {
  quick: { strength: "fast", maxDeals: 1600, minDeals: 240, target: { win: 0.0075, points: 0.04 }, more: 1600, name: "Quick", about: "Lighter bots, up to 1,600 deals" },
  careful: { strength: "full", maxDeals: 4000, minDeals: 400, target: { win: 0.004, points: 0.02 }, more: 2000, name: "Careful", about: "The table's own bots, up to 4,000 deals: several minutes" },
};

const STORE = "euchre.lab";
const LEVELS: readonly BotLevel[] = ["expert", "strong", "casual"];
const LEVEL_NAMES: Record<BotLevel, string> = { expert: "Expert", strong: "Strong", casual: "Casual" };
const LOOSENESS: readonly BidLooseness[] = ["tight", "standard", "loose"];
const LOOSE_NAMES: Record<BidLooseness, string> = { tight: "Tighter", standard: "Usual", loose: "Looser" };
/** The picker's rows, high card first. */
const PICK_RANKS = [...RANKS].reverse();

type Target = "hand" | "up" | "played" | "discard" | `holds${0 | 1 | 2 | 3}`;

function button(className: string, content: string | (string | Node)[], onClick: () => void, key = ""): HTMLButtonElement {
  const b = el("button", className);
  b.type = "button";
  b.append(...(typeof content === "string" ? [content] : content));
  b.addEventListener("click", onClick);
  if (key) b.dataset.k = key;
  return b;
}

const ICON = (path: string, size = 14) =>
  `<svg viewBox="0 0 24 24" width="${size}" height="${size}" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.600" stroke-linecap="round" stroke-linejoin="round"><path d="${path}"/></svg>`;

/** How many workers a run gets here: a phone or tablet two at most (heat, battery), a desktop the usual pool. */
function workersFor(host: LabHost): number | undefined {
  if (host.workers) return host.workers;
  const cores = navigator.hardwareConcurrency || 4;
  const saveData = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData === true;
  const handheld = window.matchMedia("(pointer: coarse)").matches && !window.matchMedia("(any-pointer: fine)").matches;
  if (saveData) return 1;
  if (handheld || cores <= 4) return Math.max(1, Math.min(2, cores - 2));
  return undefined;
}

function loadStored(): { draft: Draft; mode: Mode; aware: boolean } | null {
  try {
    const saved = JSON.parse(localStorage.getItem(STORE) ?? "null") as { code?: unknown; mode?: unknown; aware?: unknown } | null;
    if (!saved || typeof saved.code !== "string") return null;
    const { position, seed } = decodePosition(saved.code);
    return { draft: draftOf(position, seed), mode: saved.mode === "careful" ? "careful" : "quick", aware: saved.aware === true };
  } catch {
    return null;
  }
}

export class LabView {
  private readonly root = el("div", "lab");
  private readonly body = el("div", "lab-body");
  private readonly setup = el("section", "lab-setup");
  private readonly results = el("section", "lab-results");
  private readonly footStatus = el("div", "lab-foot-status");
  private readonly footRun = el("div", "lab-foot-run");
  private readonly sub = el("span", "lab-sub");
  /** Says the answer once when a run ends, for a screen reader; the figures themselves change too often to be read out. */
  private readonly live = el("div", "lab-live");
  private draft: Draft;
  private mode: Mode = "quick";
  /** Everyone in the playouts plays to the match score. */
  private aware = false;
  private target: "hand" | "up" = "hand";
  /** Which folded parts are open. */
  private readonly open = new Set<string>();
  private notice = "";
  private pasteProblems: readonly string[] = [];
  private pasteText = "";

  private run: LabRun | null = null;
  private running = false;
  private result: LabResult | null = null;
  private runError = "";
  /** The place and limit of the run in hand, for its labels. */
  private context: OptionContext = { place: 1 };
  private limit = 0;
  private pair: [number, number] | null = null;
  /** The two options were picked by hand: they stay as picked while the figures move. */
  private pairChosen = false;
  /** Why the run in hand is not going, when it was stopped before its limit. */
  private endedBy: "you" | "away" | null = null;
  private cell: [number, number] | null = null;
  private renderTimer = 0;
  private lastGrid = 0;
  private gridCache: ReturnType<typeof gridView> | null = null;
  private sampling = -1;
  private sampleError = "";

  private deal: DealView | null = null;
  private borrowed = false;
  private closed = false;
  private inerted: Element[] = [];
  private readonly focusBefore = document.activeElement;

  private readonly keys = (e: KeyboardEvent) => {
    if (this.deal || e.key !== "Escape") return;
    e.preventDefault();
    this.close(false);
  };
  private readonly hidden = () => {
    // A tab put away stops working: the deals so far are kept and Run more carries on.
    if (document.hidden && this.running) this.stop("away");
    else if (!document.hidden && !this.running && this.endedBy === "away" && !this.deal) this.resume();
  };

  constructor(
    private readonly host: LabHost,
    start: LabStart,
    private readonly done: (outcome: LabOutcome) => void,
  ) {
    const stored = loadStored();
    this.draft = stored?.draft ?? emptyDraft();
    this.mode = stored?.mode ?? "quick";
    this.aware = stored?.aware ?? false;
    let autorun = false;
    if (start.code !== undefined) {
      try {
        const { position, seed } = decodePosition(start.code);
        this.draft = draftOf(position, seed);
        autorun = true;
      } catch (error) {
        const why = error instanceof LabCodeError ? error.message : "It doesn't read as a position.";
        this.notice = `That link didn't open. ${why.replace(/\.?$/, ".")} It may have been cut short when it was copied. The lab is ready for a hand of your own.`;
        this.draft = stored?.draft ?? emptyDraft();
      }
    } else if (start.from) {
      const position = positionFromDecision(start.from.before, start.from.seat, start.from.scores, start.from.level);
      const check = position ? validatePosition(position) : null;
      if (check?.ok) {
        this.draft = draftOf(check.position, newSeed());
        autorun = true;
      } else this.notice = "That decision couldn't be brought over: the lab works on games to 10.";
    }
    if (this.draft.call || this.draft.played.length > 0) this.open.add("later");
    if (this.draft.holds.some((l) => l.length > 0) || this.draft.voids.some((l) => l.length > 0)) this.open.add("known");
    this.build();
    document.body.append(this.root);
    this.setInert(true);
    window.addEventListener("keydown", this.keys);
    document.addEventListener("visibilitychange", this.hidden);
    this.renderAll();
    (this.root.querySelector(".lab-title") as HTMLElement).focus();
    if (autorun && this.position()) this.start();
  }

  /** Called when the window changes size: the sample deal on the table is laid again. */
  relayout(): void {
    this.deal?.relayout();
  }

  private setInert(on: boolean): void {
    if (on) {
      this.inerted = [...document.body.children].filter((n) => n !== this.root && !n.hasAttribute("inert"));
      for (const node of this.inerted) node.setAttribute("inert", "");
    } else {
      for (const node of this.inerted) node.removeAttribute("inert");
      this.inerted = [];
    }
  }

  // The frame

  private build(): void {
    this.root.setAttribute("role", "dialog");
    this.root.setAttribute("aria-modal", "true");
    this.root.setAttribute("aria-labelledby", "lab-title");
    const header = el("header", "lab-header");
    if (this.host.backLabel) {
      const up = button("lab-up", [], () => this.close(true));
      up.innerHTML = ICON("M14.500 6L8.500 12l6 6");
      up.append(this.host.backLabel.replace(/^the /, "").replace(/^./, (c) => c.toUpperCase()));
      up.setAttribute("aria-label", `Back to ${this.host.backLabel}`);
      header.append(up);
    }
    const title = el("h2", "lab-title", "Hand lab");
    title.id = "lab-title";
    title.tabIndex = -1;
    const out = button("btn secondary lab-close", [], () => this.close(false));
    out.innerHTML = ICON("M6 6l12 12M18 6L6 18");
    out.append("Close");
    out.setAttribute("aria-label", "Close: back to the table");
    out.title = "Back to the table (Esc)";
    header.append(title, this.sub, out);

    const cols = el("div", "lab-cols");
    this.setup.setAttribute("aria-label", "The hand");
    this.results.setAttribute("aria-label", "Results");
    cols.append(this.setup, this.results);
    this.body.append(cols);

    const footer = el("footer", "lab-footer");
    footer.append(this.footStatus, this.footRun);
    this.live.setAttribute("role", "status");
    this.live.setAttribute("aria-live", "polite");
    this.root.append(header, this.body, footer, this.live);
  }

  private renderAll(): void {
    this.renderSetup();
    this.renderResults();
    this.renderFooter();
  }

  /** Redraws a part of the screen and puts the keyboard focus back on the control it was on. */
  private keepFocus(inside: HTMLElement, draw: () => void): void {
    const at = document.activeElement;
    const key = at instanceof HTMLElement && inside.contains(at) ? at.dataset.k : undefined;
    draw();
    if (key) (inside.querySelector(`[data-k="${CSS.escape(key)}"]`) as HTMLElement | null)?.focus({ preventScroll: true });
  }

  // The position

  private position(): LabPosition | null {
    const position = draftPosition(this.draft);
    if (!position || this.draft.hand.length !== handSize(this.draft)) return null;
    return validatePosition(position).ok ? position : null;
  }

  /** The draft changed: what was worked out is for another hand now. */
  private changed(): void {
    this.run?.cancel();
    this.run = null;
    this.running = false;
    this.result = null;
    this.runError = "";
    this.pair = null;
    this.pairChosen = false;
    this.endedBy = null;
    this.cell = null;
    this.gridCache = null;
    this.notice = "";
    this.save();
    this.renderAll();
  }

  private save(): void {
    const position = this.position();
    let code: string | null = null;
    try {
      if (position) code = encodePosition(position, this.draft.seed);
    } catch {
      code = null;
    }
    try {
      if (code) localStorage.setItem(STORE, JSON.stringify({ code, mode: this.mode, aware: this.aware }));
      // The address bar holds the position while the lab is open, so the page can be bookmarked or sent as it is.
      history.replaceState(null, "", location.pathname + location.search + (code ? `#lab=${code}` : ""));
    } catch {
      // Storage or history unavailable: the position lasts until the lab closes.
    }
  }

  private link(): string | null {
    const position = this.position();
    if (!position) return null;
    return `${location.origin}${location.pathname}#lab=${encodePosition(position, this.draft.seed)}`;
  }

  private load(draft: Draft): void {
    this.draft = { ...draft, hand: [...draft.hand], played: [...draft.played], holds: draft.holds.map((l) => [...l]), voids: draft.voids.map((l) => [...l]), score: [...draft.score], table: draft.table.map((m) => ({ ...m })) };
    this.target = "hand";
    this.pasteProblems = [];
    this.open.delete("later");
    if (draft.call) this.open.add("later");
    this.changed();
  }

  private renderSetup(): void {
    this.keepFocus(this.setup, () => this.drawSetup());
    this.sub.textContent = this.draft.hand.length > 0 || this.draft.upcard ? draftLine(this.draft) : "";
  }

  private drawSetup(): void {
    const d = this.draft;
    const position = draftPosition(d);
    const check = position ? validatePosition(position) : null;
    const issues = new Map<FieldGroup, string[]>();
    if (check && !check.ok) {
      for (const issue of check.issues) {
        // While cards are still being picked, "you hold five cards, not three" is said as what to pick next instead.
        if (issue.field === "hand" && d.hand.length < handSize(d)) continue;
        const group = groupOf(issue);
        issues.set(group, [...(issues.get(group) ?? []), issue.message]);
      }
    }
    const field = (group: FieldGroup, title: string, ...content: (Node | string)[]): HTMLElement => {
      const box = el("div", `lab-field lab-field-${group}`);
      box.setAttribute("role", "group");
      box.setAttribute("aria-label", title);
      box.append(el("h3", "lab-label", title), ...content);
      for (const message of issues.get(group) ?? []) {
        const p = el("p", "lab-issue", message);
        p.setAttribute("role", "alert");
        box.append(p);
      }
      issues.delete(group);
      return box;
    };
    const parts: Node[] = [];
    if (this.notice) {
      const note = el("p", "lab-notice", this.notice);
      note.setAttribute("role", "status");
      parts.push(note);
    }

    // Ready hands, a random one, or one typed in.
    const starts = el("div", "lab-starts");
    const chips = el("div", "lab-chips");
    for (const example of EXAMPLES) {
      const chip = button("lab-chip", example.name, () => this.load(example.draft), `ex-${example.id}`);
      chip.title = example.about;
      chips.append(chip);
    }
    chips.append(button("lab-chip lab-chip-quiet", "Random hand", () => this.load(randomDraft()), "random"), button("lab-chip lab-chip-quiet", "Clear", () => this.load(emptyDraft()), "clear"));
    const paste = el("form", "lab-paste");
    const input = el("input", "lab-input");
    input.type = "text";
    input.placeholder = "9C 10C 9H 9S 9D, JD up, S1, 9-6";
    input.value = this.pasteText;
    input.autocomplete = "off";
    input.spellcheck = false;
    input.setAttribute("autocapitalize", "characters");
    input.setAttribute("aria-label", "Type or paste a hand, for example: 9C 10C 9H 9S 9D, JD up, S1, 9-6");
    input.dataset.k = "paste";
    input.addEventListener("input", () => (this.pasteText = input.value));
    const use = el("button", "btn secondary lab-paste-go", "Use");
    use.type = "submit";
    use.dataset.k = "paste-go";
    paste.append(input, use);
    paste.addEventListener("submit", (e) => {
      e.preventDefault();
      this.usePaste();
    });
    starts.append(el("h3", "lab-label", "Start from"), chips, paste);
    for (const problem of this.pasteProblems) {
      const p = el("p", "lab-issue", problem);
      p.setAttribute("role", "alert");
      starts.append(p);
    }
    parts.push(starts);

    // Your seat.
    const seats = el("div", "segmented lab-seats");
    seats.setAttribute("role", "group");
    seats.setAttribute("aria-label", "Your seat");
    for (const place of PLACES) {
      const b = button("segment lab-seat", [el("span", "lab-seat-name", placeShort(place)), el("span", "lab-seat-role", placeRole(place))], () => {
        d.place = place;
        this.changed();
      }, `seat-${place}`);
      b.setAttribute("aria-pressed", String(d.place === place));
      b.setAttribute("aria-label", `${placeShort(place)}, ${placeRole(place)}`);
      seats.append(b);
    }
    parts.push(field("seat", "Your seat", seats));

    // Your cards and the turned-up card.
    const size = handSize(d);
    const slots = el("div", "lab-slots");
    const handSlots = button(`lab-slotgroup${this.target === "hand" ? " on" : ""}`, [], () => {
      this.target = "hand";
      this.renderSetup();
    }, "target-hand");
    handSlots.setAttribute("aria-pressed", String(this.target === "hand"));
    handSlots.setAttribute("aria-label", `Your hand: ${d.hand.length > 0 ? d.hand.map(cardShort).join(", ") : "empty"}. ${d.hand.length} of ${size} cards. Pick cards for it.`);
    const row = el("span", "lab-slotrow");
    for (let i = 0; i < size; i++) row.append(d.hand[i] ? this.slotCard(d.hand[i]!) : el("span", "lab-slot empty"));
    handSlots.append(el("span", "lab-slot-title", `Your hand ${d.hand.length}/${size}`), row);
    const upSlot = button(`lab-slotgroup${this.target === "up" ? " on" : ""}`, [], () => {
      this.target = "up";
      this.renderSetup();
    }, "target-up");
    upSlot.setAttribute("aria-pressed", String(this.target === "up"));
    upSlot.setAttribute("aria-label", `Turned-up card: ${d.upcard ? cardShort(d.upcard) : "not picked"}. Pick it.`);
    const upRow = el("span", "lab-slotrow");
    upRow.append(d.upcard ? this.slotCard(d.upcard) : el("span", "lab-slot empty"));
    upSlot.append(el("span", "lab-slot-title", "Turned up"), upRow);
    slots.append(handSlots, upSlot);
    const hint = missing(d);
    const cards = field("cards", "Your cards", slots, this.picker(this.target, "main"));
    if (hint) cards.insertBefore(el("p", "lab-hint", hint), cards.querySelector(".lab-issue"));
    parts.push(cards);

    // The bidding so far.
    const before = d.round === 2 ? "Everyone passed in round 1" + (d.place > 1 ? `, and ${PLACES.slice(0, d.place - 1).map(placeShort).join(" and ")} again in round 2.` : "; you speak first in round 2.") : d.place === 1 ? "Nobody has bid yet: you speak first." : `${PLACES.slice(0, d.place - 1).map(placeShort).join(" and ")} passed.`;
    if (d.call) {
      const what = d.call.suit === "up" ? (d.call.by === 4 ? "picked it up" : "ordered it up") : `named ${SUIT_NAMES[d.call.suit].toLowerCase()}`;
      const line = el("p", "lab-said", `${placeShort(d.call.by)}${d.call.by === d.place ? " (you)" : ""} ${what}${d.call.alone ? ", alone" : ""}. ${discarding(d) ? "You have six cards and one to throw away." : "The hand is being played."}`);
      parts.push(field("bidding", "The bidding", line));
    } else {
      const rounds = el("div", "segmented");
      rounds.setAttribute("role", "group");
      rounds.setAttribute("aria-label", "Bidding round");
      for (const round of [1, 2] as const) {
        const b = button("segment", round === 1 ? "Round 1 · card is up" : "Round 2 · turned down", () => {
          d.round = round;
          this.changed();
        }, `round-${round}`);
        b.setAttribute("aria-pressed", String(d.round === round));
        rounds.append(b);
      }
      parts.push(field("bidding", "The bidding", rounds, el("p", "lab-said", before)));
    }

    // The score.
    const score = el("div", "lab-score");
    const stepper = (side: 0 | 1, name: string) => {
      const box = el("div", "lab-stepper");
      const value = el("span", "lab-step-value", String(d.score[side]));
      const set = (n: number) => {
        d.score[side] = Math.max(0, Math.min(9, n));
        this.changed();
      };
      const down = button("lab-step", "−", () => set(d.score[side] - 1), `score-${side}-down`);
      down.setAttribute("aria-label", `${name}: one less (now ${d.score[side]})`);
      down.disabled = d.score[side] <= 0;
      const up = button("lab-step", "+", () => set(d.score[side] + 1), `score-${side}-up`);
      up.setAttribute("aria-label", `${name}: one more (now ${d.score[side]})`);
      up.disabled = d.score[side] >= 9;
      box.append(el("span", "lab-step-name", name), down, value, up);
      return box;
    };
    score.append(stepper(0, "You"), stepper(1, "They"));
    const quick = el("div", "lab-chips lab-quick");
    quick.setAttribute("role", "group");
    quick.setAttribute("aria-label", "Common scores, yours first");
    for (const [us, them] of QUICK_SCORES) {
      const chip = button("lab-chip lab-chip-score", `${us}–${them}`, () => {
        d.score = [us, them];
        this.changed();
      }, `quick-${us}-${them}`);
      chip.setAttribute("aria-pressed", String(d.score[0] === us && d.score[1] === them));
      chip.setAttribute("aria-label", `You ${us}, they ${them}`);
      quick.append(chip);
    }
    parts.push(field("score", "The score", score, quick));

    // Folded away: later in the hand, what you know, the rules and the other players.
    const fold = (id: string, title: string, about: string, fill: () => Node[], groups: FieldGroup[]): HTMLDetailsElement => {
      const box = el("details", "lab-fold");
      const wrong = groups.some((g) => issues.has(g));
      box.open = this.open.has(id) || wrong;
      const summary = el("summary", "lab-fold-head");
      summary.dataset.k = `fold-${id}`;
      summary.append(el("span", "lab-fold-title", title), el("span", "lab-fold-about", about));
      box.append(summary);
      const inner = el("div", "lab-fold-body");
      inner.append(...fill());
      for (const g of groups) {
        for (const message of issues.get(g) ?? []) {
          const p = el("p", "lab-issue", message);
          p.setAttribute("role", "alert");
          inner.append(p);
        }
        issues.delete(g);
      }
      box.append(inner);
      box.addEventListener("toggle", () => (box.open ? this.open.add(id) : this.open.delete(id)));
      return box;
    };
    parts.push(
      fold("later", "Later in the hand", d.call ? "trump named" : "who named trump, cards played, the discard", () => this.laterFields(), ["played", "discard"]),
      fold("known", "What you know about the other hands", d.holds.some((l) => l.length) || d.voids.some((l) => l.length) ? "set" : "cards held, suits they are out of", () => this.knownFields(), ["known"]),
      fold("table", "Rules and the other players", this.tableAbout(), () => this.tableFields(), ["table"]),
    );
    // Anything the engine said that has no place of its own.
    for (const messages of issues.values()) for (const message of messages) parts.push(el("p", "lab-issue", message));
    this.setup.replaceChildren(...parts);
  }

  private tableAbout(): string {
    const d = this.draft;
    const others = PLACES.filter((p) => p !== d.place).map((p) => d.table[p - 1]!);
    const plain = others.every((m) => (m.level ?? "expert") === "expert" && (m.bidding ?? "standard") === "standard");
    return [d.stick ? "stick the dealer" : "no stick the dealer", plain ? "Expert bots" : "bots changed", this.aware ? "playing to the score" : ""].filter(Boolean).join(" · ");
  }

  /** A card in a slot: a small card face. */
  private slotCard(card: Card): HTMLElement {
    const mini = miniCard(card);
    mini.classList.add("lab-slot");
    mini.removeAttribute("aria-label");
    return mini;
  }

  /** The 24 cards as buttons for one place a card can go. Cards that are somewhere else can't be picked and say where they are. */
  private picker(target: Target, id: string): HTMLElement {
    const d = this.draft;
    const grid = el("div", "lab-picker");
    grid.setAttribute("role", "group");
    const names: Record<string, string> = { hand: "your hand", up: "the turned-up card", played: "the cards played", discard: "your discard" };
    grid.setAttribute("aria-label", `Cards: pick for ${names[target] ?? `${placeShort((Number(target.slice(5)) + 1) as Place)}'s hand`}`);
    const mine = (card: Card): boolean => {
      if (target === "hand") return d.hand.some((c) => cardEquals(c, card));
      if (target === "up") return d.upcard !== null && cardEquals(d.upcard, card);
      if (target === "played") return d.played.some((c) => cardEquals(c, card));
      if (target === "discard") return d.discard !== null && cardEquals(d.discard, card);
      return d.holds[Number(target.slice(5))]!.some((c) => cardEquals(c, card));
    };
    // A dealer who picked the upcard up holds it (or has played or thrown it): there it can be in two places at once.
    const took = pickedUp(d) && d.place === 4;
    for (const suit of SUITS) {
      const rowBox = el("div", "lab-picker-row");
      for (const rank of PICK_RANKS) {
        const card: Card = { suit, rank };
        const on = mine(card);
        const isUp = d.upcard !== null && cardEquals(d.upcard, card);
        const at = whereIs(d, card);
        const elsewhere = !on && at !== null && !(took && isUp && (target === "hand" || target === "discard" || target === "played") && at === "up");
        const full = target === "hand" && !on && d.hand.length >= handSize(d);
        const b = button(`lab-card${on ? " on" : ""}`, [el("span", "lab-card-rank", rank), suitSpan(suit, "lab-card-suit")], () => this.pick(target, card), `${id}-${cardKey(card)}`);
        b.setAttribute("aria-pressed", String(on));
        b.disabled = elsewhere || full;
        const where = elsewhere ? (at === "hand" ? "in your hand" : at === "up" ? "the turned-up card" : at === "played" ? "already played" : at === "discard" ? "your discard" : `in ${at}'s hand`) : "";
        b.setAttribute("aria-label", `${cardName(card)}${on ? ", picked" : where ? `, ${where}` : full ? ", your hand is full" : ""}`);
        if (elsewhere) b.append(el("span", "lab-card-tag", at === "played" ? "out" : at === "discard" ? "disc" : at!));
        rowBox.append(b);
      }
      grid.append(rowBox);
    }
    return grid;
  }

  private pick(target: Target, card: Card): void {
    const d = this.draft;
    const toggle = (list: Card[], max: number): void => {
      const at = list.findIndex((c) => cardEquals(c, card));
      if (at >= 0) list.splice(at, 1);
      else if (list.length < max) list.push(card);
    };
    if (target === "hand") {
      toggle(d.hand, handSize(d));
      if (d.hand.length >= handSize(d) && !d.upcard) this.target = "up";
    } else if (target === "up") {
      d.upcard = d.upcard && cardEquals(d.upcard, card) ? null : card;
      if (d.upcard && d.hand.length < handSize(d)) this.target = "hand";
    } else if (target === "played") toggle(d.played, 19);
    else if (target === "discard") d.discard = d.discard && cardEquals(d.discard, card) ? null : card;
    else toggle(d.holds[Number(target.slice(5))]!, 5);
    this.changed();
  }

  private usePaste(): void {
    const { found, problems } = parseLabText(this.pasteText);
    this.pasteProblems = problems;
    if (!found.hand && !found.upcard) return this.renderSetup();
    const next: Draft = { ...emptyDraft(), place: this.draft.place, score: this.draft.score, stick: this.draft.stick, table: this.draft.table };
    if (found.hand) next.hand = found.hand.slice(0, 6);
    if (found.upcard) next.upcard = found.upcard;
    if (found.place) next.place = found.place;
    if (found.round) next.round = found.round;
    if (found.score) next.score = found.score;
    this.draft = next;
    this.target = next.hand.length >= 5 && !next.upcard ? "up" : "hand";
    this.open.delete("later");
    this.changed();
  }

  private select<T extends string>(key: string, label: string, options: readonly (readonly [T, string])[], value: T, set: (value: T) => void): HTMLLabelElement {
    const box = el("label", "lab-select");
    const select = el("select");
    select.dataset.k = key;
    for (const [id, name] of options) {
      const option = el("option", "", name);
      option.value = id;
      select.append(option);
    }
    select.value = value;
    select.addEventListener("change", () => set(select.value as T));
    box.append(el("span", "lab-select-name", label), select);
    return box;
  }

  private laterFields(): Node[] {
    const d = this.draft;
    const out: Node[] = [];
    out.push(el("p", "lab-fold-note", "For a lead, a card to follow with, or the dealer's discard: say who named trump and what has been played."));
    const who = this.select(
      "call-by",
      "Who named trump",
      [["0", "Nobody yet: you are bidding"], ...PLACES.map((p) => [String(p), `${placeShort(p)}${p === d.place ? " (you)" : ""} · ${placeRole(p)}`] as const)],
      d.call ? String(d.call.by) : "0",
      (value) => {
        if (value === "0") {
          d.call = null;
          d.played = [];
          d.discard = null;
          if (d.hand.length > 5) d.hand.length = 5;
        } else d.call = { by: Number(value) as Place, suit: d.call?.suit ?? "up", alone: d.call?.alone ?? false };
        this.changed();
      },
    );
    out.push(who);
    if (!d.call) return out;
    const call = d.call;
    const suits = SUITS.filter((s) => s !== d.upcard?.suit);
    out.push(
      this.select(
        "call-suit",
        "What was called",
        [["up", d.upcard ? `Ordered up the ${cardShort(d.upcard)} (round 1)` : "Ordered the card up (round 1)"], ...suits.map((s) => [s, `Named ${SUIT_NAMES[s].toLowerCase()} ${SUIT_SYMBOLS[s]} (round 2)`] as const)],
        call.suit,
        (value) => {
          d.call = { ...call, suit: value as "up" | Suit };
          this.changed();
        },
      ),
    );
    out.push(this.toggle("call-alone", "Alone", "The caller's partner sits the hand out", call.alone, (on) => {
      d.call = { ...call, alone: on };
      d.played = [];
      this.changed();
    }));
    const players = call.alone ? 3 : 4;
    const tricks: string[] = [];
    for (let i = 0; i < d.played.length; i += players) tricks.push(`Trick ${i / players + 1}: ${d.played.slice(i, i + players).map(cardShort).join(" ")}`);
    const played = el("div", "lab-sub-field");
    played.append(el("h4", "lab-label", "Cards played so far, in the order played"));
    const list = el("p", "lab-said", tricks.length > 0 ? tricks.join("  ·  ") : "None yet. Tap them in order: the first card led first.");
    played.append(list);
    if (d.played.length > 0) {
      played.append(button("link-btn lab-undo", "Take the last one back", () => {
        d.played.pop();
        this.changed();
      }, "played-undo"));
    }
    played.append(this.picker("played", "played"));
    out.push(played);
    if (pickedUp(d) && d.place === 4) {
      const disc = el("div", "lab-sub-field");
      disc.append(el("h4", "lab-label", "Your discard"), el("p", "lab-said", d.discard ? `You threw away the ${cardShort(d.discard)}. Tap it again to have the discard still to make.` : "Not made yet: your hand has six cards and the lab works out which to throw. Or tap the card you threw away."), this.picker("discard", "discard"));
      out.push(disc);
    }
    return out;
  }

  private knownFields(): Node[] {
    const d = this.draft;
    const out: Node[] = [el("p", "lab-fold-note", "A card you saw, or a suit a player showed out of. Suits they failed to follow in the cards played are worked out for you.")];
    for (const place of PLACES) {
      if (place === d.place) continue;
      const i = (place - 1) as 0 | 1 | 2 | 3;
      const box = el("div", "lab-sub-field");
      box.append(el("h4", "lab-label", `${placeShort(place)} · ${placeRole(place)}`));
      const voids = el("div", "lab-voids");
      voids.setAttribute("role", "group");
      voids.setAttribute("aria-label", `Suits ${placeShort(place)} is out of`);
      voids.append(el("span", "lab-voids-name", "Out of"));
      for (const suit of SUITS) {
        const on = d.voids[i]!.includes(suit);
        const b = button(`lab-void${on ? " on" : ""}`, [suitSpan(suit)], () => {
          d.voids[i] = on ? d.voids[i]!.filter((s) => s !== suit) : [...d.voids[i]!, suit];
          this.changed();
        }, `void-${i}-${suit}`);
        b.setAttribute("aria-pressed", String(on));
        b.setAttribute("aria-label", `${placeShort(place)} is out of ${SUIT_NAMES[suit].toLowerCase()}`);
        voids.append(b);
      }
      box.append(voids);
      const key = `holds-${i}`;
      const holds = d.holds[i]!;
      const line = el("p", "lab-said", holds.length > 0 ? `Holds ${holds.map(cardShort).join(" ")}` : "No cards known.");
      const openNow = this.open.has(key);
      const edit = button("link-btn", openNow ? "Done" : holds.length > 0 ? "Change" : "Add a card", () => {
        if (openNow) this.open.delete(key);
        else this.open.add(key);
        this.renderSetup();
      }, `holds-edit-${i}`);
      edit.setAttribute("aria-expanded", String(openNow));
      line.append(" ", edit);
      box.append(line);
      if (openNow) box.append(this.picker(`holds${i}`, key));
      out.push(box);
    }
    return out;
  }

  private toggle(key: string, name: string, hint: string, value: boolean, set: (on: boolean) => void): HTMLLabelElement {
    const row = el("label", "setting toggle lab-toggle");
    const text = el("span", "setting-text");
    text.append(el("span", "setting-name", name), el("span", "setting-hint", hint));
    const input = el("input");
    input.type = "checkbox";
    input.checked = value;
    input.dataset.k = key;
    input.addEventListener("change", () => set(input.checked));
    row.append(text, input);
    return row;
  }

  private tableFields(): Node[] {
    const d = this.draft;
    const out: Node[] = [
      this.toggle("stick", "Stick the dealer", "If everyone passes twice the dealer has to name trump", d.stick, (on) => {
        d.stick = on;
        this.changed();
      }),
      this.toggle("aware", "Everyone plays to the score", "Off: each hand is played for points, as the table's bots play, and only the final figure knows the score", this.aware, (on) => {
        this.aware = on;
        this.changed();
      }),
      el("p", "lab-fold-note", "Who the other three are. Their bids so far are read as that kind of player's, and they play the rest of the hand as one."),
    ];
    for (const place of PLACES) {
      if (place === d.place) continue;
      const model = d.table[place - 1]!;
      const row = el("div", "lab-seatmodel");
      row.append(
        el("span", "lab-seatmodel-name", `${placeShort(place)}${(place - d.place + 4) % 2 === 0 ? " · partner" : ""}`),
        this.select(`level-${place}`, "Level", LEVELS.map((l) => [l, LEVEL_NAMES[l]] as const), model.level ?? "expert", (level) => {
          d.table[place - 1] = { ...model, level };
          this.changed();
        }),
        this.select(`loose-${place}`, "Calls", LOOSENESS.map((l) => [l, LOOSE_NAMES[l]] as const), model.bidding ?? "standard", (bidding) => {
          d.table[place - 1] = { ...model, bidding };
          this.changed();
        }),
      );
      out.push(row);
    }
    return out;
  }

  // Running

  private start(): void {
    const position = this.position();
    if (!position) return;
    this.run?.cancel();
    const mode = MODES[this.mode];
    this.context = { place: this.draft.place };
    this.result = null;
    this.runError = "";
    this.pair = null;
    this.pairChosen = false;
    this.endedBy = null;
    this.cell = null;
    this.gridCache = null;
    this.limit = mode.maxDeals;
    this.running = true;
    const workers = workersFor(this.host);
    const run = startLab(position, {
      seed: this.draft.seed,
      strength: mode.strength,
      scoreAware: this.aware,
      maxDeals: mode.maxDeals,
      minDeals: mode.minDeals,
      target: mode.target,
      ...(workers ? { workers } : {}),
      onProgress: (result) => {
        if (this.run !== run) return;
        const first = this.result === null;
        this.result = result;
        this.schedule(first);
      },
    });
    this.run = run;
    this.follow(run, run.done);
    this.renderResults();
    this.renderFooter();
    // On a phone the results are below the hand: bring them into view.
    if (this.results.offsetTop > this.body.clientHeight / 2) this.results.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  private follow(run: LabRun, done: Promise<LabResult>): void {
    done.then(
      (result) => {
        if (this.run !== run) return;
        this.result = result;
        this.running = false;
        this.gridCache = null;
        this.renderResults();
        this.renderFooter();
        this.live.textContent = `Finished after ${count(result.deals)} deals. ${this.answerFor(result).headline}`;
      },
      (error: unknown) => {
        if (this.run !== run) return;
        this.running = false;
        const message = error instanceof Error ? error.message : String(error);
        if (message !== "Cancelled" && !/^Stopped before/.test(message)) this.runError = message;
        this.renderResults();
        this.renderFooter();
      },
    );
  }

  private stop(by: "you" | "away" = "you"): void {
    this.endedBy = by;
    this.run?.stop();
  }

  private more(): void {
    const run = this.run;
    if (!run || this.running || !this.result) return;
    const mode = MODES[this.mode];
    this.limit = this.result.deals + mode.more;
    this.running = true;
    this.endedBy = null;
    // Asked for by hand: it goes the whole stretch, however tight the figures already are.
    this.follow(run, run.more(mode.more, null));
    this.renderResults();
    this.renderFooter();
  }

  /** Back in view after being put away mid-run: carries on to where it was going. */
  private resume(): void {
    const run = this.run;
    this.endedBy = null;
    if (!run) return;
    const left = this.limit - (this.result?.deals ?? 0);
    if (!this.result) return this.start();
    if (left <= 0) return;
    this.running = true;
    this.follow(run, run.more(left, MODES[this.mode].target));
    this.renderResults();
    this.renderFooter();
  }

  /** Draws the figures at most a few times a second while they come in. */
  private schedule(now: boolean): void {
    if (now) {
      clearTimeout(this.renderTimer);
      this.renderTimer = 0;
      this.renderResults();
      this.renderFooter();
      return;
    }
    if (this.renderTimer) return;
    this.renderTimer = window.setTimeout(() => {
      this.renderTimer = 0;
      if (this.closed || this.deal) return;
      this.renderResults();
      this.renderFooter();
    }, 450);
  }

  private renderFooter(): void {
    const ready = this.position() !== null;
    const modes = el("div", "segmented lab-modes");
    modes.setAttribute("role", "group");
    modes.setAttribute("aria-label", "How carefully to run");
    for (const mode of ["quick", "careful"] as const) {
      const b = button("segment", MODES[mode].name, () => {
        if (this.mode === mode) return;
        this.mode = mode;
        this.changed();
      }, `mode-${mode}`);
      b.title = MODES[mode].about;
      b.setAttribute("aria-pressed", String(this.mode === mode));
      b.disabled = this.running;
      modes.append(b);
    }
    const status = el("span", "lab-foot-text");
    if (this.running) status.textContent = this.result ? `${count(this.result.deals)} deals so far` : "Dealing…";
    else if (this.result) status.textContent = `${count(this.result.deals)} deals`;
    else status.textContent = ready ? MODES[this.mode].about : missing(this.draft) ? "Pick the cards first" : "Something above needs fixing";
    this.keepFocus(this.footStatus, () => this.footStatus.replaceChildren(modes, status));

    const buttons: HTMLElement[] = [];
    if (this.running) buttons.push(button("btn secondary lab-stop", "Stop", () => this.stop(), "stop"));
    else if (this.result && this.run) {
      buttons.push(button("btn secondary", "Run again", () => {
        this.draft.seed = newSeed();
        this.changed();
        this.start();
      }, "again"));
      buttons[0]!.title = "The same hand on fresh deals (a new seed)";
      buttons.push(button("btn primary lab-go", `Run ${count(MODES[this.mode].more)} more`, () => this.more(), "go"));
    } else {
      const go = button("btn primary lab-go", "Run", () => this.start(), "go");
      go.disabled = !ready;
      buttons.push(go);
    }
    this.keepFocus(this.footRun, () => this.footRun.replaceChildren(...buttons));
  }

  // Results

  private name(index: number): string {
    return optionName(this.result!.options[index]!.action, this.context);
  }

  private answerFor(result: LabResult): Answer {
    if (winChanceReady(result)) return answer(result, this.context);
    const other = rivalByPoints(result);
    return answerByPoints(result, this.context, other >= 0 && this.run ? this.run.compare(result.bestByPoints, other) : null);
  }

  private renderResults(): void {
    this.keepFocus(this.results, () => this.drawResults());
  }

  private drawResults(): void {
    const result = this.result;
    const parts: Node[] = [];
    if (this.runError) {
      const p = el("p", "lab-issue", `The run stopped: ${this.runError}`);
      p.setAttribute("role", "alert");
      parts.push(p);
    }
    if (!result) {
      const empty = el("div", "lab-empty");
      if (this.running) empty.append(el("p", "lab-empty-title", "Dealing the first hands…"), el("p", "", "First figures in about a second."));
      else empty.append(el("p", "lab-empty-title", "Set up a hand, then Run."), el("p", "", "Every option is played out on the same deals of the cards you can't see. First figures come in about a second and sharpen while you watch."));
      parts.push(empty, this.trust());
      this.results.replaceChildren(...parts);
      return;
    }
    const withWin = winChanceReady(result);
    const scored = result.options.map((o, i) => (o.scored && o.sameAs === i ? i : -1)).filter((i) => i >= 0);
    const said = this.answerFor(result);
    if (!this.pairChosen || !this.pair || !scored.includes(this.pair[0]) || !scored.includes(this.pair[1])) this.pair = said.pair[1] >= 0 ? [said.pair[0], said.pair[1]] : scored.length > 1 ? [scored[0]!, scored[1]!] : null;

    // Where the run stands.
    const head = el("div", "lab-run");
    const bar = el("div", "lab-progress");
    const fill = el("div", "lab-progress-fill");
    fill.style.width = `${Math.min(100, Math.round((100 * result.deals) / Math.max(result.deals, this.limit)))}%`;
    bar.append(fill);
    bar.setAttribute("role", "progressbar");
    bar.setAttribute("aria-label", "Deals played");
    bar.setAttribute("aria-valuemin", "0");
    bar.setAttribute("aria-valuemax", String(Math.max(result.deals, this.limit)));
    bar.setAttribute("aria-valuenow", String(result.deals));
    const short = result.deals < this.limit && !this.runError;
    const state = this.running
      ? "refining; stops by itself once the gap is clear"
      : short && this.endedBy === "you"
        ? "stopped"
        : short && this.endedBy === "away"
          ? "paused while the page was out of view"
          : short
            ? "done: the gap is known well enough"
            : "done";
    head.append(el("p", "lab-run-line", `${count(result.deals)} deals · ${state}`), bar);
    if (this.running) head.classList.add("running");
    parts.push(head);

    // The plain answer.
    const card = el("div", `lab-answer lab-answer-${said.kind}`);
    card.append(el("p", "lab-answer-kicker", `At ${result.score[0]}–${result.score[1]}, ${placeShort(result.pointOfView)} to act`), el("p", "lab-answer-head", said.headline), el("p", "lab-answer-detail", said.detail));
    if (result.deals < 200) card.append(el("p", "lab-answer-detail lab-early", "Early figures: they will move."));
    parts.push(card);
    if (!withWin) parts.push(el("p", "lab-caveat", WIN_HIDDEN));

    // Every option.
    const options = el("div", "lab-block");
    options.append(el("h3", "lab-h", "The options"));
    const table = el("table", `lab-options${withWin ? "" : " no-win"}`);
    const thead = el("thead");
    const hr = el("tr");
    const th = (text: string, cls = "") => {
      const cell = el("th", cls, text);
      cell.scope = "col";
      return cell;
    };
    hr.append(th("Option", "lab-o-name"), th("Points a hand", "lab-o-num"));
    if (withWin) hr.append(th("Wins the game", "lab-o-num"));
    thead.append(hr);
    const tbody = el("tbody");
    for (const row of optionRows(result, this.context, withWin)) {
      const tr = el("tr", row.scored ? "" : "unscored");
      const nameCell = el("th", "lab-o-name");
      nameCell.scope = "row";
      nameCell.append(el("span", "lab-o-title", row.name));
      const tags = [row.bestByWin ? "wins most" : "", row.bestByPoints && (!row.bestByWin || !withWin) ? "most points" : ""].filter(Boolean);
      for (const tag of tags) nameCell.append(el("span", "lab-tag", tag));
      if (row.note) nameCell.append(el("span", "lab-o-note", row.note));
      tr.append(nameCell);
      const num = (value: string, error: string) => {
        const cell = el("td", "lab-o-num");
        if (row.scored) cell.append(el("span", "lab-num", value), el("span", "lab-err", error));
        else cell.append(el("span", "lab-err", "–"));
        return cell;
      };
      tr.append(num(row.points, row.pointsError));
      if (withWin) tr.append(num(row.win, row.winError));
      tbody.append(tr);
    }
    table.append(thead, tbody);
    options.append(table, el("p", "lab-small", `Points are for your side, ${placeShort(result.pointOfView)}'s; ± is one standard error from sampling.${withWin ? ` Before this hand your side wins ${percent(result.winBefore, 0)} of games from here.` : ""}`));
    parts.push(options);

    if (this.pair) {
      const [a, b] = this.pair;
      const view = compareView(this.run!.compare(a, b), result, this.context);

      // Which two options the rest is about.
      const two = el("div", "lab-block");
      two.append(el("h3", "lab-h", "Two options side by side"));
      const choose = el("div", "lab-pair");
      const optionList = scored.map((i) => [String(i), this.name(i)] as const);
      choose.append(
        this.select("pair-a", "This", optionList, String(a), (v) => this.setPair(Number(v), b)),
        this.select("pair-b", "against", optionList, String(b), (v) => this.setPair(a, Number(v))),
      );
      two.append(choose);

      // What happens, by which side calls.
      const happens = el("div", "lab-happens");
      for (const [which, index] of [["first", a], ["second", b]] as const) {
        const o = result.options[index]!;
        const { groups, thrownIn } = callGroups(o);
        const col = el("div", `lab-happen lab-${which}`);
        col.append(el("h4", "lab-happen-name", this.name(index)));
        for (const group of groups) {
          const box = el("div", "lab-callgroup");
          box.append(el("div", "lab-callgroup-head", `${group.title} · ${percent(group.share, 0)} of deals`));
          if (group.share > 0) {
            const list = el("ul", "lab-outcomes");
            for (const line of group.lines) {
              if (line.share < 0.0005) continue;
              const li = el("li", `lab-outcome ${line.points > 0 ? "good" : "bad"}`);
              const meter = el("span", "lab-meter");
              const meterFill = el("span", "lab-meter-fill");
              meterFill.style.width = `${Math.max(2, Math.round(100 * line.share))}%`;
              meter.append(meterFill);
              meter.setAttribute("aria-hidden", "true");
              li.append(el("span", "lab-outcome-name", line.label), el("span", "lab-outcome-pts", signed(line.points, 0)), meter, el("span", "lab-outcome-share", percent(line.share, line.share < 0.1 ? 1 : 0)));
              list.append(li);
            }
            box.append(list);
          }
          col.append(box);
        }
        if (thrownIn > 0.0005) col.append(el("div", "lab-callgroup-head", `Thrown in · ${percent(thrownIn, 0)} of deals`));
        col.append(el("p", "lab-small", `Your side scores on ${percent(o.scores, 0)} of deals.`));
        happens.append(col);
      }
      two.append(el("h4", "lab-h2", "What happens"), happens);

      // The gap between them.
      const gap = el("div", "lab-gap");
      const line = (name: string, value: string, range: string, verdict: string) => {
        const row = el("div", "lab-gap-row");
        row.append(el("span", "lab-gap-name", name), el("span", "lab-num", value), el("span", "lab-gap-verdict", verdict), el("span", "lab-err", `95% range ${range}`));
        return row;
      };
      gap.append(line("Points a hand", view.points, view.pointsRange, view.pointsVerdict));
      if (withWin) gap.append(line("Chance of winning, %", view.win, view.winRange, view.winVerdict));
      const bars = el("div", "lab-bars");
      bars.setAttribute("role", "img");
      bars.setAttribute("aria-label", `Deal by deal: ${view.bars.map((bar2) => `${bar2.label} on ${percent(bar2.share, 0)}`).join(", ")}`);
      const tallest = Math.max(...view.bars.map((x) => x.share), 0.01);
      for (const item of view.bars) {
        const col = el("div", `lab-bar ${item.points > 0 ? "lab-first" : item.points < 0 ? "lab-second" : "same"}`);
        const stick = el("span", "lab-bar-fill");
        stick.style.height = `${Math.max(3, Math.round((56 * item.share) / tallest))}px`;
        col.append(el("span", "lab-bar-share", percent(item.share, 0)), stick, el("span", "lab-bar-label", item.points === 0 ? "same" : signed(item.points, 0)));
        col.title = `${item.label}: ${percent(item.share, 1)} of deals`;
        bars.append(col);
      }
      two.append(
        el("h4", "lab-h2", `${view.first} minus ${midSentence(view.second)}`),
        gap,
        el("p", "lab-small", `Deal by deal, how many points ${midSentence(view.first)} did better (+) or worse (−) than ${midSentence(view.second)}. The two came out differently on ${view.differ} of deals.`),
        bars,
      );
      parts.push(two);

      if (withWin) parts.push(this.grid(a, b, view.first, view.second));

      // Sample deals on the table.
      const watch = el("div", "lab-block");
      watch.append(el("h3", "lab-h", "Is it played right?"), el("p", "lab-small", "Step through a few typical deals on the table, every hand face up, and judge the play for yourself. They are picked to be typical, most common ending first, not flattering."));
      const row = el("div", "lab-watch");
      for (const index of [a, b]) {
        const busy = this.sampling === index;
        const go = button("btn secondary", busy ? "Dealing…" : `Watch: ${this.name(index)}`, () => void this.watch(index), `watch-${index}`);
        go.disabled = this.sampling >= 0;
        row.append(go);
      }
      watch.append(row);
      if (this.sampleError) watch.append(el("p", "lab-issue", this.sampleError));
      parts.push(watch);
    }

    // Send it on.
    const share = el("div", "lab-block lab-share");
    share.append(el("h3", "lab-h", "Share"));
    const shareRow = el("div", "lab-watch");
    const copied = el("span", "lab-copied");
    copied.setAttribute("role", "status");
    shareRow.append(button("btn secondary", "Copy link and result", () => void this.share(copied, said.headline), "share"), copied);
    share.append(el("p", "lab-small", "The link holds the hand and the seed: whoever opens it gets the same deals and the same numbers."), shareRow);
    parts.push(share, this.trust());
    this.results.replaceChildren(...parts);
  }

  private setPair(a: number, b: number): void {
    if (a === b) {
      // Picking the one already on the other side swaps them.
      this.pair = this.pair ? [this.pair[1], this.pair[0]] : null;
    } else this.pair = [a, b];
    this.pairChosen = true;
    this.gridCache = null;
    this.cell = null;
    this.renderResults();
  }

  /** The score grid: at every score, how much more often the first option wins the game than the second. */
  private grid(a: number, b: number, first: string, second: string): HTMLElement {
    const result = this.result!;
    const block = el("div", "lab-block lab-gridblock");
    block.append(el("h3", "lab-h", "At every score"));
    // Worked out from the deals already played: often enough to follow a run, not on every new figure.
    const now = performance.now();
    if (!this.gridCache || !this.running || now - this.lastGrid > 1800) {
      this.gridCache = gridView(this.run!.grid(a, b), first, second);
      this.lastGrid = now;
    }
    const cells = this.gridCache;
    block.append(el("p", "lab-small", `Change in your chance of winning the game: ${midSentence(first)} instead of ${midSentence(second)}, in percentage points. Your score down the side, theirs across the top.`));
    const table = el("table", "lab-grid");
    table.append(el("caption", "lab-sr", `Change in chance of winning, ${first} minus ${second}, at every score. Rows are your score, columns theirs.`));
    const thead = el("thead");
    const top = el("tr");
    const corner = el("th", "lab-grid-corner");
    corner.append(el("span", "lab-grid-them", "They"), el("span", "lab-grid-you", "You"));
    top.append(corner);
    for (let them = 0; them < 10; them++) {
      const cell = el("th", "", String(them));
      cell.scope = "col";
      cell.setAttribute("aria-label", `They have ${them}`);
      top.append(cell);
    }
    thead.append(top);
    const tbody = el("tbody");
    const [curUs, curThem] = result.score;
    const picked = this.cell ?? [curUs, curThem];
    cells.forEach((row, us) => {
      const tr = el("tr");
      const head = el("th", "", String(us));
      head.scope = "row";
      head.setAttribute("aria-label", `You have ${us}`);
      tr.append(head);
      for (const cell of row) {
        const td = el("td");
        const here = cell.us === curUs && cell.them === curThem;
        const on = cell.us === picked[0] && cell.them === picked[1];
        const b = button(`lab-cell ${cell.tone}${here ? " here" : ""}${on ? " on" : ""}`, cell.text, () => {
          this.cell = [cell.us, cell.them];
          this.renderResults();
        }, `cell-${cell.us}-${cell.them}`);
        b.style.setProperty("--s", cell.strength.toFixed(2));
        b.setAttribute("aria-label", `${cell.spoken}${here ? ". The score you set" : ""}`);
        b.setAttribute("aria-pressed", String(on));
        b.tabIndex = on ? 0 : -1;
        td.append(b);
        tr.append(td);
      }
      tbody.append(tr);
    });
    table.append(thead, tbody);
    table.addEventListener("keydown", (e) => {
      const step: Record<string, [number, number]> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
      const move = step[e.key];
      if (!move) return;
      e.preventDefault();
      const at = this.cell ?? [curUs, curThem];
      this.cell = [Math.max(0, Math.min(9, at[0] + move[0])), Math.max(0, Math.min(9, at[1] + move[1]))];
      this.renderResults();
      (this.results.querySelector(`[data-k="cell-${this.cell[0]}-${this.cell[1]}"]`) as HTMLElement | null)?.focus();
    });
    const wrap = el("div", "lab-grid-wrap");
    wrap.append(table);
    const at = cells[picked[0]]![picked[1]]!;
    const figures = el("p", "lab-grid-figures", at.spoken + ".");
    figures.setAttribute("role", "status");
    const legend = el("ul", "lab-legend");
    const key = (cls: string, sample: string, text: string) => {
      const li = el("li");
      li.append(el("span", `lab-cell lab-key ${cls}`, sample), el("span", "", text));
      return li;
    };
    legend.append(key("first", "+", `${first} wins more`), key("second", "−", `${second} wins more`), key("close", "≈", "too close to call"), key("here close", "", "the score you set"));
    const caveat = el("p", "lab-caveat");
    caveat.textContent = result.scoreAware
      ? `These deals were played by bots playing to ${curUs}–${curThem}. The grid is exact at that score and a guide at the others, where they would have played differently.`
      : "Inside the hand the bots play for points at every score; only the final figure knows the score. Real players change near the end of a game (nobody risks a euchre for a march at 9), so trust cells where a side has 6 or more a little less, or turn on Everyone plays to the score.";
    block.append(wrap, figures, legend, caveat);
    return block;
  }

  private trust(): HTMLElement {
    const box = el("details", "lab-fold lab-trust");
    box.open = this.open.has("trust");
    box.addEventListener("toggle", () => (box.open ? this.open.add("trust") : this.open.delete("trust")));
    const summary = el("summary", "lab-fold-head");
    summary.dataset.k = "fold-trust";
    summary.append(el("span", "lab-fold-title", "How this works and what it can't know"));
    const inner = el("div", "lab-fold-body");
    const list = el("ul", "lab-trust-list");
    for (const text of [
      "The cards you can't see are dealt out thousands of ways. Every deal has to fit what has happened: a player who passed would likely have passed with those cards, and a card they played makes sense from that hand. Deals that fit badly count for less.",
      "Each option is then played to the end on the same deals. All four seats are our bots, yours included once the decision is made: Expert unless you change the others under Rules and the other players.",
      "The ± is sampling error, one standard error. An option is called better only when the 95% range of the gap clears zero; more deals narrow it.",
      "More deals can't fix the larger doubt: people don't bid and play like our bots. The figures lean hardest on the bots where players differ most: the dealer's side in round 1, calls in round 2, and donations.",
      "The chance of winning comes from a table of how games between Expert bots end from every score. Unless Everyone plays to the score is on, the hand itself is played for points.",
      "It can't read a tell, a hesitation, a partner's habits or who is on a run.",
    ]) {
      list.append(el("li", "", text));
    }
    const mode = MODES[this.mode];
    const version = el("p", "lab-version");
    version.append(`To repeat a result: engine ${LAB_ENGINE} · seed ${this.draft.seed} · ${mode.name} · ${this.result ? `win table "${this.result.equity}" · ` : ""}the same hand, seed and number of deals give the same numbers on any device. `);
    const reseed = button("link-btn", "New seed", () => {
      this.draft.seed = newSeed();
      this.changed();
    }, "reseed");
    reseed.title = "Fresh deals for the same hand";
    version.append(reseed);
    inner.append(list, version);
    box.append(summary, inner);
    return box;
  }

  private async share(status: HTMLElement, headline: string): Promise<void> {
    const url = this.link();
    if (!url) return;
    const text = `${shareLine(this.draft, headline, this.result?.deals ?? 0)}\n${url}`;
    let ok = false;
    try {
      await navigator.clipboard.writeText(text);
      ok = true;
    } catch {
      ok = false;
    }
    if (ok) {
      status.textContent = "Copied";
      return;
    }
    // Where the clipboard is off limits the link is put there to copy by hand.
    const box = el("input", "lab-input");
    box.readOnly = true;
    box.value = url;
    box.setAttribute("aria-label", "Link to this hand");
    status.replaceChildren(box);
    box.focus();
    box.select();
  }

  // Sample deals

  private async watch(option: number): Promise<void> {
    const run = this.run;
    if (!run || this.sampling >= 0) return;
    this.sampling = option;
    this.sampleError = "";
    this.renderResults();
    let samples: SamplePlayout[] = [];
    try {
      samples = await run.samples(option, 3);
    } catch (error) {
      this.sampleError = `The sample deals couldn't be made: ${error instanceof Error ? error.message : String(error)}`;
    }
    if (this.closed || this.run !== run) return;
    this.sampling = -1;
    if (samples.length === 0) {
      if (!this.sampleError) this.sampleError = "No sample deals came back.";
      return this.renderResults();
    }
    // The run rests while the table is looked at; what it has is kept.
    if (this.running) this.stop();
    if (!this.borrowed) this.host.takeTable();
    this.borrowed = true;
    this.root.hidden = true;
    this.setInert(false);
    const result = this.result!;
    this.deal = new DealView(this.host, samples, this.name(option), this.draft.place, result.score, (leave) => {
      this.deal = null;
      if (leave) return this.close(false);
      this.root.hidden = false;
      this.setInert(true);
      this.renderResults();
      (this.results.querySelector(`[data-k="watch-${option}"]`) as HTMLElement | null)?.focus();
    });
  }

  close(back: boolean): void {
    if (this.closed) return;
    this.closed = true;
    this.deal?.close(false);
    this.run?.cancel();
    clearTimeout(this.renderTimer);
    window.removeEventListener("keydown", this.keys);
    document.removeEventListener("visibilitychange", this.hidden);
    this.setInert(false);
    this.root.remove();
    try {
      if (location.hash.startsWith("#lab=")) history.replaceState(null, "", location.pathname + location.search);
    } catch {
      // The address stays as it is.
    }
    if (this.focusBefore instanceof HTMLElement && this.focusBefore.isConnected) this.focusBefore.focus();
    this.done({ borrowed: this.borrowed, back });
  }
}

/**
 * A few sample playouts on the real table, every hand face up: the bids and cards one at a time, from
 * the decision on. The seats are named as the lab names them (S1 to S4, the dealer S4) and the table
 * is turned so that your seat is at the bottom.
 */
class DealView {
  private readonly bar = el("div", "lab-dealbar");
  private readonly where = el("span", "lab-deal-where");
  private readonly caption = el("span", "lab-deal-caption");
  private readonly scrub = el("input", "lab-deal-scrub");
  private readonly nextButton: HTMLButtonElement;
  private readonly me: Seat;
  private states: HandState[] = [];
  private sample = 0;
  private index = 0;
  private closed = false;
  private readonly names = [...SEAT_NAMES];
  private readonly teams = [...TEAM_NAMES];
  private readonly wasYou = playerIsYou();
  private readonly sizer = new ResizeObserver(() => this.fit());
  private readonly keys = (e: KeyboardEvent) => {
    if (e.target instanceof HTMLInputElement && e.key !== "Escape") return;
    if (e.key === "ArrowRight") this.show(this.index + 1, true);
    else if (e.key === "ArrowLeft") this.show(this.index - 1, true);
    else if (e.key === "Home") this.show(0, false);
    else if (e.key === "End") this.show(this.states.length - 1, false);
    else if (e.key === "Escape") this.close(false);
    else return;
    e.preventDefault();
  };

  constructor(
    private readonly host: LabHost,
    private readonly samples: readonly SamplePlayout[],
    private readonly option: string,
    place: Place,
    private readonly score: readonly [number, number],
    private readonly onClose: (leave: boolean) => void,
  ) {
    this.me = (place - 1) as Seat;
    // The table's name tags, as the lab names seats; yours says so.
    setPlayerName(null);
    for (const seat of [0, 1, 2, 3] as const) SEAT_NAMES[seat] = seat === this.me ? `S${seat + 1} (you)` : `S${seat + 1}`;
    TEAM_NAMES[teamOf(this.me)] = "Your side";
    TEAM_NAMES[1 - teamOf(this.me)] = "Their side";
    host.hud.refreshNames();
    host.hud.setScoreMode("match");

    const up = button("lab-up", [], () => this.close(false));
    up.innerHTML = ICON("M14.500 6L8.500 12l6 6");
    up.append("Hand lab");
    up.setAttribute("aria-label", "Back to the Hand lab");
    up.title = "Back to the Hand lab (Esc)";
    const out = button("btn secondary lab-close", [], () => this.close(true));
    out.innerHTML = ICON("M6 6l12 12M18 6L6 18");
    out.append("Close");
    out.setAttribute("aria-label", "Close: back to the table");
    const top = el("div", "lab-deal-top");
    const info = el("div", "lab-deal-info");
    info.append(this.where, this.caption);
    top.append(up, info, out);

    this.scrub.type = "range";
    this.scrub.min = "0";
    this.scrub.setAttribute("aria-label", "Position in the hand");
    this.scrub.addEventListener("input", () => this.show(Number(this.scrub.value), false));

    const controls = el("div", "lab-deal-controls");
    const icon = (glyph: string, title: string, onClick: () => void) => {
      const b = button("btn secondary lab-deal-step", glyph, onClick);
      b.title = title;
      b.setAttribute("aria-label", title);
      return b;
    };
    this.nextButton = button("btn primary lab-deal-next", "Next sample", () => this.open((this.sample + 1) % this.samples.length));
    controls.append(
      icon("⏮", "Back to the decision", () => this.show(this.samples[this.sample]!.given, false)),
      icon("◀", "Back one move", () => this.show(this.index - 1, true)),
      icon("▶", "Forward one move", () => this.show(this.index + 1, true)),
      icon("⏭", "To the end of the hand", () => this.show(this.states.length - 1, false)),
      this.nextButton,
    );
    this.bar.setAttribute("role", "region");
    this.bar.setAttribute("aria-label", "Sample deal");
    this.caption.setAttribute("aria-live", "polite");
    this.bar.append(top, this.scrub, controls);
    document.body.classList.add("lab-dealing");
    document.body.append(this.bar);
    this.sizer.observe(this.bar);
    this.fit();
    window.addEventListener("keydown", this.keys);
    this.open(0);
    this.nextButton.focus();
  }

  /** The table gives up the height the bar takes, whatever that is at this width. */
  private fit(): void {
    document.documentElement.style.setProperty("--lab-bar", `${Math.ceil(this.bar.getBoundingClientRect().height)}px`);
    this.host.table.resize();
    this.relayout();
  }

  private open(sample: number): void {
    this.sample = sample;
    this.states = replayPlayout(this.samples[sample]!);
    this.scrub.max = String(this.states.length - 1);
    this.nextButton.hidden = this.samples.length < 2;
    // Start where the decision was made, the option not yet taken.
    this.show(this.samples[sample]!.given, false);
  }

  private centerTrick(state: HandState): HandState["tricks"][number] | null {
    const last = state.log.at(-1);
    const finished = last?.action.type === "play" && (state.trick === null || state.trick.plays.length === 0);
    return finished ? (state.tricks.at(-1) ?? null) : null;
  }

  private show(i: number, animate: boolean): void {
    if (this.closed || this.states.length === 0) return;
    this.index = Math.max(0, Math.min(this.states.length - 1, i));
    const state = this.states[this.index]!;
    const sample = this.samples[this.sample]!;
    this.scrub.value = String(this.index);
    const layout = seenLayout(this.host.table, state, 0, this.me, true, this.centerTrick(state));
    void this.host.table.sync(layout, animate ? { duration: 320 } : { instant: true });

    const hud = this.host.hud;
    const scores = teamOf(this.me) === 0 ? [this.score[0], this.score[1]] : [this.score[1], this.score[0]];
    // The hand's points go on the score once it is over, as at the table.
    const r = state.result;
    if (r?.kind === "played") scores[r.scoringTeam]! += r.points;
    describeTable(state, this.me, { scores: [scores[teamOf(this.me)]!, scores[1 - teamOf(this.me)]!], readOnly: true });
    hud.setScores(scores);
    hud.setDealer(state.dealer);
    hud.setTurn(state.phase === "done" ? null : state.turn);
    hud.setTrump(state.trump, state.maker, state.alone);
    hud.setSittingOut(state.phase === "play" || state.phase === "done" ? state.sittingOut : null);
    if (state.phase === "play" || state.phase === "done") {
      const tricks = [0, 0];
      for (const t of state.tricks) tricks[teamOf(t.winner!)]!++;
      hud.setTricks(tricks);
    } else hud.setTricks(null);
    hud.clearBids();
    if (!state.log.some((e) => e.action.type === "play")) {
      for (const e of state.log) if (e.action.type === "pass" || e.action.type === "orderUp" || e.action.type === "callTrump") hud.showBid(e.seat, bidLabel(e.action, e.seat === state.dealer));
    }

    this.where.textContent = `${this.option} · sample ${this.sample + 1} of ${this.samples.length} · ${percent(sample.share, 0)} end this way`;
    const text: (string | Node)[] = [];
    const name = (seat: Seat) => SEAT_NAMES[seat]!;
    if (this.index === sample.given) text.push(`The decision: ${name(this.me)} to act. Step forward to see ${midSentence(this.option)} played out.`);
    else if (state.phase === "done") text.push(`${sampleLine(sample)}.`);
    else if (this.index === 0) text.push(`${name(state.dealer)} deals. Turned up: `, cardText(state.upcard));
    else {
      const last = state.log.at(-1)!;
      const a = last.action;
      text.push(`${name(last.seat)}: `);
      if (a.type === "play") text.push("plays ", cardText(a.card));
      else if (a.type === "discard") text.push("discards ", cardText(a.card));
      else text.push(...bidLabel(a, last.seat === state.dealer));
      const center = this.centerTrick(state);
      if (center) text.push(` · ${name(center.winner!)} takes the trick`);
    }
    this.caption.replaceChildren(...text);
  }

  relayout(): void {
    if (this.closed || this.states.length === 0) return;
    const state = this.states[this.index]!;
    void this.host.table.sync(seenLayout(this.host.table, state, 0, this.me, true, this.centerTrick(state)), { instant: true });
  }

  /** Back to the lab, or (`leave`) all the way out. The table is given back as it was found: unturned, face down, its own names. */
  close(leave: boolean): void {
    if (this.closed) return;
    this.closed = true;
    window.removeEventListener("keydown", this.keys);
    this.sizer.disconnect();
    this.bar.remove();
    document.body.classList.remove("lab-dealing");
    document.documentElement.style.removeProperty("--lab-bar");
    const hud = this.host.hud;
    this.names.forEach((n, i) => (SEAT_NAMES[i] = n));
    this.teams.forEach((n, i) => (TEAM_NAMES[i] = n));
    if (!this.wasYou) setPlayerName(this.names[0]!);
    hud.refreshNames();
    hud.clearBids();
    hud.setTrump(null, null, false);
    hud.setSittingOut(null);
    hud.setTricks(null);
    hud.setTurn(null);
    describeTable(null);
    this.host.table.setRevealed(false);
    this.host.table.setBottom(0);
    this.host.table.resize();
    this.onClose(leave);
  }
}

/** Opens the lab over the table. `done` is told how it was left. */
export function openLab(host: LabHost, start: LabStart, done: (outcome: LabOutcome) => void): LabView {
  return new LabView(host, start, done);
}
