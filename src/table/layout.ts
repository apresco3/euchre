import * as THREE from "three";
import { type Card, type Suit, RANKS, SUITS, cardEquals, cardKey, cardStrength, effectiveSuit, sameColorSuit } from "../engine/cards";
import { type HandState, type Seat, type Trick, SEATS, nextSeat } from "../engine/hand";

/** Where every card sits on the table for a given game state. */

export const CARD_W = 0.72;
export const CARD_H = 1.0;

export interface Placement {
  readonly position: THREE.Vector3;
  readonly quaternion: THREE.Quaternion;
  /** Size relative to a normal card; 1 when left out. */
  readonly scale?: number;
  /**
   * The card lies in the trick in the middle of the table. A card that is lifted to mark it (the review's
   * and a puzzle's tint) then rises off the felt toward the viewer; slid along its own length, as a card
   * held in a hand is, it would lie over the card of the player across.
   */
  readonly inTrick?: boolean;
}

/** How much bigger than a hand card the cards in the middle (the trick, the upcard) are drawn, unless the view says. */
export const DEFAULT_TABLE_SCALE = 1.7;
/** The kitty is a small squared stack, so it can't be mistaken for a pile of won tricks. */
const KITTY_SCALE = 0.7;

/** Unit vector from the table center toward a seat (South is toward the camera). */
export function seatDir(seat: Seat): THREE.Vector3 {
  return [new THREE.Vector3(0, 0, 1), new THREE.Vector3(-1, 0, 0), new THREE.Vector3(0, 0, -1), new THREE.Vector3(1, 0, 0)][seat]!;
}

/** The seat's right-hand side as they face the center. */
function seatRight(seat: Seat): THREE.Vector3 {
  return seatDir(seat).clone().negate().cross(new THREE.Vector3(0, 1, 0));
}

const SEAT_YAW = [0, -Math.PI / 2, Math.PI, Math.PI / 2];
const AXIS_X = new THREE.Vector3(1, 0, 0);
const AXIS_Y = new THREE.Vector3(0, 1, 0);
const AXIS_Z = new THREE.Vector3(0, 0, 1);

/** Orientation of a card lying on the table, its top pointing away from `yaw`'s seat. */
function lying(yaw: number, faceUp: boolean, spin = 0): THREE.Quaternion {
  return new THREE.Quaternion()
    .setFromAxisAngle(AXIS_Y, yaw)
    .multiply(new THREE.Quaternion().setFromAxisAngle(AXIS_X, faceUp ? -Math.PI / 2 : Math.PI / 2))
    .multiply(new THREE.Quaternion().setFromAxisAngle(AXIS_Z, spin));
}

/** Small stable per-card wobble so piles look hand-placed. */
function jitter(card: Card, salt: number): number {
  let h = salt * 31;
  for (const ch of cardKey(card)) h = (h * 33 + ch.charCodeAt(0)) >>> 0;
  return ((h % 1000) / 1000 - 0.5) * 2;
}

/** Your hand order: trump first (strongest first), then suits alternating colors. */
export function sortHand(cards: readonly Card[], trump: Suit | null): Card[] {
  const order: Suit[] = trump === null ? [...SUITS] : suitOrder(trump, cards);
  return [...cards].sort((a, b) => {
    const sa = order.indexOf(effectiveSuit(a, trump));
    const sb = order.indexOf(effectiveSuit(b, trump));
    if (sa !== sb) return sa - sb;
    if (trump === null) return RANKS.indexOf(b.rank) - RANKS.indexOf(a.rank);
    const led = effectiveSuit(a, trump);
    return cardStrength(b, trump, led) - cardStrength(a, trump, led);
  });
}

