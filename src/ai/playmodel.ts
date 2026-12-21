import { type Card, type Suit, cardStrength, effectiveSuit } from "../engine/cards";
import { type PlayedCard, type Seat, teamOf } from "../engine/hand";

/**
 * How the table bots play their cards, summed up as a small table, so that
 * the cards a player has played say something about the ones they still
 * hold, the way a card counter reads them: a defender who threw off rather
 * than trump the opponents' winning trick is probably out of trump; one who
 * followed with the king and lost probably had nothing lower; a leader who
 * did not lead an ace probably holds none.
 *
 * Each play is put in a situation (what the player could do: beat the card
 * that was winning, trump in, lead an ace...) and a kind (what they did).
 * PLAY_MODEL holds how often the bots make each kind of play in each
 * situation, counted from their own games by `RUN=play-model npm run arena`.
 */

export interface PlayContext {
  readonly trump: Suit;
  readonly seat: Seat;
  readonly maker: Seat;
  /** Cards already played to the trick, in order. */
  readonly prior: readonly PlayedCard[];
  /** Players taking part in the hand: 3 when someone is going alone. */
  readonly players: number;
  /** Tricks finished before this one. */
  readonly trickNumber: number;
}

export interface PlayKind {
  /** The situation the player was in. */
  readonly key: string;
  /** What they did there. */
  readonly kind: string;
  /** Cards in the hand that would have been the same kind of play. */
  readonly alike: number;
  /** Cards the player could legally play. */
  readonly legal: number;
}

/** What is fixed about a play before the hidden hand is known. */
export interface TrickFacts {
  readonly led: Suit | null;
  /** Strength of the card winning so far, and whether the player's partner played it. */
  readonly winning: number;
  readonly partnerWinning: boolean;
  readonly last: boolean;
  readonly side: "M" | "p" | "d";
}

export function trickFacts(ctx: PlayContext): TrickFacts {
  const { trump, seat, maker, prior } = ctx;
  const side = seat === maker ? "M" : teamOf(seat) === teamOf(maker) ? "p" : "d";
  if (prior.length === 0) return { led: null, winning: -1, partnerWinning: false, last: false, side };
  const led = effectiveSuit(prior[0]!.card, trump);
  let winning = -1;
  let winner = prior[0]!.seat;
  for (const p of prior) {
    const s = cardStrength(p.card, trump, led);
    if (s > winning) {
      winning = s;
      winner = p.seat;
    }
  }
  return { led, winning, partnerWinning: teamOf(winner) === teamOf(seat), last: prior.length === ctx.players - 1, side };
}

/**
 * The situation and kind of one play, given the hand it was played from
 * (the played card included). Null when the play was forced.
 */
export function classifyPlay(hand: readonly Card[], card: Card, ctx: PlayContext, facts: TrickFacts = trickFacts(ctx)): PlayKind | null {
  if (hand.length <= 1) return null;
  const { trump } = ctx;
  const { led } = facts;

  if (led === null) {
    let trumps = 0;
    let aces = 0;
    let top = -1;
    for (const c of hand) {
      if (effectiveSuit(c, trump) === trump) {
        trumps++;
        top = Math.max(top, cardStrength(c, trump, trump));
      } else if (c.rank === "A") aces++;
    }
    const key = `L${facts.side}${trumps > 0 ? "t" : "-"}${aces > 0 ? "a" : "-"}${trumps === hand.length ? "!" : ""}${ctx.trickNumber === 0 ? "0" : "+"}`;
    if (effectiveSuit(card, trump) === trump) {
      const high = cardStrength(card, trump, trump) === top;
      return { key, kind: high ? "T" : "t", alike: high ? 1 : trumps - 1, legal: hand.length };
    }
    if (card.rank === "A") return { key, kind: "A", alike: aces, legal: hand.length };
    return { key, kind: "x", alike: hand.length - trumps - aces, legal: hand.length };
  }

  const who = `${facts.partnerWinning ? "p" : "o"}${facts.last ? "l" : "-"}`;
  const mine = cardStrength(card, trump, led);
  let following = 0;
  for (const c of hand) if (effectiveSuit(c, trump) === led) following++;

  if (following > 0) {
    if (following === 1) return null;
    let beaters = 0;
    let lowBeater = Infinity;
    let low = Infinity;
    for (const c of hand) {
      if (effectiveSuit(c, trump) !== led) continue;
      const s = cardStrength(c, trump, led);
      if (s > facts.winning) {
        beaters++;
        lowBeater = Math.min(lowBeater, s);
      } else low = Math.min(low, s);
    }
    const key = `F${beaters > 0 ? (beaters === following ? "B" : "b") : "-"}${who}`;
    if (mine > facts.winning) return { key, kind: mine === lowBeater ? "B" : "b", alike: mine === lowBeater ? 1 : beaters - 1, legal: following };
    return { key, kind: mine === low ? "L" : "h", alike: mine === low ? 1 : following - beaters - 1, legal: following };
  }

  // Out of the led suit: trump in, or throw something away.
  let trumps = 0;
  let ruffers = 0;
  let lowRuffer = Infinity;
  let aces = 0;
  for (const c of hand) {
    if (effectiveSuit(c, trump) === trump) {
      trumps++;
      const s = cardStrength(c, trump, led);
      if (s > facts.winning) {
        ruffers++;
        lowRuffer = Math.min(lowRuffer, s);
      }
    } else if (c.rank === "A") aces++;
  }
  const key = `V${ruffers > 0 ? "r" : trumps > 0 ? "u" : "-"}${trumps === hand.length ? "!" : ""}${who}`;
  if (effectiveSuit(card, trump) === trump) {
    if (mine > facts.winning) return { key, kind: mine === lowRuffer ? "R" : "r", alike: mine === lowRuffer ? 1 : ruffers - 1, legal: hand.length };
    return { key, kind: "u", alike: trumps - ruffers, legal: hand.length };
  }
  if (card.rank === "A") return { key, kind: "A", alike: aces, legal: hand.length };
  return { key, kind: "x", alike: hand.length - trumps - aces, legal: hand.length };
}

