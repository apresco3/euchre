import { type Card, type Suit, cardEquals, createDeck, effectiveSuit } from "../engine/cards";
import { type HandState, type LoggedAction, type Seat, SEATS } from "../engine/hand";
import { type PlayerView, bidRounds } from "../engine/view";
import { type BidStyle, type HoldingTable, SUIT_BIT, bidLikelihood, cardValue, shapeValue } from "./heuristic";
import { type BidShift, modelLikelihood } from "./bidmodel";
import { PLAY_MODELS, type PlayContext, type TrickFacts, playLikelihood, trickFacts } from "./playmodel";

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
  readonly voidBits: number;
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

/** A place hidden cards go, before any are dealt. */
interface SlotPlan {
  readonly owner: Slot["owner"];
  readonly capacity: number;
  readonly voids: ReadonlySet<Suit>;
  /** The same suits as bits (SUIT_BIT). */
  readonly voidBits: number;
  /** Cards known to be there: the picked-up upcard, and any the caller says are held (KnownCards). */
  readonly holds: readonly Card[];
}

/**
 * More that is known about the hidden cards than the view itself shows, for
 * a position set up by hand ("say partner holds the right bower"). Both are
 * by seat. Left out, the sampler goes by the view alone.
 */
export interface KnownCards {
  /** Cards a seat is holding now. */
  readonly holds?: readonly (readonly Card[] | undefined)[];
  /** Suits a seat holds none of (counting the left bower as trump once trump is named). */
  readonly voids?: readonly (readonly Suit[] | undefined)[];
}

/** What every deal for one view has in common, worked out once. */
interface DealPlan {
  readonly view: PlayerView;
  /** The cards to be dealt out, in deck order. */
  readonly pool: readonly Card[];
  readonly slots: readonly SlotPlan[];
  readonly anyVoids: boolean;
  /** For each card of the pool, the bit of its (effective) suit and how many slots could take it. */
  readonly suitBits: Map<Card, number>;
  readonly fitCounts: Map<Card, number>;
  /** True when every deal is given the upcard in the dealer's hand: it was picked up, hasn't been played and could still be there. */
  readonly upcardHeld: boolean;
}

function planDeal(view: PlayerView, known?: KnownCards): DealPlan {
  const trump = view.trump;
  const played = playedCards(view);
  const voids = knownVoids(view);
  const me = view.seat;
  const pinned = SEATS.flatMap((seat) => (seat === me ? [] : (known?.holds?.[seat] ?? [])));
  const seen = [...view.hand, ...played, view.upcard, ...(view.discarded ? [view.discarded] : []), ...pinned];
  const pool = createDeck().filter((c) => !has(seen, c));

  const slots: { owner: Slot["owner"]; capacity: number; voids: ReadonlySet<Suit>; holds: Card[] }[] = [];
  for (const seat of SEATS) {
    if (seat === me) continue;
    const holds = [...(known?.holds?.[seat] ?? [])];
    for (const suit of known?.voids?.[seat] ?? []) voids[seat]!.add(suit);
    slots.push({ owner: seat, capacity: view.handSizes[seat]! - holds.length, voids: voids[seat]!, holds });
  }
  slots.push({ owner: "kitty", capacity: 3, voids: new Set(), holds: [] });

  // After the dealer picks up and discards, someone else can't see the discard.
  const discardDone = view.pickedUp && view.phase !== "discard";
  const discardHidden = discardDone && view.dealer !== me;
  const discardSlot = discardHidden ? { owner: "discard" as const, capacity: 1, voids: new Set<Suit>(), holds: [] as Card[] } : null;
  if (discardSlot) slots.push(discardSlot);

  // A picked-up upcard that hasn't been played is in the dealer's hand (or was discarded: see settleDiscard).
  let upcardHeld = false;
  if (view.pickedUp && view.dealer !== me && !has(played, view.upcard) && !has(pinned, view.upcard)) {
    const dealerSlot = slots.find((s) => s.owner === view.dealer)!;
    const dealerVoid = trump !== null && dealerSlot.voids.has(effectiveSuit(view.upcard, trump));
    // It went to the discard only if the dealer has shown they can't be holding it.
    const target = discardSlot && (dealerVoid || dealerSlot.capacity === 0) ? discardSlot : dealerSlot;
    target.holds.push(view.upcard);
    target.capacity--;
    upcardHeld = target === dealerSlot;
  }

  const needed = slots.reduce((n, s) => n + s.capacity, 0);
  if (needed !== pool.length) throw new Error(`Sampler mismatch: ${pool.length} cards for ${needed} places`);

  const plans = slots.map((s) => ({ ...s, voidBits: [...s.voids].reduce((bits, suit) => bits | SUIT_BIT[suit], 0) }));
  const suitBits = new Map(pool.map((card) => [card, SUIT_BIT[trump === null ? card.suit : effectiveSuit(card, trump)]]));
  const fitCounts = new Map(pool.map((card) => [card, plans.filter((s) => !(s.voidBits & suitBits.get(card)!)).length]));
  return { view, pool, slots: plans, anyVoids: plans.some((s) => s.voidBits !== 0), suitBits, fitCounts, upcardHeld };
}

