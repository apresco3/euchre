import type { Card, Suit } from "../engine/cards";

/** Original card designs drawn on canvases, used as textures. */

export const ART_W = 320;
export const ART_H = 448;
const RADIUS = 24;

export const RED = "#c3202f";
export const BLACK = "#1c1f26";
export const isRed = (suit: Suit) => suit === "hearts" || suit === "diamonds";
/** Four-color deck: clubs green and diamonds blue, so suits of one color can't be confused. */
export const FOUR_COLORS: Record<Suit, string> = { spades: BLACK, hearts: RED, clubs: "#1f7a43", diamonds: "#1d5fb4" };
let fourColor = false;
export function setFourColor(on: boolean): void {
  fourColor = on;
}
export const suitColor = (suit: Suit) => (fourColor ? FOUR_COLORS[suit] : isRed(suit) ? RED : BLACK);

/** Faces with corners large enough to read at arm's length and little else, in place of the usual ones: for the simple page. */
let bigCorners = false;
export function setBigCorners(on: boolean): void {
  bigCorners = on;
}

/** Traces a suit symbol centered at (x, y) fitting in a `size` box, then fills it. */
export function drawSuit(ctx: CanvasRenderingContext2D, suit: Suit, x: number, y: number, size: number, color = suitColor(suit)): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(size / 100, size / 100);
  ctx.fillStyle = color;
  ctx.beginPath();
  switch (suit) {
    case "hearts":
      ctx.moveTo(0, 42);
      ctx.bezierCurveTo(-30, 18, -52, -2, -50, -24);
      ctx.bezierCurveTo(-48, -46, -18, -54, 0, -28);
      ctx.bezierCurveTo(18, -54, 48, -46, 50, -24);
      ctx.bezierCurveTo(52, -2, 30, 18, 0, 42);
      break;
    case "diamonds":
      ctx.moveTo(0, -50);
      ctx.quadraticCurveTo(18, -22, 38, 0);
      ctx.quadraticCurveTo(18, 22, 0, 50);
      ctx.quadraticCurveTo(-18, 22, -38, 0);
      ctx.quadraticCurveTo(-18, -22, 0, -50);
      break;
    case "spades":
      ctx.moveTo(0, -50);
      ctx.bezierCurveTo(-22, -20, -50, -6, -48, 16);
      ctx.bezierCurveTo(-46, 38, -16, 42, -4, 22);
      ctx.quadraticCurveTo(-8, 40, -20, 50);
      ctx.lineTo(20, 50);
      ctx.quadraticCurveTo(8, 40, 4, 22);
      ctx.bezierCurveTo(16, 42, 46, 38, 48, 16);
      ctx.bezierCurveTo(50, -6, 22, -20, 0, -50);
      break;
    case "clubs":
      ctx.arc(0, -24, 21, 0, Math.PI * 2);
      ctx.moveTo(-3 + 21, 10);
      ctx.arc(-24, 10, 21, 0, Math.PI * 2);
      ctx.moveTo(24 + 21, 10);
      ctx.arc(24, 10, 21, 0, Math.PI * 2);
      ctx.moveTo(-5, 0);
      ctx.lineTo(5, 0);
      ctx.quadraticCurveTo(6, 38, 18, 50);
      ctx.lineTo(-18, 50);
      ctx.quadraticCurveTo(-6, 38, -5, 0);
      break;
  }
  ctx.fill();
  ctx.restore();
}

function roundedRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function blank(): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement("canvas");
  canvas.width = ART_W;
  canvas.height = ART_H;
  return [canvas, canvas.getContext("2d")!];
}

/** Pip positions (fractions of the card) for the 9 and 10: two columns close enough to the middle to be clear of the corners. */
const PIPS: Record<"9" | "10", [number, number][]> = {
  "9": [
    [0.4, 0.2], [0.4, 0.4], [0.4, 0.6], [0.4, 0.8],
    [0.6, 0.2], [0.6, 0.4], [0.6, 0.6], [0.6, 0.8],
    [0.5, 0.5],
  ],
  "10": [
    [0.4, 0.2], [0.4, 0.4], [0.4, 0.6], [0.4, 0.8],
    [0.6, 0.2], [0.6, 0.4], [0.6, 0.6], [0.6, 0.8],
    [0.5, 0.3], [0.5, 0.7],
  ],
};

const COURT_TINT: Record<string, string> = { [FOUR_COLORS.clubs]: "#e0efe5", [FOUR_COLORS.diamonds]: "#e0e9f6" };
const FACE_NAMES = { J: "J", Q: "Q", K: "K" } as const;

