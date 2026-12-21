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
export function playLikelihood(hand: readonly Card[], card: Card, ctx: PlayContext, floor: number, facts?: TrickFacts, model: PlayModel = PLAY_MODEL): number {
  const play = classifyPlay(hand, card, ctx, facts);
  if (!play) return 1;
  const row = model[play.key];
  const uniform = 1 / play.legal;
  if (!row) return uniform;
  const modelled = (row[play.kind] ?? UNSEEN) / play.alike;
  return floor * uniform + (1 - floor) * modelled;
}

/** The share given to a kind of play the bots never made in the counted games. */
const UNSEEN = 0.002;

export type PlayModel = Readonly<Record<string, Readonly<Record<string, number>>>>;

/** Share of the Expert bots' plays of each kind, by situation. Fitted by `RUN=play-model npm run arena`. */
export const PLAY_MODEL: PlayModel = {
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

/**
 * The same for the Strong bots (`WHO=strong`, 8,000 hands). They play much
 * as the Experts do, a little less to the book: an off-suit ace is led
 * less surely, and now and then a higher card than needed is thrown.
 */
export const STRONG_PLAY_MODEL: PlayModel = {
  "F-o-": { L: 0.966, h: 0.034 }, // 4626
  "F-ol": { L: 0.962, h: 0.038 }, // 3570
  "F-p-": { L: 0.958, h: 0.042 }, // 1823
  "F-pl": { L: 0.967, h: 0.033 }, // 1265
  "FBo-": { B: 0.747, b: 0.253 }, // 1944
  "FBol": { B: 0.978, b: 0.022 }, // 338
  "FBp-": { B: 0.640, b: 0.360 }, // 770
  "FBpl": { B: 1.000 }, // 86
  "Fbo-": { B: 0.892, L: 0.094, b: 0.014 }, // 1989
  "Fbol": { B: 0.990, L: 0.010 }, // 782
  "Fbp-": { B: 0.385, L: 0.591, b: 0.024 }, // 828
  "Fbpl": { B: 0.212, L: 0.788 }, // 237
  "LM--+": { x: 1.000 }, // 747
  "LM-a+": { A: 0.887, x: 0.113 }, // 764
  "LMt-!+": { T: 0.392, t: 0.608 }, // 1477
  "LMt-+": { T: 0.331, t: 0.113, x: 0.556 }, // 5303
  "LMt-0": { T: 0.391, t: 0.196, x: 0.414 }, // 952
  "LMta+": { A: 0.441, T: 0.392, t: 0.098, x: 0.070 }, // 3437
  "LMta0": { A: 0.298, T: 0.379, t: 0.158, x: 0.166 }, // 971
  "Ld--+": { x: 1.000 }, // 2251
  "Ld--0": { x: 1.000 }, // 398
  "Ld-a+": { A: 0.856, x: 0.144 }, // 1571
  "Ld-a0": { A: 0.610, x: 0.390 }, // 806
  "Ldt-!+": { T: 0.197, t: 0.803 }, // 169
  "Ldt-+": { T: 0.165, t: 0.037, x: 0.799 }, // 2575
  "Ldt-0": { T: 0.076, t: 0.064, x: 0.860 }, // 2115
  "Ldta+": { A: 0.644, T: 0.184, t: 0.031, x: 0.141 }, // 1096
  "Ldta0": { A: 0.551, T: 0.091, t: 0.064, x: 0.294 }, // 2214
  "Lp--+": { x: 1.000 }, // 1111
  "Lp--0": { x: 1.000 }, // 43
  "Lp-a+": { A: 0.790, x: 0.210 }, // 956
  "Lp-a0": { A: 0.629, x: 0.371 }, // 100
  "Lpt-!+": { T: 0.323, t: 0.677 }, // 149
  "Lpt-+": { T: 0.219, t: 0.102, x: 0.679 }, // 1554
  "Lpt-0": { T: 0.207, t: 0.090, x: 0.703 }, // 194
  "Lpta+": { A: 0.496, T: 0.286, t: 0.092, x: 0.126 }, // 840
  "Lpta0": { A: 0.405, T: 0.260, t: 0.085, x: 0.250 }, // 192
  "V-o-": { A: 0.030, x: 0.970 }, // 8022
  "V-ol": { A: 0.033, x: 0.967 }, // 4872
  "V-p-": { A: 0.030, x: 0.970 }, // 2926
  "V-pl": { A: 0.022, x: 0.978 }, // 1258
  "Vr!o-": { R: 0.927, r: 0.071, u: 0.002 }, // 1335
  "Vr!ol": { R: 0.984, r: 0.016 }, // 738
  "Vr!p-": { R: 0.910, r: 0.090 }, // 525
  "Vr!pl": { R: 0.680, r: 0.006, u: 0.314 }, // 239
  "Vro-": { A: 0.010, R: 0.792, r: 0.046, u: 0.000, x: 0.152 }, // 7771
  "Vrol": { A: 0.001, R: 0.934, r: 0.032, x: 0.032 }, // 4637
  "Vrp-": { A: 0.072, R: 0.294, r: 0.024, x: 0.611 }, // 2868
  "Vrpl": { A: 0.087, R: 0.055, r: 0.007, u: 0.013, x: 0.838 }, // 1536
  "Vu!o-": { u: 1.000 }, // 69
  "Vu!ol": { u: 1.000 }, // 52
  "Vu!pl": { u: 1.000 }, // 32
  "Vuo-": { A: 0.103, u: 0.030, x: 0.866 }, // 343
  "Vuol": { A: 0.064, u: 0.060, x: 0.876 }, // 410
  "Vupl": { A: 0.079, u: 0.061, x: 0.860 }, // 284
};

/**
 * And for the Casual bots (`WHO=casual`, 8,000 hands), who play half their
 * cards by habit: an ace is led whenever there is one, trump is seldom led
 * by a defender, and a trick the opponents are winning is taken as cheaply
 * as it can be.
 */
export const CASUAL_PLAY_MODEL: PlayModel = {
  "F-o-": { L: 0.990, h: 0.010 }, // 5428
  "F-ol": { L: 0.989, h: 0.011 }, // 3604
  "F-p-": { L: 0.984, h: 0.016 }, // 2590
  "F-pl": { L: 0.992, h: 0.008 }, // 1395
  "FBo-": { B: 0.903, b: 0.097 }, // 1996
  "FBol": { B: 0.992, b: 0.008 }, // 325
  "FBp-": { B: 0.855, b: 0.145 }, // 506
  "FBpl": { B: 1.000 }, // 91
  "Fbo-": { B: 0.957, L: 0.039, b: 0.004 }, // 1567
  "Fbol": { B: 0.992, L: 0.008 }, // 551
  "Fbp-": { B: 0.201, L: 0.781, b: 0.018 }, // 478
  "Fbpl": { B: 0.081, L: 0.912, b: 0.007 }, // 202
  "LM--+": { x: 1.000 }, // 553
  "LM-a+": { A: 0.954, x: 0.046 }, // 701
  "LMt-!+": { T: 0.322, t: 0.678 }, // 1903
  "LMt-+": { T: 0.262, t: 0.061, x: 0.678 }, // 5087
  "LMt-0": { T: 0.536, t: 0.069, x: 0.395 }, // 987
  "LMta+": { A: 0.592, T: 0.316, t: 0.045, x: 0.046 }, // 3729
  "LMta0": { A: 0.435, T: 0.415, t: 0.068, x: 0.082 }, // 1436
  "Ld--+": { x: 1.000 }, // 2328
  "Ld--0": { x: 1.000 }, // 350
  "Ld-a+": { A: 0.953, x: 0.047 }, // 1424
  "Ld-a0": { A: 0.830, x: 0.170 }, // 677
  "Ldt-!+": { T: 0.050, t: 0.950 }, // 207
  "Ldt-+": { T: 0.067, t: 0.019, x: 0.914 }, // 2658
  "Ldt-0": { T: 0.044, t: 0.036, x: 0.921 }, // 1835
  "Ldta+": { A: 0.856, T: 0.071, t: 0.017, x: 0.055 }, // 1072
  "Ldta0": { A: 0.807, T: 0.053, t: 0.012, x: 0.128 }, // 1567
  "Lp--+": { x: 1.000 }, // 1212
  "Lp--0": { x: 1.000 }, // 109
  "Lp-a+": { A: 0.920, x: 0.080 }, // 917
  "Lp-a0": { A: 0.832, x: 0.168 }, // 198
  "Lpt-!+": { T: 0.313, t: 0.687 }, // 157
  "Lpt-+": { T: 0.175, t: 0.036, x: 0.788 }, // 1369
  "Lpt-0": { T: 0.122, t: 0.037, x: 0.841 }, // 445
  "Lpta+": { A: 0.700, T: 0.193, t: 0.026, x: 0.081 }, // 683
  "Lpta0": { A: 0.777, T: 0.101, t: 0.019, x: 0.103 }, // 390
  "V-o-": { A: 0.014, x: 0.986 }, // 7348
  "V-ol": { A: 0.023, x: 0.977 }, // 4023
  "V-p-": { A: 0.013, x: 0.987 }, // 3160
  "V-pl": { A: 0.012, x: 0.988 }, // 1067
  "Vr!o-": { R: 0.970, r: 0.029, u: 0.001 }, // 1976
  "Vr!ol": { R: 0.997, r: 0.002, u: 0.002 }, // 930
  "Vr!p-": { R: 0.967, r: 0.033 }, // 722
  "Vr!pl": { R: 0.701, u: 0.299 }, // 409
  "Vro-": { A: 0.003, R: 0.911, r: 0.015, x: 0.071 }, // 8761
  "Vrol": { A: 0.001, R: 0.973, r: 0.012, x: 0.015 }, // 4857
  "Vrp-": { A: 0.096, R: 0.099, r: 0.011, x: 0.794 }, // 2908
  "Vrpl": { A: 0.097, R: 0.019, r: 0.001, u: 0.005, x: 0.877 }, // 1824
  "Vu!o-": { u: 1.000 }, // 111
  "Vu!ol": { u: 1.000 }, // 68
  "Vu!pl": { u: 1.000 }, // 61
  "Vuo-": { A: 0.113, u: 0.012, x: 0.876 }, // 473
  "Vuol": { A: 0.062, u: 0.011, x: 0.928 }, // 413
  "Vupl": { A: 0.121, u: 0.007, x: 0.872 }, // 366
};

/** The play model for each kind of bot. */
export const PLAY_MODELS = { expert: PLAY_MODEL, strong: STRONG_PLAY_MODEL, casual: CASUAL_PLAY_MODEL } as const;
