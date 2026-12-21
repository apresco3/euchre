import type { Card, Suit } from "./cards";
import type { HandState, LoggedAction, Phase, Rules, Seat, Trick } from "./hand";

/**
 * Everything one seat is allowed to know. Bots and the analysis only ever
 * see this, never the full HandState, so they can't peek at hidden cards.
 */
export interface PlayerView {
  readonly seat: Seat;
  readonly rules: Rules;
  readonly dealer: Seat;
  readonly phase: Phase;
  readonly turn: Seat;
  readonly upcard: Card;
  readonly trump: Suit | null;
  readonly maker: Seat | null;
  readonly alone: boolean;
  readonly sittingOut: Seat | null;
  /** This seat's own cards. */
  readonly hand: readonly Card[];
  /** How many cards each seat holds. */
  readonly handSizes: readonly number[];
  /** Whether the dealer picked up the upcard. */
  readonly pickedUp: boolean;
  /** The dealer's discard, only when this seat is the dealer. */
  readonly discarded: Card | null;
  /** Passes and trump calls, in order. */
  readonly bids: readonly LoggedAction[];
  readonly tricks: readonly Trick[];
  readonly trick: Trick | null;
}

export function observe(state: HandState, seat: Seat): PlayerView {
  const pickedUp = state.log.some((e) => e.action.type === "orderUp") && state.sittingOut !== state.dealer;
  return {
    seat,
    rules: state.rules,
    dealer: state.dealer,
    phase: state.phase,
    turn: state.turn,
    upcard: state.upcard,
    trump: state.trump,
    maker: state.maker,
    alone: state.alone,
    sittingOut: state.sittingOut,
    hand: state.hands[seat]!,
    handSizes: state.hands.map((h) => h.length),
    pickedUp,
    discarded: seat === state.dealer ? state.discarded : null,
    bids: state.log.filter((e) => e.action.type === "pass" || e.action.type === "orderUp" || e.action.type === "callTrump"),
    tricks: state.tricks,
    trick: state.trick,
  };
}

/** Which bidding round each bid was made in. */
export function bidRounds(bids: readonly LoggedAction[], dealer: Seat): (1 | 2)[] {
  let round: 1 | 2 = 1;
  return bids.map((e) => {
    const r = round;
    if (round === 1 && e.seat === dealer && e.action.type === "pass") round = 2;
    return r;
  });
}
