import * as THREE from "three";
import { type DecisionReview, GRADE_LABELS, type Grade, THRESHOLDS } from "../analysis/analyze";
import { type Card, cardEquals, cardKey, createDeck } from "../engine/cards";
import { type Action, type HandState, type Seat, type Trick, actionEquals, applyAction, legalActions, teamOf } from "../engine/hand";
import { bidLabel, followNote } from "../game/controller";
import { type Placement, deckPlacement, layoutTable, seatDir, sortHand, turnedState } from "../table/layout";
import { upcardEdge } from "./bidRoom";
import type { CardMarker, Table3D } from "../table/scene";
import { type Hud, getUiScale } from "./hud";
import { SpotFit } from "./spotFit";
import { describeTable } from "./tableText";

/**
 * A decision put back on the table to be made again: the position as the player saw it, the move
 * taken with the game's own bid buttons and cards, and how it compares with the best one from the
 * values a review has for every option. The review's Retry and the Practice puzzles are both this.
 */

const SEAT_YAW = [0, -Math.PI / 2, Math.PI, Math.PI / 2];

const DISCARD_NOTE = "Choose a card to discard";

/**
 * With hands face up the table is fuller than in play: the dealer's fan is
 * spread wide and the next player's won tricks lie just past its end, right
 * where the kitty and a turned-down upcard would go. This moves those (the
 * cards in no hand and no trick) to a clear spot in front of the dealer's
 * fan, the upcard face up and a little smaller than a hand card.
 */
export function clearKitty(layout: Map<string, Placement>, s: HandState, upcardFaceUp: boolean): Map<string, Placement> {
  const held = (card: Card) => s.hands.some((h) => h.some((c) => cardEquals(c, card)));
  const played = (card: Card) => [...s.tricks, ...(s.trick ? [s.trick] : [])].some((t) => t.plays.some((p) => cardEquals(p.card, card)));
  const dir = seatDir(s.dealer);
  const right = dir.clone().negate().cross(new THREE.Vector3(0, 1, 0));
  // In front of the fan and inside its end: short of the next player's tricks, the trick in the middle and,
  // on a phone, the dealer's name tag beside their cards.
  // (A little nearer the middle for the player across, whose face-up row comes further in on a small screen.)
  const spot = dir.clone().multiplyScalar(s.dealer === 2 ? 1.95 : 2.1).add(right.multiplyScalar(-1.15));
  const stack = [...s.kitty, ...(s.discarded ? [s.discarded] : [])].filter((c) => !cardEquals(c, s.upcard));
  stack.forEach((card, i) => {
    const at = layout.get(cardKey(card));
    // Put away once play starts (unless every hand is shown): leave it there.
    if (!at || (at.scale ?? 1) < 0.1) return;
    layout.set(cardKey(card), { ...at, position: spot.clone().setY(0.01 + i * 0.006) });
  });
  const loose = !held(s.upcard) && !played(s.upcard) && s.phase !== "bid1" && !(s.discarded && cardEquals(s.discarded, s.upcard) && !upcardFaceUp);
  const at = layout.get(cardKey(s.upcard));
  if (loose && at && upcardFaceUp) {
    const quaternion = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2);
    layout.set(cardKey(s.upcard), { position: spot.clone().setY(0.01 + stack.length * 0.006 + 0.004), quaternion, scale: 0.8 });
  }
  return layout;
}

/**
 * The table at a decision, from the chair of `viewer`: the seat whose move is looked at. When that is
 * another seat than the player's, the whole table is turned so that they sit at the bottom, their hand
 * laid out as the player's is in play, their left-hand opponent on the left and their partner across
 * (the name tags follow: see Table3D.setBottom). Unless every hand is shown, what is face up is that
 * hand, the trick in play, and the upcard, whether still on the kitty, turned down, or in the dealer's hand.
 */
