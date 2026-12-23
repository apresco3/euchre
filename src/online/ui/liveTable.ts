import { cardKey } from "../../engine/cards";
import { type Action, type HandState, type Seat, type Trick, legalActions, teamOf } from "../../engine/hand";
import { bidLabel, followNote } from "../../game/controller";
import { type Placement, dealOrder, deckPlacement, layoutTable, sortHand } from "../../table/layout";
import { celebrate, endCelebration, handMoment } from "../../table/moments";
import type { Table3D } from "../../table/scene";
import { upcardEdge } from "../../ui/bidRoom";
import { type Hud, SEAT_NAMES, TEAM_NAMES, setPlayerName } from "../../ui/hud";
import { playSound } from "../../ui/sound";
import { handSummary } from "../../ui/summary";
import { describeTable } from "../../ui/tableText";
import { type Frame, type Hidden, afterOwnMove, imagine, imaginedState, stepsIn } from "../protocol";

/**
 * Draws a game that is being played somewhere else (a friend table, or a game being watched) on the
 * same table, with the same animations, as a solo game. It is given one Frame after another: each is
 * everything this screen is allowed to know, so there is nothing hidden in the page to find.
 *
 * At a friend table it also asks for this player's moves; a watcher's table never does.
 */

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const DEFAULT_SEATS = ["You", "West", "Partner", "East"];
const SITTING_OUT_NOTE = "Partner is going alone. You sit this hand out.";

/** Puts the names of a game's four players on the table, the sharing or sitting player's first. `mine` is what that seat is called. */
export function nameTable(hud: Hud, names: readonly string[], mine: string | null): void {
  setPlayerName(mine);
  SEAT_NAMES[1] = names[1]!;
  SEAT_NAMES[2] = names[2]!;
  SEAT_NAMES[3] = names[3]!;
  TEAM_NAMES[0] = `${mine ?? "You"} & ${names[2]}`;
  TEAM_NAMES[1] = `${names[1]} & ${names[3]}`;
  hud.refreshNames();
}

/** Gives the seats their usual names back. */
export function unnameTable(hud: Hud): void {
  setPlayerName(null);
  DEFAULT_SEATS.forEach((name, seat) => (SEAT_NAMES[seat] = name));
  TEAM_NAMES[0] = "You & Partner";
  TEAM_NAMES[1] = "West & East";
  hud.refreshNames();
}

export interface LiveTableOptions {
  /** A player's table: called with each move they make. Left out for a watcher. */
  readonly onAction?: (action: Action, from: Frame) => void;
  /** The viewer has looked at a hand's result (and at the final one, when `frame.winner` is set). */
  readonly onResultSeen?: (frame: Frame) => void;
  /** Play the viewer's last card of a hand for them. */
  readonly autoPlayLast?: () => boolean;
  /** Seconds the viewer has for a move before a bot makes it; 0 for no limit. */
  readonly turnSeconds?: () => number;
  /** A watcher's table: whose game this is, so the bottom seat carries their name rather than "You". */
  readonly watching?: boolean;
  /** Development aid (`?autoplay`): the viewer's moves are picked at random and result panels are skipped. */
  readonly autoplay?: boolean;
}

/** The countdown shows for this long at the end of the time for a move. */
const WARN_SECONDS = 10;

/** How many moves the bottom seat has made in a hand. */
const ownMoves = ({ view }: Frame): number =>
  view.bids.filter((e) => e.seat === 0).length + (view.discarded ? 1 : 0) + [...view.tricks, ...(view.trick ? [view.trick] : [])].reduce((n, t) => n + t.plays.filter((p) => p.seat === 0).length, 0);

/** Whether the bottom seat moved between two positions of the same hand. */
const botMoved = (before: Frame, after: Frame): boolean => before.handNumber === after.handNumber && ownMoves(after) > ownMoves(before);

