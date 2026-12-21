import "./moments.css";
import * as THREE from "three";
import { cardKey } from "../engine/cards";
import { type HandState, type Seat, teamOf } from "../engine/hand";
import { type Sound, buzz, playSound } from "../ui/sound";
import { seatDir } from "./layout";
import type { Table3D } from "./scene";

/**
 * The game's few big moments, marked on the table: trump is named (more so when someone goes alone),
 * a euchre, a march, a loner made, the match won, a new best. `celebrate` is the one way in.
 *
 * What the rules of the house are:
 * - Light and motion on the table first (a pool of warm light, the winning tricks lifting, the camera
 *   leaning in a touch), a few motes of light for the largest two, a short sound of its own (when sounds
 *   are on) and a short vibration (with them, where the device has one).
 * - What goes your way is celebrated; what goes against you (being euchred, their march, the match lost)
 *   gets a quiet beat: the lamp dips and one low note. Nothing mocks.
 * - It adds no waiting. `celebrate` returns at once and the effect runs over the pauses the game already
 *   has; any tap or key ends it; it runs at the animation speed, not at all at Instant, and as a plain
 *   fade of the light for prefers-reduced-motion.
 * - It is told only what the screen already shows: call it once the last trick has gone to its pile
 *   and the score box has counted it.
 * - It is from the viewer's side: at a friends' table or watching a game, `viewer` is the seat drawn
 *   at the bottom (0 in a position already turned to them).
 */

export type MomentKind =
  /** Trump was just named: `hand` is the hand after the bid. */
  | "trump"
  /** A hand just ended: `hand` is the finished hand. Only a euchre, a march or a loner made is a moment. */
  | "hand"
  /** The match ended: `won` says whether the viewer's side took it. */
  | "match"
  /** A new best (a rating, a Puzzle Rush score). */
  | "best";

export interface MomentContext {
  readonly table: Table3D;
  readonly hand?: HandState;
  /** The seat the screen sits in; South unless said. */
  readonly viewer?: Seat;
  readonly won?: boolean;
}

/** What a finished hand was, from one seat's side of the table; null for a hand like any other. */
export interface HandMoment {
  readonly what: "euchre" | "march" | "loner";
  /** Whether it went the viewer's way. */
  readonly ours: boolean;
  /** Who took the tricks that made it. */
  readonly team: 0 | 1;
}

export function handMoment(hand: HandState, viewer: Seat = 0): HandMoment | null {
  const result = hand.result;
  if (!result || result.kind !== "played") return null;
  const ours = result.scoringTeam === teamOf(viewer);
  if (result.scoringTeam !== result.makers) return { what: "euchre", ours, team: result.scoringTeam };
  if (result.makerTricks < 5) return null;
  return { what: result.alone ? "loner" : "march", ours, team: result.scoringTeam };
}

/** Below this the speed is Instant: no effects on the table. */
const INSTANT = 0.2;

const reducedMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/** The celebration on screen, if any: what takes it down. */
let ending: (() => void) | null = null;
/** What kind is running, for the one case where two arrive together (a new best with a match just won). */
let running: MomentKind | null = null;
/** Takes the celebration on screen off the table as well. */
let halt: (() => void) | null = null;

/** Ends the celebration on screen at once (a new match, a screen that takes the table over). */
export function endCelebration(): void {
  halt?.();
}

/**
 * Marks a moment. Returns at once; see the top of this file for what it does and never does.
 */