function suitOrder(trump: Suit, cards: readonly Card[]): Suit[] {
  const next = sameColorSuit(trump);
  const offColor = SUITS.filter((s) => s !== trump && s !== next);
  const held = (s: Suit) => cards.some((c) => effectiveSuit(c, trump) === s);
  // Put the other-color suits on both sides of next so colors alternate; if only one is held, it goes between.
  const [a, b] = held(offColor[0]!) || !held(offColor[1]!) ? [offColor[0]!, offColor[1]!] : [offColor[1]!, offColor[0]!];
  return [trump, a, next, b];
}

/** Where your hand floats: a frame in front of the camera, so it stays large on any screen. */
export interface HandFrame {
  readonly center: THREE.Vector3;
  readonly quaternion: THREE.Quaternion;
  readonly right: THREE.Vector3;
  readonly up: THREE.Vector3;
  /** Toward the camera. */
  readonly toward: THREE.Vector3;
  /** How big the view wants the cards in the middle of the table (see DEFAULT_TABLE_SCALE). */
  readonly tableScale?: number;
  /** How much the view is a tall phone's (0 to 1), where the table's sides run off the screen. */
  readonly tall?: number;
  /** How much the table is drawn small (0 to 1: a phone, or the table beside the review's panel), so that cards laid out to be read have to be larger to read. */
  readonly small?: number;
}

export interface LayoutOptions {
  readonly hand?: HandFrame;
  /** Show this finished trick in the middle instead of in the winner's pile. */
  readonly centerTrick?: Trick | null;
  /** Lay every hand face up (used in the post-game review). */
  readonly revealAll?: boolean;
  /** While you sit out a partner's lone hand, sink your cards half off the bottom of the view. */
  readonly lowerSittingOut?: boolean;
  /** How near the viewer (as z on the table) the upcard's near edge may come: the bid buttons start there. */
  readonly upcardEdge?: number | undefined;
}

/**
 * The same position with the seats turned round the table so that `bottom` sits where South does
 * (their left-hand opponent on the left, their partner across). Laid out as South's, it is the
 * table seen from that chair: the review of another seat's moves. Only what the layout reads is
 * turned; the result still names the teams as they were.
 */
export function turnedState(s: HandState, bottom: Seat): HandState {
  if (bottom === 0) return s;
  const r = (seat: Seat) => ((seat - bottom + 4) % 4) as Seat;
  const trick = (t: Trick): Trick => ({ leader: r(t.leader), winner: t.winner === null ? null : r(t.winner), plays: t.plays.map((p) => ({ ...p, seat: r(p.seat) })) });
  const hands: (readonly Card[])[] = [];
  for (const seat of SEATS) hands[r(seat)] = s.hands[seat]!;
  return {
    ...s,
    hands,
    dealer: r(s.dealer),
    turn: r(s.turn),
    maker: s.maker === null ? null : r(s.maker),
    sittingOut: s.sittingOut === null ? null : r(s.sittingOut),
    tricks: s.tricks.map(trick),
    trick: s.trick ? trick(s.trick) : null,
    log: s.log.map((e) => ({ ...e, seat: r(e.seat) })),
  };
}

