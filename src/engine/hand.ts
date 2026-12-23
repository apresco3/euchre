import {
  type Card,
  type Suit,
  SUITS,
  cardEquals,
  cardStrength,
  effectiveSuit,
} from "./cards";

/** Seats go clockwise: 0 South (you), 1 West, 2 North, 3 East. */
export type Seat = 0 | 1 | 2 | 3;
export const SEATS: readonly Seat[] = [0, 1, 2, 3];

/** Team 0 is South/North, team 1 is West/East. */
export type Team = 0 | 1;

export const nextSeat = (seat: Seat): Seat => ((seat + 1) % 4) as Seat;
export const partnerOf = (seat: Seat): Seat => ((seat + 2) % 4) as Seat;
export const teamOf = (seat: Seat): Team => (seat % 2) as Team;

export interface Rules {
  /** If everyone passes twice, the dealer must call trump. */
  readonly stickTheDealer: boolean;
  readonly pointsToWin: number;
  /**
   * The bots at the table play to the match score (see game/botSeed.ts). No rule of play, but kept with
   * them because a game's bots can only be asked again what they did if it is known how they played:
   * missing from every game started before the bots knew the score.
   */
  readonly toScore?: true;
  /** Against a lone caller, the player on the caller's left leads, and not the one on the dealer's. Only in games brought in from elsewhere (src/egn). */
  readonly leadLeftOfLoner?: true;
}

export const DEFAULT_RULES: Rules = { stickTheDealer: true, pointsToWin: 10 };
/** What a new game against the bots is started with. */
export const NEW_GAME_RULES: Rules = { ...DEFAULT_RULES, toScore: true };

export type Phase = "bid1" | "discard" | "bid2" | "play" | "done";

export type Action =
  | { readonly type: "pass" }
  /** Round 1: tell the dealer to pick up the upcard, making its suit trump. */
  | { readonly type: "orderUp"; readonly alone: boolean }
  /** Round 2: name any suit except the upcard's. */
  | { readonly type: "callTrump"; readonly suit: Suit; readonly alone: boolean }
  /** The dealer discards after picking up. */
  | { readonly type: "discard"; readonly card: Card }
  | { readonly type: "play"; readonly card: Card };

export interface PlayedCard {
  readonly seat: Seat;
  readonly card: Card;
}

export interface Trick {
  readonly leader: Seat;
  readonly plays: readonly PlayedCard[];
  readonly winner: Seat | null;
}

export type HandResult =
  | {
      readonly kind: "played";
      readonly makers: Team;
      readonly makerTricks: number;
      readonly alone: boolean;
      readonly scoringTeam: Team;
      readonly points: number;
    }
  /** Everyone passed twice with stick the dealer off; nobody scores. */
  | { readonly kind: "thrownIn" };

export interface LoggedAction {
  readonly seat: Seat;
  readonly action: Action;
}

export interface HandState {
  readonly rules: Rules;
  readonly dealer: Seat;
  /** Cards still held, indexed by seat. */
  readonly hands: readonly (readonly Card[])[];
  readonly upcard: Card;
  /** The three cards left face down after the deal. */
  readonly kitty: readonly Card[];
  readonly phase: Phase;
  /** Whose decision it is; meaningless once the phase is "done". */
  readonly turn: Seat;
  readonly trump: Suit | null;
  readonly maker: Seat | null;
  readonly alone: boolean;
  /** The lone caller's partner, who sits the hand out. */
  readonly sittingOut: Seat | null;
  /** What the dealer discarded after picking up (secret to the other players). */
  readonly discarded: Card | null;
  readonly tricks: readonly Trick[];
  /** The trick being played, or null outside the play phase. */
  readonly trick: Trick | null;
  readonly log: readonly LoggedAction[];
  readonly result: HandResult | null;
}

/**
 * Deals a hand from a deck in the given order. Starting left of the dealer,
 * each seat gets five cards in turn; the next card is the upcard and the
 * last three are the kitty.
 */
