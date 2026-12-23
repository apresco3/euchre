import { type Card, type Suit, RANKS, SUITS, cardEquals, cardKey, effectiveSuit } from "../engine/cards";
import { type Action, type LoggedAction, type Phase, type Seat, SEATS, type Trick, nextSeat, partnerOf, trickWinner } from "../engine/hand";
import { createRng } from "../engine/rng";
import type { PlayerView } from "../engine/view";
import type { Table } from "../ai/rollout";
import { type KnownCards, sampleDeal } from "../ai/sampler";
import type { BotLevel, SearchOptions } from "../ai/search";

/**
 * A position set up by hand for the Hand lab: what one player can see at
 * the moment of a decision, and who they take the other three to be.
 *
 * `validatePosition` checks it against the rules and turns it into the
 * `PlayerView` the bots and the review work from, or says what is wrong in
 * plain words. Nothing here deals cards: the view holds only what the
 * description states.
 */

/** How a seat bids, next to its level: at the bots' usual line, or calling on less or on more. */
export type BidLooseness = "standard" | "loose" | "tight";

/**
 * What each looseness does to a seat's search: the edge a call must show
 * over passing (the bots' own is CALL_MARGIN, 0.05 expected points). A Casual seat bids
 * by rule and is not affected.
 */
export const BID_STYLES: Record<BidLooseness, Partial<SearchOptions>> = {
  standard: {},
  loose: { callMargin: -0.1 },
  tight: { callMargin: 0.2 },
};

export interface SeatModel {
  /** The bot that plays this seat for the rest of the hand, and whose bids and plays so far are read as. Expert where left out. */
  readonly level?: BotLevel;
  readonly bidding?: BidLooseness;
}

/**
 * A place at the table as players name it: 1 is first to act (left of the
 * dealer), 2 the dealer's partner, 3 the third to act, 4 the dealer.
 * Everything a player reads uses these, never the engine's seats 0 to 3.
 * Inside the lab place p is engine seat p − 1 and the dealer is always
 * seat 3 (`seatOf`, `placeOf`), so lists "by seat" below have place 1 first.
 */
export type Place = 1 | 2 | 3 | 4;
export const LAB_DEALER: Seat = 3;
export const seatOf = (place: Place): Seat => (place - 1) as Seat;
export const placeOf = (seat: Seat): Place => (seat + 1) as Place;

export interface LabPosition {
  /** Your place: 1 first to act, 2 the dealer's partner, 3 third to act, 4 the dealer. */
  readonly position: Place;
  readonly upcard: Card;
  /** The cards you hold now: five while bidding, six when discarding, fewer as tricks are played. */
  readonly hand: readonly Card[];
  /**
   * The bids so far, in order from the dealer's left. Left out, everyone
   * before you has passed, in `round` 1 or 2 (round 1 where that is left
   * out too).
   */
  readonly bids?: readonly Action[];
  readonly round?: 1 | 2;
  /** What you threw away, when you are the dealer and picked the upcard up earlier in the hand. */
  readonly discard?: Card;
  /** The cards played so far, trick by trick, each trick in the order played. */
  readonly tricks?: readonly (readonly Card[])[];
  /** The match score before this hand: your side's points, then the other side's. 0–0 where left out. */
  readonly score?: readonly [number, number];
  /** On where left out. */
  readonly stickTheDealer?: boolean;
  /** Cards you know another player holds now, by place (the first list is S1's). */
  readonly holds?: readonly (readonly Card[] | null | undefined)[];
  /** Suits you know another player is out of, by place (the left bower counts as trump once trump is named). */
  readonly voids?: readonly (readonly Suit[] | null | undefined)[];
  /** Who the other players are, by place. Your own entry is ignored: after the decision you are played as an Expert. */
  readonly table?: readonly (SeatModel | null | undefined)[];
}

export interface LabIssue {
  /** The part of the description the problem is in. */
  readonly field: "position" | "upcard" | "hand" | "bids" | "round" | "discard" | "tricks" | "score" | "holds" | "voids" | "table" | "rules";
  readonly message: string;
}

