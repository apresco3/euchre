import * as THREE from "three";
import { type Card, cardKey, createDeck } from "../engine/cards";
import type { Seat } from "../engine/hand";
import { drawCardBack, drawCardFace } from "./cardArt";
import { CARD_H, CARD_W, type HandFrame, type Placement, seatDir } from "./layout";

/** The 3D table: renders the felt and cards, animates moves, and reports card clicks. */

interface Tween {
  readonly fromP: THREE.Vector3;
  readonly fromQ: THREE.Quaternion;
  readonly toP: THREE.Vector3;
  readonly toQ: THREE.Quaternion;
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
  tween: Tween | null = null;
  lift = 0;
  liftTarget = 0;

  constructor(card: Card, geometry: THREE.PlaneGeometry, backMat: THREE.Material, anisotropy: number) {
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

export class Table3D {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(40, 1, 0.1, 100);
  private readonly cards = new Map<string, CardObject>();
  private readonly raycaster = new THREE.Raycaster();
  private interactive: ReadonlySet<string> = new Set();
  private onPick: ((key: string) => void) | null = null;
  private hovered: string | null = null;
  /** Speeds animations up (or to zero with reduced motion). */
  speed = 1;
  /** How much the view is a tall phone's: 0 on desktop and landscape, up to 1 (see resize). */
  private tall = 0;
  /** Called after every resize so overlays can reposition. */
  onResize: (() => void) | null = null;

  constructor(private readonly canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;

    this.buildRoom();
    const anisotropy = this.renderer.capabilities.getMaxAnisotropy();
    const geometry = new THREE.PlaneGeometry(CARD_W, CARD_H);
    const backTexture = new THREE.CanvasTexture(drawCardBack());
    backTexture.colorSpace = THREE.SRGBColorSpace;
    backTexture.anisotropy = anisotropy;
    const backMat = new THREE.MeshStandardMaterial({ map: backTexture, alphaTest: 0.5, roughness: 0.6 });
    for (const card of createDeck()) {
      const obj = new CardObject(card, geometry, backMat, anisotropy);
      obj.group.position.set(0, -5, 0); // hidden below the table until placed
      this.cards.set(cardKey(card), obj);
      this.scene.add(obj.group);
    }

    window.addEventListener("resize", () => this.resize());
    canvas.addEventListener("pointermove", (e) => this.pointerMove(e));
    canvas.addEventListener("pointerleave", () => this.setHover(null));
    canvas.addEventListener("click", (e) => this.click(e));
    this.resize();
    this.renderer.setAnimationLoop((t) => this.frame(t));
  }

  private buildRoom(): void {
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

    this.scene.add(new THREE.HemisphereLight(0xfff1dc, 0x101010, 0.9));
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
  }

  resize(): void {
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    this.renderer.setSize(w, h, false);
    const aspect = w / h;
    this.camera.aspect = aspect;
    this.camera.fov = 40;
    // Fit the table's width; look down more steeply on tall, narrow screens.
    const tan = Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
    // On a phone held upright (0 at 3:4 and wider, 1 at 1:2 and narrower) come in closer, so the
    // rim runs off the sides and the cards get the width, and look from higher up, which uses the height.
    const tall = THREE.MathUtils.clamp((0.75 - aspect) / 0.25, 0, 1);
    this.tall = tall;
    const dist = Math.max(10.9, (5.9 - TALL_ZOOM * tall) / (tan * aspect));
    const elevation = aspect < 1 ? 1.12 + TALL_TILT * tall : 0.88;
    // Aiming nearer than the center lifts the table toward the top of the screen, clear of your hand.
    const aim = 0.75 + TALL_LIFT * tall;
    this.camera.position.set(0, dist * Math.sin(elevation), dist * Math.cos(elevation) + aim);
    this.camera.lookAt(0, 0, aim);
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld();
    this.onResize?.();
  }

  /** A frame near the bottom of the view, facing you, for your own hand. */
  handFrame(): HandFrame {
    const cam = this.camera;
    const tan = Math.tan(THREE.MathUtils.degToRad(cam.fov / 2));
    const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(cam.quaternion);
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(cam.quaternion);
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(cam.quaternion);
    // Close enough for big cards, far enough that five cards fit across...
    let dist = Math.max(8.8, 3.8 / (2 * tan * cam.aspect));
    // ...but never so far that the hand sinks into the table (wide, short screens).
    // The frame's height falls linearly with distance: y(d) = base + d * slope.
    const base = cam.position.y + 0.62 * up.y;
    const slope = forward.y - tan * up.y;
    if (slope < 0) dist = Math.min(dist, (0.85 - base) / slope);
    const halfHeight = dist * tan;
    const center = cam.position.clone().add(forward.clone().multiplyScalar(dist)).add(up.clone().multiplyScalar(-(halfHeight - 0.62)));
    const tilt = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -0.22);
    return { center, quaternion: cam.quaternion.clone().multiply(tilt), right, up, toward: forward.negate() };
  }

  /** Screen position (CSS pixels) of a point on the table. */
  project(point: THREE.Vector3): { x: number; y: number } {
    this.camera.updateMatrixWorld();
    const v = point.clone().project(this.camera);
    return { x: ((v.x + 1) / 2) * this.canvas.clientWidth, y: ((1 - v.y) / 2) * this.canvas.clientHeight };
  }

  /** Where a seat's name label should go. */
  seatAnchor(seat: Seat): THREE.Vector3 {
    const narrow = this.tall > 0.5;
    // Where a label at the rim would be pushed in over the cards (the rim is off screen, or the view is as
    // small as a phone's review), West and East are named beside their cards, away from their trick piles.
    const cramped = narrow || (this.camera.aspect < 1.2 && this.canvas.clientWidth < 560);
    if (seat === 0) {
      const f = this.handFrame();
      // Your label sits beside your hand rather than under it; above it where there is no room beside.
      if (narrow) return f.center.clone().add(f.right.clone().multiplyScalar(-1.25)).add(f.up.clone().multiplyScalar(0.86));
      return f.center.clone().add(f.right.clone().multiplyScalar(-2.4)).add(f.up.clone().multiplyScalar(-0.25));
    }
    if (cramped && seat !== 2) return new THREE.Vector3(seat === 1 ? -3.5 : 3.5, 0.2, seat === 1 ? -1.7 : 1.7);
    // Partner's label moves out to the rim there, clear of their cards.
    const p = seatDir(seat).clone().multiplyScalar(cramped ? 4.8 : 4.55);
    p.y = 0.2;
    return p;
  }

  /** Moves cards to their placements; resolves when the animation finishes. */
  sync(placements: ReadonlyMap<string, Placement>, options: SyncOptions = {}): Promise<void> {
    const duration = (options.duration ?? 420) * this.speed;
    const now = performance.now();
    let end = now;
    for (const [key, target] of placements) {
      const obj = this.cards.get(key)!;
      const delay = (options.delays?.get(key) ?? 0) * this.speed;
      if (options.instant || duration === 0) {
        obj.tween = null;
        obj.basePos.copy(target.position);
        obj.baseQuat.copy(target.quaternion);
        continue;
      }
      const moved = obj.basePos.distanceTo(target.position) > 1e-3 || obj.baseQuat.angleTo(target.quaternion) > 1e-3;
      if (!moved) continue;
      obj.tween = {
        fromP: obj.basePos.clone(),
        fromQ: obj.baseQuat.clone(),
        toP: target.position.clone(),
        toQ: target.quaternion.clone(),
        start: now + delay,
        duration,
        arc: Math.min(0.5, obj.basePos.distanceTo(target.position) * 0.08),
      };
      end = Math.max(end, now + delay + duration);
    }
    return new Promise((resolve) => setTimeout(resolve, end - now));
  }

  /** Which cards can be clicked, and what happens when one is. Dims the rest of `hand`. */
  setInteractive(keys: ReadonlySet<string>, onPick: ((key: string) => void) | null, dimOthersIn: readonly string[] = []): void {
    this.interactive = keys;
    this.onPick = onPick;
    for (const [key, obj] of this.cards) {
      const dim = dimOthersIn.includes(key) && !keys.has(key);
      obj.frontMat.color.setHex(dim ? 0x8a8a8a : 0xffffff);
    }
    if (this.hovered && !keys.has(this.hovered)) this.setHover(null);
  }

  /**
   * Review markers: tints the given cards with a glow color and lifts them;
   * every other card goes back to normal.
   */
  setHighlights(highlights: ReadonlyMap<string, number>): void {
    for (const [key, obj] of this.cards) {
      const color = highlights.get(key);
      obj.frontMat.color.setHex(0xffffff);
      obj.frontMat.emissive.setHex(color ?? 0x000000);
      obj.frontMat.emissiveIntensity = color === undefined ? 0 : 0.45;
      obj.liftTarget = color === undefined ? 0 : 0.2;
    }
  }

  private pickAt(e: MouseEvent): string | null {
    if (this.interactive.size === 0) return null;
    const rect = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
    const fronts = [...this.interactive].map((k) => this.cards.get(k)!.front);
    const hit = this.raycaster.intersectObjects(fronts, false)[0];
    return hit ? (hit.object.userData.key as string) : null;
  }

  private pointerMove(e: PointerEvent): void {
    if (e.pointerType === "touch") return;
    this.setHover(this.pickAt(e));
  }

  private click(e: MouseEvent): void {
    const key = this.pickAt(e);
    if (key && this.onPick) this.onPick(key);
  }

  private setHover(key: string | null): void {
    if (this.hovered === key) return;
    if (this.hovered) this.cards.get(this.hovered)!.liftTarget = 0;
    this.hovered = key;
    if (key) this.cards.get(key)!.liftTarget = 0.22;
    this.canvas.style.cursor = key ? "pointer" : "default";
  }

  private readonly up = new THREE.Vector3();

  private frame(now: number): void {
    for (const obj of this.cards.values()) {
      const tw = obj.tween;
      if (tw && now >= tw.start) {
        const t = Math.min(1, (now - tw.start) / tw.duration);
        const e = easeInOut(t);
        obj.basePos.lerpVectors(tw.fromP, tw.toP, e);
        obj.basePos.y += Math.sin(Math.PI * t) * tw.arc;
        obj.baseQuat.slerpQuaternions(tw.fromQ, tw.toQ, e);
        if (t >= 1) {
          obj.basePos.copy(tw.toP);
          obj.baseQuat.copy(tw.toQ);
          obj.tween = null;
        }
      }
      obj.lift += (obj.liftTarget - obj.lift) * 0.25;
      this.up.set(0, obj.lift, 0).applyQuaternion(obj.baseQuat);
      obj.group.position.copy(obj.basePos).add(this.up);
      const onTable = obj.basePos.y < 0.6;
      if (obj.front.castShadow !== onTable) obj.group.traverse((m) => (m.castShadow = onTable));
      obj.group.quaternion.copy(obj.baseQuat);
    }
    this.renderer.render(this.scene, this.camera);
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
