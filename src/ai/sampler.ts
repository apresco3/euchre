import { type Card, type Suit, cardEquals, createDeck, effectiveSuit } from "../engine/cards";
import { type HandState, type Seat, SEATS } from "../engine/hand";
import { type PlayerView, bidRounds } from "../engine/view";
import { type BidStyle, bidLikelihood } from "./heuristic";
import { type PlayContext, type TrickFacts, playLikelihood, trickFacts } from "./playmodel";

/**
 * Deals the cards a player can't see in a way that fits everything they know:
 * their own hand, cards already played, the upcard, hand sizes, and suits
 * other players have shown they are out of. Deals are then weighted by how
 * well each player's hidden hand fits the bids they made.
 */

interface Slot {
  /** Seat whose hand this fills, or "kitty" / "discard". */
  readonly owner: Seat | "kitty" | "discard";
  capacity: number;
  readonly voids: ReadonlySet<Suit>;
  readonly cards: Card[];
}

/** Suits each seat has failed to follow, so can't hold. */
export function knownVoids(view: PlayerView): Set<Suit>[] {
  const voids = SEATS.map(() => new Set<Suit>());
  const trump = view.trump;
  if (trump === null) return voids;
  const tricks = view.trick ? [...view.tricks, view.trick] : view.tricks;
  for (const trick of tricks) {
    const lead = trick.plays[0];
    if (!lead) continue;
    const led = effectiveSuit(lead.card, trump);
    for (const play of trick.plays.slice(1)) {
      if (effectiveSuit(play.card, trump) !== led) voids[play.seat]!.add(led);
    }
  }
  return voids;
}

function playedCards(view: PlayerView): Card[] {
  const tricks = view.trick ? [...view.tricks, view.trick] : view.tricks;
  return tricks.flatMap((t) => t.plays.map((p) => p.card));
}

const has = (cards: readonly Card[], card: Card) => cards.some((c) => cardEquals(c, card));

/** One random deal of the hidden cards consistent with the view's hard facts. */
export function sampleDeal(view: PlayerView, rng: () => number): HandState {
  const trump = view.trump;
  const played = playedCards(view);
  const voids = knownVoids(view);
  const me = view.seat;
  const known = [...view.hand, ...played, view.upcard, ...(view.discarded ? [view.discarded] : [])];
  const pool = createDeck().filter((c) => !has(known, c));

  const slots: Slot[] = [];
  for (const seat of SEATS) {
    if (seat === me) continue;
    slots.push({ owner: seat, capacity: view.handSizes[seat]!, voids: voids[seat]!, cards: [] });
  }
  slots.push({ owner: "kitty", capacity: 3, voids: new Set(), cards: [] });

  // After the dealer picks up and discards, someone else can't see the discard.
  const discardDone = view.pickedUp && view.phase !== "discard";
  const discardHidden = discardDone && view.dealer !== me;
  const discardSlot: Slot | null = discardHidden ? { owner: "discard", capacity: 1, voids: new Set(), cards: [] } : null;
  if (discardSlot) slots.push(discardSlot);

  // A picked-up upcard that hasn't been played is in the dealer's hand (or was discarded).
  if (view.pickedUp && view.dealer !== me && !has(played, view.upcard)) {
    const dealerSlot = slots.find((s) => s.owner === view.dealer)!;
    const dealerVoid = trump !== null && dealerSlot.voids.has(effectiveSuit(view.upcard, trump));
    // It went to the discard only if the dealer has shown they can't be holding it.
    const target = discardSlot && (dealerVoid || dealerSlot.capacity === 0) ? discardSlot : dealerSlot;
    target.cards.push(view.upcard);
    target.capacity--;
  }

  const needed = slots.reduce((n, s) => n + s.capacity, 0);
  if (needed !== pool.length) throw new Error(`Sampler mismatch: ${pool.length} cards for ${needed} places`);

  assign(pool, slots, trump, rng);

  const hands: Card[][] = [[], [], [], []];
  hands[me] = [...view.hand];
  let kitty: Card[] = [];
  let discarded: Card | null = view.discarded;
  for (const slot of slots) {
    if (slot.owner === "kitty") kitty = slot.cards;
    else if (slot.owner === "discard") discarded = slot.cards[0]!;
    else hands[slot.owner] = slot.cards;
  }

  return {
    rules: view.rules,
    dealer: view.dealer,
    hands,
    upcard: view.upcard,
    kitty,
    phase: view.phase,
    turn: view.turn,
    trump: view.trump,
    maker: view.maker,
    alone: view.alone,
    sittingOut: view.sittingOut,
    discarded,
    tricks: view.tricks,
    trick: view.trick,
    log: view.bids,
    result: null,
  };
}