export function seenLayout(table: Table3D, real: HandState, _human: Seat, bottom: Seat, showAll: boolean, centerTrick: Trick | null = null, upcardEdge?: number): Map<string, Placement> {
  table.setBottom(bottom);
  table.setRevealed(showAll);
  const hand = table.handFrame();
  // From here on the seats are places at the table as drawn: the seat looked at is South.
  const s = turnedState(real, bottom);
  const human: Seat = 0;
  // The trick shown in the middle is told from the piles by being the same object: find its turned twin.
  const won = centerTrick ? real.tricks.indexOf(centerTrick) : -1;
  const center = centerTrick === null ? null : won >= 0 ? s.tricks[won]! : turnedState({ ...real, trick: centerTrick }, bottom).trick;
  const out = layoutTable(s, human, { hand, revealAll: showAll, centerTrick: center, upcardEdge });
  if (showAll) return clearKitty(out, s, true);
  const key = cardKey(s.upcard);
  const dealerHolds = s.hands[s.dealer]!.some((c) => cardEquals(c, s.upcard));
  const played = s.tricks.some((t) => t.plays.some((p) => cardEquals(p.card, s.upcard))) || (s.trick?.plays.some((p) => cardEquals(p.card, s.upcard)) ?? false);
  if (played) return out;
  if (dealerHolds) {
    // Everyone saw the dealer take it: face up in their fan until it is played.
    if (s.dealer === human || s.sittingOut === s.dealer) return out;
    const at = out.get(key);
    if (at) {
      const position = at.position.clone();
      position.y += 0.03;
      const quaternion = new THREE.Quaternion()
        .setFromAxisAngle(new THREE.Vector3(0, 1, 0), SEAT_YAW[s.dealer]!)
        .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2));
      out.set(key, { ...at, position, quaternion });
    }
    return out;
  }
  // Turned down: everyone saw it, so it stays face up on the kitty. Unless it was the dealer's own discard.
  if (s.discarded && cardEquals(s.discarded, s.upcard)) return out;
  const open = layoutTable(s, human, { hand, revealAll: true, upcardEdge }).get(key);
  if (open) out.set(key, open);
  return clearKitty(out, s, true);
}

/** The scores, dealer, trump, tricks and bids as they stood at a position. */
export function showSpotHud(hud: Hud, s: HandState, scores: readonly number[]): void {
  // In words too, from the chair of whoever's move it is (see tableText.ts).
  describeTable(s, s.turn);
  hud.setScores(scores);
  hud.setDealer(s.dealer);
  hud.setTurn(s.turn);
  hud.setTrump(s.trump, s.maker, s.alone);
  hud.setSittingOut(s.phase === "play" ? s.sittingOut : null);
  if (s.phase === "play") {
    const tricks = [0, 0];
    for (const t of s.tricks) tricks[teamOf(t.winner!)]!++;
    hud.setTricks(tricks);
  } else hud.setTricks(null);

  // What each player has said so far, while the bidding is still going on.
  hud.clearBids();
  if (s.phase !== "play") {
    for (const e of s.log) {
      if (e.action.type === "pass" || e.action.type === "orderUp" || e.action.type === "callTrump") {
        hud.showBid(e.seat, bidLabel(e.action, e.seat === s.dealer));
      }
    }
  }
}

/** How a move tried again compares with the best one, from the review's values. */
export interface Verdict {
  readonly grade: Grade | null;
  /** Expected points below the best move; null when the review has no value for the move. */
  readonly gap: number | null;
  readonly value: number | null;
  readonly isBest: boolean;
  /** The move is the one the decision was reviewed for (the one made in the game). */
  readonly same: boolean;
}

/** How a move compares with the best one, from the values the review already has. */
export function verdictOf(d: DecisionReview, action: Action): Verdict {
  const same = actionEquals(action, d.chosen);
  const isBest = actionEquals(action, d.best);
  const v = d.values.find((x) => actionEquals(x.action, action));
  if (!v || !Number.isFinite(v.value)) return { grade: null, gap: null, value: null, isBest, same };
  // The move made in the game keeps the grade and the figure the review gave it.
  const gap = isBest ? 0 : same ? d.loss : Math.max(0, d.bestValue - v.value);
  const t = THRESHOLDS;
  const grade: Grade = same ? d.grade : gap < t.best ? "best" : gap < t.good ? "good" : gap < t.inaccuracy ? "inaccuracy" : gap < t.mistake ? "mistake" : "blunder";
  return { grade, gap, value: v.value, isBest, same };
}