/** Placements for all 24 cards, keyed by cardKey. */
export function layoutTable(state: HandState, human: Seat, options: LayoutOptions = {}): Map<string, Placement> {
  const out = new Map<string, Placement>();
  const place = (card: Card, position: THREE.Vector3, quaternion: THREE.Quaternion, scale = 1) =>
    out.set(cardKey(card), { position, quaternion, scale });
  const tableScale = options.hand?.tableScale ?? DEFAULT_TABLE_SCALE;

  // Hands.
  for (const seat of SEATS) {
    const cards = state.hands[seat]!;
    if (seat === human) {
      const out = options.lowerSittingOut === true && seat === state.sittingOut && !options.revealAll;
      layoutHumanHand(sortHand(cards, state.trump), place, options.hand ?? DEFAULT_HAND, out ? -0.62 : 0);
    }
    else if (seat === state.sittingOut && !options.revealAll) layoutSittingOut(seat, cards, place);
    else {
      const faceUp = options.revealAll === true;
      layoutOtherHand(seat, faceUp ? sortHand(cards, state.trump) : cards, faceUp, place, options.hand);
    }
  }

  // The trick in the middle: each card in front of its player, upright for you and enlarged so it reads at a glance.
  const center = options.centerTrick ?? state.trick;
  if (center) {
    center.plays.forEach((p, i) => {
      const pos = trickSpot(p.seat, tableScale);
      pos.y = 0.03 + i * 0.004;
      out.set(cardKey(p.card), { position: pos, quaternion: lying(0, true, TRICK_LEAN[p.seat]! + jitter(p.card, 1) * 0.05), scale: tableScale, inTrick: true });
    });
  }

  // Won tricks, in piles to each winner's right, laid crosswise.
  const pileCounts = [0, 0, 0, 0];
  for (const trick of state.tricks) {
    if (trick === options.centerTrick) continue;
    const winner = trick.winner!;
    const n = pileCounts[winner]!++;
    // With every hand face up on a tall phone, West's and East's columns reach further in: their piles move in too.
    const reach = options.revealAll && winner % 2 === 1 ? 2.55 - 0.3 * (options.hand?.tall ?? 0) : 2.55;
    const base = seatDir(winner).clone().multiplyScalar(reach).add(seatRight(winner).multiplyScalar(1.85 + n * 0.12));
    trick.plays.forEach((p, i) => {
      const pos = base.clone();
      pos.y = 0.01 + n * 0.02 + i * 0.003;
      place(p.card, pos, lying(SEAT_YAW[winner]! + (n % 2 ? Math.PI / 2 : 0), false, jitter(p.card, 2) * 0.06));
    });
  }

  // The kitty: a small squared stack beside the dealer. The upcard lies face up toward the dealer's side of the
  // middle during the first round, upright and enlarged like a played card; turned down, it joins the kitty.
  // It sits where the dealer's tricks will go (there are none yet while it shows); with everything revealed it
  // stays out all hand, so it goes on their other side.
  const kittySide = options.revealAll ? -1.85 : 1.85;
  const kittyBase = seatDir(state.dealer).clone().multiplyScalar(2.55).add(seatRight(state.dealer).multiplyScalar(kittySide));
  const kitty: Card[] = [...state.kitty];
  const inPlay = (card: Card) =>
    state.hands.some((h) => h.some((c) => cardEquals(c, card))) ||
    out.has(cardKey(card));
  if (state.discarded) kitty.push(state.discarded);
  const upcardLoose = !inPlay(state.upcard) && !(state.discarded && cardEquals(state.discarded, state.upcard));
  // Once play starts the dealer puts the kitty away (it shrinks to nothing at their edge of the table), unless all is revealed.
  const away = (state.phase === "play" || state.phase === "done") && !options.revealAll;
  const awayPos = seatDir(state.dealer).clone().multiplyScalar(4.7).add(seatRight(state.dealer).multiplyScalar(-1.2));
  kitty.forEach((card, i) => {
    const pos = (away ? awayPos : kittyBase).clone();
    pos.y = 0.01 + i * 0.006;
    place(card, pos, lying(SEAT_YAW[state.dealer]!, false), away ? 0.001 : KITTY_SCALE);
  });
  if (upcardLoose && state.phase === "bid1") {
    const pos = seatDir(state.dealer).clone().multiplyScalar(0.55 * tableScale);
    pos.y = 0.03;
    // It moves up out of the bid buttons' way, though never into partner's cards (nor, on an upright phone, under partner's bid).
    const far = -1.9 + 0.7 * (options.hand?.tall ?? 0);
    if (options.upcardEdge !== undefined) pos.z = Math.min(pos.z, Math.max(far, options.upcardEdge - (CARD_H * tableScale) / 2));
    place(state.upcard, pos, lying(0, true), tableScale);
  } else if (upcardLoose && away) {
    place(state.upcard, awayPos.clone().setY(0.04), lying(SEAT_YAW[state.dealer]!, false), 0.001);
  } else if (upcardLoose) {
    const pos = kittyBase.clone();
    pos.y = 0.01 + kitty.length * 0.006 + 0.004;
    const faceUp = options.revealAll === true;
    place(state.upcard, pos, faceUp ? lying(0, true) : lying(SEAT_YAW[state.dealer]!, false, 0.06), faceUp ? 1 : KITTY_SCALE);
  }

  return out;
}