/** Randomized backtracking: most-constrained cards first. */
function assign(pool: Card[], slots: Slot[], trump: Suit | null, rng: () => number): void {
  if (slots.every((s) => s.voids.size === 0)) {
    // Nobody has shown a void: any split is possible, so shuffle and deal.
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [pool[i], pool[j]] = [pool[j]!, pool[i]!];
    }
    let next = 0;
    for (const slot of slots) {
      while (slot.capacity > 0) {
        slot.cards.push(pool[next++]!);
        slot.capacity--;
      }
    }
    return;
  }
  const fits = (card: Card, slot: Slot) =>
    slot.voids.size === 0 || !slot.voids.has(trump === null ? card.suit : effectiveSuit(card, trump));
  const order = pool
    .map((card) => ({ card, key: slots.filter((s) => fits(card, s)).length + rng() }))
    .sort((a, b) => a.key - b.key)
    .map((x) => x.card);

  const step = (i: number): boolean => {
    if (i === order.length) return true;
    const card = order[i]!;
    const open = slots.filter((s) => s.capacity > 0 && fits(card, s));
    // Pick slots in random order, weighted by how much room each has left.
    while (open.length > 0) {
      const total = open.reduce((n, s) => n + s.capacity, 0);
      let r = rng() * total;
      let k = 0;
      while (r >= open[k]!.capacity) r -= open[k++]!.capacity;
      const slot = open.splice(k, 1)[0]!;
      slot.cards.push(card);
      slot.capacity--;
      if (step(i + 1)) return true;
      slot.cards.pop();
      slot.capacity++;
    }
    return false;
  };
  if (!step(0)) throw new Error("No deal fits what this player knows");
}

/** The five cards a seat held when the bidding happened. */
function biddingHand(deal: HandState, seat: Seat, pickedUp: boolean): Card[] {
  const played = [...deal.tricks, ...(deal.trick ? [deal.trick] : [])]
    .flatMap((t) => t.plays)
    .filter((p) => p.seat === seat)
    .map((p) => p.card);
  const cards = [...deal.hands[seat]!, ...played];
  if (seat !== deal.dealer || !pickedUp) return cards;
  // The dealer picked up: put the discard back and take the upcard out.
  if (deal.discarded) cards.push(deal.discarded);
  return cards.filter((c) => !cardEquals(c, deal.upcard));
}

/**
 * How far the bidding is trusted when weighting deals.
 *
 * `floor` is the share of every bid taken to say nothing about the cards:
 * a likelihood L counts as floor + (1 − floor)·L. The bid model is a
 * summary of how the table bots bid, and no summary is right about every
 * hand (nor does everyone at a table bid like a bot), so a hand the model
 * calls all but impossible for a bid is only made unlikely, never ruled out.
 */
export interface BidTrust {
  readonly floor: number;
  /** Read round-2 bids suit by suit (BOT_BIDDING_BY_SUIT) rather than by the hand's best suit alone. */
  readonly bySuit?: boolean;
  /** Whose bidding each seat's bids are read as, by seat; the Expert bots' where left out. */
  readonly styles?: readonly (BidStyle | undefined)[];
  /** `floor` seat by seat, for a seat whose bids deserve less trust (a person's, say). */
  readonly floors?: readonly (number | undefined)[];
}

/** The plain bid model taken at its word: the sampler's default, and how the Strong bots read the bidding. */
export const FULL_TRUST: BidTrust = { floor: 0 };

/** How well a deal fits the bids other players made, going by how the table bots bid. */
export function bidWeight(view: PlayerView, deal: HandState, trust: BidTrust = FULL_TRUST): number {
  const rounds = bidRounds(view.bids, view.dealer);
  let weight = 1;
  view.bids.forEach((entry, i) => {
    if (entry.seat === view.seat) return;
    const hand = biddingHand(deal, entry.seat, view.pickedUp);
    const round = rounds[i]!;
    const stuck = round === 2 && view.rules.stickTheDealer && entry.seat === view.dealer;
    const likelihood = bidLikelihood(hand, entry, { seat: entry.seat, dealer: view.dealer, upcard: view.upcard, round, stuck, bySuit: trust.bySuit, style: trust.styles?.[entry.seat] });
    const floor = trust.floors?.[entry.seat] ?? trust.floor;
    weight *= floor + (1 - floor) * likelihood;
  });
  return weight;
}

/** One card another player has played, with what was fixed about the moment. */
interface SeenPlay {
  readonly seat: Seat;
  readonly card: Card;
  /** That card and the ones the same player played after it: with the cards still held, the hand it came from. */
  readonly later: readonly Card[];
  readonly ctx: PlayContext;
  readonly facts: TrickFacts;
}