/** The verdict on a move tried again, in a few words. */
export function verdictHead(v: Verdict): string {
  if (v.grade === null || v.gap === null) return "Not rated";
  if (v.grade === "best" || v.grade === "great") return v.isBest ? "Best move!" : "As good as the best!";
  if (v.same) return `Same as in the game: ${GRADE_LABELS[v.grade].toLowerCase()}`;
  if (v.grade === "good") return `Good: ${v.gap.toFixed(2)} below the best`;
  // A move tried afresh isn't given a grade name: "blunder" would read as "that kind of move is wrong",
  // when it may be the right idea with a stronger version on offer.
  return `Not the best: ${v.gap.toFixed(2)} below it`;
}

const naming = (a: Action): a is Extract<Action, { type: "orderUp" | "callTrump" }> => a.type === "orderUp" || a.type === "callTrump";

/** Whether two bids name the same trump and differ only in going alone. */
export function sameCall(a: Action, b: Action): boolean {
  if (!naming(a) || !naming(b) || a.type !== b.type) return false;
  return a.type === "orderUp" || (b.type === "callTrump" && a.suit === b.suit);
}

/**
 * What to say about a move that isn't the best one, without grading it: whether it was close (the
 * right idea with a stronger version on offer, or within a whisker), sound but short (it still
 * expects to score), or off.
 */
export function missOf(d: DecisionReview, v: Verdict, action: Action): { near: boolean; head: string } {
  const what = action.type === "play" ? "card" : action.type === "discard" ? "discard" : "bid";
  if (sameCall(action, d.best)) return { near: true, head: `Close: right idea, but there's a stronger ${what}` };
  if (v.grade === "good") return { near: true, head: `Close: there's a slightly better ${what}` };
  if (v.value !== null && v.value > 0) return { near: true, head: `Not quite: that works, but there's a stronger ${what}` };
  return { near: false, head: `Not the best ${what} here` };
}

/** The cards that may be played or discarded at a position, by card key. */
function cardActions(s: HandState): Map<string, Action> {
  return new Map(legalActions(s).flatMap((a) => (a.type === "play" || a.type === "discard" ? [[cardKey(a.card), a] as const] : [])));
}

/** The table and the bid prompt, lent to one decision at a time. */
export class SpotTable {
  /** The decision on the table, and whether a move is being waited for. */
  private decision: DecisionReview | null = null;
  private onMove: ((action: Action) => void) | null = null;
  /** Goes up each time the table asks again, so an answer to an earlier asking is dropped. */
  private token = 0;
  /** What the table shows: the position, and a trick just completed that stays in the middle. */
  private shown: HandState | null = null;
  private center: Trick | null = null;
  /** On an upright phone: the panel under the table, which the table and the bid buttons are fitted to (see spotFit.ts). */
  private fit: SpotFit | null = null;
  private steady = false;
  /** When the cards last sent on their way will have arrived: laid out again before then, they keep gliding. */
  private settleAt = 0;

  constructor(
    private readonly table: Table3D,
    private readonly hud: Hud,
    private readonly human: Seat,
  ) {}

  /**
   * Names the panel this table is shown over. On an upright phone the bid buttons are then docked under
   * it and the table gets all the room the panel doesn't need while a move is asked for.
   * `steady`: nothing changes size from one position to the next, asked or answered (a Rush).
   */
  dock(panel: HTMLElement, steady = false): void {
    this.fit?.release();
    this.fit = new SpotFit(this.table, this.hud, panel, steady);
    this.steady = steady;
  }

  /** Nothing is asked and nothing shown as an answer (a Rush before it starts and after it ends): the usual split. */
  rest(): void {
    this.fit?.set("rest");
  }

  /** The note over the hand while a discard is chosen. On an upright phone the panel right under the hand says it, and the table stays clear. */
  private get discardNote(): string {
    return this.fit?.phone ? "" : DISCARD_NOTE;
  }

  private move(layout: Map<string, Placement>, duration: number): void {
    this.settleAt = performance.now() + duration * this.table.speed;
    void this.table.sync(layout, { duration });
  }

  private layout(s: HandState, center: Trick | null = null): Map<string, Placement> {
    // From the chair of whoever's move it is: the player's own, or another seat's in a review's retry.
    return seenLayout(this.table, s, this.human, this.decision?.seat ?? this.human, false, center, upcardEdge(this.table, this.hud, s));
  }