/** The rest of a card with big corners, between them: as the simple page draws its own (src/simple/cards.ts), in hundredths of the width. */
function drawBigCorners(ctx: CanvasRenderingContext2D, { rank, suit }: Card, color: string): void {
  const u = ART_W / 100;
  const text = (letter: string, x: number, y: number, size: number, family: string, most?: number) => {
    ctx.fillStyle = color;
    ctx.font = `700 ${size * u}px ${family}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "alphabetic";
    ctx.fillText(letter, x * u, y * u, most);
  };
  const turned = (draw: () => void) => {
    ctx.save();
    ctx.translate(ART_W, ART_H);
    ctx.rotate(Math.PI);
    draw();
    ctx.restore();
  };
  const corner = () => {
    text(rank, 19, 38, rank === "10" ? 36 : 42, `-apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif`, 32 * u);
    drawSuit(ctx, suit, 19 * u, 56 * u, 26 * u);
  };
  corner();
  turned(corner);
  if (rank === "A") return drawSuit(ctx, suit, ART_W / 2, ART_H / 2, 44 * u);
  if (rank === "9" || rank === "10") {
    const half = () => {
      for (const x of [43, 61]) for (const y of [38.5, 59.5]) drawSuit(ctx, suit, x * u, y * u, 13 * u);
      if (rank === "10") drawSuit(ctx, suit, 52 * u, 49 * u, 13 * u);
    };
    half();
    // (The two columns stand a little right of the middle, clear of the upper corner; so they do turned over.)
    ctx.save();
    ctx.translate(4 * u, 0);
    turned(half);
    ctx.restore();
    if (rank === "9") drawSuit(ctx, suit, 52 * u, 70 * u, 13 * u);
    return;
  }
  roundedRect(ctx, 36 * u, 34 * u, 32 * u, 72 * u, 5 * u);
  ctx.fillStyle = COURT_TINT[color] ?? (isRed(suit) ? "#f7e4e2" : "#e4e8ef");
  ctx.fill();
  ctx.lineWidth = 4;
  ctx.strokeStyle = color;
  ctx.stroke();
  text(rank, 52, 81, 38, `Georgia, "Times New Roman", serif`);
  drawSuit(ctx, suit, 52 * u, 46 * u, 13 * u);
  drawSuit(ctx, suit, 52 * u, 95 * u, 13 * u);
}

export function drawCardFace(card: Card): HTMLCanvasElement {
  const [canvas, ctx] = blank();
  const color = suitColor(card.suit);

  roundedRect(ctx, 2, 2, ART_W - 4, ART_H - 4, RADIUS);
  ctx.fillStyle = "#fbf8f1";
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = "#d9d2c3";
  ctx.stroke();

  if (bigCorners) {
    drawBigCorners(ctx, card, color);
    return canvas;
  }

  // Corner indices, top-left and (rotated) bottom-right: as large as the third of a card that shows in a face-up column has room for (revealedHands in layout.ts).
  const corner = () => {
    ctx.fillStyle = color;
    ctx.font = `700 ${card.rank === "10" ? 70 : 82}px Georgia, "Times New Roman", serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "alphabetic";
    ctx.fillText(card.rank, 48, 72, 78);
    drawSuit(ctx, card.suit, 48, 113, 62);
  };
  corner();
  ctx.save();
  ctx.translate(ART_W, ART_H);
  ctx.rotate(Math.PI);
  corner();
  ctx.restore();

  if (card.rank === "A") {
    drawSuit(ctx, card.suit, ART_W / 2, ART_H / 2, 160);
  } else if (card.rank === "9" || card.rank === "10") {
    for (const [fx, fy] of PIPS[card.rank]) {
      ctx.save();
      ctx.translate(fx * ART_W, fy * ART_H);
      if (fy > 0.5) ctx.rotate(Math.PI);
      drawSuit(ctx, card.suit, 0, 0, 46);
      ctx.restore();
    }
  } else {
    // Court cards: a framed panel with a large letter and pips.
    const x = 92;
    const y = 60;
    const w = ART_W - 2 * x;
    const h = ART_H - 2 * y;
    roundedRect(ctx, x, y, w, h, 14);
    ctx.fillStyle = COURT_TINT[color] ?? (isRed(card.suit) ? "#f7e4e2" : "#e4e8ef");
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.strokeStyle = color;
    ctx.stroke();
    roundedRect(ctx, x + 10, y + 10, w - 20, h - 20, 8);
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.fillStyle = color;
    ctx.font = `700 132px Georgia, "Times New Roman", serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(FACE_NAMES[card.rank], ART_W / 2, ART_H / 2 + 8);
    drawSuit(ctx, card.suit, ART_W / 2, y + 54, 62);
    ctx.save();
    ctx.translate(ART_W / 2, y + h - 54);
    ctx.rotate(Math.PI);
    drawSuit(ctx, card.suit, 0, 0, 62);
    ctx.restore();
  }
  return canvas;
}

export function drawCardBack(): HTMLCanvasElement {
  const [canvas, ctx] = blank();
  roundedRect(ctx, 2, 2, ART_W - 4, ART_H - 4, RADIUS);
  ctx.fillStyle = "#f3ede0";
  ctx.fill();

  const inset = 16;
  roundedRect(ctx, inset, inset, ART_W - 2 * inset, ART_H - 2 * inset, 14);
  ctx.fillStyle = "#1e3d5c";
  ctx.fill();
  ctx.save();
  ctx.clip();

  // Diamond lattice.
  ctx.strokeStyle = "rgba(214, 190, 130, 0.35)";
  ctx.lineWidth = 2;
  for (let i = -ART_H; i < ART_W + ART_H; i += 28) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i + ART_H, ART_H);
    ctx.moveTo(i, 0);
    ctx.lineTo(i - ART_H, ART_H);
    ctx.stroke();
  }

  // Center medallion with the four suits.
  ctx.fillStyle = "#1e3d5c";
  ctx.beginPath();
  ctx.arc(ART_W / 2, ART_H / 2, 70, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = "#d6be82";
  ctx.lineWidth = 4;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(ART_W / 2, ART_H / 2, 60, 0, Math.PI * 2);
  ctx.lineWidth = 1.5;
  ctx.stroke();
  const gold = "#d6be82";
  drawSuit(ctx, "spades", ART_W / 2, ART_H / 2 - 28, 30, gold);
  drawSuit(ctx, "hearts", ART_W / 2 + 28, ART_H / 2, 30, gold);
  drawSuit(ctx, "clubs", ART_W / 2, ART_H / 2 + 28, 30, gold);
  drawSuit(ctx, "diamonds", ART_W / 2 - 28, ART_H / 2, 30, gold);
  ctx.restore();

  roundedRect(ctx, inset, inset, ART_W - 2 * inset, ART_H - 2 * inset, 14);
  ctx.strokeStyle = "#d6be82";
  ctx.lineWidth = 3;
  ctx.stroke();
  return canvas;
}