/** A description with everything spelled out (bids, score, rules), as a link stores it. */
export type FullPosition = Required<Pick<LabPosition, "position" | "upcard" | "hand" | "bids" | "tricks" | "score" | "stickTheDealer">> & Pick<LabPosition, "discard" | "holds" | "voids" | "table">;

/** A position that passed every check, ready to evaluate. */
export interface ValidPosition {
  readonly ok: true;
  /** What the seat to act can see. */
  readonly view: PlayerView;
  readonly position: FullPosition;
  readonly round: 1 | 2;
  /** Cards and voids stated beyond what the view shows, for the sampler. */
  readonly known: KnownCards;
  /** The other seats as the playouts take them. */
  readonly table: Table;
  /** Whose bids and plays so far each seat's are read as. */
  readonly styles: readonly BotLevel[];
}

export type PositionCheck = ValidPosition | { readonly ok: false; readonly issues: readonly LabIssue[] };

/** The four places by engine seat, as a player reads them. */
export const SEAT_NAMES = ["S1", "S2 (the dealer's partner)", "S3", "S4 (the dealer)"] as const;
const SUIT_SIGNS: Record<Suit, string> = { spades: "♠", hearts: "♥", clubs: "♣", diamonds: "♦" };
/** A card as people write it: J♠, 10♥. */
export const cardName = (card: Card): string => card.rank + SUIT_SIGNS[card.suit];

const isSeat = (x: unknown): x is Seat => x === 0 || x === 1 || x === 2 || x === 3;
const isCard = (x: unknown): x is Card => typeof x === "object" && x !== null && SUITS.includes((x as Card).suit) && RANKS.includes((x as Card).rank);
const isSuit = (x: unknown): x is Suit => SUITS.includes(x as Suit);
const LEVELS: readonly BotLevel[] = ["expert", "strong", "casual"];
const LOOSENESS: readonly BidLooseness[] = ["standard", "loose", "tight"];
export const LAB_TARGET = 10;

