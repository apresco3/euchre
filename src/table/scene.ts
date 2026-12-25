import * as THREE from "three";
import { type Card, cardKey, createDeck } from "../engine/cards";
import type { Seat } from "../engine/hand";
import { drawCardBack, drawCardFace } from "./cardArt";
import { type FxCard, TableFx } from "./effects";
import { CARD_H, CARD_W, type HandFrame, type Placement, revealedHands, seatDir } from "./layout";
import { type CardMarker, type LabelPlace, glowDepth, glowMesh, labelFor, placeLabels, ringMesh } from "./markers";

export type { CardMarker };

/** The 3D table: renders the felt and cards, animates moves, and reports card clicks. */

interface Tween {
  readonly fromP: THREE.Vector3;
  readonly fromQ: THREE.Quaternion;
  readonly toP: THREE.Vector3;
  readonly toQ: THREE.Quaternion;
  readonly fromS: number;
  readonly toS: number;
  readonly start: number;
  readonly duration: number;
  readonly arc: number;
}

class CardObject {
  readonly group = new THREE.Group();
  readonly front: THREE.Mesh;
  readonly frontMat: THREE.MeshStandardMaterial;
  readonly basePos = new THREE.Vector3();
  readonly baseQuat = new THREE.Quaternion();
  baseScale = 1;
  tween: Tween | null = null;
  lift = 0;
  liftTarget = 0;
  /** Extra size while the card is called out (the trick's winner). */
  pop = 0;
  popTarget = 0;
  /** A refused click shakes the card until this time. */
  shakeUntil = 0;
  /** Whether the card lies in the trick in the middle (see Placement.inTrick): its lift is then toward the viewer. */
  inTrick = false;
  /** How much of the lift is toward the viewer, 0 to 1: it turns over the card's move into the trick, so nothing jumps. */
  eye = 0;
  eyeFrom = 0;
  /** Where a celebration has moved the card from its place, and how much it has swelled (see effects.ts). */
  readonly fxOffset = new THREE.Vector3();
  fxScale = 0;
  /** The outline and the label of a card marked out in a review (see markers.ts); null on every other card. */
  ring: THREE.Mesh | null = null;
  glow: THREE.Mesh | null = null;
  label: HTMLElement | null = null;
  readonly card: Card;

  constructor(card: Card, geometry: THREE.PlaneGeometry, backMat: THREE.Material, anisotropy: number) {
    this.card = card;
    const texture = new THREE.CanvasTexture(drawCardFace(card));
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = anisotropy;
    this.frontMat = new THREE.MeshStandardMaterial({ map: texture, alphaTest: 0.5, roughness: 0.55 });
    this.front = new THREE.Mesh(geometry, this.frontMat);
    this.front.userData.key = cardKey(card);
    this.front.castShadow = true;
    const back = new THREE.Mesh(geometry, backMat);
    back.rotation.y = Math.PI;
    back.castShadow = true;
    this.group.add(this.front, back);
  }
}

const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

export interface SyncOptions {
  /** Milliseconds per move. */
  readonly duration?: number;
  /** Extra start delay per card, in milliseconds. */
  readonly delays?: ReadonlyMap<string, number>;
  /** Jump straight to the placements. */
  readonly instant?: boolean;
}

/** What a tall phone changes about the view, at full strength (see resize). */
const TALL_ZOOM = 1.6;
const TALL_TILT = 0.13;
const TALL_LIFT = 1.3;

/** A lift or swell this close to its target (in table units; a card is 0.72 wide) is drawn as there. */
const AT_REST = 1e-4;

/** How far a card picked ahead of your turn stands out of the hand. */
const QUEUED_LIFT = 0.3;

export class Table3D {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(40, 1, 0.1, 100);
  private readonly cards = new Map<string, CardObject>();
  private readonly raycaster = new THREE.Raycaster();
  private interactive: ReadonlySet<string> = new Set();
  private onPick: ((key: string) => void) | null = null;
  private benched: ReadonlySet<string> = new Set();
  private hovered: string | null = null;
  private queued: string | null = null;
  /** Cards that do something when clicked without being playable (the won tricks); they get a pointer cursor. */
  private peekable: ReadonlySet<string> = new Set();
  /** Speeds animations up (or to zero with reduced motion). */
  speed = 1;
  /** How much the view is a tall phone's: 0 on desktop and landscape, up to 1 (see resize). */
  private tall = 0;
  /** How much the view is a short, wide phone's: 0 on desktop, up to 1. */
  private short = 0;
  /** CSS pixels to a table unit at the middle of the table (a card is 0.72 units wide). */
  private pixelsPerUnit = 100;
  /** Called after every resize so overlays can reposition. */
  onResize: (() => void) | null = null;
  /** Called with the card under a click that didn't pick a playable card. */
  onCardClick: ((key: string) => void) | null = null;
  /** Called when the table is turned to another seat's chair, so the name tags can follow. */
  onTurn: (() => void) | null = null;
  /** The seat drawn at the bottom of the table: yours, except while another seat's moves are reviewed. */
  private bottomSeat: Seat = 0;
  /** Whether every hand lies face up (replay, the review's "Show all hands"): the name tags make room. */
  private revealed = false;
  /** Whether a frame is already on its way (see invalidate). */
  private frameQueued = false;
  /** How many frames have been drawn: a table at rest stops counting (a check for anything that should not keep it awake). */
  draws = 0;
  /** The short effects of the game's big moments (see moments.ts); `playFx` starts the frames they need. */
  readonly fx: TableFx;
  /** Where the camera stands when no effect is moving it. */
  private readonly cameraHome = new THREE.Vector3();
  /** The card a hidden hand button has the keyboard's focus on (see ui/tableText.ts): lifted like one under the pointer. */
  private focused: string | null = null;
  /** Called when the playable cards change, so the hand's text can follow. */
  onInteractive: (() => void) | null = null;