/** One random deal of the hidden cards consistent with the view's hard facts, whatever that makes of the bids, the plays and the dealer's discard. */
export function sampleDeal(view: PlayerView, rng: () => number, known?: KnownCards): HandState {
  return dealFrom(planDeal(view, known), rng);
}

function dealFrom(plan: DealPlan, rng: () => number): HandState {
  const { view } = plan;
  const me = view.seat;
  const slots: Slot[] = plan.slots.map((s) => ({ owner: s.owner, capacity: s.capacity, voids: s.voids, voidBits: s.voidBits, cards: [...s.holds] }));

  assign(plan, slots, rng);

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
function assign(plan: DealPlan, slots: Slot[], rng: () => number): void {
  const pool = plan.pool.slice();
  if (!plan.anyVoids) {
    // Nobody has shown a void: any split is possible, so shuffle and deal.
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const swap = pool[i]!;
      pool[i] = pool[j]!;
      pool[j] = swap;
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
  const { suitBits, fitCounts } = plan;
  // Most-constrained first, ties broken at random: sorted by slots that could take the card, plus a random fraction.
  const n = pool.length;
  const keys = new Float64Array(n);
  const order = new Array<Card>(n);
  for (let i = 0; i < n; i++) {
    const card = pool[i]!;
    const key = fitCounts.get(card)! + rng();
    let j = i - 1;
    while (j >= 0 && keys[j]! > key) {
      keys[j + 1] = keys[j]!;
      order[j + 1] = order[j]!;
      j--;
    }
    keys[j + 1] = key;
    order[j + 1] = card;
  }
  const bits = order.map((card) => suitBits.get(card)!);

  const count = slots.length;
  // The slots still to try for the card at each depth, as bits.
  const step = (i: number): boolean => {
    if (i === n) return true;
    const card = order[i]!;
    const bit = bits[i]!;
    let open = 0;
    let total = 0;
    for (let k = 0; k < count; k++) {
      const s = slots[k]!;
      if (s.capacity > 0 && !(s.voidBits & bit)) {
        open |= 1 << k;
        total += s.capacity;
      }
    }
    // Pick slots in random order, weighted by how much room each has left.
    while (open) {
      let r = rng() * total;
      let k = 0;
      for (;;) {
        if (open & (1 << k)) {
          const room = slots[k]!.capacity;
          if (r < room) break;
          r -= room;
        }
        k++;
      }
      const slot = slots[k]!;
      open &= ~(1 << k);
      total -= slot.capacity;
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

/** The cards each seat has played so far, in order. */
function playedBySeat(view: PlayerView): Card[][] {
  const out: Card[][] = [[], [], [], []];
  for (const trick of view.trick ? [...view.tricks, view.trick] : view.tricks) for (const p of trick.plays) out[p.seat]!.push(p.card);
  return out;
}

/** The five cards a seat held when the bidding happened; `played` is what it has played since. */
function biddingHand(deal: HandState, seat: Seat, pickedUp: boolean, played: readonly Card[]): Card[] {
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
  /** Read round-1 bids by what a hand holds in the turned-up suit as well (HoldingTable); left out, by strength alone. */
  readonly holding?: HoldingTable;
  /**
   * Read every bid card by card (modelLikelihood in bidmodel.ts) and not by
   * the strength of the hand: the closest reading of how the bots bid, and
   * takes the place of `bySuit` and `holding`. A Casual bot's bids are
   * read as before: it counts its hand its own way. (The Strong bots' bids
   * fit the Experts' numbers as they are.)
   */
  readonly cards?: boolean;
  /** With `cards`: how the others at this table bid, where it is not as our own bots do. */
  readonly shift?: BidShift;
}

/** The plain bid model taken at its word: the sampler's default, and how the Strong bots read the bidding. */
export const FULL_TRUST: BidTrust = { floor: 0 };

/** One bid another player made, with everything about it that does not depend on the hidden cards. */
interface SeenBid {
  readonly entry: LoggedAction;
  readonly ctx: Parameters<typeof bidLikelihood>[2];
  readonly floor: number;
  /** Read card by card (BidTrust.cards) and not by strength. */
  readonly cards: boolean;
}

interface BidPlan {
  readonly bids: readonly SeenBid[];
  readonly shift?: BidShift | undefined;
  readonly played: readonly (readonly Card[])[];
  readonly pickedUp: boolean;
}

function planBids(view: PlayerView, trust: BidTrust): BidPlan {
  const rounds = bidRounds(view.bids, view.dealer);
  const bids: SeenBid[] = [];
  view.bids.forEach((entry, i) => {
    if (entry.seat === view.seat) return;
    const round = rounds[i]!;
    const stuck = round === 2 && view.rules.stickTheDealer && entry.seat === view.dealer;
    const ctx = { seat: entry.seat, dealer: view.dealer, upcard: view.upcard, round, stuck, bySuit: trust.bySuit, style: trust.styles?.[entry.seat], ...(trust.holding ? { holding: trust.holding } : {}) };
    bids.push({ entry, ctx, floor: trust.floors?.[entry.seat] ?? trust.floor, cards: trust.cards === true && ctx.style !== "casual" });
  });
  return { bids, played: playedBySeat(view), pickedUp: view.pickedUp, shift: trust.shift };
}

function weighBids(plan: BidPlan, deal: HandState): number {
  let weight = 1;
  let seat = -1;
  let hand: Card[] = [];
  for (const bid of plan.bids) {
    // A seat's bids come one after another often enough to keep its hand.
    if (bid.entry.seat !== seat) {
      seat = bid.entry.seat;
      hand = biddingHand(deal, bid.entry.seat, plan.pickedUp, plan.played[seat]!);
    }
    weight *= bid.floor + (1 - bid.floor) * (bid.cards ? modelLikelihood(hand, bid.entry.action, bid.ctx, plan.shift) : bidLikelihood(hand, bid.entry, bid.ctx));
  }
  return weight;
}

/** How well a deal fits the bids other players made, going by how the table bots bid. */
export function bidWeight(view: PlayerView, deal: HandState, trust: BidTrust = FULL_TRUST): number {
  return weighBids(planBids(view, trust), deal);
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
  for (const p of plays) {
    const style = trust.styles?.[p.seat];
    weight *= playLikelihood([...deal.hands[p.seat]!, ...p.later], p.card, p.ctx, trust.floors?.[p.seat] ?? trust.floor, p.facts, style ? PLAY_MODELS[style] : undefined);
  }
  return weight;
}

/**
 * How a hidden discard is read. A dealer who picks up throws the card that
 * leaves the best hand, so a deal in which the ace of trump lies under the
 * deck is not a likely one: left unread, the discard is any unseen card and
 * the dealer's hand comes out weaker than dealers' hands are (a fifth of the
 * discards were trump; the bots throw one in a thousand).
 */
export interface DiscardTrust {
  /** Share of throws taken to be any of the six cards alike. */
  readonly floor: number;
  /** `floor` seat by seat, for a dealer who throws less like the model (a person). */
  readonly floors?: readonly (number | undefined)[];
  /** Whose throws each seat's are read as (DISCARD_SOFTNESS); the Experts' where left out. */
  readonly styles?: readonly (BidStyle | undefined)[];
}

/**
 * How closely each level keeps to the best throw: a card that leaves the
 * hand worth `gap` less (handValue) than the best throw does goes
 * e^(−gap / softness) times as often. Cards that leave it worth the same
 * go equally often. Fitted to the bots' own throws with
 * scripts/lab/discard.ts (`throws`).
 */
export const DISCARD_SOFTNESS: Record<BidStyle, number> = { expert: 0.1, strong: 0.22, casual: 0.24 };

/** What reading the discard needs, worked out once for a view. */
interface DiscardPlan {
  readonly dealer: Seat;
  readonly floor: number;
  readonly softness: number;
  /** Value and suit bit of every card the dealer could hold or have thrown. */
  readonly values: Map<Card, number>;
  readonly bits: Map<Card, number>;
  readonly trumpBit: number;
  /** The same of the cards the dealer has played: they were among the six. */
  readonly playedValues: readonly number[];
  readonly playedBits: readonly number[];
  /** Suits the dealer is out of now. */
  readonly voidBits: number;
  /** Cards the caller says the dealer still holds. */
  readonly pinned: readonly Card[];
  readonly upcard: Card;
  readonly upcardHeld: boolean;
}

/** Null when there is no hidden discard to read. */
function planDiscard(plan: DealPlan, trust: DiscardTrust | undefined, known?: KnownCards): DiscardPlan | null {
  const { view } = plan;
  const { trump, dealer } = view;
  if (!trust || trump === null || !plan.slots.some((s) => s.owner === "discard")) return null;
  const bit = (c: Card) => SUIT_BIT[effectiveSuit(c, trump)];
  const cards = [...plan.pool, ...plan.slots.flatMap((s) => s.holds)];
  const played = playedBySeat(view)[dealer]!;
  return {
    dealer,
    floor: trust.floors?.[dealer] ?? trust.floor,
    softness: DISCARD_SOFTNESS[trust.styles?.[dealer] ?? "expert"],
    values: new Map(cards.map((c) => [c, cardValue(c, trump)])),
    bits: new Map(cards.map((c) => [c, bit(c)])),
    trumpBit: SUIT_BIT[trump],
    playedValues: played.map((c) => cardValue(c, trump)),
    playedBits: played.map(bit),
    voidBits: plan.slots.find((s) => s.owner === dealer)!.voidBits,
    pinned: known?.holds?.[dealer] ?? [],
    upcard: view.upcard,
    upcardHeld: plan.upcardHeld,
  };
}

/** Scratch space for settleDiscard: values, suit bits and shares of the dealer's six cards, hidden ones first. */
const sixValues = new Float64Array(6);
const sixBits = new Int32Array(6);
const sixShares = new Float64Array(6);

/**
 * Chooses a deal's discard again from the cards the dealer could have
 * thrown, and returns the weight that makes the draw a fair one.
 *
 * With p(c) the chance that a dealer with these six cards throws c, a deal
 * whose discard is c should count p(c). The deals that differ only in which
 * of the dealer's hidden cards is the discard make a family; `open` of its
 * members fit what is known (a card of a suit the dealer is out of can only
 * be the discard; a card known to be held can't be). Any one of them stands
 * for the family here: the discard is drawn from the open members by p, and
 * the deal weighs the sum of their p, over the number of members the dealing
 * could have come up with, since that is how often the family is met. That
 * number leaves out the upcard, which the dealing always puts in the
 * dealer's hand when it can be there. Six cards whose best throw has since
 * been played are a dealer who didn't throw it, and weigh next to nothing.
 */
function settleDiscard(plan: DiscardPlan, deal: { readonly hands: Card[][]; discarded: Card | null }, rng: () => number): number {
  const held = deal.hands[plan.dealer]!;
  const hidden = held.length + 1;
  const six = hidden + plan.playedValues.length;
  let total = 0;
  let trumps = 0;
  // How many of the six are in each suit, a few bits a suit: suits 1, 2, 4, 8 at shifts 0, 4, 8, 12.
  let counts = 0;
  let stray = -1;
  for (let i = 0; i < six; i++) {
    const card = i < held.length ? held[i]! : i === held.length ? deal.discarded! : null;
    const value = card ? plan.values.get(card)! : plan.playedValues[i - hidden]!;
    const bit = card ? plan.bits.get(card)! : plan.playedBits[i - hidden]!;
    sixValues[i] = value;
    sixBits[i] = bit;
    total += value;
    if (bit === plan.trumpBit) trumps++;
    else counts += SUIT_STEP[bit]!;
    if (card && plan.voidBits & bit) stray = i;
  }
  let best = -Infinity;
  for (let i = 0; i < six; i++) {
    const bit = sixBits[i]!;
    const left = bit === plan.trumpBit ? counts : counts - SUIT_STEP[bit]!;
    const offSuits = (left & 0xf ? 1 : 0) | (left & 0xf0 ? 2 : 0) | (left & 0xf00 ? 4 : 0) | (left & 0xf000 ? 8 : 0);
    const worth = total - sixValues[i]! + shapeValue(bit === plan.trumpBit ? trumps - 1 : trumps, offSuits);
    sixShares[i] = worth;
    if (worth > best) best = worth;
  }
  let sum = 0;
  for (let i = 0; i < six; i++) sum += sixShares[i] = Math.exp((sixShares[i]! - best) / plan.softness);
  const base = plan.floor / six;
  const scale = (1 - plan.floor) / sum;
  let open = 0;
  let share = 0;
  let met = 0;
  for (let i = 0; i < hidden; i++) {
    const card = i < held.length ? held[i]! : deal.discarded!;
    if ((stray >= 0 && i !== stray) || (plan.pinned.length > 0 && has(plan.pinned, card))) {
      sixShares[i] = 0;
      continue;
    }
    share += sixShares[i] = base + scale * sixShares[i]!;
    open |= 1 << i;
    if (!plan.upcardHeld || card !== plan.upcard) met++;
  }
  let r = rng() * share;
  let pick = held.length;
  for (let i = 0; i < hidden; i++) {
    if (!(open & (1 << i))) continue;
    pick = i;
    if ((r -= sixShares[i]!) < 0) break;
  }
  if (pick < held.length) {
    const thrown = held[pick]!;
    held[pick] = deal.discarded!;
    deal.discarded = thrown;
  }
  return share / met;
}

/** One card of a suit, by its bit, in settleDiscard's count of the suits. */
const SUIT_STEP: readonly number[] = [0, 1, 0x10, 0, 0x100, 0, 0, 0, 0x1000];

/** How far the cards played are trusted when weighting deals; see SamplingOptions.plays. */
export interface PlayTrust {
  readonly floor: number;
  /** `floor` seat by seat, for a seat that plays less like the model (a person). */
  readonly floors?: readonly (number | undefined)[];
  /** Whose play each seat's cards are read as (PLAY_MODELS); the Experts' where left out. */
  readonly styles?: readonly (BidStyle | undefined)[];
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
  /** Read what the dealer threw after picking up, when another player can't see it. Left out, it is any unseen card. */
  readonly discard?: DiscardTrust;
  /** Cards and voids known beyond what the view shows (a position set up by hand). */
  readonly known?: KnownCards;
  /** Told, once per call, how many candidate deals were drawn and how many evenly weighted ones they were worth. */
  readonly report?: (drawn: { readonly candidates: number; readonly effective: number }) => void;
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
  const { oversample = 4, spread = 0, maxOversample = 64, trust = FULL_TRUST, plays, discard, known, report } = typeof options === "number" ? ({ oversample: options } as SamplingOptions) : options;
  const candidates: HandState[] = [];
  const weights: number[] = [];
  const seen = plays ? seenPlays(view) : [];
  const plan = planDeal(view, known);
  const bids = planBids(view, trust);
  const thrown = planDiscard(plan, discard, known);
  const draw = (n: number) => {
    for (let i = 0; i < n; i++) {
      const deal = dealFrom(plan, rng);
      candidates.push(deal);
      const fair = thrown ? settleDiscard(thrown, deal as HandState & { hands: Card[][]; discarded: Card | null }, rng) : 1;
      const weight = fair * weighBids(bids, deal);
      weights.push(seen.length > 0 && plays ? weight * playWeight(deal, seen, plays) : weight);
    }
  };
  draw(count * oversample);
  while (spread > 0 && candidates.length < count * maxOversample && effectiveSize(weights) < spread * count) draw(count * oversample);
  const total = weights.reduce((a, b) => a + b, 0);
  report?.({ candidates: candidates.length, effective: effectiveSize(weights) });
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