export function dealHand(deck: readonly Card[], dealer: Seat, rules: Rules = DEFAULT_RULES): HandState {
  if (deck.length !== 24) throw new Error(`Expected a 24-card deck, got ${deck.length}`);
  const hands: Card[][] = [[], [], [], []];
  let seat = nextSeat(dealer);
  for (let i = 0; i < 4; i++) {
    hands[seat] = deck.slice(i * 5, i * 5 + 5);
    seat = nextSeat(seat);
  }
  return {
    rules,
    dealer,
    hands,
    upcard: deck[20]!,
    kitty: deck.slice(21),
    phase: "bid1",
    turn: nextSeat(dealer),
    trump: null,
    maker: null,
    alone: false,
    sittingOut: null,
    discarded: null,
    tricks: [],
    trick: null,
    log: [],
    result: null,
  };
}

/** The suit led in a trick, counting the left bower as trump. */
export function ledSuit(trick: Trick, trump: Suit): Suit | null {
  const lead = trick.plays[0];
  return lead ? effectiveSuit(lead.card, trump) : null;
}

/** Cards from a hand that may legally be played to the current trick. */
export function playableCards(hand: readonly Card[], trick: Trick, trump: Suit): Card[] {
  const led = ledSuit(trick, trump);
  if (led === null) return [...hand];
  const following = hand.filter((c) => effectiveSuit(c, trump) === led);
  return following.length > 0 ? following : [...hand];
}

/** Every action the player to move may take. Empty once the hand is done. */
export function legalActions(state: HandState): Action[] {
  const { phase, turn, upcard } = state;
  switch (phase) {
    case "bid1":
      return [
        { type: "pass" },
        { type: "orderUp", alone: false },
        { type: "orderUp", alone: true },
      ];
    case "discard":
      return state.hands[turn]!.map((card) => ({ type: "discard", card }));
    case "bid2": {
      const actions: Action[] = [];
      const stuck = state.rules.stickTheDealer && turn === state.dealer;
      if (!stuck) actions.push({ type: "pass" });
      for (const suit of SUITS) {
        if (suit === upcard.suit) continue;
        actions.push({ type: "callTrump", suit, alone: false });
        actions.push({ type: "callTrump", suit, alone: true });
      }
      return actions;
    }
    case "play":
      return playableCards(state.hands[turn]!, state.trick!, state.trump!).map((card) => ({
        type: "play",
        card,
      }));
    case "done":
      return [];
  }
}

export function actionEquals(a: Action, b: Action): boolean {
  switch (a.type) {
    case "pass":
      return b.type === "pass";
    case "orderUp":
      return b.type === "orderUp" && a.alone === b.alone;
    case "callTrump":
      return b.type === "callTrump" && a.suit === b.suit && a.alone === b.alone;
    case "discard":
      return b.type === "discard" && cardEquals(a.card, b.card);
    case "play":
      return b.type === "play" && cardEquals(a.card, b.card);
  }
}

export function isLegal(state: HandState, action: Action): boolean {
  return legalActions(state).some((legal) => actionEquals(legal, action));
}

/** Next seat clockwise that is playing this hand (skips a lone caller's partner). */
export function nextActiveSeat(state: Pick<HandState, "sittingOut">, seat: Seat): Seat {
  const next = nextSeat(seat);
  return next === state.sittingOut ? nextSeat(next) : next;
}

