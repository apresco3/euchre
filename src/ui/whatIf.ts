import "./whatIf.css";
import type { DecisionReview, GameReview } from "../analysis/analyze";
import { cardKey } from "../engine/cards";
import { type Action, type HandState, type Seat, type Trick, actionEquals, legalActions, teamOf } from "../engine/hand";
import { bidLabel, followNote } from "../game/controller";
import { type Chooser, type Try, WhatIfBranch, type WhatIfSpot, difference, faithOf, lastCard, playedOf, pointsFor, rememberTry, tricksFor, triesOf } from "../game/whatIf";
import { type Placement, layoutTable, sortHand } from "../table/layout";
import { upcardEdge } from "./bidRoom";
import { endCelebration } from "../table/moments";
import type { Table3D } from "../table/scene";
import { exitHeader } from "./exits";
import { type Hud, SEAT_NAMES, SUIT_NAMES, el, keysLine, getUiScale, playerIsYou, suitSpan, verb } from "./hud";
import { actionLabel, againIcon, byScore, cardLabel, scoreOf, winOf, winShown } from "./review";
import { playSound } from "./sound";
import { handHeadline } from "./summary";
import { SpotFit } from "./spotFit";
import { describeTable } from "./tableText";
import { type Figures, evenNote, figuresNote, momentOf, signedPoints } from "./whatIfText";

/**
 * "Play it out from here" on screen: the table as in a game, a panel beside it (under it on a phone)
 * that says this is a what-if, and at the end the two results side by side. The rules of the thing
 * (same cards, bots that see only their own seat, the same seeds, nothing kept) are in game/whatIf.ts.
 *
 * It is opened over a review or a replay, which steps aside (`stepAside`) and comes back exactly as
 * it was. It has the same ways out as a puzzle: one level up at the top left, Close at the top right,
 * the way forward bottom right in gold.
 *
 * No moments here (the light for a euchre, a march, a lone hand, trump being named) and none of their
 * sounds: they mark things that happened in a game, and a playout that came out well is one way the
 * cards could fall, not something won. Cards, tricks and passes sound as they do at the table.
 */

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const DISCARD_NOTE = "Choose a card to discard";
const SITTING_OUT_NOTE = "Partner is going alone. You sit this hand out.";

function button(className: string, content: string | (string | Node)[], onClick: () => void): HTMLButtonElement {
  const b = el("button", className);
  b.type = "button";
  b.append(...(typeof content === "string" ? [content] : content));
  b.addEventListener("click", onClick);
  return b;
}

/** A move in as few words as tell it apart: the card for a play, the suit for a call. */
function shortLabel(action: Action, before: HandState): (string | Node)[] {
  const alone = "alone" in action && action.alone ? " alone" : "";
  switch (action.type) {
    case "pass":
      return ["Pass"];
    case "orderUp":
      return [`${before.turn === before.dealer ? "Pick up" : "Order up"}${alone}`];
    case "callTrump":
      return [suitSpan(action.suit), ` ${SUIT_NAMES[action.suit]}${alone}`];
    case "discard":
      return ["Discard ", ...cardLabel(action.card)];
    case "play":
      return cardLabel(action.card);
  }
}

/** A move as something done, after a name: "led the K♣", "passed", "ordered up the J♠ alone". */
function didWords(action: Action, before: HandState): (string | Node)[] {
  const alone = "alone" in action && action.alone ? " alone" : "";
  switch (action.type) {
    case "pass":
      return ["passed"];
    case "orderUp":
      return [before.turn === before.dealer ? "picked up the " : "ordered up the ", ...cardLabel(before.upcard), alone];
    case "callTrump":
      return ["called ", suitSpan(action.suit), ` ${SUIT_NAMES[action.suit]}${alone}`];
    case "discard":
      return ["discarded the ", ...cardLabel(action.card)];
    case "play":
      return [before.trick && before.trick.plays.length > 0 ? "played the " : "led the ", ...cardLabel(action.card)];
  }
}

/** The mark on the buttons that open a playout: one line of play that forks into another. */
export function forkIcon(): HTMLSpanElement {
  const icon = el("span", "playout-icon");
  icon.setAttribute("aria-hidden", "true");
  icon.innerHTML =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 21V11"/><path d="M5 11c0-5 4-7 9-7h5"/><path d="M15.500 1l3.500 3-3.500 3"/><path d="M5 13c2.500 0 4 2 8 2h6"/><path d="M15.500 12l3.500 3-3.500 3"/></svg>';
  return icon;
}

/**
 * Takes a screen off the page without taking it apart, for something that borrows the table from it:
 * its parts are hidden, its classes come off the body, and how far each of its lists was scrolled is
 * kept. Returns what puts it all back.
 */
