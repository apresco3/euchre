import { cardKey } from "../../engine/cards";
import { type HandState, type Trick, teamOf } from "../../engine/hand";
import { bidLabel } from "../../game/controller";
import { type Placement, dealOrder, deckPlacement, layoutTable } from "../../table/layout";
import { celebrate, endCelebration } from "../../table/moments";
import type { Table3D } from "../../table/scene";
import { type Hud, TEAM_NAMES } from "../../ui/hud";
import { playSound } from "../../ui/sound";
import { clearKitty } from "../../ui/spot";
import { handSummary } from "../../ui/summary";
import { describeTable } from "../../ui/tableText";
import { type OpenHand, OpenQueue, endedTrick, holdFor } from "../openHands";
import { nameTable, unnameTable } from "./liveTable";

/**
 * Watching with everyone's cards: plays finished hands from the deal at the pace of a real game, all
 * four hands face up, laid out as the replay lays them out. What to show next and how long to hold each
 * moment is decided in openHands.ts; this only draws it. The table's own numbers follow the hand being
 * shown, never the newest one here.
 */

/** Said while the hand being played isn't over: there is nothing of it here to show. */
export const WAITING_NOTE = "Waiting for this hand to finish: you're one hand behind, so nobody can be tipped off";
/** How long a hand's result stays up when nothing follows it, and at the least before the next deal. */
const RESULT_MS = 7000;
const RESULT_LEAST_MS = 3500;

export class OpenTable {
  private readonly queue = new OpenQueue();
  private hand: OpenHand | null = null;
  private step = 0;
  /** A finished trick on show before it is gathered. */
  private center: Trick | null = null;
  private busy = false;
  private disposed = false;
  /** Ends the pause under way (a hand has arrived while a result was up, or the table is being left). */
  private wake: (() => void) | null = null;
  private resultUp = false;

  constructor(
    private readonly table: Table3D,
    private readonly hud: Hud,
    /** Called when the hand shown changes, for the line that says whose game this is. */
    private readonly onHand: (hand: OpenHand) => void,
  ) {
    hud.dismiss();
    hud.clearBids();
    table.setGlow([]);
    table.setInteractive(new Set(), null);
    table.setQueued(null);
    table.setBottom(0);
  }

  get current(): OpenHand | null {
    return this.hand;
  }

  /** What to say while there is nothing to play: null while a hand is being shown. */
  get idleNote(): string | null {
    if (this.busy) return null;
    return this.hand?.winner != null ? "That was the last hand of the match. Waiting for their next one" : WAITING_NOTE;
  }

  push(hand: OpenHand): void {
    if (this.disposed || !this.queue.add(hand)) return;
    this.wake?.();
    void this.pump();
  }

  private async pump(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    for (let next = this.queue.next(); next && !this.disposed; next = this.queue.next()) await this.play(next.hand, next.skipped);
    this.busy = false;
    if (!this.disposed) this.hud.setNote(this.idleNote!);
  }

