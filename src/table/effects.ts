import * as THREE from "three";

/**
 * Short effects on the table for the few big moments of a game (see moments.ts): a pool of warm light,
 * the lamp warming or dipping, cards lifting, a slight move of the camera, a light running round the rim
 * and a few motes of light.
 *
 * Nothing here runs at rest. Every effect is a track with a start and a length; while any track is alive
 * the table draws frames (Table3D.frame asks `update` each frame and goes on while it answers true), and
 * when the last one ends everything is written back to exactly what it was and the frames stop.
 * Each frame starts from the table's own values and lays the live tracks over them, so tracks can
 * overlap and be cut short without leaving anything behind.
 */

/** What an effect may move on a card: an offset and a swell over where the layout put it. */
export interface FxCard {
  readonly fxOffset: THREE.Vector3;
  fxScale: number;
}

interface Track {
  readonly start: number;
  readonly duration: number;
  /** Lays this track's part over the frame; `t` runs 0 to 1, `k` is how much of it is left after a skip (1 unless cut short). */
  apply(t: number, k: number): void;
}

const easeOut = (t: number) => 1 - (1 - t) ** 3;
const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

/** Up quickly, down slowly: 0 at both ends, 1 after `attack` of the way. */
export function swell(t: number, attack = 0.25): number {
  if (t <= 0 || t >= 1) return 0;
  return t < attack ? easeOut(t / attack) : 1 - easeInOut((t - attack) / (1 - attack));
}

/** The most motes ever in the air at once. */
const MOTES = 36;

export class TableFx {
  private tracks: Track[] = [];
  /** When a tap or key cut the effects short: they fade out over `fadeFor` from here. */
  private fadeFrom = 0;
  private fadeFor = 0;
  /** Cards an effect has moved, so they can be put back. */
  private readonly touched = new Set<FxCard>();
  /** A warm light with no shadow, dark at rest; it stays in the scene so that lighting it compiles nothing. */
  private readonly glow = new THREE.PointLight(0xffc266, 0, 9, 1.6);
  private readonly motes: THREE.Points;
  private readonly motePositions = new Float32Array(MOTES * 3);
  private readonly moteColors = new Float32Array(MOTES * 3);
  private readonly lampHome: number;
  private readonly fillHome: number;
  private readonly skyHome: number;
  /** How far along its line of sight the camera is moved in, in table units; Table3D reads it each frame. */
  dolly = 0;

