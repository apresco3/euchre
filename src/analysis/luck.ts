import { type HandState, type Seat, type Team, teamOf } from "../engine/hand";
import { mixSeed } from "../engine/rng";
import type { GameReview, HandReview } from "./analyze";

/**
 * "Cards or play?": how much of a game's result was the cards and how much
 * the decisions.
 *
 * For each hand, with every number counted in hand points for the reviewed
 * player's side (+ is good for them):
 *
 *   result = dealt + turn + fell + you + partner + opponents
 *
 * - `you`, `partner`, `opponents`: the play. Each seat's expected points
 *   given up over its decisions in the hand, exactly as the review grades
 *   them (judged on what that seat could see), counted against its own side.
 * - `cards = dealt + turn + fell = result − play`: everything else.
 *   - `turn`: whose deal it was. Dealing is worth DEALER_EDGE to the
 *     dealer's side on an average deal.
 *   - `dealt`: what these four hands and this upcard were worth, less that
 *     average: the mean result of the deal when four Expert bots bid and play
 *     it (dealValue.ts), relative to an average deal in that dealer position.
 *   - `fell`: what is left. How the cards nobody could see lay against the
 *     decisions made, plus the noise in the estimates.
 *
 * `fell` is defined as the remainder, so a hand's parts add up to its real
 * result exactly, and a game's to the final margin. Only `cards` against the
 * play is needed for the headline, and that rests on the review's points
 * given up alone; the playouts only say how much of the cards was there when
 * the hands were dealt.
 */

/**
 * Hand points an average deal is worth to the dealer's side with four Expert
 * bots: 0.51 ± 0.02 over 7,200 deals (`RUN=luck-edge npm run arena`).
 */
export const DEALER_EDGE = 0.5;

/** Playouts a deal is valued on (see dealValue in dealValue.ts). */
export const DEAL_PLAYOUTS = 48;

/** What a deal was worth before anyone had done anything. */
export interface DealValue {
  /** Mean hand points for team 0 (South and North) over the playouts. */
  readonly value: number;
  /** Standard error of `value`. */
  readonly error: number;
  readonly playouts: number;
}

/** Seed for one hand's playouts, so a game is valued the same way wherever it is run. */
export function dealSeed(matchSeed: number, handNumber: number): number {
  return mixSeed(matchSeed ^ 0xca4d5, handNumber);
}

/** One hand's result taken apart; every figure is hand points for the reviewed player's side. */
export interface HandSplit {
  readonly handNumber: number;
  readonly dealer: Seat;
  /** What the hand really scored. */
  readonly result: number;
  /** result − (you + partner + opponents). */
  readonly cards: number;
  /** Whose deal it was: ±DEALER_EDGE. */
  readonly turn: number;
  /** The deal against an average one for that dealer; null until it has been played out. */
  readonly dealt: number | null;
  /** Standard error of `dealt`. */
  readonly dealtError: number | null;
  /** The remainder; null while `dealt` is. */
  readonly fell: number | null;
  /** Minus the points the reviewed player gave up. */
  readonly you: number;
  /** Minus the points their partner gave up. */
  readonly partner: number;
  /** The points the two opponents gave up. */
  readonly opponents: number;
}

export interface LuckSplit {
  /** The reviewed seat: the figures are for its side. */
  readonly seat: Seat;
  readonly hands: readonly HandSplit[];
  /** The final margin: the side's points less the opponents'. */
  readonly result: number;
  readonly cards: number;
  readonly you: number;
  readonly partner: number;
  readonly opponents: number;
  /** you + partner + opponents. */
  readonly play: number;
  readonly turn: number;
  /** Null until every hand's deal has been played out. */
  readonly dealt: number | null;
  readonly fell: number | null;
  /** True while close decisions are still being settled: the figures may move a little. */
  readonly settling: boolean;
}

/** Hand points the hand scored for `team`. */
export function handPoints(hand: HandState, team: Team): number {
  const r = hand.result;
  if (!r || r.kind === "thrownIn") return 0;
  return r.scoringTeam === team ? r.points : -r.points;
}

function handSplit(hand: HandReview, seat: Seat): HandSplit | null {
  if (!hand.others) return null;
  const team = teamOf(seat);
  // The even-handed estimate where the review has it (see evenLoss in analyze.ts): sums of plain losses lean against whoever had fewer deals.
  const lost = (who: (s: Seat) => boolean) => [...hand.decisions, ...hand.others!].reduce((n, d) => (who(d.seat) ? n + (d.evenLoss ?? d.loss) : n), 0);
  const you = -lost((s) => s === seat);
  const partner = -lost((s) => s !== seat && teamOf(s) === team);
  const opponents = lost((s) => teamOf(s) !== team);
  const result = handPoints(hand.end, team);
  const dealer = hand.start.dealer;
  const turn = teamOf(dealer) === team ? DEALER_EDGE : -DEALER_EDGE;
  const cards = result - you - partner - opponents;
  const worth = hand.deal ? (team === 0 ? hand.deal.value : -hand.deal.value) : null;
  return {
    handNumber: hand.handNumber,
    dealer,
    result,
    cards,
    turn,
    dealt: worth === null ? null : worth - turn,
    dealtError: hand.deal?.error ?? null,
    fell: worth === null ? null : cards - worth,
    you,
    partner,
    opponents,
  };
}

/**
 * The game's result split into cards and play. Null until every seat's
 * decisions in every hand have at least been looked at (see GameReview.pending).
 */
export function splitLuck(review: GameReview): LuckSplit | null {
  if (review.hands.length === 0) return null;
  const hands: HandSplit[] = [];
  for (const hand of review.hands) {
    const split = handSplit(hand, review.seat);
    if (!split) return null;
    hands.push(split);
  }
  const sum = (of: (h: HandSplit) => number) => hands.reduce((n, h) => n + of(h), 0);
  const valued = hands.every((h) => h.dealt !== null);
  const you = sum((h) => h.you);
  const partner = sum((h) => h.partner);
  const opponents = sum((h) => h.opponents);
  return {
    seat: review.seat,
    hands,
    result: sum((h) => h.result),
    cards: sum((h) => h.cards),
    you,
    partner,
    opponents,
    play: you + partner + opponents,
    turn: sum((h) => h.turn),
    dealt: valued ? sum((h) => h.dealt!) : null,
    fell: valued ? sum((h) => h.fell!) : null,
    settling: review.pending ?? false,
  };
}