  constructor(private readonly canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;

    this.fx = this.buildRoom();
    const anisotropy = this.renderer.capabilities.getMaxAnisotropy();
    const geometry = new THREE.PlaneGeometry(CARD_W, CARD_H);
    const backTexture = new THREE.CanvasTexture(drawCardBack());
    backTexture.colorSpace = THREE.SRGBColorSpace;
    backTexture.anisotropy = anisotropy;
    const backMat = new THREE.MeshStandardMaterial({ map: backTexture, alphaTest: 0.5, roughness: 0.6 });
    for (const card of createDeck()) {
      const obj = new CardObject(card, geometry, backMat, anisotropy);
      obj.group.position.set(0, -5, 0);
      obj.group.visible = false; // until first placed
      this.cards.set(cardKey(card), obj);
      this.scene.add(obj.group);
    }

    window.addEventListener("resize", () => this.resize());
    // Saved to a phone's home screen the page can come to its height without a word (the window's "resize" never comes).
    if (typeof ResizeObserver !== "undefined") {
      new ResizeObserver(() => {
        const [w, h] = [canvas.clientWidth, canvas.clientHeight];
        // Without its stylesheet, should that not arrive, a canvas is as large as its picture: fitted to itself it would grow for ever.
        if (w === canvas.width && h === canvas.height) return;
        if (w !== this.sized.width || h !== this.sized.height) this.resize();
      }).observe(canvas);
    }
    canvas.addEventListener("pointermove", (e) => this.pointerMove(e));
    canvas.addEventListener("pointerleave", () => this.setHover(null));
    canvas.addEventListener("click", (e) => this.click(e));
    // A restored WebGL context comes back blank, and a tab brought back may have dropped its picture.
    canvas.addEventListener("webglcontextrestored", () => this.invalidate());
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) this.invalidate();
    });
    this.resize();
  }

  /**
   * Asks for a frame. The table is only drawn when something on it has changed: while cards move,
   * lift or shake a frame follows each frame, and once everything is at rest nothing runs at all
   * (a table sitting idle through your turn costs no GPU time, which is most of a phone's battery).
   * Everything that changes what is on screen ends up here.
   */
  invalidate(): void {
    if (this.frameQueued) return;
    this.frameQueued = true;
    requestAnimationFrame((t) => this.frame(t));
  }

  /**
   * Draws at once instead of at the next frame: for a resize made while a frame is already being put
   * together (the panel under a puzzle growing, see ui/spotFit.ts), which would otherwise show the
   * canvas it has just cleared for one frame.
   */
  drawNow(): void {
    this.frame(performance.now());
  }

  private buildRoom(): TableFx {
    const felt = new THREE.CanvasTexture(feltCanvas());
    felt.colorSpace = THREE.SRGBColorSpace;
    felt.wrapS = felt.wrapT = THREE.RepeatWrapping;
    felt.repeat.set(3, 3);
    const top = new THREE.Mesh(
      new THREE.CylinderGeometry(5.2, 5.2, 0.2, 96),
      new THREE.MeshStandardMaterial({ map: felt, color: 0x2f7a52, roughness: 0.95 }),
    );
    top.position.y = -0.1;
    top.receiveShadow = true;
    const rim = new THREE.Mesh(
      new THREE.TorusGeometry(5.35, 0.24, 24, 128),
      new THREE.MeshStandardMaterial({ color: 0x5a3520, roughness: 0.45, metalness: 0.05 }),
    );
    rim.rotation.x = Math.PI / 2;
    rim.position.y = -0.02;
    rim.receiveShadow = true;
    const base = new THREE.Mesh(
      new THREE.CylinderGeometry(5.3, 4.6, 0.9, 96),
      new THREE.MeshStandardMaterial({ color: 0x3b2416, roughness: 0.6 }),
    );
    base.position.y = -0.65;
    this.scene.add(top, rim, base);

    const sky = new THREE.HemisphereLight(0xfff1dc, 0x101010, 0.9);
    this.scene.add(sky);
    // Soft fill from the player's side so your own cards aren't in shadow.
    const fill = new THREE.DirectionalLight(0xfff6ea, 0.8);
    fill.position.set(0, 6, 12);
    this.scene.add(fill);
    const lamp = new THREE.SpotLight(0xfff4e2, 260, 0, 0.62, 0.55, 2);
    lamp.position.set(0.5, 11, 2.5);
    lamp.target.position.set(0, 0, 0.6);
    lamp.castShadow = true;
    lamp.shadow.mapSize.set(2048, 2048);
    lamp.shadow.bias = -0.0004;
    lamp.shadow.radius = 4;
    this.scene.add(lamp, lamp.target);
    return new TableFx(this.scene, lamp, fill, sky);
  }

  /** The canvas's size when the view was last fitted to it, and how many pixels your hand is raised at that size. */
  private sized = { width: 0, height: 0 };
  private lift = 0;

  resize(): void {
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    // Off the page for another screen (the simple page) it has no size: it keeps the one it had, to come back to.
    if (w === 0 || h === 0) return;
    this.sized = { width: w, height: h };
    this.renderer.setSize(w, h, false);
    const aspect = w / h;
    // Held upright, your hand stays above the bar phones without a home button have along the bottom.
    this.lift = aspect < 1 ? parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--safe-bottom")) || 0 : 0;
    this.camera.aspect = aspect;
    this.camera.fov = 40;
    // Fit the table's width; look down more steeply on tall, narrow screens.
    const tan = Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
    // On a phone held upright (0 at 3:4 and wider, 1 at 1:2 and narrower) come in closer, so the
    // rim runs off the sides and the cards get the width, and look from higher up, which uses the height.
    const tall = THREE.MathUtils.clamp((0.75 - aspect) / 0.25, 0, 1);
    this.tall = tall;
    this.short = aspect > 1.5 ? THREE.MathUtils.clamp((540 - h) / 150, 0, 1) : 0;
    const dist = Math.max(10.9, (5.9 - TALL_ZOOM * tall) / (tan * aspect));
    const elevation = aspect < 1 ? 1.12 + TALL_TILT * tall : 0.88;
    // Aiming nearer than the center lifts the table toward the top of the screen, clear of your hand.
    const aim = 0.75 + TALL_LIFT * tall;
    this.pixelsPerUnit = h / (2 * dist * tan);
    this.cameraHome.set(0, dist * Math.sin(elevation), dist * Math.cos(elevation) + aim);
    this.camera.position.copy(this.cameraHome);
    this.camera.lookAt(0, 0, aim);
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld();
    this.invalidate();
    this.onResize?.();
  }

  /**
   * How much the table is drawn small, 0 to 1: 0 while a card laid out to be read at its usual size
   * (see revealedHands) comes out some 65 pixels wide or more, 1 where it would take the largest size to get there.
   */
  private get small(): number {
    return THREE.MathUtils.clamp((65 / (this.pixelsPerUnit * CARD_W) - 1.45) / 0.55, 0, 1);
  }

  /** A frame near the bottom of the view, facing you, for your own hand. */
  handFrame(): HandFrame {
    const cam = this.camera;
    const tan = Math.tan(THREE.MathUtils.degToRad(cam.fov / 2));
    const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(cam.quaternion);
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(cam.quaternion);
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(cam.quaternion);
    // Close enough for big cards, far enough that five cards fit across...
    // (closer still on a phone held sideways, where the screen is short and the cards would be tiny)
    let dist = Math.max(8.3 - 1.9 * this.short, 3.8 / (2 * tan * cam.aspect));
    // ...but never so far that the hand sinks into the table (wide, short screens).
    // The frame's height falls linearly with distance: y(d) = base + d * slope.
    // (From where the camera stands at rest: an effect may have it leaning in a little just now.)
    const home = this.cameraHome;
    const base = home.y + 0.62 * up.y;
    const slope = forward.y - tan * up.y;
    if (slope < 0) dist = Math.min(dist, (0.85 - base) / slope);
    const halfHeight = dist * tan;
    const center = home.clone().add(forward.clone().multiplyScalar(dist)).add(up.clone().multiplyScalar(-(halfHeight - 0.62 - (2 * halfHeight * this.lift) / Math.max(1, this.sized.height))));
    const tilt = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -0.22);
    // Small screens get bigger cards in the middle of the table.
    const tableScale = 1.7 + 0.25 * Math.max(this.tall, this.short);
    return { center, quaternion: cam.quaternion.clone().multiply(tilt), right, up, toward: forward.negate(), tableScale, tall: this.tall, small: this.small };
  }

  /** Screen y (CSS pixels) of the top edge of your hand. */
  handTop(): number {
    const f = this.handFrame();
    return this.project(f.center.clone().add(f.up.clone().multiplyScalar(CARD_H / 2))).y;
  }

  /** How near the viewer (z, on the felt in the middle) a screen y is: the other way round from project. */
  depthAt(y: number): number {
    this.camera.updateMatrixWorld();
    const eye = this.camera.position;
    const ray = new THREE.Vector3(0, 1 - (2 * y) / this.canvas.clientHeight, 0.5).unproject(this.camera).sub(eye);
    return ray.y >= 0 ? -Infinity : eye.z - (ray.z * eye.y) / ray.y;
  }

  /** Screen position (CSS pixels) of a point on the table. */
  project(point: THREE.Vector3): { x: number; y: number } {
    this.camera.updateMatrixWorld();
    const v = point.clone().project(this.camera);
    return { x: ((v.x + 1) / 2) * this.canvas.clientWidth, y: ((1 - v.y) / 2) * this.canvas.clientHeight };
  }

  get bottom(): Seat {
    return this.bottomSeat;
  }

  /**
   * Turns the table so that `seat` sits at the bottom (the review looking at another seat's moves).
   * The cards go where the layout puts them (see turnedState); this is where the name tags and bid bubbles go.
   */
  setBottom(seat: Seat): void {
    if (seat === this.bottomSeat) return;
    this.bottomSeat = seat;
    this.onTurn?.();
    this.invalidate();
  }

  /**
   * Says whether every hand lies face up. West's and East's are then large columns where their name
   * tags usually sit, so the tags (and the bid bubbles with them) move to the columns' ends.
   */
  setRevealed(on: boolean): void {
    if (on === this.revealed) return;
    this.revealed = on;
    this.onTurn?.();
    this.invalidate();
  }

  /** A seat's place at the table as drawn: 0 at the bottom, 1 on the left, 2 across, 3 on the right. */
  placeOf(seat: Seat): Seat {
    return ((seat - this.bottomSeat + 4) % 4) as Seat;
  }

  /**
   * Whether your name tag sits above your hand instead of beside it: on a phone held upright, and in any
   * other upright view (a tablet, a narrow window) where the tag at its widest ("You", the dealer chip,
   * the suit called, "Your discard") would have to lie over your cards.
   */
  get nameAbove(): boolean {
    if (this.tall > 0.5) return true;
    // (A wide view as narrow as a phone's review pane, wider than it is tall by a little, is in the same case.)
    if (this.camera.aspect >= 1 && this.canvas.clientWidth >= 560) return false;
    const f = this.handFrame();
    return this.project(f.center.clone().add(f.right.clone().multiplyScalar(-1.75))).x < 240;
  }

  /**
   * Whether a label at the rim would be pushed in over the cards: the view is a phone's, or as small as a
   * phone's review, or the rim at West's and East's seats is off the screen (or too near its edge for a tag).
   */
  private get cramped(): boolean {
    if (this.tall > 0.5 || (this.camera.aspect < 1.2 && this.canvas.clientWidth < 560)) return true;
    return this.project(new THREE.Vector3(-4.55, 0.2, 0)).x < 56;
  }

  /** Where a seat's name label should go. */
  seatAnchor(who: Seat): THREE.Vector3 {
    const seat = this.placeOf(who);
    // Cramped, West and East are named beside their cards, away from their trick piles.
    const cramped = this.cramped;
    if (seat === 0) {
      const f = this.handFrame();
      // Your label sits beside your hand rather than under it; above it where there is no room beside.
      if (this.nameAbove) {
        // Wholly above the cards: the tag grows with its chips ("You", the dealer's D, the suit called,
        // "Your discard") and is kept on the screen, which brings it in over the hand's first cards.
        const at = f.center.clone();
        const perUnit = Math.abs(this.project(at.clone().add(f.up)).y - this.project(at).y);
        const lift = CARD_H / 2 + 20 / Math.max(1, perUnit);
        return at.add(f.right.clone().multiplyScalar(-1.25)).add(f.up.clone().multiplyScalar(Math.max(0.86, lift)));
      }
      return f.center.clone().add(f.right.clone().multiplyScalar(-2.4)).add(f.up.clone().multiplyScalar(-0.25));
    }
    if (this.revealed && seat !== 2) {
      // Face up, West's and East's columns fill their sides: West is named past the far end of theirs, East
      // past the near end (each away from where their tricks pile up).
      const r = revealedHands({ tall: this.tall, small: this.small });
      const side = seat === 1 ? -1 : 1;
      // The tag is so many pixels high whatever the table's size: clear of the cards by that much.
      return new THREE.Vector3(side * (r.sideX + 0.1), 0.2, side * (r.sideHalf + 0.1 + 28 / this.pixelsPerUnit));
    }
    if (cramped && seat !== 2) return new THREE.Vector3(seat === 1 ? -3.5 : 3.5, 0.2, seat === 1 ? -1.7 : 1.7);
    // Partner's label moves out to the rim there, clear of their cards.
    const p = seatDir(seat).clone().multiplyScalar(cramped ? 4.8 : 4.55);
    p.y = 0.2;
    return p;
  }

  /**
   * Where a seat's bid bubble should go when the view is too tight for it to hang under the name
   * (it would cover the seat's cards): just inside their cards, toward the middle. Null where there is room.
   */
  bubbleAnchor(who: Seat): THREE.Vector3 | null {
    const seat = this.placeOf(who);
    // Face up, West's and East's bubbles hang on their name tags, past the ends of their cards (see bubbleAbove),
    // and partner's goes beside their name: just inside their cards is where the face-up row now lies.
    if (this.revealed && seat !== 0) return null;
    if (!this.cramped || seat === 0) return null;
    // (Partner's a little further in than the others': their cards come nearer the middle in so small a view.)
    const p = seatDir(seat).clone().multiplyScalar(seat === 2 ? 1.75 : 2.2);
    p.y = 0.2;
    return p;
  }

  /** Whether a seat's bid bubble goes above its name tag instead of under it: West's, whose face-up cards start just below the tag. */
  bubbleAbove(who: Seat): boolean {
    return this.revealed && this.placeOf(who) === 1;
  }

  /** Moves cards to their placements; resolves when the animation finishes. */
  sync(placements: ReadonlyMap<string, Placement>, options: SyncOptions = {}): Promise<void> {
    const duration = (options.duration ?? 420) * this.speed;
    const now = performance.now();
    let end = now;
    for (const [key, target] of placements) {
      const obj = this.cards.get(key)!;
      const delay = (options.delays?.get(key) ?? 0) * this.speed;
      const scale = target.scale ?? 1;
      obj.inTrick = target.inTrick === true;
      obj.eyeFrom = obj.eye;
      if (options.instant || duration === 0 || !obj.group.visible) {
        obj.group.visible = true;
        obj.tween = null;
        obj.basePos.copy(target.position);
        obj.baseQuat.copy(target.quaternion);
        obj.baseScale = scale;
        continue;
      }
      // Where the card is heading: the end of a move still under way, else where it lies. (A card told to go
      // back where it still is, before its move away has begun to show, must have that move called off.)
      const tw = obj.tween;
      const atP = tw ? tw.toP : obj.basePos;
      const atQ = tw ? tw.toQ : obj.baseQuat;
      const atS = tw ? tw.toS : obj.baseScale;
      const moved = atP.distanceTo(target.position) > 1e-3 || atQ.angleTo(target.quaternion) > 1e-3 || Math.abs(atS - scale) > 1e-3;
      if (!moved) {
        // Already on its way there: the caller still waits for it to arrive.
        if (tw) end = Math.max(end, tw.start + tw.duration);
        continue;
      }
      obj.tween = {
        fromP: obj.basePos.clone(),
        fromQ: obj.baseQuat.clone(),
        toP: target.position.clone(),
        toQ: target.quaternion.clone(),
        fromS: obj.baseScale,
        toS: scale,
        start: now + delay,
        duration,
        arc: Math.min(0.5, obj.basePos.distanceTo(target.position) * 0.08),
      };
      end = Math.max(end, now + delay + duration);
    }
    this.invalidate();
    return new Promise((resolve) => setTimeout(resolve, end - now));
  }

  /** Which cards can be clicked, and what happens when one is. Dims the rest of `hand`. */
  setInteractive(keys: ReadonlySet<string>, onPick: ((key: string) => void) | null, dimOthersIn: readonly string[] = []): void {
    this.interactive = keys;
    this.onPick = onPick;
    for (const [key, obj] of this.cards) {
      const dim = dimOthersIn.includes(key) && !keys.has(key);
      obj.frontMat.color.setHex(this.benched.has(key) ? 0x5c5c5c : dim ? 0x8a8a8a : 0xffffff);
    }
    if (this.hovered && !keys.has(this.hovered)) this.setHover(null);
    this.invalidate();
    this.onInteractive?.();
  }

  /** Whether a card is being chosen just now, and whether this one may be. */
  get choosing(): boolean {
    return this.interactive.size > 0;
  }

  playable(key: string): boolean {
    return this.interactive.has(key);
  }

  /** Does what a click on that card would: plays it if it may be played, else tells whoever listens for other clicks. */
  activate(key: string): void {
    if (this.interactive.has(key) && this.onPick) this.onPick(key);
    else this.onCardClick?.(key);
  }

  /** Lifts the card that has the keyboard's focus, as the pointer would; null puts it back. */
  setFocused(key: string | null): void {
    if (this.focused === key) return;
    const old = this.focused ? this.cards.get(this.focused) : null;
    if (old && this.hovered !== this.focused) old.liftTarget = this.focused === this.queued ? QUEUED_LIFT : 0;
    this.focused = key;
    const now = key ? this.cards.get(key) : null;
    if (now) now.liftTarget = 0.22;
    this.invalidate();
  }

  /** The cards an effect may move, for those of the keys that are on the table. */
  fxCards(keys: readonly string[]): FxCard[] {
    return keys.flatMap((key) => this.cards.get(key) ?? []);
  }

  /** Starts effects (see effects.ts): `build` is given the clock they run on, and the frames they need follow. */
  playFx(build: (fx: TableFx, now: number) => void): void {
    build(this.fx, performance.now());
    this.invalidate();
  }

  /** Ends any effects under way, faded out over `fade` milliseconds. */
  stopFx(fade = 0): void {
    this.fx.stop(performance.now(), fade);
    this.invalidate();
  }

  /** The middle of where some cards lie (a pile of won tricks), or null for none. */
  middleOf(keys: readonly string[]): THREE.Vector3 | null {
    const cards = keys.flatMap((key) => this.cards.get(key) ?? []);
    if (cards.length === 0) return null;
    const at = new THREE.Vector3();
    for (const card of cards) at.add(card.tween ? card.tween.toP : card.basePos);
    return at.multiplyScalar(1 / cards.length);
  }

  /** The labels of the marked cards, over the canvas. */
  private marks: HTMLElement | null = null;

  /**
   * Review markers: the given cards get an outline in their mark's colour, a
   * label on their top edge and a lift, their faces left in their own
   * colours (see markers.ts). `dim` cards (the rest of the hand the marked
   * ones are in) are drawn a little darker while there are marks. Every
   * other card goes back to normal; an empty map clears everything.
   */
  setMarkers(markers: ReadonlyMap<string, CardMarker>, dim: readonly string[] = []): void {
    if (!this.marks) {
      this.marks = document.createElement("div");
      this.marks.className = "card-marks";
      this.canvas.insertAdjacentElement("afterend", this.marks);
    }
    const dimmed = markers.size > 0 ? new Set(dim) : new Set<string>();
    for (const [key, obj] of this.cards) {
      const marker = markers.get(key);
      for (const mesh of [obj.ring, obj.glow]) {
        if (!mesh) continue;
        obj.group.remove(mesh);
        (mesh.material as THREE.Material).dispose();
      }
      obj.ring = obj.glow = null;
      obj.label?.remove();
      obj.label = null;
      obj.frontMat.color.setHex(marker === undefined && dimmed.has(key) ? 0xb4b4b4 : 0xffffff);
      obj.frontMat.emissive.setHex(0x000000);
      obj.frontMat.emissiveIntensity = 0;
      obj.liftTarget = marker === undefined ? 0 : marker.thin ? 0.12 : 0.3;
      if (!marker) continue;
      obj.ring = ringMesh(marker);
      obj.group.add(obj.ring);
      obj.glow = glowMesh(marker);
      if (obj.glow) obj.group.add(obj.glow);
      if (marker.label) {
        obj.label = labelFor(marker);
        this.marks.append(obj.label);
      }
    }
    this.invalidate();
  }

  /** The marks as plain colours, for callers that have nothing to say about a card but its colour. */
  setHighlights(highlights: ReadonlyMap<string, number>): void {
    this.setMarkers(new Map([...highlights].map(([key, color]) => [key, { color }])));
  }

  private readonly edge = new THREE.Vector3();
  private readonly side = new THREE.Vector3();

  private nudged = 0;

  /** The name beside the bottom hand gives way to a marked card standing up out of it, whose corner it would cover. */
  private nudgeName(cards: readonly { left: number; top: number }[]): void {
    if (cards.length === 0 && this.nudged === 0) return;
    const tag = document.querySelector<HTMLElement>('.seat[data-place="0"]');
    if (!tag) return;
    const r = tag.getBoundingClientRect();
    const scale = tag.offsetWidth > 0 ? r.width / tag.offsetWidth : 1;
    const [left, right] = [r.left - this.nudged * scale, r.right - this.nudged * scale];
    let by = 0;
    for (const c of cards) if (c.left > left && c.left < right + 6 && r.bottom > c.top) by = Math.min(by, c.left - 6 - right);
    by = Math.max(by, Math.min(0, 6 - left)) / scale;
    if (Math.abs(by - this.nudged) < 0.5) return;
    this.nudged = by;
    tag.style.translate = by === 0 ? "" : `${by}px 0`;
  }

  /** Sets every label on its card's top edge as the card is drawn now. */
  private placeMarks(): void {
    if (!this.marks || this.marks.childElementCount === 0) return this.nudgeName([]);
    const places: LabelPlace[] = [];
    for (const obj of this.cards.values()) {
      if (!obj.label) continue;
      obj.label.hidden = !obj.group.visible;
      if (!obj.group.visible) continue;
      const half = (CARD_H / 2) * obj.group.scale.y;
      const top = this.project(this.edge.set(0, half, 0).applyQuaternion(obj.group.quaternion).add(obj.group.position));
      const left = this.project(this.side.set(-(CARD_W / 2) * obj.group.scale.x, half, 0).applyQuaternion(obj.group.quaternion).add(obj.group.position));
      // The highest point of a card leaning in the fan is a corner, not the middle of its edge: the label clears that.
      const right = { x: 2 * top.x - left.x, y: 2 * top.y - left.y };
      places.push({ label: obj.label, x: top.x, y: Math.min(top.y, left.y, right.y), width: Math.abs(right.x - left.x) });
    }
    // The labels' layer lies exactly over the canvas, wherever a panel has left it.
    const box = this.canvas.getBoundingClientRect();
    Object.assign(this.marks.style, { left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px` });
    this.nudgeName(places.map((p) => ({ left: box.left + p.x - p.width / 2, top: box.top + p.y })));
    const tags = [...document.querySelectorAll<HTMLElement>(".seat-name")].flatMap((name) => {
      const r = name.parentElement!.getBoundingClientRect();
      return r.width > 0 ? [{ left: r.left - box.left, top: r.top - box.top, w: r.width, h: r.height }] : [];
    });
    placeLabels(places, { width: box.width, height: box.height }, tags);
  }

  /** Calls out cards (the trick's winner) with a warm glow and a slight swell; an empty list clears it. */
  setGlow(keys: readonly string[]): void {
    for (const [key, obj] of this.cards) {
      const on = keys.includes(key);
      obj.frontMat.emissive.setHex(on ? 0xe0b552 : 0x000000);
      obj.frontMat.emissiveIntensity = on ? 0.22 : 0;
      obj.popTarget = on ? 0.1 : 0;
    }
    this.invalidate();
  }

  /** Cards out of the hand being played (yours while your partner goes alone): darkened until an empty set clears them. */
  setBenched(keys: ReadonlySet<string>): void {
    for (const [key, obj] of this.cards) {
      if (keys.has(key)) obj.frontMat.color.setHex(0x5c5c5c);
      else if (this.benched.has(key)) obj.frontMat.color.setHex(0xffffff);
    }
    this.benched = keys;
    this.invalidate();
  }

  /** The card picked ahead of your turn stays lifted until it is played or taken back; null clears it. */
  setQueued(key: string | null): void {
    if (this.queued === key) return;
    const old = this.queued ? this.cards.get(this.queued) : null;
    if (old && this.hovered !== this.queued) old.liftTarget = this.queued === this.focused ? 0.22 : 0;
    this.queued = key;
    const now = key ? this.cards.get(key) : null;
    if (now) now.liftTarget = QUEUED_LIFT;
    this.invalidate();
  }

  setPeekable(keys: ReadonlySet<string>): void {
    this.peekable = keys;
  }

  /** A quick side-to-side shake: "you can't play that". */
  shake(key: string): void {
    const obj = this.cards.get(key);
    if (obj) obj.shakeUntil = performance.now() + 380;
    this.invalidate();
  }

  /** Redraws the card faces, after the deck's colors change. */
  redrawFaces(): void {
    for (const obj of this.cards.values()) {
      const old = obj.frontMat.map!;
      const texture = new THREE.CanvasTexture(drawCardFace(obj.card));
      texture.colorSpace = old.colorSpace;
      texture.anisotropy = old.anisotropy;
      obj.frontMat.map = texture;
      old.dispose();
    }
    this.invalidate();
  }

  private ray(e: MouseEvent): void {
    const rect = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
  }

  /** The card of any kind under the pointer, nearest first. */
  private cardAt(e: MouseEvent): string | null {
    this.ray(e);
    const groups = [...this.cards.values()].filter((o) => o.group.visible).map((o) => o.group);
    const hit = this.raycaster.intersectObjects(groups, true)[0];
    if (!hit) return null;
    for (const [key, obj] of this.cards) if (obj.group === hit.object.parent) return key;
    return null;
  }

  private pickAt(e: MouseEvent): string | null {
    if (this.interactive.size === 0) return null;
    this.ray(e);
    const fronts = [...this.interactive].map((k) => this.cards.get(k)!.front);
    const hit = this.raycaster.intersectObjects(fronts, false)[0];
    return hit ? (hit.object.userData.key as string) : null;
  }

  private pointerMove(e: PointerEvent): void {
    if (e.pointerType === "touch") return;
    const key = this.pickAt(e);
    this.setHover(key);
    if (!key && this.peekable.size > 0) {
      const under = this.cardAt(e);
      this.canvas.style.cursor = under !== null && this.peekable.has(under) ? "pointer" : "default";
    }
  }

  private click(e: MouseEvent): void {
    const key = this.pickAt(e);
    if (key && this.onPick) {
      this.onPick(key);
      return;
    }
    const other = this.onCardClick ? this.cardAt(e) : null;
    if (other) this.onCardClick!(other);
  }

  private setHover(key: string | null): void {
    if (this.hovered === key) {
      if (!key) this.canvas.style.cursor = "default";
      return;
    }
    if (this.hovered) this.cards.get(this.hovered)!.liftTarget = this.hovered === this.queued ? QUEUED_LIFT : this.hovered === this.focused ? 0.22 : 0;
    this.hovered = key;
    if (key) this.cards.get(key)!.liftTarget = 0.22;
    this.canvas.style.cursor = key ? "pointer" : "default";
    this.invalidate();
  }

  private readonly up = new THREE.Vector3();
  private readonly forward = new THREE.Vector3();

  private frame(now: number): void {
    this.frameQueued = false;
    /** Whether anything is still on its way somewhere, so another frame has to follow this one. */
    let moving = this.fx.update(now);
    // An effect may lean the camera in along its line of sight; at rest it stands at home.
    if (this.fx.dolly !== 0) this.camera.position.copy(this.cameraHome).addScaledVector(this.camera.getWorldDirection(this.forward), this.fx.dolly);
    else this.camera.position.copy(this.cameraHome);
    for (const obj of this.cards.values()) {
      const tw = obj.tween;
      if (tw && now >= tw.start) {
        const t = Math.min(1, (now - tw.start) / tw.duration);
        const e = easeInOut(t);
        obj.basePos.lerpVectors(tw.fromP, tw.toP, e);
        obj.basePos.y += Math.sin(Math.PI * t) * tw.arc;
        obj.baseQuat.slerpQuaternions(tw.fromQ, tw.toQ, e);
        obj.baseScale = tw.fromS + (tw.toS - tw.fromS) * e;
        obj.eye = obj.eyeFrom + ((obj.inTrick ? 1 : 0) - obj.eyeFrom) * e;
        if (t >= 1) {
          obj.basePos.copy(tw.toP);
          obj.baseQuat.copy(tw.toQ);
          obj.baseScale = tw.toS;
          obj.tween = null;
        }
      }
      // The lift and the swell ease toward their targets and are set there once the rest is too small to see.
      obj.lift = Math.abs(obj.liftTarget - obj.lift) < AT_REST ? obj.liftTarget : obj.lift + (obj.liftTarget - obj.lift) * 0.25;
      obj.pop = Math.abs(obj.popTarget - obj.pop) < AT_REST ? obj.popTarget : obj.pop + (obj.popTarget - obj.pop) * 0.2;
      // A tween that has not started yet (a card later in the deal) still needs the frames up to its start.
      if (obj.tween || obj.lift !== obj.liftTarget || obj.pop !== obj.popTarget || now < obj.shakeUntil) moving = true;
      const shake = now < obj.shakeUntil ? Math.sin((obj.shakeUntil - now) / 22) * 0.05 * ((obj.shakeUntil - now) / 380) : 0;
      if (!obj.tween) obj.eye = obj.inTrick ? 1 : 0;
      this.up.set(shake, obj.lift * (1 - obj.eye), 0).applyQuaternion(obj.baseQuat);
      // In the trick a lift is off the felt, straight toward the eye: the card stays where it is on the screen, clear of its neighbours.
      if (obj.eye > 0) this.up.addScaledVector(this.forward.copy(this.cameraHome).sub(obj.basePos).normalize(), obj.lift * obj.eye);
      obj.group.scale.setScalar(obj.baseScale * (1 + obj.pop + obj.fxScale));
      obj.group.position.copy(obj.basePos).add(this.up).add(obj.fxOffset);
      const onTable = obj.basePos.y < 0.6;
      if (obj.glow) obj.glow.position.z = glowDepth(onTable);
      if (obj.front.castShadow !== onTable) obj.group.traverse((m) => (m.castShadow = onTable));
      obj.group.quaternion.copy(obj.baseQuat);
    }
    this.renderer.render(this.scene, this.camera);
    this.draws++;
    this.placeMarks();
    if (moving) this.invalidate();
  }
}

/** A subtle fabric texture for the felt. */
function feltCanvas(): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = c.height = 256;
  const ctx = c.getContext("2d")!;
  const img = ctx.createImageData(256, 256);
  for (let i = 0; i < img.data.length; i += 4) {
    const n = 215 + Math.random() * 40;
    img.data[i] = img.data[i + 1] = img.data[i + 2] = n;
    img.data[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return c;
}
