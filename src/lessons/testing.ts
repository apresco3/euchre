import { knownVoids } from "../ai/sampler";
import { type Card, type Suit, cardEquals, createDeck, effectiveSuit } from "../engine/cards";
import { type HandState, type Seat, SEATS } from "../engine/hand";
import { observe } from "../engine/view";

/**
 * For the tests: every way the cards the player has not seen can lie, worked out by placing them one by
 * one. It shares nothing with known.ts, which gets at the same thing by counting.
 */

export interface Place {
  readonly at: Seat | "kitty" | "discard";
  readonly room: number;
}

/** The cards not seen by seat 0, the places they lie in, and which may go where. */
export function unknown(state: HandState): { cards: Card[]; places: Place[]; fits: (card: Card, place: Place) => boolean } {
  const view = observe(state, 0);
  const trump = state.trump!;
  const voids: Set<Suit>[] = knownVoids(view);
  const seen = [...state.hands[0]!, ...state.tricks.flatMap((t) => t.plays.map((p) => p.card))];
  if (!view.pickedUp) seen.push(state.upcard);
  if (state.dealer === 0 && state.discarded) seen.push(state.discarded);
  const cards = createDeck().filter((c) => !seen.some((s) => cardEquals(s, c)));
  const places: Place[] = SEATS.slice(1).map((s) => ({ at: s, room: state.hands[s]!.length }));
  places.push({ at: "kitty", room: 3 });
  if (view.pickedUp && state.dealer !== 0) places.push({ at: "discard", room: 1 });
  const fits = (card: Card, { at }: Place) => {
    if (view.pickedUp && cardEquals(card, state.upcard)) return at === state.dealer || at === "discard";
    return typeof at !== "number" || !voids[at]!.has(effectiveSuit(card, trump));
  };
  return { cards, places, fits };
}

/** Calls `deal` with the cards at each place, once for every deal that agrees with what was seen. Returns how many there are. */
export function everyDeal(state: HandState, deal: (held: readonly (readonly Card[])[], places: readonly Place[]) => void): number {
  const { cards, places, fits } = unknown(state);
  const held: Card[][] = places.map(() => []);
  let n = 0;
  const place = (i: number): void => {
    if (i === cards.length) {
      n++;
      deal(held, places);
      return;
    }
    places.forEach((p, j) => {
      if (held[j]!.length >= p.room || !fits(cards[i]!, p)) return;
      held[j]!.push(cards[i]!);
      place(i + 1);
      held[j]!.pop();
    });
  };
  place(0);
  return n;
}

/** The same hand with the hidden cards lying some other way that agrees with everything seen. */
export function otherDeal(state: HandState, rng: () => number): HandState {
  const { cards, places, fits } = unknown(state);
  for (;;) {
    const held: Card[][] = places.map(() => []);
    // Those with the fewest places to go first; at random among equals.
    const order = cards.map((c) => ({ c, by: places.filter((p) => fits(c, p)).length + rng() })).sort((a, b) => a.by - b.by);
    const stuck = order.some(({ c }) => {
      const open = places.flatMap((p, j) => (held[j]!.length < p.room && fits(c, p) ? Array<number>(p.room - held[j]!.length).fill(j) : []));
      const j = open[Math.floor(rng() * open.length)];
      if (j !== undefined) held[j]!.push(c);
      return j === undefined;
    });
    if (stuck) continue;
    const of = (at: Place["at"]) => held[places.findIndex((p) => p.at === at)];
    return { ...state, hands: [state.hands[0]!, of(1)!, of(2)!, of(3)!], kitty: of("kitty")!, discarded: of("discard")?.[0] ?? state.discarded };
  }
}