/**
 * How likely a table bot holding `hand` was to play `card`: the share of
 * its plays in that situation that are of that kind, split evenly between
 * the cards of that kind. `floor` is the share of plays taken to be any
 * legal card at random, so that no play is ever proof (people, and the
 * weaker bots, do not play like the model).
 */
export function playLikelihood(hand: readonly Card[], card: Card, ctx: PlayContext, floor: number, facts?: TrickFacts): number {
  const play = classifyPlay(hand, card, ctx, facts);
  if (!play) return 1;
  const row = PLAY_MODEL[play.key];
  const uniform = 1 / play.legal;
  if (!row) return uniform;
  const modelled = (row[play.kind] ?? UNSEEN) / play.alike;
  return floor * uniform + (1 - floor) * modelled;
}

/** The share given to a kind of play the bots never made in the counted games. */
const UNSEEN = 0.002;

/** Share of the table bots' plays of each kind, by situation. Fitted by `RUN=play-model npm run arena`. */
export const PLAY_MODEL: Readonly<Record<string, Readonly<Record<string, number>>>> = {
  "F-o-": { L: 0.997, h: 0.003 },
  "F-ol": { L: 0.998, h: 0.002 },
  "F-p-": { L: 1.000 },
  "F-pl": { L: 1.000 },
  "FBo-": { B: 0.621, b: 0.379 },
  "FBol": { B: 1.000 },
  "FBp-": { B: 0.559, b: 0.441 },
  "FBpl": { B: 1.000 },
  "Fbo-": { B: 0.942, L: 0.041, b: 0.018 },
  "Fbol": { B: 1.000 },
  "Fbp-": { B: 0.471, L: 0.473, b: 0.055 },
  "Fbpl": { B: 0.146, L: 0.854 },
  "LM--+": { x: 1.000 },
  "LM-a+": { A: 0.978, x: 0.022 },
  "LMt-!+": { T: 0.407, t: 0.593 },
  "LMt-+": { T: 0.347, t: 0.093, x: 0.560 },
  "LMt-0": { T: 0.530, t: 0.178, x: 0.292 },
  "LMta+": { A: 0.459, T: 0.424, t: 0.103, x: 0.013 },
  "LMta0": { A: 0.295, T: 0.528, t: 0.139, x: 0.038 },
  "Ld--+": { x: 1.000 },
  "Ld--0": { x: 1.000 },
  "Ld-a+": { A: 0.931, x: 0.069 },
  "Ld-a0": { A: 0.819, x: 0.181 },
  "Ldt-!+": { T: 0.144, t: 0.856 },
  "Ldt-+": { T: 0.202, t: 0.026, x: 0.772 },
  "Ldt-0": { T: 0.085, t: 0.066, x: 0.849 },
  "Ldta+": { A: 0.649, T: 0.245, t: 0.037, x: 0.068 },
  "Ldta0": { A: 0.755, T: 0.095, t: 0.039, x: 0.111 },
  "Lp--+": { x: 1.000 },
  "Lp-a+": { A: 0.911, x: 0.089 },
  "Lp-a0": { A: 0.904, x: 0.096 },
  "Lpt-!+": { T: 0.288, t: 0.712 },
  "Lpt-+": { T: 0.255, t: 0.088, x: 0.657 },
  "Lpt-0": { T: 0.347, t: 0.192, x: 0.461 },
  "Lpta+": { A: 0.515, T: 0.351, t: 0.124, x: 0.010 },
  "Lpta0": { A: 0.255, T: 0.525, t: 0.195, x: 0.025 },
  "V-o-": { A: 0.017, x: 0.983 },
  "V-ol": { A: 0.022, x: 0.978 },
  "V-p-": { A: 0.015, x: 0.985 },
  "V-pl": { A: 0.013, x: 0.988 },
  "Vr!o-": { R: 0.920, r: 0.080 },
  "Vr!ol": { R: 1.000 },
  "Vr!p-": { R: 0.887, r: 0.113 },
  "Vr!pl": { R: 0.694, u: 0.306 },
  "Vro-": { A: 0.003, R: 0.862, r: 0.049, x: 0.086 },
  "Vrol": { R: 0.995, r: 0.002, x: 0.003 },
  "Vrp-": { A: 0.060, R: 0.237, r: 0.016, x: 0.687 },
  "Vrpl": { A: 0.050, R: 0.018, x: 0.933 },
  "Vu!o-": { u: 1.000 },
  "Vuo-": { A: 0.136, u: 0.018, x: 0.846 },
  "Vuol": { A: 0.050, u: 0.007, x: 0.943 },
  "Vupl": { A: 0.043, x: 0.957 },
};
