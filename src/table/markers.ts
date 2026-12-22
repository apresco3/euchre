import * as THREE from "three";
import { CARD_H, CARD_W } from "./layout";

/**
 * How a card is marked out on the table in the review, a retry or a
 * puzzle: the best card, the card that was played, a card as good as the
 * best. The card's face keeps its own colours. Around it goes a crisp
 * outline in the mark's colour with a soft glow outside it, and on its top
 * edge a small label in words ("Best", "You played") with the grade's sign,
 * so that colour is never the only thing telling two cards apart.
 */
export interface CardMarker {
  /** The outline's colour (and the label's), as 0xRRGGBB. */
  readonly color: number;
  /** The words on the label; left out, the card has the outline alone. */
  readonly label?: string;
  /** The grade's sign before the words: "★", "?!", "?", "??". */
  readonly sign?: string;
  /** A thinner outline with no glow: a card as good as the best one. */
  readonly thin?: boolean;
}

/** How much wider and taller than a card the outline's picture is, for the glow to have room. */
const SPREAD = 1.3;
const SIZE = 256;

/** The outline, or the glow that fades away outside it, as a picture: white, to be coloured by its material. */
function ringCanvas(part: "thick" | "thin" | "glow"): HTMLCanvasElement {
  const c = document.createElement("canvas");
  const w = SIZE;
  const h = Math.round((SIZE * (CARD_H * SPREAD)) / (CARD_W * SPREAD));
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d")!;
  // The card's own outline within the picture.
  const cw = w / SPREAD;
  const ch = h / SPREAD;
  const x = (w - cw) / 2;
  const y = (h - ch) / 2;
  const r = cw * 0.085;
  const path = (grow: number) => {
    ctx.beginPath();
    ctx.roundRect(x - grow, y - grow, cw + 2 * grow, ch + 2 * grow, r + grow);
  };
  ctx.strokeStyle = "#fff";
  if (part === "glow") {
    // The glow: a few wide, faint strokes, each a little further out.
    for (let k = 6; k >= 1; k--) {
      ctx.globalAlpha = 0.11;
      ctx.lineWidth = cw * 0.035 * k * 2;
      path(cw * 0.03);
      ctx.stroke();
    }
    return c;
  }
  ctx.lineWidth = cw * (part === "thin" ? 0.035 : 0.075);
  path(ctx.lineWidth / 2 - cw * 0.012);
  ctx.stroke();
  // Nothing is drawn over the card's face.
  ctx.globalCompositeOperation = "destination-out";
  path(-cw * 0.012);
  ctx.fill();
  return c;
}

const textures = new Map<string, THREE.Texture>();
let geometry: THREE.PlaneGeometry | null = null;

function part(name: "thick" | "thin" | "glow", color: number, how: THREE.MeshBasicMaterialParameters): THREE.Mesh {
  let map = textures.get(name);
  if (!map) textures.set(name, (map = new THREE.CanvasTexture(ringCanvas(name))));
  geometry ??= new THREE.PlaneGeometry(CARD_W * SPREAD, CARD_H * SPREAD);
  return new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ map, color, transparent: true, toneMapped: false, ...how }));
}

/**
 * The glow around a marked card, added to its group like the outline; none for a thin one. In a hand it
 * lies behind every card of it (see glowDepth), so it lights the table and never tints a neighbour's face.
 */
export function glowMesh(marker: CardMarker): THREE.Mesh | null {
  if (marker.thin) return null;
  const mesh = part("glow", marker.color, { depthWrite: false });
  mesh.renderOrder = 1;
  return mesh;
}

/** How far behind its card a glow lies: past a whole hand's cards, or just under one that lies on the felt. */
export const glowDepth = (onTable: boolean): number => (onTable ? -0.002 : -0.06);

/** The outline for one card, to be added to the card's own group (it then moves, lifts and turns with it). */
export function ringMesh(marker: CardMarker): THREE.Mesh {
  // It hides what is behind it like a card does, so where two outlines meet the nearer card's is the one seen.
  const mesh = part(marker.thin ? "thin" : "thick", marker.color, { depthWrite: true, alphaTest: 0.4 });
  // Just off the face, so that it is drawn over the card's own edge and never fights it for depth.
  mesh.position.z = 0.004;
  mesh.renderOrder = 2;
  return mesh;
}

const hex = (color: number) => `#${color.toString(16).padStart(6, "0")}`;

/** Black or white, whichever reads on the colour. */
function inkOn(color: number): string {
  const [r, g, b] = [(color >> 16) & 255, (color >> 8) & 255, color & 255];
  return 0.299 * r + 0.587 * g + 0.114 * b > 150 ? "#14181a" : "#fff";
}

/** The label that sits on a marked card's top edge. It is for the eye only: the screens say the same in their own text. */
export function labelFor(marker: CardMarker): HTMLElement {
  const label = document.createElement("div");
  label.className = "card-mark";
  label.setAttribute("aria-hidden", "true");
  label.style.background = hex(marker.color);
  label.style.color = inkOn(marker.color);
  if (marker.sign) {
    const sign = document.createElement("span");
    sign.className = "card-mark-sign";
    sign.textContent = marker.sign;
    label.append(sign);
  }
  label.append(marker.label ?? "");
  return label;
}

export interface LabelPlace {
  readonly label: HTMLElement;
  /** The middle of the card's top edge on the screen, in CSS pixels. */
  readonly x: number;
  readonly y: number;
  /** How wide the card is on the screen. */
  readonly width: number;
}

/**
 * Puts the labels on their cards: centred on the top edge, just above it,
 * so that nothing of the card is covered. Two labels that would run into
 * each other (the two cards are neighbours in the hand) are set one above
 * the other, the right-hand one higher; one that would run into something
 * in `keepOff` (a name tag) goes above it. Labels are kept on the screen.
 */
export function placeLabels(places: readonly LabelPlace[], bounds: { width: number; height: number }, keepOff: readonly { left: number; top: number; w: number; h: number }[] = []): void {
  // What is already there and stays: the name tags. A label that would run into one goes above it.
  const set: { left: number; top: number; w: number; h: number }[] = [...keepOff];
  for (const { label, x, y } of [...places].sort((a, b) => a.x - b.x)) {
    const w = label.offsetWidth;
    const h = label.offsetHeight;
    const left = Math.max(2, Math.min(bounds.width - w - 2, x - w / 2));
    let top = y - h + 1;
    // Each move up may meet something else: look again until the label is clear (a few things at most).
    for (let pass = 0; pass < 4; pass++) {
      let moved = false;
      for (const other of set) {
        const apart = left >= other.left + other.w + 3 || other.left >= left + w + 3;
        if (!apart && top < other.top + other.h + 2 && other.top < top + h + 2) {
          top = other.top - h - 2;
          moved = true;
        }
      }
      if (!moved) break;
    }
    top = Math.max(2, top);
    set.push({ left, top, w, h });
    label.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
  }
}