export class LiveTable {
  private frame: Frame | null = null;
  private state: HandState | null = null;
  private hidden: Hidden | null = null;
  private queue: Frame[] = [];
  private busy = false;
  private disposed = false;
  /** While the viewer is choosing a card. */
  private picking: { legal: ReadonlySet<string>; refusal: (string | Node)[]; note: string; choose: (key: string) => void } | null = null;
  /** The position a move is being asked for in. */
  private asking: string | null = null;
  /** The hand whose result panel is up, and the one already seen. */
  private resultOpen = 0;
  private resultSeen = 0;
  /** While another dialog has the screen (see `cover`): results wait for it to close. */
  private covered = false;
  /** When the viewer's time for a move runs out, and the position it is for. */
  private clock: { readonly position: string; readonly ends: number } | null = null;
  private clockTimer = 0;
  /** Positions the viewer's own moves led to: any other move in their seat was a bot's. */
  private readonly own = new WeakSet<Frame>();

  constructor(
    private readonly table: Table3D,
    private readonly hud: Hud,
    private readonly options: LiveTableOptions = {},
  ) {
    this.hud.dismiss();
    this.hud.clearBids();
    this.table.setGlow([]);
    this.table.setInteractive(new Set(), null);
    this.table.setQueued(null);
  }

  /** The next position to show. They are shown in order, each animated from the one before. */
  push(frame: Frame): void {
    if (this.disposed) return;
    this.startClock(frame);
    this.queue.push(frame);
    void this.pump();
  }

  /**
   * The time for a move counts from when the position arrives, not from when its animation ends. The
   * server waits a little longer than this (server/run.ts), so a move made at the last second still counts.
   */
  private startClock(frame: Frame): void {
    const seconds = this.options.onAction ? (this.options.turnSeconds?.() ?? 0) : 0;
    const { view } = frame;
    const position = `${frame.handNumber}:${stepsIn(view)}`;
    if (this.clock?.position === position) return;
    window.clearInterval(this.clockTimer);
    this.clock = null;
    this.hud.setTimeLeft(null);
    // Coming back to a move that was already being waited for: how much of the time is gone isn't known.
    const joined = this.frame === null && this.queue.length === 0 && stepsIn(view) > 0;
    if (seconds <= 0 || joined || frame.winner !== null || view.phase === "done" || view.turn !== 0) return;
    const clock = { position, ends: Date.now() + seconds * 1000 };
    this.clock = clock;
    this.clockTimer = window.setInterval(() => {
      const left = Math.max(0, Math.ceil((clock.ends - Date.now()) / 1000));
      this.hud.setTimeLeft(left <= WARN_SECONDS && this.asking === position ? left : null);
    }, 200);
  }

  get current(): Frame | null {
    return this.frame;
  }

