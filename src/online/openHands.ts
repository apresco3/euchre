import { type Card, cardEquals, createDeck } from "../engine/cards";
import { type HandState, type Rules, type Seat, type Team, SEATS, actionEquals, applyAction, legalActions, nextSeat } from "../engine/hand";
import { type MatchState, nextToDeal } from "../engine/match";
import { actionChar, charAction } from "../engine/record";
import { matchHands } from "../engine/timeline";
import { toLocal } from "./protocol";

/**
 * "Everyone's cards, one hand behind": watching a game with all four hands face up.
 *
 * Cards of other players may only be shown when nobody can use them any more. A delay in seconds
 * can't promise that (a hand can outlast it), so nothing is timed: a hand leaves the sharer's browser
 * when it is over, whole, and the watcher's browser plays it from the deal. While a hand is being
 * played nothing about it is sent, not even that it has begun.
 *
 * A finished hand must not give away the next one either. The match's seed is never sent, but it is
 * only 32 bits, and one whole deal is enough to find it by trying them all. So a hand goes out only when
 * every hand still to be finished comes from the match's secret key instead (sealDeals in engine/match.ts).
 *
 * No network here, so all of it is unit tested (openHands.test.ts); live.ts carries the packets.
 */

/** A finished hand as it is sent. Seats are turned so that the sharing player is seat 0. */
export interface OpenPacket {
  readonly v: 1;
  /** Tells one match from the next. Made up for the purpose: it says nothing about the cards. */
  readonly match: string;
  readonly n: number;
  readonly dealer: Seat;
  readonly rules: Rules;
  /** The score when the hand was dealt, the sharer's team first. */
  readonly scores: readonly [number, number];
  readonly names: readonly string[];
  /** Twenty cards, five to each seat from seat 0, then the upcard: one character each, every hand sorted. */
  readonly deal: string;
  /** One character per move (engine/record.ts). */
  readonly moves: string;
}

/** A finished hand ready to be played back. */
export interface OpenHand {
  readonly match: string;
  /** The deal and the moves themselves: the same hand again reads the same, whoever numbers it. */
  readonly text: string;
  readonly handNumber: number;
  readonly names: readonly string[];
  /** Every position from the deal to the result: states[i] is the hand before its move i. */
  readonly states: readonly HandState[];
  readonly startScores: readonly [number, number];
  readonly endScores: readonly [number, number];
  /** The team that won the match with this hand. */
  readonly winner: Team | null;
}

const CARD_CHARS = createDeck().map((card) => actionChar({ type: "play", card }));
const cardChar = (card: Card) => actionChar({ type: "play", card });

/**
 * The number of the newest finished hand of a match that may be shown now, or null when there is none:
 * the hand is over, it is number `since` or later, and whoever knows its deal still can't work out a
 * hand that isn't over.
 */
export function newestToShow(match: MatchState, since = 1): number | null {
  const over = match.hand.phase === "done";
  const newest = over ? match.handNumber : match.handNumber - 1;
  if (newest < Math.max(1, since)) return null;
  if (match.winner !== null) return newest;
  // The first hand that is still secret: the one being played, or the next one to be dealt.
  const secret = over ? nextToDeal(match) : match.handNumber;
  return match.key && secret >= match.key.from ? newest : null;
}

/** Packs hand `n` of a match, which must be over, as seen by the player in seat `me`. `names` are by the match's own seats. */
export function packHand(match: MatchState, n: number, id: string, names: readonly string[], me: Seat = 0): OpenPacket {
  const hands = matchHands(match);
  const hand = hands[n - 1];
  if (!hand || hand.phase !== "done") throw new Error("Only a finished hand can be shown");
  const scores: [number, number] = [0, 0];
  for (const before of hands.slice(0, n - 1)) {
    const r = before.result;
    if (r?.kind === "played") scores[r.scoringTeam] += r.points;
  }
  const dealt = dealtHands(hand);
  const turned = SEATS.map((_, local) => ((local + me) % 4) as Seat);
  return {
    v: 1,
    match: id,
    n,
    dealer: toLocal(hand.dealer, me),
    rules: { stickTheDealer: hand.rules.stickTheDealer, pointsToWin: hand.rules.pointsToWin },
    scores: me % 2 === 0 ? scores : [scores[1], scores[0]],
    names: turned.map((seat) => names[seat] ?? ""),
    deal: [...turned.flatMap((seat) => dealt[seat]!.map(cardChar).sort()), cardChar(hand.upcard)].join(""),
    moves: hand.log.map((e) => actionChar(e.action)).join(""),
  };
}

/** What each seat of a finished hand was dealt: what it still holds, played and put away, less the upcard if it was picked up. */
function dealtHands(hand: HandState): Card[][] {
  return SEATS.map((seat) => {
    const played = hand.tricks.flatMap((t) => t.plays.filter((p) => p.seat === seat).map((p) => p.card));
    const cards = [...hand.hands[seat]!, ...played, ...(seat === hand.dealer && hand.discarded ? [hand.discarded] : [])];
    return cards.length > 5 ? cards.filter((c) => !cardEquals(c, hand.upcard)) : cards;
  });
}

const isScore = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= 0;