  /** Centers the bid buttons and notes over the table, which is narrower than the window beside a panel. */
  private placePrompt(): void {
    const canvas = document.getElementById("table");
    if (!canvas) return;
    const z = getUiScale();
    this.hud.root.style.setProperty("--retry-mid", `${canvas.clientWidth / 2 / z}px`);
    this.hud.root.style.setProperty("--retry-max", `${canvas.clientWidth / z - 16}px`);
  }

  /** Takes down whatever was waiting for a move: the bid buttons, the playable cards, the note. */
  disarm(): void {
    this.onMove = null;
    this.token++;
    this.table.setInteractive(new Set(), null);
    this.hud.cancelBid();
    this.hud.setNote("");
  }

  /**
   * Lays the position out as the player saw it and waits for their move, which goes to `onMove`
   * (once: the table is then disarmed until asked again). `tag` is the note beside the player's name.
   */
  ask(d: DecisionReview, scores: readonly number[], onMove: (action: Action) => void): void {
    const s = d.before;
    this.disarm();
    this.decision = d;
    this.shown = s;
    this.center = null;
    const token = this.token;
    showSpotHud(this.hud, s, scores);
    const tag = s.phase === "play" ? (s.trick!.plays.length === 0 ? "Your lead" : "Your turn") : s.phase === "discard" ? "Your discard" : "Your bid";
    this.hud.setTurn(s.turn, d.seat === this.human ? tag : "");
    this.table.setHighlights(new Map());
    this.placePrompt();
    this.move(this.layout(s), 300);
    const answer = (action: Action) => {
      if (this.token !== token || this.onMove !== onMove) return;
      this.disarm();
      onMove(action);
    };
    this.onMove = onMove;
    if (s.phase === "bid1" || s.phase === "bid2") {
      const legal = legalActions(s);
      const suits = [...new Set(legal.flatMap((a) => (a.type === "callTrump" ? [a.suit] : [])))];
      void this.hud.askBid({ round: s.phase === "bid1" ? 1 : 2, dealer: s.dealer, suits, canPass: legal.some((a) => a.type === "pass"), upcard: s.upcard, seat: d.seat }).then(answer);
    } else {
      const byKey = cardActions(s);
      const pick = (key: string) => {
        const action = byKey.get(key);
        if (action) answer(action);
      };
      this.table.setInteractive(new Set(byKey.keys()), pick, s.hands[d.seat]!.map(cardKey));
      if (s.phase === "discard") this.hud.setNote(this.discardNote);
    }
    this.fit?.set("ask");
  }

  /** Shows a moment of the hand on the way to a decision: nothing is asked. `center`: a trick just finished, which stays in the middle. */
  showStep(d: DecisionReview, s: HandState, center: Trick | null, scores: readonly number[], duration: number): void {
    this.disarm();
    this.decision = d;
    this.shown = s;
    this.center = center;
    this.table.setHighlights(new Map());
    showSpotHud(this.hud, s, scores);
    // A trick still in the middle isn't counted yet, and its winner is the one lit.
    const tricks = [0, 0];
    for (const t of center ? s.tricks.slice(0, -1) : s.tricks) tricks[teamOf(t.winner!)]!++;
    this.hud.setTricks(tricks);
    this.hud.setTurn(center ? center.winner! : s.turn);
    describeTable(s, d.seat, { counted: center ? s.tricks.length - 1 : undefined, readOnly: true });
    this.placePrompt();
    this.move(this.layout(s, center), duration);
    this.fit?.set("ask");
  }