type Place = (card: Card, position: THREE.Vector3, quaternion: THREE.Quaternion, scale?: number) => void;

/** A slight lean toward whoever played the card, so the trick still reads as four players' cards. */
const TRICK_LEAN = [0, 0.1, 0, -0.1];

/** Where a seat's card lies in the trick: a cross around the center, spread to fit the cards' size. */
function trickSpot(seat: Seat, scale: number): THREE.Vector3 {
  const reach = seat % 2 === 0 ? 0.56 * CARD_H : 1.12 * CARD_W;
  return seatDir(seat).clone().multiplyScalar(reach * scale);
}

const DEFAULT_HAND: HandFrame = {
  center: new THREE.Vector3(0, 0.55, 4.05),
  quaternion: new THREE.Quaternion().setFromAxisAngle(AXIS_X, -Math.PI / 2 + 1.05),
  right: new THREE.Vector3(1, 0, 0),
  up: new THREE.Vector3(0, Math.sin(1.05), -Math.cos(1.05)),
  toward: new THREE.Vector3(0, Math.cos(1.05), Math.sin(1.05)),
};

/** Your cards: a gentle fan along the hand frame. */
function layoutHumanHand(cards: Card[], place: Place, frame: HandFrame, rise = 0): void {
  const n = cards.length;
  // The dealer's six cards, on a phone held upright, are fanned as wide as five: the view is only that wide there.
  const spacing = n > 5 ? 0.64 - (0.64 - (0.64 * 4) / (n - 1)) * (frame.tall ?? 0) : 0.64;
  // The cards lean back a little from the view, so "up" and "in front" are the cards' own, not the view's:
  // measured along the view, the fan's drop toward its ends put the right-hand cards behind their neighbours.
  const up = new THREE.Vector3(0, 1, 0).applyQuaternion(frame.quaternion);
  const front = new THREE.Vector3(0, 0, 1).applyQuaternion(frame.quaternion);
  cards.forEach((card, i) => {
    const t = i - (n - 1) / 2;
    const pos = frame.center
      .clone()
      .add(frame.right.clone().multiplyScalar(t * spacing))
      .add(up.clone().multiplyScalar(rise - t * t * 0.02))
      .add(front.clone().multiplyScalar(i * 0.006));
    const q = frame.quaternion.clone().multiply(new THREE.Quaternion().setFromAxisAngle(AXIS_Z, -t * 0.05));
    place(card, pos, q);
  });
}

/**
 * How the other players' hands lie when they are face up (replay, the review's "Show all hands"):
 * there to be studied, so well over the size of a face-down fan, and larger still where the table
 * is drawn small (a phone), as large as the felt has room for. West's and East's are columns running
 * toward the viewer, each card showing its top third (the corner index whole, rank and suit);
 * partner's is a row. On a tall phone the table's sides are off the screen, so the columns lie
 * further in. The name tags and bid bubbles go to the ends of the columns (Table3D.seatAnchor).
 */
export function revealedHands(view: Pick<HandFrame, "tall" | "small"> = {}): { sideScale: number; sideX: number; sideStep: number; sideHalf: number; acrossScale: number; acrossZ: number; acrossStep: number } {
  const tall = view.tall ?? 0;
  const small = view.small ?? 0;
  const sideScale = 1.45 + 0.55 * small;
  const sideStep = (0.36 - 0.02 * small) * CARD_H * sideScale;
  const acrossScale = 1.45 + 0.25 * small;
  return {
    sideScale,
    sideX: 3.85 - 0.1 * small - 0.25 * tall,
    sideStep,
    /** From the middle of a five-card column to its near (or far) edge. */
    sideHalf: 2 * sideStep + (CARD_H * sideScale) / 2,
    acrossScale,
    acrossZ: 3.4 - 0.2 * small,
    acrossStep: 0.46 * CARD_W * acrossScale,
  };
}