/**
 * Reads a packet that came from another browser: null unless it is one whole legal hand, from a deal of
 * 21 different cards to its result. Everything is bounded before it is looked at any closer.
 */
export function unpackHand(raw: unknown): OpenHand | null {
  const p = raw as Partial<OpenPacket> | null;
  if (!p || typeof p !== "object" || p.v !== 1) return null;
  if (typeof p.match !== "string" || !/^[A-Za-z0-9_-]{1,32}$/.test(p.match)) return null;
  if (!Number.isInteger(p.n) || p.n! < 1 || p.n! > 4000) return null;
  if (![0, 1, 2, 3].includes(p.dealer as number)) return null;
  const rules = p.rules;
  if (!rules || typeof rules !== "object" || typeof rules.stickTheDealer !== "boolean" || !Number.isInteger(rules.pointsToWin) || rules.pointsToWin < 1 || rules.pointsToWin > 63) return null;
  if (!Array.isArray(p.scores) || p.scores.length !== 2 || !p.scores.every((s) => isScore(s) && s < rules.pointsToWin)) return null;
  if (!Array.isArray(p.names) || p.names.length !== 4 || !p.names.every((n) => typeof n === "string" && n.length <= 40)) return null;
  if (typeof p.deal !== "string" || p.deal.length !== 21 || new Set(p.deal).size !== 21 || ![...p.deal].every((c) => CARD_CHARS.includes(c))) return null;
  if (typeof p.moves !== "string" || p.moves.length < 8 || p.moves.length > 40) return null;
  try {
    const cards = [...p.deal].map((c) => createDeck()[CARD_CHARS.indexOf(c)]!);
    const dealer = p.dealer as Seat;
    let state: HandState = {
      rules: { stickTheDealer: rules.stickTheDealer, pointsToWin: rules.pointsToWin },
      dealer,
      hands: SEATS.map((seat) => cards.slice(seat * 5, seat * 5 + 5)),
      upcard: cards[20]!,
      kitty: createDeck().filter((c) => !cards.some((x) => cardEquals(x, c))),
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
    const states = [state];
    for (const char of p.moves) {
      const action = charAction(char);
      if (state.phase === "done" || !legalActions(state).some((a) => actionEquals(a, action))) return null;
      state = applyAction(state, action);
      states.push(state);
    }
    const result = state.result;
    if (!result) return null;
    const startScores: [number, number] = [p.scores[0], p.scores[1]];
    const endScores: [number, number] = [...startScores];
    if (result.kind === "played") endScores[result.scoringTeam] += result.points;
    const winner = result.kind === "played" && endScores[result.scoringTeam] >= rules.pointsToWin ? result.scoringTeam : null;
    return { match: p.match, text: `${p.deal}.${p.moves}`, handNumber: p.n!, names: [...p.names], states, startScores, endScores, winner };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------------------------
// The watcher's side: which hand is shown next, and how long each moment is held.
// ---------------------------------------------------------------------------------------------

/** Finished hands that may wait before the watcher is taken forward to the newest. */
const SKIP_AT = 3;

/**
 * The hands a watcher has still to see, in order. When the players are faster than the playback the
 * pauses get shorter; three hands behind, the next one shown is the newest, and `next` says how many went by.
 */
export class OpenQueue {
  private readonly hands: OpenHand[] = [];
  /** The last hand taken in: a hand is sent again whenever someone new arrives. */
  private last: OpenHand | null = null;
  private skipped = 0;

  /** Takes a hand in; false for one already had (or older). */
  add(hand: OpenHand): boolean {
    if (this.last && this.last.match === hand.match && hand.handNumber <= this.last.handNumber) return false;
    // The sharer's page was reloaded: the match goes by a new name, its last hand is the one already had.
    const again = this.last?.text === hand.text;
    this.last = hand;
    if (again) return false;
    this.hands.push(hand);
    // Never more than are ever shown, however many another browser sends.
    if (this.hands.length > SKIP_AT + 1) this.skipped += this.hands.splice(0, this.hands.length - SKIP_AT - 1).length;
    return true;
  }

  get waiting(): number {
    return this.hands.length;
  }

  next(): { readonly hand: OpenHand; readonly skipped: number } | null {
    if (this.hands.length >= SKIP_AT) this.skipped += this.hands.splice(0, this.hands.length - 1).length;
    const hand = this.hands.shift();
    if (!hand) return null;
    const skipped = this.skipped;
    this.skipped = 0;
    return { hand, skipped };
  }

  /** How much of its usual length a pause has, by how many hands are waiting. */
  get tempo(): number {
    return [1, 0.65, 0.45][this.hands.length] ?? 0.3;
  }
}

/** Whether the last move finished a trick. */
export function endedTrick(state: HandState): boolean {
  return state.log.at(-1)?.action.type === "play" && (state.trick === null || state.trick.plays.length === 0);
}

/** How long a moment of a hand is held once its cards have come to rest, in ms at the usual pace. */
export function holdFor(state: HandState): number {
  if (state.log.length === 0) return 1400;
  if (state.phase === "done") return 600;
  if (state.phase !== "play") return 950;
  // The first card after the bidding waits a little: trump has just been named.
  if (state.log.at(-1)!.action.type !== "play") return 1300;
  return endedTrick(state) ? 450 : 650;
}