  /** Shows a move made at the position: the card in the trick (or thrown away), or the bid beside the name. */
  lay(d: DecisionReview, scores: readonly number[], action: Action, tint: number | null): void {
    this.disarm();
    const s = d.before;
    let after = s;
    let center: Trick | null = null;
    try {
      const next = applyAction(s, action);
      if (next.phase !== "done") {
        after = next;
        if (next.tricks.length > s.tricks.length) center = next.tricks.at(-1)!;
      }
    } catch {
      // Not a legal move in this position: the table stays as it was.
    }
    this.decision = d;
    this.shown = after;
    this.center = center;
    showSpotHud(this.hud, s, scores);
    this.hud.setTurn(null);
    if (action.type === "pass" || action.type === "orderUp" || action.type === "callTrump") this.hud.showBid(d.seat, bidLabel(action, d.seat === s.dealer));
    // The card laid is marked out with a label that says what it is: colour is never the only sign.
    const marks = new Map<string, CardMarker>();
    // (A card thrown away is out of sight: a label for it would lie over the cards kept.)
    if (action.type === "play" && tint !== null) {
      const fine = tint === 0x2f8f2f;
      const mark: CardMarker = actionEquals(action, d.best) ? { color: 0x74d455, sign: "★", label: "Best" } : fine ? { color: 0x74d455, sign: "✓", label: "Good" } : { color: tint, label: "Not the best" };
      marks.set(cardKey(action.card), mark);
    }
    this.table.setMarkers(marks);
    describeTable(after, d.seat, { counted: center ? after.tricks.length - 1 : undefined });
    this.move(this.layout(after, center), 320);
    this.fit?.set(this.steady ? "hold" : "rest");
  }

  /** The number keys: the card in that place in the hand, as in the game. */
  pickIndex(index: number): void {
    const d = this.decision;
    const onMove = this.onMove;
    if (!d || !onMove) return;
    const s = d.before;
    if (s.phase !== "play" && s.phase !== "discard") return;
    const card = sortHand(s.hands[d.seat]!, s.trump)[index];
    if (!card) return;
    const action = cardActions(s).get(cardKey(card));
    if (action) {
      this.disarm();
      onMove(action);
    } else this.refuse(cardKey(card));
  }

  /** A click on a card that isn't a playable one: while a move is waited for, a card that may not be played says why. */
  cardClicked(key: string): void {
    const d = this.decision;
    if (!d || !this.onMove) return;
    const s = d.before;
    if ((s.phase !== "play" && s.phase !== "discard") || !s.hands[d.seat]!.some((c) => cardKey(c) === key)) return;
    if (!cardActions(s).has(key)) this.refuse(key);
  }

  private refuse(key: string): void {
    const s = this.decision!.before;
    this.table.shake(key);
    this.hud.flashNote(followNote(s, this.decision!.seat), s.phase === "discard" ? this.discardNote : "");
  }

  /** Re-lays what is shown instantly, e.g. after a resize. */
  relayout(): void {
    if (!this.shown) return;
    this.placePrompt();
    // Cards still on their way (a move just laid, a position just dealt) go on to where they now belong;
    // while the table itself is changing size they follow it without a jump.
    const speed = this.table.speed;
    const left = speed > 0 ? Math.max(this.settleAt - performance.now(), this.fit?.moving ? 90 : 0) / speed : 0;
    void this.table.sync(this.layout(this.shown, this.center), left > 20 ? { duration: left } : { instant: true });
  }

  /**
   * Clears the table before anything is asked (a Rush waiting to start): whatever game or puzzle was
   * on it is gathered into a squared-up pack in the middle, and the score, trump, dealer and bids go.
   */
  clear(): void {
    this.disarm();
    describeTable(null);
    this.decision = null;
    this.shown = null;
    this.center = null;
    this.table.setBottom(this.human);
    this.table.setRevealed(false);
    this.table.setHighlights(new Map());
    const pack = new Map<string, Placement>();
    createDeck().forEach((card, i) => {
      const at = deckPlacement(this.human, i);
      pack.set(cardKey(card), { ...at, position: at.position.clone().setX(0).setZ(0) });
    });
    // sync() redraws the table (it calls invalidate()).
    void this.table.sync(pack, { duration: 300 });
    this.fit?.set("rest");
    this.hud.setScores([0, 0]);
    this.hud.setTricks(null);
    this.hud.setTrump(null, null, false);
    this.hud.setSittingOut(null);
    this.hud.setTurn(null);
    this.hud.setTurnedDown(null);
    this.hud.clearBids();
    // No hand, so nobody deals: every seat's dealer chip comes off.
    this.hud.setDealer(null);
  }

  /** Gives the table and the prompt back. */
  release(): void {
    this.disarm();
    this.decision = null;
    this.shown = null;
    this.center = null;
    this.hud.root.style.removeProperty("--retry-mid");
    this.hud.root.style.removeProperty("--retry-max");
    this.hud.setTurn(null);
    this.fit?.release();
  }
}