/** Another player's hand: a face-down fan at their seat. Face up (review, replay) it is laid out to be read. */
function layoutOtherHand(seat: Seat, cards: readonly Card[], faceUp: boolean, place: Place, view: HandFrame | undefined): void {
  const n = cards.length;
  if (faceUp) {
    // Upright for the viewer, like the trick in the middle, and overlapped so that every card's
    // corner index shows: partner's in a row, West's and East's in a column running toward you.
    const across = seat % 2 === 0;
    const r = revealedHands(view);
    cards.forEach((card, i) => {
      const t = i - (n - 1) / 2;
      const pos = seatDir(seat).clone().multiplyScalar(across ? r.acrossZ : r.sideX);
      if (across) pos.x += t * r.acrossStep;
      // A sixth card (the dealer's, before the discard) lengthens the column at the end away from the name tag.
      else pos.z += t * r.sideStep + (n > 5 ? (seat === 1 ? 0.5 : -0.5) * r.sideStep : 0);
      pos.y = 0.02 + i * 0.004;
      place(card, pos, lying(0, true, jitter(card, 5) * 0.02), across ? r.acrossScale : r.sideScale);
    });
    return;
  }
  const right = seatRight(seat);
  const spacing = 0.3;
  cards.forEach((card, i) => {
    const t = i - (n - 1) / 2;
    const pos = seatDir(seat).clone().multiplyScalar(3.35).add(right.clone().multiplyScalar(t * spacing));
    pos.y = 0.02 + i * 0.004;
    place(card, pos, lying(SEAT_YAW[seat]!, false, -t * 0.08));
  });
}

/** A partner sitting out a lone hand: cards squared up face down. */
function layoutSittingOut(seat: Seat, cards: readonly Card[], place: Place): void {
  cards.forEach((card, i) => {
    const pos = seatDir(seat).clone().multiplyScalar(3.35);
    pos.y = 0.01 + i * 0.006;
    place(card, pos, lying(SEAT_YAW[seat]!, false, jitter(card, 4) * 0.04));
  });
}

/** Where the deck sits before the deal: in front of the dealer, `out` from the middle. */
export function deckPlacement(dealer: Seat, index: number, out = 2.2): Placement {
  const pos = seatDir(dealer).clone().multiplyScalar(out);
  pos.y = 0.01 + index * 0.006;
  return { position: pos, quaternion: lying(SEAT_YAW[dealer]!, false) };
}

/**
 * Delay order for dealing: 3-2-3-2 then 2-3-2-3, starting left of the dealer.
 * Returns each dealt card's position in the deal sequence.
 */
export function dealOrder(state: HandState): Map<string, number> {
  const order = new Map<string, number>();
  let seat = nextSeat(state.dealer);
  const firstCounts = [3, 2, 3, 2];
  let k = 0;
  const seats: Seat[] = [];
  for (let i = 0; i < 4; i++) {
    seats.push(seat);
    seat = nextSeat(seat);
  }
  // The dealt hands, as dealt (before any pickup).
  const dealt = seats.map((s) => state.hands[s]!.filter((c) => !cardEquals(c, state.upcard) || s !== state.dealer));
  seats.forEach((_, p) => {
    for (let i = 0; i < firstCounts[p]!; i++) order.set(cardKey(dealt[p]![i]!), k++);
  });
  seats.forEach((_, p) => {
    for (let i = firstCounts[p]!; i < 5; i++) order.set(cardKey(dealt[p]![i]!), k++);
  });
  order.set(cardKey(state.upcard), k++);
  return order;
}