/** The plays other seats have made, for weighting deals by them. */
function seenPlays(view: PlayerView): SeenPlay[] {
  const trump = view.trump;
  if (trump === null || view.maker === null) return [];
  const tricks = view.trick ? [...view.tricks, view.trick] : view.tricks;
  const players = view.sittingOut === null ? 4 : 3;
  const out: SeenPlay[] = [];
  const after: Card[][] = [[], [], [], []];
  for (let t = tricks.length - 1; t >= 0; t--) {
    const plays = tricks[t]!.plays;
    for (let k = plays.length - 1; k >= 0; k--) {
      const { seat, card } = plays[k]!;
      after[seat] = [card, ...after[seat]!];
      if (seat === view.seat) continue;
      const ctx: PlayContext = { trump, seat, maker: view.maker, prior: plays.slice(0, k), players, trickNumber: t };
      out.push({ seat, card, later: after[seat]!, ctx, facts: trickFacts(ctx) });
    }
  }
  return out;
}

/** How well a deal fits the cards other players have played, going by how the table bots play. */
function playWeight(deal: HandState, plays: readonly SeenPlay[], trust: PlayTrust): number {
  let weight = 1;
  for (const p of plays) weight *= playLikelihood([...deal.hands[p.seat]!, ...p.later], p.card, p.ctx, trust.floors?.[p.seat] ?? trust.floor, p.facts);
  return weight;
}

/** How far the cards played are trusted when weighting deals; see SamplingOptions.plays. */
export interface PlayTrust {
  readonly floor: number;
  /** `floor` seat by seat, for seats that play less like the model (a person, the weaker bots). */
  readonly floors?: readonly (number | undefined)[];
}

export interface SamplingOptions {
  /** Candidate deals drawn per deal returned, to start with. */
  readonly oversample?: number;
  /**
   * Keep drawing candidates until they are worth this many evenly weighted
   * ones per deal returned (or `maxOversample` is reached). After a long
   * auction a few candidates can carry most of the weight, and the deals
   * returned are then the same few hands over and over: fine for a bot
   * picking a move, but percentages read off them ("euchred 3%") are not
   * what they seem. 0 (the default) draws the first lot only.
   */
  readonly spread?: number;
  /** Most candidates per deal returned when `spread` asks for more. */
  readonly maxOversample?: number;
  readonly trust?: BidTrust;
  /**
   * Read the cards other players have played as well as their bids (see
   * playmodel.ts). `floor` is the share of every play taken to say nothing.
   * Left out, plays count only for the suits they show a player is out of.
   */
  readonly plays?: PlayTrust;
}

/** How many evenly weighted deals a weighted set is worth (Kish's effective sample size). */
export function effectiveSize(weights: readonly number[]): number {
  let sum = 0;
  let squares = 0;
  for (const w of weights) {
    sum += w;
    squares += w * w;
  }
  return squares > 0 ? (sum * sum) / squares : 0;
}

/**
 * Draws `count` deals, favoring those that fit the bidding. Several candidates
 * are drawn per returned deal and resampled by weight.
 */
export function sampleDeals(view: PlayerView, count: number, rng: () => number, options: number | SamplingOptions = 4): HandState[] {
  const { oversample = 4, spread = 0, maxOversample = 64, trust = FULL_TRUST, plays } = typeof options === "number" ? ({ oversample: options } as SamplingOptions) : options;
  const candidates: HandState[] = [];
  const weights: number[] = [];
  const seen = plays ? seenPlays(view) : [];
  const draw = (n: number) => {
    for (let i = 0; i < n; i++) {
      const deal = sampleDeal(view, rng);
      candidates.push(deal);
      const weight = bidWeight(view, deal, trust);
      weights.push(seen.length > 0 && plays ? weight * playWeight(deal, seen, plays) : weight);
    }
  };
  draw(count * oversample);
  while (spread > 0 && candidates.length < count * maxOversample && effectiveSize(weights) < spread * count) draw(count * oversample);
  const total = weights.reduce((a, b) => a + b, 0);
  if (!(total > 0)) return candidates.slice(0, count);

  // Systematic resampling.
  const out: HandState[] = [];
  const stepSize = total / count;
  let target = rng() * stepSize;
  let acc = 0;
  let i = 0;
  for (let k = 0; k < count; k++) {
    while (acc + weights[i]! < target && i < candidates.length - 1) acc += weights[i++]!;
    out.push(candidates[i]!);
    target += stepSize;
  }
  return out;
}