/** Applies a legal action for the player to move and returns the new state. */
export function applyAction(state: HandState, action: Action): HandState {
  if (!isLegal(state, action)) {
    throw new Error(`Illegal action ${JSON.stringify(action)} in phase ${state.phase} for seat ${state.turn}`);
  }
  const seat = state.turn;
  const s: HandState = { ...state, log: [...state.log, { seat, action }] };

  switch (action.type) {
    case "pass":
      if (seat !== s.dealer) return { ...s, turn: nextSeat(seat) };
      if (s.phase === "bid1") return { ...s, phase: "bid2", turn: nextSeat(seat) };
      return { ...s, phase: "done", result: { kind: "thrownIn" } };

    case "orderUp": {
      const called = makeTrump(s, seat, s.upcard.suit, action.alone);
      // If the dealer sits out (their partner went alone), the upcard stays put.
      if (called.sittingOut === s.dealer) return startPlay(called);
      const hands = replaceHand(called.hands, s.dealer, [...called.hands[s.dealer]!, s.upcard]);
      return { ...called, hands, phase: "discard", turn: s.dealer };
    }

    case "discard": {
      const hands = replaceHand(s.hands, seat, removeCard(s.hands[seat]!, action.card));
      return startPlay({ ...s, hands, discarded: action.card });
    }

    case "callTrump":
      return startPlay(makeTrump(s, seat, action.suit, action.alone));

    case "play":
      return playCard(s, seat, action.card);
  }
}

function makeTrump(s: HandState, maker: Seat, trump: Suit, alone: boolean): HandState {
  return { ...s, trump, maker, alone, sittingOut: alone ? partnerOf(maker) : null };
}

function startPlay(s: HandState): HandState {
  const leader = nextActiveSeat(s, s.alone && s.rules.leadLeftOfLoner ? s.maker! : s.dealer);
  return { ...s, phase: "play", turn: leader, trick: { leader, plays: [], winner: null } };
}

function playCard(s: HandState, seat: Seat, card: Card): HandState {
  const hands = replaceHand(s.hands, seat, removeCard(s.hands[seat]!, card));
  const plays = [...s.trick!.plays, { seat, card }];
  const playersInHand = s.sittingOut === null ? 4 : 3;

  if (plays.length < playersInHand) {
    return { ...s, hands, trick: { ...s.trick!, plays }, turn: nextActiveSeat(s, seat) };
  }

  const winner = trickWinner(plays, s.trump!);
  const tricks = [...s.tricks, { leader: s.trick!.leader, plays, winner }];
  if (tricks.length < 5) {
    return { ...s, hands, tricks, trick: { leader: winner, plays: [], winner: null }, turn: winner };
  }
  return { ...s, hands, tricks, trick: null, phase: "done", result: scoreHand({ ...s, tricks }) };
}

export function trickWinner(plays: readonly PlayedCard[], trump: Suit): Seat {
  const led = effectiveSuit(plays[0]!.card, trump);
  let best = plays[0]!;
  for (const play of plays.slice(1)) {
    if (cardStrength(play.card, trump, led) > cardStrength(best.card, trump, led)) best = play;
  }
  return best.seat;
}

/**
 * Standard scoring: makers taking 3 or 4 tricks score 1, all 5 score 2
 * (4 if alone). Makers taking fewer than 3 are euchred; defenders score 2.
 */
export function scoreHand(s: Pick<HandState, "maker" | "alone" | "tricks">): HandResult {
  const makers = teamOf(s.maker!);
  const makerTricks = s.tricks.filter((t) => t.winner !== null && teamOf(t.winner) === makers).length;
  const base = { kind: "played" as const, makers, makerTricks, alone: s.alone };
  if (makerTricks < 3) return { ...base, scoringTeam: (1 - makers) as Team, points: 2 };
  if (makerTricks < 5) return { ...base, scoringTeam: makers, points: 1 };
  return { ...base, scoringTeam: makers, points: s.alone ? 4 : 2 };
}

function removeCard(hand: readonly Card[], card: Card): Card[] {
  const i = hand.findIndex((c) => cardEquals(c, card));
  if (i < 0) throw new Error("Card not in hand");
  return [...hand.slice(0, i), ...hand.slice(i + 1)];
}

function replaceHand(hands: readonly (readonly Card[])[], seat: Seat, hand: Card[]): Card[][] {
  return hands.map((h, i) => (i === seat ? hand : [...h]));
}