export function stepAside(parts: readonly HTMLElement[], bodyClasses: readonly string[]): () => void {
  const scrolled: [Element, number][] = [];
  for (const part of parts) {
    for (const node of [part, ...part.querySelectorAll("*")]) if (node.scrollTop > 0) scrolled.push([node, node.scrollTop]);
  }
  const focused = document.activeElement instanceof HTMLElement && parts.some((p) => p.contains(document.activeElement)) ? document.activeElement : null;
  const had = bodyClasses.filter((c) => document.body.classList.contains(c));
  for (const part of parts) part.classList.add("stepped-aside");
  document.body.classList.remove(...had);
  return () => {
    document.body.classList.add(...had);
    for (const part of parts) part.classList.remove("stepped-aside");
    for (const [node, top] of scrolled) node.scrollTop = top;
    if (focused?.isConnected) focused.focus({ preventScroll: true });
  };
}

export interface WhatIfOptions {
  readonly spot: WhatIfSpot;
  readonly table: Table3D;
  readonly hud: Hud;
  /** What it was opened over: the name on the way back. */
  readonly from: "review" | "replay";
  /** A move of the player's to open with (the one just tried in a retry); they can take it back. */
  readonly first?: Action | null;
  /** The game's review as it stands when asked, if there is one: its figures are shown beside the result. */
  readonly review: () => GameReview | null;
  /** The bots' level in words ("Casual"). */
  readonly levelName: string;
  readonly choose: Chooser;
  /**
   * For a game of the player's own: whether there is a hand to go on to after a playout that ended like
   * this, and what goes on to it. That resolves with whether it will: then everything here closes.
   */
  readonly carryOn?: { readonly possible: (end: HandState) => boolean; readonly go: (end: HandState) => Promise<boolean> };
  /** Called once it has closed: `all` when Close was pressed, which leaves what it was opened over too. */
  readonly onClose: (all: boolean) => void;
}

