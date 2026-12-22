import { knownVoids } from "../ai/sampler";
import { type Card, type Suit, SUITS, cardEquals, createDeck, effectiveSuit } from "../engine/cards";
import { type Seat, SEATS } from "../engine/hand";
import type { PlayerView } from "../engine/view";
import type { PlayRef } from "./types";

/** What a player can be sure of from their seat. All of it comes from a PlayerView, which has no hidden cards in it. */

/** Every card of the finished tricks, in order. */
export const playsOf = (view: PlayerView): PlayRef[] => view.tricks.flatMap((t, trick) => t.plays.map(({ seat, card }) => ({ trick, seat, card })));

/** Whoever else is playing the hand, from the left round. */
export const others = (view: PlayerView): Seat[] => SEATS.filter((s) => s !== view.seat && s !== view.sittingOut);

/** Cards known to be out of play without having been played: the turned-up card nobody picked up, and the player's own discard. */
export function knownGone(view: PlayerView): Card[] {
  return [...(view.pickedUp ? [] : [view.upcard]), ...(view.discarded ? [view.discarded] : [])];
}

/** Cards the player has never seen since the deal, or saw go into the dealer's hand. */
export function hiddenCards(view: PlayerView): Card[] {
  const seen = [...view.hand, ...playsOf(view).map((p) => p.card), ...knownGone(view)];
  return createDeck().filter((c) => !seen.some((s) => cardEquals(s, c)));
}

interface Place {
  readonly room: number;
  /** Whether a card of this suit can be here. */
  readonly takes: (suit: Suit) => boolean;
  /** Whether the picked-up card can be here. */
  readonly takesUpcard: boolean;
}

/**
 * Whether `seat` could be holding a card of `suit`: whether some way of placing every hidden card, true to
 * all that has been seen, puts one there. A player who did not follow a suit has none of it. The card a
 * dealer picked up is with the dealer or was thrown away again. The kitty and a discard can be anything.
 *
 * It is a matter of counting: the hidden cards fit if, whichever suits are taken together, there is room
 * for them all in the places that can take any of them.
 */
export function couldHold(view: PlayerView, seat: Seat, suit: Suit): boolean {
  const { trump } = view;
  const voids = knownVoids(view);
  if (view.handSizes[seat]! === 0 || voids[seat]!.has(suit)) return false;
  const hidden = hiddenCards(view);
  const taken = view.pickedUp ? hidden.find((c) => cardEquals(c, view.upcard)) : undefined;
  const counts = SUITS.map((s) => hidden.filter((c) => c !== taken && effectiveSuit(c, trump) === s).length);
  const places: Place[] = SEATS.filter((s) => s !== view.seat).map((s) => ({ room: view.handSizes[s]!, takes: (x) => !voids[s]!.has(x), takesUpcard: s === view.dealer }));
  places.push({ room: 3, takes: () => true, takesUpcard: false });
  if (view.pickedUp && view.dealer !== view.seat) places.push({ room: 1, takes: () => true, takesUpcard: true });

  const at = SEATS.filter((s) => s !== view.seat).indexOf(seat);
  const fits = (left: readonly number[], up: number): boolean => {
    // The four suits, and the picked-up card as a fifth.
    for (let set = 1; set < 32; set++) {
      const withUp = (set & 16) !== 0;
      let cards = withUp ? up : 0;
      SUITS.forEach((_, i) => (cards += set & (1 << i) ? left[i]! : 0));
      let room = 0;
      places.forEach((p, i) => {
        if ((withUp && p.takesUpcard) || SUITS.some((s, j) => set & (1 << j) && p.takes(s))) room += p.room - (i === at ? 1 : 0);
      });
      if (cards > room) return false;
    }
    return true;
  };
  // One card of the suit put there, does the rest still fit? It can be any of them, or the picked-up one.
  const s = SUITS.indexOf(suit);
  if (counts[s]! > 0 && fits(counts.map((n, i) => (i === s ? n - 1 : n)), taken ? 1 : 0)) return true;
  return !!taken && seat === view.dealer && effectiveSuit(taken, trump) === suit && fits(counts, 0);
}