  constructor(
    scene: THREE.Scene,
    private readonly lamp: THREE.SpotLight,
    private readonly fill: THREE.DirectionalLight,
    private readonly sky: THREE.HemisphereLight,
  ) {
    this.lampHome = lamp.intensity;
    this.fillHome = fill.intensity;
    this.skyHome = sky.intensity;
    this.glow.position.set(0, 1.4, 0);
    scene.add(this.glow);

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(this.motePositions, 3));
    geometry.setAttribute("color", new THREE.BufferAttribute(this.moteColors, 3));
    const material = new THREE.PointsMaterial({
      size: 0.2,
      map: moteTexture(),
      vertexColors: true,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      sizeAttenuation: true,
      // Kept out of the tone mapping, so they stay the gold they are over the green of the felt.
      toneMapped: false,
    });
    this.motes = new THREE.Points(geometry, material);
    this.motes.frustumCulled = false;
    this.motes.visible = false;
    scene.add(this.motes);
  }

  get active(): boolean {
    return this.tracks.length > 0;
  }

  private add(start: number, duration: number, apply: Track["apply"]): void {
    if (duration <= 0) return;
    this.fadeFrom = 0;
    this.tracks.push({ start, duration, apply });
  }

  /** Ends every effect: at once, or faded out over `fade` milliseconds (a tap or key during a celebration). */
  stop(now: number, fade = 0): void {
    if (this.tracks.length === 0) return;
    if (fade <= 0) {
      this.tracks = [];
      return;
    }
    if (this.fadeFrom === 0) {
      this.fadeFrom = now;
      this.fadeFor = fade;
    }
  }

  /**
   * Draws this frame's effects over the table's own values. Returns whether another frame is needed;
   * the frame on which it first answers false has already put everything back.
   */
  update(now: number): boolean {
    let k = 1;
    if (this.fadeFrom > 0) {
      k = 1 - (now - this.fadeFrom) / this.fadeFor;
      if (k <= 0) {
        this.tracks = [];
        this.fadeFrom = 0;
      }
    }
    this.lamp.intensity = this.lampHome;
    this.fill.intensity = this.fillHome;
    this.sky.intensity = this.skyHome;
    this.glow.intensity = 0;
    this.dolly = 0;
    this.motes.visible = false;
    for (const card of this.touched) {
      card.fxOffset.set(0, 0, 0);
      card.fxScale = 0;
    }
    this.tracks = this.tracks.filter((track) => now < track.start + track.duration);
    if (this.tracks.length === 0) {
      this.touched.clear();
      this.fadeFrom = 0;
      return false;
    }
    for (const track of this.tracks) {
      if (now < track.start) continue;
      track.apply((now - track.start) / track.duration, Math.max(0, k));
    }
    return true;
  }

  /** A pool of warm light over a point of the table, swelling and fading. */
  light(now: number, o: { at: THREE.Vector3; peak: number; duration: number; delay?: number; height?: number; color?: number }): void {
    const at = o.at.clone().setY(o.height ?? 1.5);
    this.add(now + (o.delay ?? 0), o.duration, (t, k) => {
      this.glow.color.setHex(o.color ?? 0xffc266);
      this.glow.position.copy(at);
      this.glow.intensity += o.peak * swell(t, 0.22) * k;
    });
  }

  /** The room's own lights, brighter or dimmer for a moment: `to` is the share of their usual strength at the peak. */
  room(now: number, o: { to: number; duration: number; delay?: number; attack?: number }): void {
    this.add(now + (o.delay ?? 0), o.duration, (t, k) => {
      const f = 1 + (o.to - 1) * swell(t, o.attack ?? 0.3) * k;
      this.lamp.intensity *= f;
      this.fill.intensity *= f;
      this.sky.intensity *= f;
    });
  }

  /** Cards rise off the table and come back, each group a beat after the one before: a ripple through a pile. */
  hop(now: number, groups: readonly (readonly FxCard[])[], o: { rise: number; duration: number; stagger?: number; swell?: number; spread?: THREE.Vector3; delay?: number }): void {
    groups.forEach((cards, i) => {
      // Fanned out from the middle of the pile when asked to spread.
      const side = o.spread ? o.spread.clone().multiplyScalar(i - (groups.length - 1) / 2) : null;
      this.add(now + (o.delay ?? 0) + i * (o.stagger ?? 0), o.duration, (t, k) => {
        const e = swell(t, 0.35) * k;
        for (const card of cards) {
          this.touched.add(card);
          card.fxOffset.y += o.rise * e;
          if (side) card.fxOffset.addScaledVector(side, e);
          card.fxScale += (o.swell ?? 0) * e;
        }
      });
    });
  }

  /** The camera eases in a little along its line of sight and back. */
  lean(now: number, o: { by: number; duration: number; delay?: number }): void {
    this.add(now + (o.delay ?? 0), o.duration, (t, k) => {
      this.dolly += o.by * swell(t, 0.4) * k;
    });
  }

  /** A light runs once round the rim of the table, from the viewer's side and back to it. */
  sweep(now: number, o: { peak: number; duration: number; delay?: number; turns?: number }): void {
    this.add(now + (o.delay ?? 0), o.duration, (t, k) => {
      const angle = Math.PI / 2 + easeInOut(t) * Math.PI * 2 * (o.turns ?? 1);
      this.glow.color.setHex(0xffcf7a);
      // Just outside the rail and low, so that it is the wood that catches it and the felt only a little.
      this.glow.position.set(Math.cos(angle) * 5.75, 0.7, Math.sin(angle) * 5.75);
      this.glow.intensity += o.peak * Math.sin(Math.PI * t) ** 0.6 * k;
    });
  }

  /** A few motes of light drift up from a point and go out. Sparing: `count` is capped, and only one such cloud is in the air at a time. */
  rise(now: number, o: { at: THREE.Vector3; count: number; duration: number; delay?: number; radius?: number; height?: number }): void {
    const n = Math.min(MOTES, o.count);
    const radius = o.radius ?? 0.5;
    const seeds = Array.from({ length: n }, (_, i) => {
      const a = (i / n) * Math.PI * 2 + Math.random() * 0.9;
      const r = radius * (0.35 + 0.65 * Math.random());
      return { x: Math.cos(a) * r, z: Math.sin(a) * r, lift: 0.6 + Math.random() * 0.7, late: Math.random() * 0.35, drift: (Math.random() - 0.5) * 0.5, bright: 0.55 + 0.45 * Math.random() };
    });
    const height = o.height ?? 1.5;
    this.add(now + (o.delay ?? 0), o.duration, (t, k) => {
      this.motes.visible = true;
      seeds.forEach((s, i) => {
        // Each mote has its own shorter life inside the cloud's.
        const u = Math.min(1, Math.max(0, (t - s.late) / (1 - s.late)));
        const e = easeOut(u);
        this.motePositions[i * 3] = o.at.x + s.x * (1 + 0.5 * e) + s.drift * u;
        this.motePositions[i * 3 + 1] = o.at.y + 0.1 + height * s.lift * e;
        this.motePositions[i * 3 + 2] = o.at.z + s.z * (1 + 0.5 * e);
        const b = Math.sin(Math.PI * u) ** 0.8 * s.bright * k;
        this.moteColors[i * 3] = 1.0 * b;
        // (Added to the green under them: more red than a gold has, so that gold is what comes out.)
        this.moteColors[i * 3 + 1] = 0.3 * b;
        this.moteColors[i * 3 + 2] = 0.04 * b;
      });
      for (let i = n; i < MOTES; i++) this.moteColors[i * 3] = this.moteColors[i * 3 + 1] = this.moteColors[i * 3 + 2] = 0;
      const geometry = this.motes.geometry;
      geometry.attributes.position!.needsUpdate = true;
      geometry.attributes.color!.needsUpdate = true;
    });
  }
}

/** A soft round dot. */
function moteTexture(): THREE.Texture {
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const ctx = c.getContext("2d")!;
  const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, "rgba(255,255,255,1)");
  g.addColorStop(0.25, "rgba(255,255,255,0.7)");
  g.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  const texture = new THREE.CanvasTexture(c);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}
