import type { Card, Suit } from "../engine/cards";
import { cardName } from "./words";

/** The cards, drawn as SVG: big corners that can be read at arm's length, and nothing that needs loading. */

const PATHS: Record<Suit, string> = {
  hearts: "M0 42C-30 18-52-2-50-24C-48-46-18-54 0-28C18-54 48-46 50-24C52-2 30 18 0 42Z",
  diamonds: "M0-50Q18-22 38 0Q18 22 0 50Q-18 22-38 0Q-18-22 0-50Z",
  spades: "M0-50C-22-20-50-6-48 16C-46 38-16 42-4 22Q-8 40-20 50L20 50Q8 40 4 22C16 42 46 38 48 16C50-6 22-20 0-50Z",
  clubs: "M0-46A21 21 0 0 1 17-12A21 21 0 1 1 6 21Q8 40 18 50L-18 50Q-8 40-6 21A21 21 0 1 1-17-12A21 21 0 0 1 0-46Z",
};

export const isRed = (suit: Suit): boolean => suit === "hearts" || suit === "diamonds";

const pip = (suit: Suit, x: number, y: number, size: number, turn = false) =>
  `<path d="${PATHS[suit]}" transform="translate(${x} ${y}) scale(${(turn ? -1 : 1) * (size / 100)})"/>`;

/** A suit on its own, to stand beside its name. */
export function suitIcon(suit: Suit): string {
  return `<svg class="suit ${isRed(suit) ? "red" : "black"}" viewBox="-54 -54 108 108" aria-hidden="true"><path d="${PATHS[suit]}"/></svg>`;
}

const SIDES = [47, 68, 89, 110].map((y) => y - 8.5);

function middle({ rank, suit }: Card): string {
  if (rank === "A") return pip(suit, 50, 72, 44);
  if (rank === "9" || rank === "10") {
    const columns = SIDES.flatMap((y) => [pip(suit, 43, y, 13, y > 72), pip(suit, 61, y, 13, y > 72)]);
    const centre = rank === "9" ? [pip(suit, 52, 70, 13)] : [pip(suit, 52, 49, 13), pip(suit, 52, 91, 13, true)];
    return [...columns, ...centre].join("");
  }
  const tint = isRed(suit) ? "#fbe6e3" : "#e6eaf2";
  return (
    `<rect x="35" y="32" width="34" height="78" rx="5" fill="${tint}" stroke="currentColor" stroke-width="1.6"/>` +
    crown(rank) +
    `<text x="52" y="88" font-size="38" text-anchor="middle" font-family="Georgia, 'Times New Roman', serif">${rank}</text>` +
    pip(suit, 52, 100, 11)
  );
}

/** What tells a king, a queen and a jack apart at a glance: three points, five, and a feathered cap. */
function crown(rank: Card["rank"]): string {
  if (rank === "K") return `<path d="M39 54L37 40L45 46L52 37L59 46L67 40L65 54Z"/>`;
  if (rank === "Q") return `<path d="M40 54Q36 46 38 41L44 47L48 39L52 46L56 39L60 47L66 41Q68 46 64 54Z"/>`;
  return `<path d="M39 54Q40 43 53 43Q65 44 65 54ZM60 45Q61 36 69 35Q68 43 63 47Z"/>`;
}

export function cardSvg(card: Card): string {
  const corner = `<g><text x="18" y="37" font-size="${card.rank === "10" ? 36 : 42}" text-anchor="middle"${card.rank === "10" ? ` textLength="31" lengthAdjust="spacingAndGlyphs"` : ""}>${card.rank}</text>${pip(card.suit, 18, 55, 26)}</g>`;
  return (
    `<svg class="face ${isRed(card.suit) ? "red" : "black"}" viewBox="0 0 100 140" aria-hidden="true" focusable="false">` +
    `<rect x="0.75" y="0.75" width="98.5" height="138.5" rx="8" fill="#fffdf8" stroke="#8d8a80" stroke-width="1.5"/>` +
    corner +
    `<g transform="rotate(180 50 70)">${corner}</g>` +
    `${middle(card)}</svg>`
  );
}

/** A card to look at. */
export function cardPicture(card: Card): HTMLElement {
  const el = document.createElement("span");
  el.className = "card";
  el.setAttribute("role", "img");
  el.setAttribute("aria-label", cardName(card));
  el.innerHTML = cardSvg(card);
  return el;
}