/** Checks a description and builds the view it describes. */
export function validatePosition(input: LabPosition): PositionCheck {
  const issues: LabIssue[] = [];
  const bad = (field: LabIssue["field"], message: string) => {
    issues.push({ field, message });
  };
  const fail = (): PositionCheck => ({ ok: false, issues });

  // The shape of things first: nothing below can be checked on a description that isn't one.
  if (typeof input !== "object" || input === null) return { ok: false, issues: [{ field: "hand", message: "There is no position here." }] };
  if (!isSeat(input.position - 1)) bad("position", "Your place has to be 1 (first to act), 2 (the dealer's partner), 3 or 4 (the dealer).");
  if (!isCard(input.upcard)) bad("upcard", "The turned-up card is missing or isn't a euchre card (9 to ace).");
  if (!Array.isArray(input.hand) || !input.hand.every(isCard)) bad("hand", "Your hand has to be a list of euchre cards (9 to ace).");
  if (input.bids !== undefined && (!Array.isArray(input.bids) || !input.bids.every(isBid))) bad("bids", "Each bid has to be a pass, an order-up or a suit named, alone or not.");
  if (input.round !== undefined && input.round !== 1 && input.round !== 2) bad("round", "The bidding round is 1 or 2.");
  if (input.discard !== undefined && !isCard(input.discard)) bad("discard", "The discard isn't a euchre card.");
  if (input.tricks !== undefined && (!Array.isArray(input.tricks) || !input.tricks.every((t) => Array.isArray(t) && t.every(isCard)))) bad("tricks", "The cards played have to be listed trick by trick.");
  const score = input.score ?? [0, 0];
  if (!Array.isArray(score) || score.length !== 2 || !score.every((n) => Number.isInteger(n) && n >= 0 && n < LAB_TARGET)) bad("score", `Each side's score has to be a whole number from 0 to ${LAB_TARGET - 1}: the game is to ${LAB_TARGET}.`);
  const bySeat = (x: unknown, each: (v: unknown) => boolean) => x === undefined || (Array.isArray(x) && x.length <= 4 && x.every((v) => v === null || v === undefined || each(v)));
  if (!bySeat(input.holds, (v) => Array.isArray(v) && v.every(isCard))) bad("holds", "Known cards have to be lists of cards, one list per seat.");
  if (!bySeat(input.voids, (v) => Array.isArray(v) && v.every(isSuit))) bad("voids", "Known voids have to be lists of suits, one list per seat.");
  const model = (v: unknown) => typeof v === "object" && v !== null && ((v as SeatModel).level === undefined || LEVELS.includes((v as SeatModel).level!)) && ((v as SeatModel).bidding === undefined || LOOSENESS.includes((v as SeatModel).bidding!));
  if (!bySeat(input.table, model)) bad("table", "A seat's level is casual, strong or expert, and its bidding standard, loose or tight.");
  if (input.stickTheDealer !== undefined && typeof input.stickTheDealer !== "boolean") bad("rules", "Stick the dealer is on or off.");
  if (issues.length > 0) return fail();

  const dealer = LAB_DEALER;
  const seat = seatOf(input.position);
  const { upcard } = input;
  const hand = input.hand;
  const stick = input.stickTheDealer ?? true;
  const rules = { stickTheDealer: stick, pointsToWin: LAB_TARGET };
  const tricksIn = input.tricks ?? [];
  const name = (s: Seat) => (s === seat ? "you" : SEAT_NAMES[s]);
  const Name = (s: Seat) => (s === seat ? "You" : SEAT_NAMES[s]);

  // Every card is in one place.
  const placed = new Map<string, string>();
  const place = (card: Card, where: string, field: LabIssue["field"]) => {
    const key = cardKey(card);
    const before = placed.get(key);
    if (before !== undefined) bad(field, `The ${cardName(card)} is ${where}, but it is also ${before}.`);
    else placed.set(key, where);
  };
  for (const card of hand) place(card, "in your hand", "hand");
  tricksIn.forEach((trick, t) => trick.forEach((card: Card) => place(card, `played to trick ${t + 1}`, "tricks")));
  if (input.discard) place(input.discard, "your discard", "discard");
  SEATS.forEach((s) => (input.holds?.[s] ?? []).forEach((card) => place(card, `said to be in ${SEAT_NAMES[s]}'s hand`, "holds")));
  if (issues.length > 0) return fail();

  // The bidding.
  let bidsIn = input.bids;
  if (bidsIn === undefined) {
    const before = (seat - dealer + 3) % 4;
    bidsIn = new Array<Action>((input.round === 2 ? 4 : 0) + before).fill({ type: "pass" });
  }
  const bids: LoggedAction[] = [];
  let turn = nextSeat(dealer);
  let round: 1 | 2 = 1;
  let trump: Suit | null = null;
  let maker: Seat | null = null;
  let alone = false;
  let over = false;
  for (const [i, action] of bidsIn.entries()) {
    const nth = `Bid ${i + 1} (${SEAT_NAMES[turn]})`;
    if (maker !== null) {
      bad("bids", `${nth} comes after trump was named: the bidding ends with the call.`);
      break;
    }
    if (over) {
      bad("bids", `${nth} comes after everyone passed twice: with stick the dealer off the hand is thrown in.`);
      break;
    }
    if (action.type === "pass") {
      if (round === 2 && turn === dealer) {
        if (stick) {
          bad("bids", `${nth}: with stick the dealer on, the dealer can't pass in round 2.`);
          break;
        }
        over = true;
      }
      bids.push({ seat: turn, action });
      if (turn === dealer) round = 2;
      turn = nextSeat(turn);
    } else if (action.type === "orderUp") {
      if (round !== 1) {
        bad("bids", `${nth} orders up, but the upcard was turned down: in round 2 a suit is named.`);
        break;
      }
      bids.push({ seat: turn, action });
      [trump, maker, alone] = [upcard.suit, turn, action.alone];
    } else if (action.type === "callTrump") {
      if (round !== 2) {
        bad("bids", `${nth} names a suit, but in round 1 the only call is to order up the ${cardName(upcard)}.`);
        break;
      }
      if (action.suit === upcard.suit) {
        bad("bids", `${nth} names ${action.suit}, the suit that was turned down.`);
        break;
      }
      bids.push({ seat: turn, action });
      [trump, maker, alone] = [action.suit, turn, action.alone];
    }
  }
  if (input.round !== undefined && input.bids !== undefined && maker === null && issues.length === 0 && input.round !== round) bad("round", `The bids given leave the bidding in round ${round}, not round ${input.round}.`);
  if (over && issues.length === 0) bad("bids", "Everyone passed twice and the hand was thrown in: there is no decision left.");
  if (issues.length > 0) return fail();

  const sittingOut = maker !== null && alone ? partnerOf(maker) : null;
  const orderedUp = bids.some((b) => b.action.type === "orderUp");
  const pickedUp = orderedUp && sittingOut !== dealer;
  const mine = (s: Seat) => s === seat;

  let phase: Phase;
  const tricks: Trick[] = [];
  let trick: Trick | null = null;
  const handSizes = [5, 5, 5, 5];
  const voids = SEATS.map(() => new Set<Suit>());

  if (maker === null) {
    phase = round === 1 ? "bid1" : "bid2";
    if (turn !== seat) bad("bids", `After these bids it is ${SEAT_NAMES[turn]}'s turn to bid, not yours (S${seat + 1}).`);
    if (tricksIn.length > 0) bad("tricks", "Cards can't have been played before trump is named.");
    if (input.discard) bad("discard", "Nobody has picked the upcard up yet, so there is no discard.");
    if (hand.length !== 5) bad("hand", `You hold five cards while bidding, not ${hand.length}.`);
    if (hand.some((c) => cardEquals(c, upcard))) bad("hand", `The ${cardName(upcard)} is the turned-up card, so it can't be in your hand.`);
    SEATS.forEach((s) => {
      if ((input.holds?.[s] ?? []).some((c) => cardEquals(c, upcard))) bad("holds", `The ${cardName(upcard)} is the turned-up card, so it can't be in ${SEAT_NAMES[s]}'s hand.`);
    });
  } else {
    const trumpSuit = trump!;
    const discarding = pickedUp && mine(dealer) && tricksIn.length === 0 && input.discard === undefined;
    if (sittingOut === seat) bad("position", "Your partner is going alone, so you sit this hand out and have nothing to decide.");
    else if (discarding) {
      phase = "discard";
      handSizes[dealer] = 6;
      if (hand.length !== 6) bad("hand", `You picked up the ${cardName(upcard)}, so you hold six cards until you discard (you list ${hand.length}). If you have discarded already, say which card.`);
      else if (!hand.some((c) => cardEquals(c, upcard))) bad("hand", `You picked up the ${cardName(upcard)}: it has to be among your six cards.`);
    } else {
      phase = "play";
      if (input.discard !== undefined && !(pickedUp && mine(dealer))) bad("discard", "Only the dealer discards, and only after picking the upcard up; you can only know your own discard.");
      // Who the upcard can be with.
      const upcardSeen = (where: string, holder: Seat) => {
        if (!pickedUp) bad("tricks", `The ${cardName(upcard)} was turned down (or the dealer is sitting out), so it is out of play, yet it is ${where}.`);
        else if (holder !== dealer) bad("tricks", `The ${cardName(upcard)} went to the dealer, yet it is ${where}.`);
      };
      if (hand.some((c) => cardEquals(c, upcard))) upcardSeen("in your hand", seat);
      SEATS.forEach((s) => {
        if ((input.holds?.[s] ?? []).some((c) => cardEquals(c, upcard))) upcardSeen(`said to be in ${SEAT_NAMES[s]}'s hand`, s);
      });

      // The cards played.
      const players = sittingOut === null ? 4 : 3;
      const next = (s: Seat): Seat => {
        const n = nextSeat(s);
        return n === sittingOut ? nextSeat(n) : n;
      };
      let leader = next(dealer);
      turn = leader;
      const myPlays: { card: Card; led: Suit; trick: number }[] = [];
      if (tricksIn.length > 5) bad("tricks", "A hand has five tricks.");
      tricksIn.slice(0, 5).forEach((cards, t) => {
        if (issues.length > 0) return;
        const last = t === tricksIn.length - 1;
        if (cards.length > players) bad("tricks", `Trick ${t + 1} has ${cards.length} cards, but only ${players} players are in the hand.`);
        else if (cards.length === 0) bad("tricks", `Trick ${t + 1} is empty: leave it out.`);
        else if (cards.length < players && !last) bad("tricks", `Trick ${t + 1} has only ${cards.length} of its ${players} cards, yet a later trick has been started.`);
        if (issues.length > 0) return;
        let s = leader;
        const plays = cards.map((card: Card) => {
          const play = { seat: s, card };
          s = next(s);
          return play;
        });
        const led = effectiveSuit(plays[0]!.card, trumpSuit);
        for (const play of plays) {
          handSizes[play.seat]!--;
          if (cardEquals(play.card, upcard)) upcardSeen(`played by ${name(play.seat)} to trick ${t + 1}`, play.seat);
          const suit = effectiveSuit(play.card, trumpSuit);
          if (voids[play.seat]!.has(suit)) bad("tricks", `${Name(play.seat)} did not follow ${suit} earlier in the hand, yet the ${cardName(play.card)} is ${play.seat === seat ? "yours" : "theirs"} on trick ${t + 1}.`);
          if (suit !== led) voids[play.seat]!.add(led);
          if (mine(play.seat)) myPlays.push({ card: play.card, led, trick: t + 1 });
        }
        if (cards.length === players) {
          const winner = trickWinner(plays, trumpSuit);
          tricks.push({ leader, plays, winner });
          leader = winner;
          turn = winner;
        } else {
          trick = { leader, plays, winner: null };
          turn = s;
        }
      });
      if (issues.length === 0) {
        if (tricks.length === 5) bad("tricks", "All five tricks have been played: the hand is over.");
        else {
          if (trick === null) trick = { leader, plays: [], winner: null };
          if (turn !== seat) bad("tricks", `After these cards it is ${SEAT_NAMES[turn]}'s turn to play, not yours (S${seat + 1}).`);
        }
        const played = 5 - handSizes[seat]!;
        if (hand.length !== handSizes[seat]) bad("hand", `After playing ${played} ${played === 1 ? "card" : "cards"} you hold ${handSizes[seat]}, not ${hand.length}.`);
        if (pickedUp && mine(dealer) && input.discard === undefined) bad("discard", "You picked the upcard up: say which card you discarded.");
        // My own plays have to have followed suit with the cards I held at the time.
        const later: Card[] = [...hand];
        for (let i = myPlays.length - 1; i >= 0; i--) {
          const p = myPlays[i]!;
          if (effectiveSuit(p.card, trumpSuit) !== p.led) {
            const could = later.find((c) => effectiveSuit(c, trumpSuit) === p.led);
            if (could) bad("tricks", `You played the ${cardName(p.card)} to trick ${p.trick} when ${p.led} were led, but you held the ${cardName(could)} and had to follow suit.`);
          }
          later.push(p.card);
        }
      }
    }
  }
  if (issues.length > 0) return fail();

  // What is said about the other hands.
  const suitOf = (c: Card) => (trump !== null ? effectiveSuit(c, trump) : c.suit);
  const knownHolds: (readonly Card[] | undefined)[] = [undefined, undefined, undefined, undefined];
  const knownVoids: (readonly Suit[] | undefined)[] = [undefined, undefined, undefined, undefined];
  const allPlayed = tricksIn.flat();
  for (const s of SEATS) {
    const cards = input.holds?.[s] ?? [];
    const out = input.voids?.[s] ?? [];
    if (s === seat) {
      if (cards.length > 0) bad("holds", "Your own cards go in your hand, not in the known cards.");
      if (out.length > 0) bad("voids", "Your own voids follow from your hand.");
      continue;
    }
    // The upcard takes one of the dealer's places unless it has been played or the dealer can't be holding it.
    const upcardThere = pickedUp && s === dealer && phase! === "play" && handSizes[s]! > 0 && !allPlayed.some((c) => cardEquals(c, upcard)) && !cards.some((c) => cardEquals(c, upcard)) && !voids[s]!.has(suitOf(upcard)) && !out.includes(suitOf(upcard));
    if (cards.length + (upcardThere ? 1 : 0) > handSizes[s]!) bad("holds", `${SEAT_NAMES[s]} holds ${handSizes[s]} ${handSizes[s] === 1 ? "card" : "cards"} now; ${cards.length} are listed${upcardThere ? " on top of the upcard" : ""}.`);
    for (const card of cards) {
      if (voids[s]!.has(suitOf(card))) bad("holds", `${SEAT_NAMES[s]} did not follow ${suitOf(card)} earlier, so can't be holding the ${cardName(card)}.`);
      else if (out.includes(suitOf(card))) bad("holds", `${SEAT_NAMES[s]} is said to be out of ${suitOf(card)} and to hold the ${cardName(card)}.`);
    }
    if (cards.length > 0) knownHolds[s] = cards;
    if (out.length > 0) knownVoids[s] = out;
  }
  if (issues.length > 0) return fail();

  const view: PlayerView = {
    seat,
    rules,
    dealer,
    phase: phase!,
    turn: seat,
    upcard,
    trump,
    maker,
    alone,
    sittingOut,
    hand,
    handSizes,
    pickedUp,
    discarded: input.discard ?? null,
    bids,
    tricks,
    trick,
  };
  const known: KnownCards = { ...(knownHolds.some(Boolean) ? { holds: knownHolds } : {}), ...(knownVoids.some(Boolean) ? { voids: knownVoids } : {}) };

  // Last: some deal of the hidden cards has to fit all of it.
  try {
    sampleDeal(view, createRng(1), known);
  } catch {
    bad("holds", "No deal of the hidden cards fits everything stated: the suits players are out of leave no place for some of the cards.");
    return fail();
  }

  const models = SEATS.map((s) => (s === seat ? undefined : (input.table?.[s] ?? undefined)));
  const styles = SEATS.map((s) => models[s]?.level ?? "expert");
  const table: Table = {
    level: "expert",
    levels: styles,
    tweaks: SEATS.map((s) => (models[s]?.bidding ? BID_STYLES[models[s]!.bidding!] : undefined)),
  };
  const plain = (m: SeatModel | undefined) => !m || ((m.level ?? "expert") === "expert" && (m.bidding ?? "standard") === "standard");
  const tableOut = models.every(plain) ? undefined : SEATS.map((s) => (s === seat ? null : { level: models[s]?.level ?? "expert", bidding: models[s]?.bidding ?? "standard" }));
  return {
    ok: true,
    view,
    round: orderedUp ? 1 : round,
    known,
    table,
    styles,
    position: {
      position: input.position,
      upcard,
      hand,
      bids: bids.map((b) => b.action),
      tricks: tricksIn,
      score: [score[0]!, score[1]!],
      stickTheDealer: stick,
      ...(input.discard ? { discard: input.discard } : {}),
      ...(known.holds ? { holds: SEATS.map((s) => knownHolds[s] ?? null) } : {}),
      ...(known.voids ? { voids: SEATS.map((s) => knownVoids[s] ?? null) } : {}),
      ...(tableOut ? { table: tableOut } : {}),
    },
  };
}

function isBid(x: unknown): x is Action {
  if (typeof x !== "object" || x === null) return false;
  const a = x as Action;
  if (a.type === "pass") return true;
  if (a.type === "orderUp") return typeof a.alone === "boolean";
  if (a.type === "callTrump") return typeof a.alone === "boolean" && isSuit(a.suit);
  return false;
}

/** The checked position, or an error listing everything wrong with it. */
export function requirePosition(input: LabPosition): ValidPosition {
  const check = validatePosition(input);
  if (!check.ok) throw new PositionError(check.issues);
  return check;
}

export class PositionError extends Error {
  constructor(readonly issues: readonly LabIssue[]) {
    super(issues.map((i) => i.message).join(" "));
  }
}
