import type { Card, Suit } from "../engine/cards";
import { cardName } from "./words";

/** The cards, drawn as SVG: plain faces that can be read at arm's length, and nothing that needs loading. */

const PATHS: Record<Suit, string> = {
  hearts: "M0 42C-30 18-52-2-50-24C-48-46-18-54 0-28C18-54 48-46 50-24C52-2 30 18 0 42Z",
  diamonds: "M0-50Q18-22 38 0Q18 22 0 50Q-18 22-38 0Q-18-22 0-50Z",
  spades: "M0-50C-22-20-50-6-48 16C-46 38-16 42-4 22Q-8 40-20 50L20 50Q8 40 4 22C16 42 46 38 48 16C50-6 22-20 0-50Z",
  clubs: "M0-46A21 21 0 0 1 17-12A21 21 0 1 1 6 21Q8 40 18 50L-18 50Q-8 40-6 21A21 21 0 1 1-17-12A21 21 0 0 1 0-46Z",
};

export const isRed = (suit: Suit): boolean => suit === "hearts" || suit === "diamonds";

const pip = (suit: Suit, x: number, y: number, size: number) => `<path d="${PATHS[suit]}" transform="translate(${x} ${y}) scale(${size / 100})"/>`;

/** A suit on its own, to stand beside its name. */
export function suitIcon(suit: Suit): string {
  return `<svg class="suit ${isRed(suit) ? "red" : "black"}" viewBox="-54 -54 108 108" aria-hidden="true"><path d="${PATHS[suit]}"/></svg>`;
}

/**
 * As plain as a card can be: what it is, once, and its suit, once, both large. (Players found the usual face hard to
 * read: small pips, a framed letter, and a second corner that the next card in the hand cuts in half.)
 * The suit stands left of the middle, where the next card of a hand of six doesn't cover it.
 * The game's own table paints the same (drawPlainFace in src/table/cardArt.ts).
 */
export function cardSvg(card: Card): string {
  const ten = card.rank === "10";
  return (
    `<svg class="face ${isRed(card.suit) ? "red" : "black"}" viewBox="0 0 100 140" aria-hidden="true" focusable="false">` +
    `<rect x="0.75" y="0.75" width="98.5" height="138.5" rx="8" fill="#fffdf8" stroke="#8d8a80" stroke-width="1.5"/>` +
    `<text x="${ten ? 38 : 32}" y="57" font-size="66" text-anchor="middle"${ten ? ` textLength="60" lengthAdjust="spacingAndGlyphs"` : ""}>${card.rank}</text>` +
    `${pip(card.suit, 43, 98, 56)}</svg>`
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