  private async pump(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      while (this.queue.length > 0 && !this.disposed) {
        const next = this.queue.shift()!;
        // Far behind (just joined, or the tab was asleep): go straight to where things stand.
        await this.show(next, this.queue.length >= 3);
      }
    } finally {
      this.busy = false;
    }
    if (!this.disposed) this.ask();
  }

  private names(frame: Frame): void {
    nameTable(this.hud, frame.names, this.options.watching ? frame.names[0]! : null);
  }

  private layout(hand: HandState, centerTrick: Trick | null = null): Map<string, Placement> {
    this.table.setBottom(0);
    return layoutTable(hand, 0, { hand: this.table.handFrame(), centerTrick, lowerSittingOut: true, upcardEdge: upcardEdge(this.table, this.hud, hand) });
  }

  private async show(next: Frame, hurry: boolean): Promise<void> {
    const prev = this.frame;
    const prevState = this.state;
    const sameHand = prev !== null && prev.handNumber === next.handNumber;
    const from = prev ? stepsIn(prev.view) : -1;
    const to = stepsIn(next.view);
    if (!prev || prev.names.join("\n") !== next.names.join("\n")) this.names(next);

    // The same position with other cards in your hand: another seat's, or a correction from the host.
    const otherCards = sameHand && to === from && prev.view.hand.map(cardKey).join() !== next.view.hand.map(cardKey).join();

    const covered = prev !== null && this.options.onAction !== undefined && !this.own.has(next) && botMoved(prev, next);
    // The position moved on: whatever was being asked no longer stands.
    if (this.asking && (!sameHand || to !== from || otherCards)) this.stopAsking();

    if (!sameHand || to < from || otherCards) {
      // A new hand (or a jump back, which only a correction from the host can cause).
      if (this.resultOpen) this.closeResult();
      const { hidden } = imagine(next, null);
      const state = imaginedState(next, hidden);
      this.adopt(next, state, hidden);
      this.hud.clearBids();
      this.table.setGlow([]);
      if (to === 0 && !hurry) await this.deal(state);
      else {
        this.refreshHud();
        await this.table.sync(this.layout(state), { instant: true });
        this.showBids(state);
      }
    } else if (to === from) {
      // Nothing moved: names, or the same position confirmed by the host.
      const state = imaginedState(next, this.hidden!);
      this.adopt(next, state, this.hidden!);
      this.refreshHud();
    } else {
      const { hidden, before } = imagine(next, this.hidden);
      const state = imaginedState(next, hidden);
      const one = to - from === 1 && !hurry && prevState !== null;
      if (one && before) await this.table.sync(this.layout(imaginedState(prev!, before)), { instant: true });
      this.adopt(next, state, hidden);
      if (one) await this.step(prevState, state, prev!.scores);
      else {
        this.refreshHud();
        this.table.setGlow([]);
        await this.table.sync(this.layout(state), { instant: true });
        this.hud.clearBids();
        this.showBids(state);
      }
    }
    if (this.disposed) return;
    if (covered) this.hud.flashNote((this.options.turnSeconds?.() ?? 0) > 0 ? "Time’s up: a bot played for you" : "You were away: a bot played", "", 4000);
    if (next.view.phase === "done" && this.resultSeen !== next.handNumber && this.resultOpen !== next.handNumber && !this.covered) void this.showResult(next);
  }

  private adopt(frame: Frame, state: HandState, hidden: Hidden): void {
    this.frame = frame;
    this.state = state;
    this.hidden = hidden;
  }

  /** The bids so far stay up until the first card is played. */
  private showBids(state: HandState): void {
    if (state.tricks.length > 0 || (state.trick?.plays.length ?? 0) > 0) return;
    for (const e of state.log) {
      if (e.action.type !== "discard" && e.action.type !== "play") this.hud.showBid(e.seat, bidLabel(e.action, e.seat === state.dealer));
    }
  }

  /**
   * `shown` holds the score and the tricks back at what they were: while the card that ends a trick (and
   * perhaps the hand) is still on its way and the trick still lies on the table, the counts don't run ahead of it.
   */
  private refreshHud(shown?: { scores: readonly number[]; tricks: readonly Trick[] }): void {
    const frame = this.frame!;
    const hand = this.state!;
    this.hud.setScores([...(shown?.scores ?? frame.scores)]);
    this.hud.setDealer(hand.dealer);
    this.hud.setTurn(hand.phase === "done" ? null : hand.turn, this.turnTag(hand));
    this.hud.setTrump(hand.trump, hand.maker, hand.alone);
    this.hud.setSittingOut(hand.phase === "bid1" || hand.phase === "bid2" ? null : hand.sittingOut);
    const pickedUp = hand.log.some((e) => e.action.type === "orderUp");
    this.hud.setTurnedDown(hand.phase !== "bid1" && !pickedUp ? hand.upcard : null);
    if (hand.phase === "play" || hand.phase === "done") {
      const tricks = [0, 0];
      for (const t of shown?.tricks ?? hand.tricks) tricks[teamOf(t.winner!)]!++;
      this.hud.setTricks(tricks);
    } else this.hud.setTricks(null);
    this.hud.lastTrickButton.hidden = hand.tricks.length === 0 || frame.winner !== null;
    this.table.setPeekable(new Set(hand.tricks.flatMap((t) => t.plays.map((p) => cardKey(p.card)))));
    if (hand.tricks.length === 0) this.hud.hideLastTrick();
    const benched = hand.sittingOut === 0 && hand.trump !== null;
    this.table.setBenched(new Set(benched ? hand.hands[0]!.map(cardKey) : []));
    if (benched && hand.phase !== "done" && !this.options.watching) this.hud.setNote(SITTING_OUT_NOTE);
    else this.hud.clearNote(SITTING_OUT_NOTE);
    describeTable(hand, 0, { scores: shown?.scores ?? frame.scores, counted: (shown?.tricks ?? hand.tricks).length, readOnly: !this.options.onAction });
  }

  private turnTag(hand: HandState): string {
    if (hand.turn !== 0 || !this.options.onAction) return "";
    switch (hand.phase) {
      case "bid1":
      case "bid2":
        return "Your bid";
      case "discard":
        return "Your discard";
      case "play":
        return hand.trick!.plays.length === 0 ? "Your lead" : "Your turn";
      case "done":
        return "";
    }
  }

  /** Gathers the cards to the dealer and deals them out. */
  private async deal(hand: HandState): Promise<void> {
    this.refreshHud();
    this.table.setInteractive(new Set(), null);
    const gather = new Map<string, Placement>();
    const all = [...hand.hands.flat(), hand.upcard, ...hand.kitty];
    all.forEach((card, i) => gather.set(cardKey(card), deckPlacement(hand.dealer, 23 - i)));
    await this.table.sync(gather, { duration: 350 });
    if (this.disposed) return;
    playSound("deal");
    const delays = new Map([...dealOrder(hand)].map(([k, i]) => [k, i * 70]));
    await this.table.sync(this.layout(hand), { delays, duration: 380 });
  }

  /** One move, animated the way a solo game shows it. */
  private async step(before: HandState, after: HandState, scoresBefore: readonly number[]): Promise<void> {
    const entry = after.log.at(-1)!;
    const { seat, action } = entry;
    if (action.type === "pass" || action.type === "orderUp" || action.type === "callTrump") this.hud.showBid(seat, bidLabel(action, seat === before.dealer));
    if (action.type === "pass") playSound("knock");
    else if (action.type === "orderUp" || action.type === "callTrump") celebrate("trump", { table: this.table, hand: after });
    if (action.type === "play" && before.tricks.length === 0 && (before.trick?.plays.length ?? 0) === 0) this.hud.clearBids();
    const finishedTrick = action.type === "play" && after.tricks.length > before.tricks.length;
    this.refreshHud(finishedTrick ? { scores: scoresBefore, tricks: before.tricks } : undefined);
    if (action.type === "play" || action.type === "discard") playSound("card");

    if (finishedTrick) {
      const trick = after.tricks.at(-1)!;
      const winner = trick.winner!;
      this.hud.setTurn(null);
      await this.table.sync(this.layout(after, trick), { duration: 320 });
      if (this.disposed) return;
      this.hud.setTurn(winner);
      this.table.setGlow([cardKey(trick.plays.find((p) => p.seat === winner)!.card)]);
      await sleep(1100 * this.table.speed);
      if (this.disposed) return;
      this.table.setGlow([]);
      playSound("collect");
    }
    await this.table.sync(this.layout(after), { duration: finishedTrick ? 520 : 380 });
    // The trick is in the winner's pile: now it counts.
    if (finishedTrick && !this.disposed) this.refreshHud();
    // From this viewer's side: their seat is the one at the bottom, whoever they are at the real table.
    if (finishedTrick && !this.disposed && after.phase === "done" && !this.options.autoplay) celebrate("hand", { table: this.table, hand: after });
  }

  // --- The viewer's own moves ------------------------------------------------------------------

  private ask(): void {
    const frame = this.frame;
    const hand = this.state;
    if (!frame || !hand || !this.options.onAction || this.queue.length > 0) return;
    if (frame.winner !== null || hand.phase === "done" || hand.turn !== 0) return;
    const position = `${frame.handNumber}:${stepsIn(frame.view)}`;
    if (this.asking === position) return;
    this.asking = position;
    const choose = (action: Action) => {
      if (this.asking !== position || this.disposed) return;
      this.asking = null;
      this.options.onAction!(action, frame);
      // Shown at once; the host's confirmation of the same position changes nothing on screen.
      const after = afterOwnMove(frame, hand, action);
      this.own.add(after);
      this.push(after);
    };
    if (this.options.autoplay) {
      const legal = legalActions(hand);
      // Mostly passes in the bidding, so hands get played rather than all called by the first seat.
      const pass = legal.find((a) => a.type === "pass");
      const pick = pass && Math.random() < 0.7 ? pass : legal[Math.floor(Math.random() * legal.length)]!;
      void sleep(250).then(() => choose(pick));
      return;
    }
    if (hand.phase === "bid1" || hand.phase === "bid2") {
      const legal = legalActions(hand);
      const suits = [...new Set(legal.flatMap((a) => (a.type === "callTrump" ? [a.suit] : [])))];
      void this.hud.askBid({ round: hand.phase === "bid1" ? 1 : 2, dealer: hand.dealer, suits, canPass: legal.some((a) => a.type === "pass"), upcard: hand.upcard }).then(choose);
      return;
    }
    this.pickCard(hand, choose);
  }

  private pickCard(hand: HandState, done: (action: Action) => void): void {
    const legal = legalActions(hand);
    const byKey = new Map(legal.flatMap((a) => (a.type === "play" || a.type === "discard" ? [[cardKey(a.card), a] as const] : [])));
    const cards = hand.hands[0]!;
    if (hand.phase === "play" && cards.length === 1 && this.options.autoPlayLast?.()) {
      void sleep(450 * this.table.speed).then(() => done(legal[0]!));
      return;
    }
    const note = hand.phase === "discard" ? "Choose a card to discard" : "";
    if (note) this.hud.hideBid(0 as Seat);
    // (Otherwise a note that goes away by itself, that a bot has just played for you, stays its time.)
    if (note) this.hud.setNote(note);
    const choose = (key: string) => {
      this.picking = null;
      this.table.setInteractive(new Set(), null);
      this.hud.setNote("");
      done(byKey.get(key)!);
    };
    this.picking = { legal: new Set(byKey.keys()), refusal: followNote(hand), note, choose };
    this.table.setInteractive(new Set(byKey.keys()), choose, cards.map(cardKey));
  }

  private stopAsking(): void {
    this.asking = null;
    if (this.picking) {
      this.picking = null;
      this.table.setInteractive(new Set(), null);
      this.hud.setNote("");
    }
    this.hud.cancelBid();
  }

  /** The number keys: the card at this place in the viewer's hand. */
  pickByIndex(index: number): void {
    const hand = this.state;
    const card = hand && sortHand(hand.hands[0]!, hand.trump)[index];
    if (!card) return;
    const key = cardKey(card);
    if (this.picking?.legal.has(key)) this.picking.choose(key);
    else this.cardClicked(key);
  }

  cardClicked(key: string): void {
    const hand = this.state;
    if (!hand) return;
    if (hand.tricks.some((t) => t.plays.some((p) => cardKey(p.card) === key))) {
      this.toggleLastTrick();
      return;
    }
    const picking = this.picking;
    if (picking && !picking.legal.has(key) && hand.hands[0]!.some((c) => cardKey(c) === key)) {
      this.table.shake(key);
      this.hud.flashNote(picking.refusal, picking.note);
    }
  }

  toggleLastTrick(show = !this.hud.lastTrickShown): void {
    const trick = this.state?.tricks.at(-1);
    if (show && trick) this.hud.showLastTrick(trick);
    else this.hud.hideLastTrick();
  }

  // --- Results ---------------------------------------------------------------------------------

  private async showResult(frame: Frame): Promise<void> {
    const hand = this.state!;
    this.resultOpen = frame.handNumber;
    this.hud.setTurn(null);
    const over = frame.winner !== null;
    // As at the solo table: the hand that ends the match has no panel of its own for those playing (the
    // match's result says how it went), so a euchre, march or loner that ended it gets its beat here.
    const playing = this.options.onAction !== undefined;
    await sleep((over && playing && !this.options.autoplay && handMoment(hand) ? 1100 : 500) * this.table.speed);
    if (this.disposed || this.resultOpen !== frame.handNumber) return;
    if (this.options.autoplay) {
      this.resultOpen = 0;
      this.resultSeen = frame.handNumber;
      this.options.onResultSeen?.(frame);
      return;
    }
    if (over && playing) {
      // The match's moment has the table for a beat, then its result comes up (see afterMatch in main.ts).
      celebrate("match", { table: this.table, won: frame.winner === 0 });
      await sleep(700 * Math.min(1.5, this.table.speed));
      if (this.disposed || this.resultOpen !== frame.handNumber) return;
      this.resultOpen = 0;
      this.resultSeen = frame.handNumber;
      this.options.onResultSeen?.(frame);
      return;
    }
    const { headline, lines } = handSummary(hand, frame.scores);
    if (over) celebrate("match", { table: this.table, won: frame.winner === 0 });
    // Someone watching has no result of the match to go on to: the last hand's panel says who won it.
    const [us, them] = frame.scores;
    const title = over ? `${TEAM_NAMES[frame.winner!]} won ${Math.max(us!, them!)}\u2013${Math.min(us!, them!)}` : headline;
    await this.hud.showPanel(title, lines, [{ id: "next", label: playing ? "Next hand" : "OK", primary: true }], { escapeId: "next" });
    if (this.disposed || this.resultOpen !== frame.handNumber) return;
    this.resultOpen = 0;
    this.resultSeen = frame.handNumber;
    this.options.onResultSeen?.(frame);
  }

  /** The next hand has started while the result was still up: it gives way. */
  private closeResult(): void {
    this.resultSeen = this.resultOpen;
    this.resultOpen = 0;
    this.hud.dismiss();
  }

  /**
   * Another dialog (leaving the table, the watch link) is about to take the screen, and with it the place
   * of a result that may be up. From here the dialog on screen isn't this table's to take down when the
   * next hand starts; `resume` puts back whatever is still owed.
   */
  cover(): void {
    this.covered = true;
    this.resultOpen = 0;
  }

  /**
   * Another dialog (leaving the table, the watch link) took the screen for a moment; put back what it
   * covered: an unseen result, or the question of the viewer's move.
   */
  resume(): void {
    this.covered = false;
    if (this.disposed || !this.frame) return;
    if (this.resultOpen) {
      // Its dialog was replaced, so its answer will never come: ask again.
      this.resultOpen = 0;
    }
    if (this.frame.view.phase === "done" && this.resultSeen !== this.frame.handNumber) void this.showResult(this.frame);
    else this.ask();
  }

  relayout(): void {
    if (this.state && !this.busy) void this.table.sync(this.layout(this.state), { instant: true });
  }

  /** Clears the table's extras and gives the seats their usual names back. */
  dispose(): void {
    this.disposed = true;
    this.queue = [];
    window.clearInterval(this.clockTimer);
    this.hud.setTimeLeft(null);
    endCelebration();
    this.stopAsking();
    this.hud.dismiss();
    this.hud.clearBids();
    this.hud.clearNote(SITTING_OUT_NOTE);
    this.table.setGlow([]);
    this.table.setBenched(new Set());
    this.table.setPeekable(new Set());
    this.table.setInteractive(new Set(), null);
    unnameTable(this.hud);
  }
}