export function celebrate(kind: MomentKind, context: MomentContext): void {
  const { table } = context;
  const viewer = context.viewer ?? 0;
  const place = (seat: Seat) => ((seat - viewer + 4) % 4) as Seat;
  const speed = table.speed;
  const still = speed < INSTANT;
  const calm = reducedMotion();
  /** Durations follow the animation speed (never so short that the beat can't be seen). */
  const ms = (n: number) => n * Math.min(1.5, Math.max(0.5, speed));

  if (kind === "trump") {
    const hand = context.hand;
    if (!hand || hand.maker === null) return;
    const at = place(hand.maker);
    const mine = at === 0;
    playSound(hand.alone ? "alone" : "trump");
    if (mine) buzz(hand.alone ? [12, 40, 18] : 12);
    if (still) return;
    const spot = seatDir(at).clone().multiplyScalar(2.3);
    begin(table, kind, ms(hand.alone ? 1300 : 800), "trump", (fx, now) => {
      if (hand.alone) {
        // Alone: the room drops back and the light stays on the one player.
        fx.room(now, { to: 0.8, duration: ms(1300) });
        fx.light(now, { at: spot, peak: 12, duration: ms(1300), height: 1.7 });
        if (!calm) fx.lean(now, { by: 0.22, duration: ms(1300) });
      } else fx.light(now, { at: spot, peak: 7, duration: ms(800) });
    });
    return;
  }

  if (kind === "hand") {
    const hand = context.hand;
    const moment = hand && handMoment(hand, viewer);
    if (!hand || !moment) return;
    if (!moment.ours) return quiet(table, "hand", "against", ms(1100), 0.84, still);
    const sounds: Record<HandMoment["what"], Sound> = { euchre: "euchre", march: "march", loner: "loner" };
    playSound(sounds[moment.what]);
    buzz(moment.what === "loner" ? [14, 50, 14, 50, 22] : [14, 50, 14]);
    if (still) return;
    // The tricks the side took, each a packet of cards, in the order they were won; and where they lie.
    const won = hand.tricks.filter((t) => t.winner !== null && teamOf(t.winner) === moment.team);
    const packets = won.map((t) => t.plays.map((p) => cardKey(p.card)));
    // The light goes over the larger of the side's two piles (the lone player's own, in a loner).
    const piles = ([0, 1, 2, 3] as const).map((seat) => won.filter((t) => t.winner === seat).flatMap((t) => t.plays.map((p) => cardKey(p.card))));
    const largest = piles.reduce((a, b) => (b.length > a.length ? b : a));
    const middle = table.middleOf(largest) ?? new THREE.Vector3();
    const total = ms(moment.what === "loner" ? 1500 : moment.what === "march" ? 1250 : 1100);
    begin(table, kind, total, "good", (fx, now) => {
      fx.room(now, { to: 1.12, duration: total });
      fx.light(now, { at: middle, peak: moment.what === "loner" ? 13 : 9, duration: total, height: 1.8 });
      if (calm) return;
      const groups = packets.map((keys) => table.fxCards(keys));
      if (moment.what === "euchre") fx.hop(now, groups, { rise: 0.24, swell: 0.06, duration: ms(560), stagger: ms(80) });
      else if (moment.what === "march") fx.hop(now, groups, { rise: 0.28, swell: 0.06, duration: ms(520), stagger: ms(75) });
      else {
        // A loner: the pile opens into a fan, a little light rises from it, and the camera leans in.
        const lone = hand.maker ?? 0;
        const along = seatDir(place(lone)).clone().negate().cross(new THREE.Vector3(0, 1, 0)).multiplyScalar(0.2);
        fx.hop(now, groups, { rise: 0.34, swell: 0.1, duration: ms(1200), stagger: ms(50), spread: along });
        fx.rise(now, { at: middle, count: 10, duration: ms(1300), delay: ms(150), radius: 0.55, height: 1.4 });
        fx.lean(now, { by: 0.22, duration: total });
      }
    });
    return;
  }

  if (kind === "match") {
    if (!context.won) return quiet(table, "match", "lose", ms(1700), 0.76, still);
    playSound("win");
    buzz([16, 60, 16, 60, 32]);
    if (still) return;
    const total = ms(1900);
    begin(table, kind, total, "good", (fx, now) => {
      fx.room(now, { to: 1.14, duration: total });
      if (calm) return fx.light(now, { at: new THREE.Vector3(0, 0, 0.4), peak: 12, duration: total, height: 2.2 });
      // The light goes once round the rail, a few motes rise over the felt, the camera leans in.
      fx.sweep(now, { peak: 14, duration: ms(1500) });
      fx.rise(now, { at: new THREE.Vector3(0, 0, 0.3), count: 20, duration: ms(1700), delay: ms(120), radius: 2.2, height: 1.7 });
      fx.lean(now, { by: 0.3, duration: total });
    });
    return;
  }

  // A new best. With a match just won the table is already lit for that: the note alone is added, after it.
  if (running === "match") return playSound("best", 1.1);
  playSound("best");
  buzz(14);
  if (still) return;
  begin(table, kind, ms(1000), "good", (fx, now) => {
    if (calm) return fx.light(now, { at: new THREE.Vector3(0, 0, 0.4), peak: 9, duration: ms(1000), height: 2.2 });
    fx.sweep(now, { peak: 10, duration: ms(900) });
  });
}

/** The beat for what went against the viewer: the lamp dips and comes back, one low sound, nothing else. */
function quiet(table: Table3D, kind: MomentKind, sound: Sound, duration: number, to: number, still: boolean): void {
  playSound(sound);
  if (still) return;
  begin(table, kind, duration, null, (fx, now) => fx.room(now, { to, duration, attack: 0.4 }));
}

/**
 * Starts a celebration's effects, marks the page for the stylesheet's part (`tone`), and arms the way
 * out: it ends by itself after `duration`, or at the next tap or key.
 */
function begin(table: Table3D, kind: MomentKind, duration: number, tone: "good" | "trump" | null, build: Parameters<Table3D["playFx"]>[0]): void {
  ending?.();
  table.stopFx();
  table.playFx(build);
  running = kind;
  if (typeof document === "undefined") return;
  const body = document.body;
  const marks = tone ? [`moment-${tone}`] : [];
  body.style.setProperty("--moment-ms", `${Math.round(duration)}ms`);
  if (tone === "good") veil();
  // (Taking the class off and putting it back in the same breath would not restart the animation.)
  void body.offsetWidth;
  body.classList.add(...marks);
  const skip = (e: Event) => {
    if (e instanceof KeyboardEvent && (e.repeat || ["Shift", "Control", "Alt", "Meta", "Tab"].includes(e.key))) return;
    table.stopFx(140);
    done();
  };
  const done = () => {
    if (ending !== done) return;
    ending = null;
    halt = null;
    running = null;
    clearTimeout(timer);
    window.removeEventListener("pointerdown", skip, true);
    window.removeEventListener("keydown", skip, true);
    body.classList.remove("moment-good", "moment-trump");
  };
  const timer = window.setTimeout(done, duration + 60);
  ending = done;
  halt = () => {
    table.stopFx();
    done();
  };
  window.addEventListener("pointerdown", skip, true);
  window.addEventListener("keydown", skip, true);
}

/** A faint warm glow from the viewer's edge of the screen, under the interface; the stylesheet fades it in and out. */
function veil(): void {
  if (document.querySelector(".moment-veil")) return;
  const node = document.createElement("div");
  node.className = "moment-veil";
  node.setAttribute("aria-hidden", "true");
  const canvas = document.getElementById("table");
  if (canvas?.parentNode) canvas.parentNode.insertBefore(node, canvas.nextSibling);
  else document.body.append(node);
}