  private pause(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        if (this.wake === done) this.wake = null;
        resolve();
      };
      const timer = setTimeout(done, ms);
      // Only a result is cut short by what arrives; a move is always seen for its time.
      if (this.resultUp) this.wake = done;
    });
  }

  private async play(hand: OpenHand, skipped: number): Promise<void> {
    this.hand = hand;
    this.step = 0;
    this.center = null;
    nameTable(this.hud, hand.names, hand.names[0]!);
    this.onHand(hand);
    this.hud.setNote("");
    this.hud.clearBids();
    if (skipped > 0) this.hud.flashNote(`Skipped ahead ${skipped === 1 ? "a hand" : `${skipped} hands`} to keep up with the game`, "", 5000);
    await this.deal();
    for (this.step = 0; !this.disposed; ) {
      const state = hand.states[this.step]!;
      if (state.phase === "done") break;
      // The watcher's own animation speed counts here too, within reason: this is a game, not a flick-book.
      await this.pause(holdFor(state) * this.queue.tempo * Math.min(1.4, Math.max(0.6, this.table.speed)));
      if (this.disposed) return;
      this.step++;
      await this.move();
    }
    if (this.disposed) return;
    await this.pause(holdFor(hand.states.at(-1)!) * this.queue.tempo);
    if (!this.disposed) await this.result(hand);
  }

  private get state(): HandState {
    return this.hand!.states[this.step]!;
  }

  private layout(): Map<string, Placement> {
    const { state, table } = this;
    table.setBottom(0);
    table.setRevealed(true);
    return clearKitty(layoutTable(state, 0, { hand: table.handFrame(), centerTrick: this.center, revealAll: true }), state, true);
  }

  /** `counted`: the trick just finished has gone to its pile, so the score box counts it (and the hand, if that was its last). */
  private refreshHud(counted: boolean): void {
    const hand = this.hand!;
    const { state, hud } = this;
    const tricks = counted ? state.tricks : state.tricks.slice(0, -1);
    const scores = counted && state.phase === "done" ? hand.endScores : hand.startScores;
    hud.setScores([...scores]);
    hud.setDealer(state.dealer);
    hud.setTurn(state.phase === "done" ? null : state.turn);
    hud.setTrump(state.trump, state.maker, state.alone);
    hud.setSittingOut(state.phase === "play" || state.phase === "done" ? state.sittingOut : null);
    // Turned down, the upcard lies face up beside the kitty: it needs no line of its own.
    hud.setTurnedDown(null);
    if (state.phase === "play" || state.phase === "done") {
      const took = [0, 0];
      for (const t of tricks) took[teamOf(t.winner!)]!++;
      hud.setTricks(took);
    } else hud.setTricks(null);
    hud.lastTrickButton.hidden = tricks.length === 0;
    if (tricks.length === 0) hud.hideLastTrick();
    this.table.setPeekable(new Set(tricks.flatMap((t) => t.plays.map((p) => cardKey(p.card)))));
    describeTable(state, 0, { scores, counted: tricks.length, readOnly: true });
  }

  private async deal(): Promise<void> {
    const state = this.state;
    this.table.setGlow([]);
    this.table.setBenched(new Set());
    this.table.setBottom(0);
    this.table.setRevealed(true);
    this.refreshHud(true);
    const gather = new Map<string, Placement>();
    [...state.hands.flat(), state.upcard, ...state.kitty].forEach((card, i) => gather.set(cardKey(card), deckPlacement(state.dealer, 23 - i)));
    await this.table.sync(gather, { duration: 350 });
    if (this.disposed) return;
    playSound("deal");
    const delays = new Map([...dealOrder(state)].map(([k, i]) => [k, i * 70]));
    await this.table.sync(this.layout(), { delays, duration: 380 });
  }

  private async move(): Promise<void> {
    const before = this.hand!.states[this.step - 1]!;
    const state = this.state;
    const { seat, action } = state.log.at(-1)!;
    if (action.type === "pass" || action.type === "orderUp" || action.type === "callTrump") this.hud.showBid(seat, bidLabel(action, seat === before.dealer));
    else playSound("card");
    if (action.type === "pass") playSound("knock");
    else if (action.type === "orderUp" || action.type === "callTrump") celebrate("trump", { table: this.table, hand: state });
    if (action.type === "play") this.hud.clearBids();
    const finished = endedTrick(state);
    if (!finished) {
      this.refreshHud(true);
      await this.table.sync(this.layout(), { duration: 380 });
      return;
    }
    const trick = state.tricks.at(-1)!;
    this.center = trick;
    this.refreshHud(false);
    this.hud.setTurn(null);
    await this.table.sync(this.layout(), { duration: 320 });
    if (this.disposed) return;
    this.hud.setTurn(trick.winner!);
    this.table.setGlow([cardKey(trick.plays.find((p) => p.seat === trick.winner)!.card)]);
    await this.pause(1100 * this.queue.tempo * Math.min(1.4, Math.max(0.6, this.table.speed)));
    if (this.disposed) return;
    this.table.setGlow([]);
    playSound("collect");
    this.center = null;
    await this.table.sync(this.layout(), { duration: 520 });
    if (this.disposed) return;
    this.refreshHud(true);
    if (state.phase === "done") celebrate("hand", { table: this.table, hand: state });
  }

  private async result(hand: OpenHand): Promise<void> {
    this.hud.setTurn(null);
    const { headline, lines } = handSummary(this.state, hand.endScores);
    const over = hand.winner !== null;
    if (over) celebrate("match", { table: this.table, won: hand.winner === 0 });
    const [us, them] = hand.endScores;
    const title = over ? `${TEAM_NAMES[hand.winner!]} won ${Math.max(us, them)}–${Math.min(us, them)}` : headline;
    let closed = false;
    void this.hud.showPanel(title, lines, [{ id: "ok", label: "OK", primary: true }], { escapeId: "ok" }).then(() => {
      closed = true;
      this.wake?.();
    });
    this.resultUp = true;
    const started = performance.now();
    const stay = () => (this.queue.waiting > 0 ? RESULT_LEAST_MS * this.queue.tempo : over ? Infinity : RESULT_MS) - (performance.now() - started);
    // The match's result stays until it is put away or the next match's first hand is here.
    for (let left = stay(); !closed && !this.disposed && left > 0; left = stay()) await this.pause(Math.min(left, 60_000));
    this.resultUp = false;
    if (!closed && !this.disposed) this.hud.dismiss();
  }

  toggleLastTrick(show = !this.hud.lastTrickShown): void {
    const trick = this.center ? this.hand?.states[this.step]?.tricks.at(-2) : this.hand?.states[this.step]?.tricks.at(-1);
    if (show && trick) this.hud.showLastTrick(trick);
    else this.hud.hideLastTrick();
  }

  cardClicked(key: string): void {
    if (this.hand && this.state.tricks.some((t) => t !== this.center && t.plays.some((p) => cardKey(p.card) === key))) this.toggleLastTrick();
  }

  relayout(): void {
    if (this.hand) void this.table.sync(this.layout(), { instant: true });
  }

  dispose(): void {
    this.disposed = true;
    this.wake?.();
    endCelebration();
    this.hud.dismiss();
    this.hud.clearBids();
    this.hud.hideLastTrick();
    this.hud.setNote("");
    this.table.setGlow([]);
    this.table.setPeekable(new Set());
    this.table.setRevealed(false);
    unnameTable(this.hud);
  }
}