export class WhatIfView {
  private readonly panel = el("aside", "review-panel practice-panel whatif-panel");
  private readonly view = el("section", "review-retry whatif-view");
  private readonly meta = el("div", "practice-meta");
  private readonly live = el("div", "sr-only");
  private readonly chip = el("div", "chip whatif-chip");
  /**
   * What the panel says is drawn again at every move; the buttons under it stay. One that is replaced while
   * a finger is on it never gets the press, and the bots go on playing in the meantime.
   */
  private body = el("div", "retry-body");
  private readonly actions = el("nav", "retry-actions");
  private readonly undoButton = button("btn secondary", "Undo move", () => this.undo());
  private readonly overLabel = el("span", "", "Start over");
  private readonly overButton = button("btn secondary", [againIcon(), this.overLabel], () => this.restart());
  private readonly doneButton = button("btn primary retry-next forward", "", () => this.close());
  /** On an upright phone: the bid buttons under the panel and the table fitted to what is left (see spotFit.ts). */
  private readonly fit: SpotFit;
  private readonly branch: WhatIfBranch;
  private readonly spot: WhatIfSpot;
  private readonly table: Table3D;
  private readonly hud: Hud;
  private readonly seat: Seat;
  /** Goes up whenever the playout is taken back or left, so what was waiting on the old line does nothing. */
  private gen = 0;
  private closed = false;
  /** Close was pressed: what this was opened over is to be left too. */
  private all = false;
  /** The move to open with, until it has been made. */
  private first: Action | null;
  /** While the player is choosing a card: which may be played, and what choosing one does. */
  private picking: { readonly hand: HandState; readonly legal: ReadonlyMap<string, Action>; readonly choose: (action: Action) => void } | null = null;
  /** A trick just finished that still lies in the middle. */
  private center: Trick | null = null;
  /** The playout that has just ended, once its last trick is in its pile. */
  private ended: Try | null = null;
  /** The bots' move could not be worked out. */
  private failed = false;
  private readonly keyHandler = (e: KeyboardEvent) => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.repeat || this.hud.modalOpen) return;
    const target = e.target;
    if (target instanceof HTMLInputElement && target.type !== "checkbox") return;
    if (target instanceof HTMLSelectElement || target instanceof HTMLTextAreaElement) return;
    const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    // The bid prompt has the bid keys and the page the card keys (1 to 6) and L; these are the rest.
    if (key === "Escape") this.close();
    else if (key === "u" || key === "Backspace") this.undo();
    else if (key === "r") this.restart();
    else return;
    e.preventDefault();
  };

  constructor(private readonly options: WhatIfOptions) {
    const { spot, table, hud } = options;
    this.spot = spot;
    this.table = table;
    this.hud = hud;
    this.fit = new SpotFit(table, hud, this.panel);
    this.seat = spot.seat;
    this.first = options.first ?? null;
    this.branch = new WhatIfBranch(spot, options.choose);

    const up = options.from === "review" ? "Review" : "Replay";
    this.panel.setAttribute("aria-label", `What if: hand ${spot.handNumber} played on from here`);
    this.panel.dataset.mode = "retry";
    this.live.setAttribute("aria-live", "polite");
    this.meta.append(el("span", "whatif-level", `${options.levelName} bots`));
    // Close goes all the way to the table: it leaves what this was opened over too (see `close`).
    const header = exitHeader("What if", this.meta, { up, leave: () => (this.all = true) }, () => this.close());
    this.view.setAttribute("aria-label", "What if");
    this.view.tabIndex = -1;
    this.actions.setAttribute("aria-label", "What if");
    this.undoButton.setAttribute("aria-label", "Undo your last move");
    this.undoButton.title = "Take back your last move and what followed it (U or Backspace)";
    this.overButton.title = "Back to the start of this what-if (R)";
    const back = options.from === "review" ? "Back to review" : "Back to replay";
    this.doneButton.textContent = back;
    this.doneButton.title = `${back}, where you left it (Esc)`;
    this.actions.append(this.undoButton, this.overButton);
    this.view.append(this.body, this.actions);
    this.panel.append(header, this.view, this.live);

    // The sign that this is not the game: a chip under the score, there for as long as the playout is.
    // (Not on a phone, where the chips' row has no room: there the panel's header carries it. See whatIf.css.)
    this.chip.textContent = `What if · hand ${spot.handNumber}`;
    this.chip.title = "A hand played on from a moment of a finished game. It counts for nothing and is kept nowhere.";
    (hud.root.querySelector(".corner .chips") ?? hud.root.querySelector(".corner"))?.append(this.chip);

    endCelebration();
    hud.dismiss();
    hud.clearBids();
    hud.hideLastTrick();
    hud.setScoreMode("match");
    table.setHighlights(new Map());
    table.setGlow([]);
    table.setInteractive(new Set(), null);
    document.body.classList.add("reviewing", "retrying", "practicing", "whatif");
    document.body.append(this.panel);
    // The table makes room for the panel: measure again, then lay the moment out.
    table.resize();
    window.addEventListener("keydown", this.keyHandler);

    const start = this.branch.start;
    this.showBids(start);
    this.refresh();
    this.placePrompt();
    void table.sync(this.layout(start), { duration: 300 });
    this.render();
    this.say(`What if: hand ${spot.handNumber}, ${momentOf(start).toLowerCase()}, with the same cards as in the game. ${this.turnWords(start)}`);
    this.view.focus({ preventScroll: true });
    void this.run(this.gen);
  }

  // The playout

  private alive(gen: number): boolean {
    return !this.closed && gen === this.gen;
  }

  private async run(gen: number): Promise<void> {
    try {
      while (this.alive(gen)) {
        const hand = this.branch.state;
        this.refresh();
        if (this.branch.over) return await this.finish(gen);
        this.render();
        const seat = hand.turn;
        const action = this.branch.yours ? await this.yourMove(hand) : await this.botMove(hand);
        if (!this.alive(gen)) return;
        await this.apply(seat, action, gen);
      }
    } catch (error) {
      if (!this.alive(gen)) return;
      console.error(error);
      this.failed = true;
      this.render();
      this.fit.set("rest");
    }
  }

  /** The player's move: the one the playout opens with, their last card (played for them), or the one they make on the table. */
  private async yourMove(hand: HandState): Promise<Action> {
    const first = this.first;
    // Nothing on the screen moves while a move is made for the player or by a bot; it is fitted afresh when one is asked for.
    this.fit.set("hold");
    if (first && legalActions(hand).some((a) => actionEquals(a, first))) {
      await sleep(450 * this.table.speed);
      // (Kept until here: starting over, by its button or its key, waits for this move.)
      this.first = null;
      return first;
    }
    this.first = null;
    if (lastCard(hand, this.seat)) {
      await sleep(450 * this.table.speed);
      return legalActions(hand)[0]!;
    }
    return new Promise((resolve) => {
      const gen = this.gen;
      const answer = (action: Action) => {
        if (!this.alive(gen)) return;
        this.disarm();
        resolve(action);
      };
      if (hand.phase === "bid1" || hand.phase === "bid2") {
        const legal = legalActions(hand);
        const suits = [...new Set(legal.flatMap((a) => (a.type === "callTrump" ? [a.suit] : [])))];
        void this.hud.askBid({ round: hand.phase === "bid1" ? 1 : 2, dealer: hand.dealer, suits, canPass: legal.some((a) => a.type === "pass"), upcard: hand.upcard, seat: this.seat }).then(answer);
        this.fit.set("ask");
        return;
      }
      const legal = new Map(legalActions(hand).flatMap((a) => (a.type === "play" || a.type === "discard" ? [[cardKey(a.card), a] as const] : [])));
      this.picking = { hand, legal, choose: answer };
      this.table.setInteractive(new Set(legal.keys()), (key) => answer(legal.get(key)!), hand.hands[this.seat]!.map(cardKey));
      if (hand.phase === "discard") {
        // The note goes where the "Picking it up" bubble is.
        this.hud.hideBid(this.seat);
        // (On an upright phone the panel right under the hand says it, and the table stays clear.)
        this.hud.setNote(this.fit.phone ? "" : DISCARD_NOTE);
      }
      this.fit.set("ask");
    });
  }

  /** A bot's move, after the time a player would take over it (less for one it has given to this line before). */
  private async botMove(hand: HandState): Promise<Action> {
    const started = performance.now();
    this.fit.set("hold");
    const action = await this.branch.botMove();
    const benched = hand.sittingOut === this.seat && hand.trump !== null;
    const usual = (hand.phase === "play" ? 650 : 900) * this.table.speed * (benched ? 0.5 : 1);
    await sleep(Math.max(0, usual - (performance.now() - started)));
    return action;
  }

  /** Makes a move and shows it, as the game does: the bid beside the name, the card in the trick, the trick to its pile. */
  private async apply(seat: Seat, action: Action, gen: number): Promise<void> {
    const before = this.branch.state;
    const after = this.branch.apply(action);
    if (action.type === "pass" || action.type === "orderUp" || action.type === "callTrump") {
      this.hud.showBid(seat, bidLabel(action, seat === before.dealer));
      if (action.type === "pass") playSound("knock");
    }
    if (action.type === "play" && before.tricks.length === 0 && before.trick!.plays.length === 0) this.hud.clearBids();
    const finishedTrick = action.type === "play" && after.tricks.length > before.tricks.length;
    // The trick, and the points if it ends the hand, count once it has gone to its winner's pile.
    this.center = finishedTrick ? after.tricks.at(-1)! : null;
    this.refresh();
    this.render();
    if (action.type === "play" || action.type === "discard") playSound("card");
    const pace = before.sittingOut === this.seat && before.trump !== null ? 0.5 : 1;
    if (finishedTrick) {
      const trick = this.center!;
      const winner = trick.winner!;
      this.hud.setTurn(null);
      await this.table.sync(this.layout(after, trick), { duration: 320 * pace });
      if (!this.alive(gen)) return;
      this.hud.setTurn(winner);
      this.table.setGlow([cardKey(trick.plays.find((p) => p.seat === winner)!.card)]);
      await sleep(1100 * this.table.speed * pace);
      if (!this.alive(gen)) return;
      this.table.setGlow([]);
      playSound("collect");
      this.center = null;
    }
    await this.table.sync(this.layout(after), { duration: (finishedTrick ? 520 : 380) * pace });
    if (finishedTrick && this.alive(gen)) this.refresh();
  }

  /** The hand is over: it is kept among this spot's tries (in memory) and set beside the game's. */
  private async finish(gen: number): Promise<void> {
    this.hud.setTurn(null);
    await sleep(350 * this.table.speed);
    if (!this.alive(gen)) return;
    const end = this.branch.state;
    this.ended = rememberTry(this.spot, end, this.branch.yourMoves);
    this.render();
    this.fit.set("rest");
    const was = playedOf(this.spot);
    this.say(`This time: ${handHeadline(end).headline}, ${signedPoints(pointsFor(end, this.seat))}. In the game: ${handHeadline(was).headline}, ${signedPoints(pointsFor(was, this.seat))}. One playout is one way the cards could fall.`);
    if (this.view.contains(document.activeElement) || document.activeElement === document.body) this.view.focus({ preventScroll: true });
  }

  /** Takes down whatever was waiting for a move: the bid buttons, the playable cards, the note. */
  private disarm(): void {
    this.picking = null;
    this.table.setInteractive(new Set(), null);
    this.hud.cancelBid();
    this.hud.setNote("");
  }

  /** Puts the table at the playout's present position after a step back. */
  private rewound(): void {
    this.gen++;
    this.disarm();
    this.first = null;
    this.ended = null;
    this.failed = false;
    this.center = null;
    this.table.setGlow([]);
    this.hud.hideLastTrick();
    const hand = this.branch.state;
    this.showBids(hand);
    this.refresh();
    playSound("card");
    void this.table.sync(this.layout(hand), { duration: 260 });
    this.render();
    void this.run(this.gen);
  }

  /** Steps back over the player's last move (and what the bots answered to it). */
  private undo(): void {
    if (this.closed || !this.branch.canUndo) return;
    this.branch.undo();
    this.rewound();
    this.say(`Your last move is taken back. ${this.turnWords(this.branch.state)}`);
  }

  /**
   * Back to the moment the playout started from. At that moment already it lays the hand out and asks for the
   * move again: with nothing but the ways out left to press, the screen looks frozen to somebody who hasn't
   * seen that it is their turn. (Not before the move the playout opens with has been made.)
   */
  private restart(): void {
    if (this.closed || this.first) return;
    this.branch.restart();
    this.rewound();
    const hand = this.branch.state;
    this.say(`Back to the start of the what-if. ${this.turnWords(hand)}`);
    // Said over the hand too. (Not in the bidding: the bid buttons are there, and say it.)
    if (this.picking) this.hud.flashNote(`Back to the start. ${this.turnWords(hand)}`, hand.phase === "discard" && !this.fit.phone ? DISCARD_NOTE : "");
  }

  // What the page passes on (see main.ts)

  /** A click on a card that isn't a playable one: a won trick shows the last trick; a card that may not be played says why. */
  cardClicked(key: string): void {
    const hand = this.branch.state;
    if (hand.tricks.some((t) => t.plays.some((p) => cardKey(p.card) === key))) return this.toggleLastTrick();
    const picking = this.picking;
    if (!picking || picking.legal.has(key) || !hand.hands[this.seat]!.some((c) => cardKey(c) === key)) return;
    this.table.shake(key);
    this.hud.flashNote(followNote(hand, this.seat), hand.phase === "discard" && !this.fit.phone ? DISCARD_NOTE : "");
  }

  /** The number keys: the card in that place in the hand, as in the game. */
  pickByIndex(index: number): void {
    const picking = this.picking;
    if (!picking) return;
    const card = sortHand(picking.hand.hands[this.seat]!, picking.hand.trump)[index];
    if (!card) return;
    const action = picking.legal.get(cardKey(card));
    if (action) picking.choose(action);
    else this.cardClicked(cardKey(card));
  }

  /** Shows or hides the last finished trick of the playout. */
  toggleLastTrick(show = !this.hud.lastTrickShown): void {
    const trick = this.branch.state.tricks.at(-1);
    if (show && trick) this.hud.showLastTrick(trick);
    else this.hud.hideLastTrick();
  }

  /** Re-lays the table instantly, e.g. after a resize. */
  relayout(): void {
    if (this.closed) return;
    this.placePrompt();
    // While the table itself is changing size (see spotFit.ts) the cards follow it without a jump.
    const glide = this.fit.moving && this.table.speed > 0;
    void this.table.sync(this.layout(this.branch.state, this.center), glide ? { duration: 90 / this.table.speed } : { instant: true });
  }

  // The table

  private layout(hand: HandState, center: Trick | null = null): Map<string, Placement> {
    // Played from the player's own chair, the other hands face down: the replay may have had them face up.
    this.table.setBottom(this.seat);
    this.table.setRevealed(false);
    return layoutTable(hand, this.seat, { hand: this.table.handFrame(), centerTrick: center, lowerSittingOut: true, upcardEdge: upcardEdge(this.table, this.hud, hand) });
  }

  /** Centers the bid buttons and notes over the table, which is narrower than the window beside the panel. */
  private placePrompt(): void {
    const canvas = document.getElementById("table");
    if (!canvas) return;
    const z = getUiScale();
    this.hud.root.style.setProperty("--retry-mid", `${canvas.clientWidth / 2 / z}px`);
    this.hud.root.style.setProperty("--retry-max", `${canvas.clientWidth / z - 16}px`);
  }

  /** The bids made so far, while they would still be up at the table: until the first card is led. */
  private showBids(hand: HandState): void {
    this.hud.clearBids();
    if (hand.log.some((e) => e.action.type === "play")) return;
    for (const e of hand.log) {
      if (e.action.type !== "discard" && e.action.type !== "play") this.hud.showBid(e.seat, bidLabel(e.action, e.seat === hand.dealer));
    }
  }

  /** The score box, names, trump and the table in words. A trick still in the middle isn't counted yet. */
  private refresh(): void {
    const hand = this.branch.state;
    const counted = this.center ? hand.tricks.slice(0, -1) : hand.tricks;
    const done = hand.phase === "done" && !this.center;
    const scores = [...this.spot.scores];
    const result = hand.result;
    if (done && result?.kind === "played") scores[result.scoringTeam]! += result.points;
    const hud = this.hud;
    hud.setScores(scores);
    hud.setDealer(hand.dealer);
    const yours = hand.turn === this.seat;
    const tag = !yours ? "" : hand.phase === "play" ? (hand.trick!.plays.length === 0 ? "Your lead" : "Your turn") : hand.phase === "discard" ? "Your discard" : "Your bid";
    if (!this.center) hud.setTurn(hand.phase === "done" ? null : hand.turn, tag);
    hud.setTrump(hand.trump, hand.maker, hand.alone);
    hud.setSittingOut(hand.phase === "bid1" || hand.phase === "bid2" ? null : hand.sittingOut);
    const pickedUp = hand.log.some((e) => e.action.type === "orderUp");
    hud.setTurnedDown(hand.phase !== "bid1" && !pickedUp ? hand.upcard : null);
    if (hand.phase === "play" || hand.phase === "done") {
      const tricks = [0, 0];
      for (const t of counted) tricks[teamOf(t.winner!)]!++;
      hud.setTricks(tricks);
    } else hud.setTricks(null);
    hud.lastTrickButton.hidden = hand.tricks.length === 0;
    this.table.setPeekable(new Set(hand.tricks.flatMap((t) => t.plays.map((p) => cardKey(p.card)))));
    if (hand.tricks.length === 0) hud.hideLastTrick();
    const benched = hand.sittingOut === this.seat && hand.trump !== null;
    this.table.setBenched(new Set(benched ? hand.hands[this.seat]!.map(cardKey) : []));
    if (benched && hand.phase !== "done") hud.setNote(SITTING_OUT_NOTE);
    else hud.clearNote(SITTING_OUT_NOTE);
    describeTable(hand, this.seat, { scores, counted: counted.length });
  }

  // The panel

  private say(text: string): void {
    this.live.textContent = text;
  }

  private who(seat: Seat): string {
    return SEAT_NAMES[seat]!;
  }

  /** "Your lead." / "West to play." */
  private turnWords(hand: HandState): string {
    if (hand.phase === "done") return "";
    const doing = hand.phase === "bid1" || hand.phase === "bid2" ? "bid" : hand.phase === "discard" ? "discard" : hand.trick!.plays.length === 0 ? "lead" : "play";
    return hand.turn === this.seat && playerIsYou() ? `Your ${doing === "play" ? "turn" : doing}.` : `${this.who(hand.turn)} to ${doing}.`;
  }

  private strong(parts: (string | Node)[]): HTMLElement {
    const node = el("strong");
    node.append(...parts);
    return node;
  }

  /** What a finished hand came to, in a row of the comparison. */
  private row(label: string, moves: (string | Node)[], end: HandState, kind: string): HTMLElement {
    const row = el("div", `whatif-row ${kind}`);
    row.setAttribute("role", "row");
    const name = el("div", "whatif-row-name", label);
    name.setAttribute("role", "rowheader");
    const what = el("div", "whatif-row-what");
    what.setAttribute("role", "cell");
    const head = el("span", "whatif-row-head", handHeadline(end).headline.replace(/: .*$/, ""));
    what.append(head);
    // Who called what, on a line of its own under the result (the columns are narrow on a phone).
    let call: HTMLElement | null = null;
    if (end.trump !== null && end.maker !== null) {
      call = el("div", "whatif-row-call");
      call.setAttribute("role", "cell");
      const maker = end.maker === this.seat && playerIsYou() ? "you" : this.who(end.maker);
      call.append(suitSpan(end.trump), ` ${SUIT_NAMES[end.trump]}, called by ${maker}${end.alone ? ", alone" : ""}`);
    }
    const played = end.result?.kind === "played";
    const tricks = el("div", "whatif-row-tricks", played ? `${tricksFor(end, this.seat)} of 5` : "–");
    tricks.setAttribute("role", "cell");
    if (played) tricks.setAttribute("aria-label", `${tricksFor(end, this.seat)} of 5 tricks`);
    const pts = pointsFor(end, this.seat);
    const points = el("div", `whatif-row-points ${pts > 0 ? "up" : pts < 0 ? "down" : ""}`, signedPoints(pts));
    points.setAttribute("role", "cell");
    points.setAttribute("aria-label", `${pts > 0 ? "plus" : pts < 0 ? "minus" : ""} ${Math.abs(pts)} ${Math.abs(pts) === 1 ? "point" : "points"}`.trim());
    row.append(name, what, tricks, points);
    if (call) row.append(call);
    if (moves.length > 0) {
      // The player's moves in it, under the whole row.
      const line = el("div", "whatif-row-moves");
      line.setAttribute("role", "cell");
      line.append(el("span", "whatif-row-moves-label", playerIsYou() ? "Your moves: " : "Moves: "), ...moves);
      row.append(line);
    }
    return row;
  }

  /** The player's moves in a playout, in a line: "Pass → K♠ → A♥". */
  private movesLine(moves: Try["moves"], most = 4): (string | Node)[] {
    const out: (string | Node)[] = [];
    // A last card is played for you: it was no choice and isn't listed.
    const chosen = moves.filter((m) => !lastCard(m.before, this.seat));
    chosen.slice(0, most).forEach((m, i) => {
      if (i > 0) out.push(" → ");
      out.push(...shortLabel(m.action, m.before));
    });
    if (chosen.length > most) out.push(" → …");
    return out;
  }

  /** The review's decision at a place in the hand, if it has been through it. */
  private decisionAt(step: number): DecisionReview | null {
    const review = this.options.review();
    const hand = review?.hands.find((h) => h.handNumber === this.spot.handNumber);
    return hand?.decisions.find((d) => d.step === step && d.seat === this.seat) ?? null;
  }

  private render(): void {
    const view = this.view;
    const hadFocus = view.contains(document.activeElement);
    const body = el("div", "retry-body");
    const spot = this.spot;
    const start = this.branch.start;
    const was = playedOf(spot);

    const top = el("div", "retry-top practice-top whatif-top");
    top.append(el("span", "whatif-where", `Hand ${spot.handNumber} · from ${momentOf(start).toLowerCase()}`));
    body.append(top);

    if (this.ended) {
      const end = this.ended.end;
      const diff = difference(was, end, spot.states);
      const faith = faithOf(diff, this.seat);
      const earlier = triesOf(spot).filter((t) => t !== this.ended);

      const table = el("div", "whatif-compare");
      table.setAttribute("role", "table");
      table.setAttribute("aria-label", "The game and this playout");
      const head = el("div", "whatif-row whatif-row-heads");
      head.setAttribute("role", "row");
      for (const [cls, text] of [["name", ""], ["what", "What happened"], ["tricks", "Tricks"], ["points", "Points"]] as const) {
        const cell = el("div", `whatif-row-${cls}`, text);
        cell.setAttribute("role", "columnheader");
        head.append(cell);
      }
      table.append(head, this.row("In the game", [], was, "game"), this.row("This time", this.movesLine(this.ended.moves), end, "now"));
      body.append(table);

      if (earlier.length > 0) {
        const tries = el("div", "whatif-compare whatif-tries");
        tries.setAttribute("role", "table");
        tries.setAttribute("aria-label", "Earlier tries of this spot");
        tries.append(el("div", "whatif-tries-title", "Earlier tries of this spot"));
        for (const t of [...earlier].reverse()) tries.append(this.row(`Try ${t.n}`, this.movesLine(t.moves), t.end, "try"));
        body.append(tries);
      }

      const notes = el("div", "whatif-notes");
      if (faith === "same") {
        notes.append(el("p", "", `${playerIsYou() ? "You made" : `${this.who(this.seat)} made`} the game's moves again and so did the bots: this is the game's hand, card for card. Step back and try something else.`));
      } else if (faith === "bots" && diff) {
        const p = el("p", "whatif-warn");
        p.append(
          `${this.who(diff.seat)} did not play here as in the game, though nothing before it had changed (`,
          this.strong(shortLabel(diff.now, diff.before)),
          " now, ",
          this.strong(shortLabel(diff.was, diff.before)),
          ` then). That game's ${this.who(diff.seat)} wasn't this bot (an earlier version of the bots, or a person at the table), so the difference between the two results is not down to your moves alone.`,
        );
        notes.append(p);
      } else if (diff) {
        const p = el("p", "whatif-changed");
        p.append(`${playerIsYou() ? "You left" : `${this.who(this.seat)} left`} the game at ${momentOf(diff.before).toLowerCase()}: `, this.strong(shortLabel(diff.now, diff.before)), " in place of ", this.strong(shortLabel(diff.was, diff.before)), ".");
        notes.append(p);
        const d = this.decisionAt(diff.step);
        const value = (action: Action) => d?.values.find((v) => actionEquals(v.action, action))?.value;
        const now = value(diff.now);
        const then = value(diff.was);
        if (d && now !== undefined && then !== undefined && Number.isFinite(now) && Number.isFinite(then)) {
          const figures: Figures = { now, was: then, best: d.bestValue, nowIsBest: actionEquals(diff.now, d.best), wasIsBest: actionEquals(diff.was, d.best), deals: d.deals ?? null };
          const box = el("div", "whatif-figures");
          // Where the score decided the review's verdict its figures are chances of winning the game, here as there.
          const wins = byScore(d) && [diff.now, diff.was, d.best].every((a) => winOf(d, a) !== null);
          box.append(el("div", "whatif-figures-title", wins ? "The review's chance of winning the game after that choice" : "The review's expected points for that choice"));
          const list = el("ul", "whatif-figures-list");
          const item = (action: Action, v: number, tag: string) => {
            const li = el("li");
            const name = el("span", "whatif-figure-move");
            name.append(...actionLabel(action, diff.before));
            if (tag) name.append(el("span", "option-tag yours", tag));
            li.append(name, el("span", "whatif-figure-value", wins ? winShown(winOf(d, action)!) : `${v >= 0 ? "+" : "−"}${Math.abs(v).toFixed(2)}`));
            list.append(li);
          };
          item(diff.now, now, "this time");
          item(diff.was, then, "in the game");
          if (!figures.nowIsBest && !figures.wasIsBest) item(d.best, d.bestValue, "best");
          box.append(list, el("p", "whatif-figures-note", figuresNote(figures, pointsFor(end, this.seat) - pointsFor(was, this.seat)) + (wins ? " (The gap is in points as the grades count them at this score.)" : "")));
          const score = wins ? scoreOf(d) : null;
          if (score) box.append(el("p", "whatif-figures-note", score));
          // What was played after it was in a hand the game never reached: the review has nothing on those.
          const after = this.ended.moves.filter((m) => m.before.log.length > diff.step && !lastCard(m.before, this.seat) && legalActions(m.before).length > 1).length;
          if (after > 0) box.append(el("p", "whatif-figures-note", `The figures are for that one choice. Your ${after === 1 ? "move" : `${after} moves`} after it ${after === 1 ? "was" : "were"} made in a hand the game never reached, so the review has nothing on ${after === 1 ? "it" : "them"}.`));
          notes.append(box);
        } else notes.append(el("p", "", this.options.review() ? "The review has no figure for that move to set beside it." : "The game's review, once it has been run, has the measure of that choice: its expected points over many deals."));
      }
      notes.append(el("p", "whatif-honest", evenNote(faith)));
      body.append(notes);

      const carry = this.options.carryOn;
      if (carry) {
        const next = el("div", "whatif-carry");
        const can = carry.possible(end);
        next.append(el("p", "", can ? "Keep this hand and play on from it. Practice: not counted." : "This hand ends the game, so there is nothing to carry on with."));
        if (can) next.append(button("btn secondary", "Carry on the game", () => void this.carryOn(end)));
        table.after(next);
      }
    } else {
      const hand = this.branch.state;
      const original = was.log[spot.step]!;
      const game = el("p", "retry-was whatif-was");
      const whose = original.seat === this.seat && playerIsYou() ? "you" : this.who(original.seat);
      game.append(`In the game ${whose} `, this.strong(didWords(original.action, start)), ` here. The hand ended: ${handHeadline(was).headline.replace(/: .*$/, "")} (${signedPoints(pointsFor(was, this.seat))}).`);
      body.append(game);

      const ask = el("div", "retry-ask whatif-ask");
      ask.setAttribute("role", "status");
      if (this.failed) ask.append(el("strong", "", "The bots' move couldn't be worked out. "), "Step back or start over to try again.");
      else if (this.branch.over) ask.append("The hand is played out.");
      else if (this.branch.yours) {
        // (In a game someone shared the seat goes by their name: the hand and the bid are theirs.)
        const own = playerIsYou() ? "your" : `${this.who(this.seat)}'s`;
        const how = lastCard(hand, this.seat)
          ? `${own[0]!.toUpperCase()}${own.slice(1)} last card is played for you.`
          : hand.phase === "play"
            ? `Play a card from ${own} hand.`
            : hand.phase === "discard"
              ? "Choose the card to discard."
              : `Make ${own} bid on the table.`;
        ask.append(el("strong", "", playerIsYou() ? "Your move. " : `${this.who(this.seat)}'s move, made by you. `), how);
      } else {
        const benched = hand.sittingOut === this.seat && hand.trump !== null;
        ask.append(
          el("strong", "", `${this.who(hand.turn)} ${verb(hand.turn, "are", "is")} thinking. `),
          benched ? "Your partner plays alone, so there is no move for you in what is left." : "The bots play on until it is your turn.",
        );
      }
      body.append(ask);

      const mine = this.movesLine(this.branch.yourMoves, 6);
      if (mine.length > 0) {
        const line = el("p", "whatif-sofar");
        line.append(el("span", "whatif-sofar-label", "This time: "), ...mine);
        body.append(line);
      }
      body.append(el("p", "whatif-terms", `The same cards in every hand as in the game, ${this.options.levelName} bots in the other seats. Nothing here counts or is kept.`));
      const bidding = hand.phase === "bid1" || hand.phase === "bid2";
      if (!this.branch.over) body.append(keysLine(`Keys: ${bidding ? "the bid keys as in the game" : "1–6 pick the card in that place"} · U takes your last move back · R starts over · Esc goes back`));
    }

    // (Their words too are only touched when they change: a press can be on the word itself.)
    const name = (node: HTMLElement, text: string) => node.textContent !== text && (node.textContent = text);
    name(this.undoButton, this.ended ? "Undo" : "Undo move");
    this.undoButton.disabled = !this.branch.canUndo;
    name(this.overLabel, this.ended ? "Try another way" : "Start over");
    this.overButton.disabled = this.first !== null;
    if (!this.ended) this.doneButton.remove();
    else if (!this.doneButton.isConnected) this.actions.append(this.doneButton);
    this.body.replaceWith(body);
    this.body = body;
    if (hadFocus) view.focus({ preventScroll: true });
  }

  /** The playout becomes the player's game: whoever opened this puts it on the table once everything has closed. */
  private async carryOn(end: HandState): Promise<void> {
    if (this.closed || !(await this.options.carryOn?.go(end)) || this.closed) return;
    this.all = true;
    this.close();
  }

  // Leaving

  /**
   * Leaves the playout: one level up, to exactly where it was opened. Whoever opened it is told in a
   * moment, by when the header's Close has said whether it is to be left as well.
   */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.gen++;
    this.disarm();
    window.removeEventListener("keydown", this.keyHandler);
    this.fit.release();
    this.panel.remove();
    this.chip.remove();
    document.body.classList.remove("reviewing", "retrying", "practicing", "whatif");
    const { hud, table } = this;
    hud.root.style.removeProperty("--retry-mid");
    hud.root.style.removeProperty("--retry-max");
    hud.clearNote(SITTING_OUT_NOTE);
    hud.clearBids();
    hud.hideLastTrick();
    hud.setTurnedDown(null);
    hud.lastTrickButton.hidden = true;
    hud.setTurn(null);
    table.setGlow([]);
    table.setHighlights(new Map());
    table.setBenched(new Set());
    table.setPeekable(new Set());
    table.resize();
    queueMicrotask(() => this.options.onClose(this.all));
  }
}
