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
  "F-o-": { L: 0.998, h: 0.002 }, // 12316
  "F-ol": { L: 0.998, h: 0.002 }, // 10145
  "F-p-": { L: 0.999, h: 0.001 }, // 5104
  "F-pl": { L: 0.999, h: 0.001 }, // 3090
  "FBo-": { B: 0.686, b: 0.314 }, // 3821
  "FBol": { B: 0.996, b: 0.004 }, // 628
  "FBp-": { B: 0.553, b: 0.447 }, // 1713
  "FBpl": { B: 1.000 }, // 161
  "Fbo-": { B: 0.937, L: 0.049, b: 0.014 }, // 4125
  "Fbol": { B: 1.000 }, // 1740
  "Fbp-": { B: 0.537, L: 0.429, b: 0.034 }, // 2051
  "Fbpl": { B: 0.158, L: 0.842 }, // 482
  "LM--+": { x: 1.000 }, // 2282
  "LM-a+": { A: 0.983, x: 0.017 }, // 2052
  "LMt-!+": { T: 0.372, t: 0.628 }, // 3266
  "LMt-+": { T: 0.393, t: 0.125, x: 0.481 }, // 14060
  "LMt-0": { T: 0.503, t: 0.200, x: 0.297 }, // 2330
  "LMta+": { A: 0.474, T: 0.410, t: 0.096, x: 0.020 }, // 8532
  "LMta0": { A: 0.270, T: 0.519, t: 0.171, x: 0.041 }, // 2100
  "Ld--+": { x: 1.000 }, // 5607
  "Ld--0": { x: 1.000 }, // 1071
  "Ld-a+": { A: 0.888, x: 0.112 }, // 3736
  "Ld-a0": { A: 0.716, x: 0.284 }, // 2173
  "Ldt-!+": { T: 0.160, t: 0.840 }, // 327
  "Ldt-+": { T: 0.220, t: 0.029, x: 0.751 }, // 5748
  "Ldt-0": { T: 0.089, t: 0.054, x: 0.858 }, // 5512
  "Ldta+": { A: 0.656, T: 0.229, t: 0.023, x: 0.092 }, // 2483
  "Ldta0": { A: 0.684, T: 0.104, t: 0.043, x: 0.169 }, // 5801
  "Lp--+": { x: 1.000 }, // 2859
  "Lp--0": { x: 1.000 }, // 70
  "Lp-a+": { A: 0.901, x: 0.099 }, // 2557
  "Lp-a0": { A: 0.821, x: 0.179 }, // 147
  "Lpt-!+": { T: 0.291, t: 0.709 }, // 417
  "Lpt-+": { T: 0.295, t: 0.087, x: 0.619 }, // 3396
  "Lpt-0": { T: 0.342, t: 0.118, x: 0.540 }, // 266
  "Lpta+": { A: 0.492, T: 0.371, t: 0.115, x: 0.022 }, // 2078
  "Lpta0": { A: 0.369, T: 0.445, t: 0.137, x: 0.049 }, // 316
  "V-o-": { A: 0.023, x: 0.977 }, // 21549
  "V-ol": { A: 0.027, x: 0.973 }, // 14082
  "V-p-": { A: 0.017, x: 0.983 }, // 7837
  "V-pl": { A: 0.020, x: 0.980 }, // 3063
  "Vr!o-": { R: 0.900, r: 0.100 }, // 3159
  "Vr!ol": { R: 0.999, u: 0.001 }, // 1514
  "Vr!p-": { R: 0.917, r: 0.083 }, // 1283
  "Vr!pl": { R: 0.695, u: 0.305 }, // 387
  "Vro-": { A: 0.004, R: 0.848, r: 0.044, x: 0.104 }, // 17885
  "Vrol": { A: 0.000, R: 0.993, r: 0.001, x: 0.005 }, // 11393
  "Vrp-": { A: 0.058, R: 0.293, r: 0.019, x: 0.630 }, // 7465
  "Vrpl": { A: 0.054, R: 0.018, x: 0.928 }, // 3544
  "Vu!o-": { u: 1.000 }, // 156
  "Vu!ol": { u: 1.000 }, // 144
  "Vu!pl": { u: 1.000 }, // 62
  "Vuo-": { A: 0.109, u: 0.010, x: 0.881 }, // 873
  "Vuol": { A: 0.056, u: 0.009, x: 0.935 }, // 951
  "Vupl": { A: 0.065, u: 0.004, x: 0.931 }, // 589
};

/**
 * The same for the Strong bots (`WHO=strong`, 19,800 hands). They play much
 * as the Experts do, a little less to the book: an off-suit ace is led
 * less surely, and now and then a higher card than needed is thrown.
 */
export const STRONG_PLAY_MODEL: PlayModel = {
  "F-o-": { L: 0.972, h: 0.028 }, // 10726
  "F-ol": { L: 0.972, h: 0.028 }, // 8900
  "F-p-": { L: 0.965, h: 0.035 }, // 4299
  "F-pl": { L: 0.966, h: 0.034 }, // 2930
  "FBo-": { B: 0.772, b: 0.228 }, // 4838
  "FBol": { B: 0.987, b: 0.013 }, // 880
  "FBp-": { B: 0.664, b: 0.336 }, // 1954
  "FBpl": { B: 0.984, b: 0.016 }, // 218
  "Fbo-": { B: 0.876, L: 0.109, b: 0.016 }, // 4710
  "Fbol": { B: 0.985, L: 0.015 }, // 2009
  "Fbp-": { B: 0.389, L: 0.579, b: 0.028, h: 0.004 }, // 1971
  "Fbpl": { B: 0.164, L: 0.833, b: 0.002 }, // 634
  "LM--+": { x: 1.000 }, // 1723
  "LM-a+": { A: 0.902, x: 0.098 }, // 1904
  "LMt-!+": { T: 0.378, t: 0.622 }, // 3485
  "LMt-+": { T: 0.337, t: 0.132, x: 0.530 }, // 13468
  "LMt-0": { T: 0.384, t: 0.206, x: 0.409 }, // 2283
  "LMta+": { A: 0.434, T: 0.395, t: 0.102, x: 0.069 }, // 8513
  "LMta0": { A: 0.267, T: 0.417, t: 0.172, x: 0.143 }, // 2148
  "Ld--+": { x: 1.000 }, // 5630
  "Ld--0": { x: 1.000 }, // 1086
  "Ld-a+": { A: 0.859, x: 0.141 }, // 3994
  "Ld-a0": { A: 0.577, x: 0.423 }, // 2172
  "Ldt-!+": { T: 0.124, t: 0.876 }, // 390
  "Ldt-+": { T: 0.166, t: 0.040, x: 0.794 }, // 6397
  "Ldt-0": { T: 0.071, t: 0.065, x: 0.864 }, // 5524
  "Ldta+": { A: 0.657, T: 0.187, t: 0.031, x: 0.125 }, // 2845
  "Ldta0": { A: 0.537, T: 0.101, t: 0.056, x: 0.306 }, // 5793
  "Lp--+": { x: 1.000 }, // 2596
  "Lp--0": { x: 1.000 }, // 70
  "Lp-a+": { A: 0.776, x: 0.224 }, // 2319
  "Lp-a0": { A: 0.640, x: 0.360 }, // 142
  "Lpt-!+": { T: 0.252, t: 0.748 }, // 410
  "Lpt-+": { T: 0.233, t: 0.103, x: 0.664 }, // 3598
  "Lpt-0": { T: 0.275, t: 0.102, x: 0.623 }, // 288
  "Lpta+": { A: 0.494, T: 0.282, t: 0.091, x: 0.133 }, // 2128
  "Lpta0": { A: 0.391, T: 0.298, t: 0.077, x: 0.234 }, // 278
  "V-o-": { A: 0.032, x: 0.968 }, // 19854
  "V-ol": { A: 0.037, x: 0.963 }, // 12114
  "V-p-": { A: 0.038, x: 0.962 }, // 6588
  "V-pl": { A: 0.016, x: 0.984 }, // 3060
  "Vr!o-": { R: 0.911, r: 0.087, u: 0.002 }, // 3403
  "Vr!ol": { R: 0.987, r: 0.012, u: 0.001 }, // 1735
  "Vr!p-": { R: 0.921, r: 0.079 }, // 1247
  "Vr!pl": { R: 0.665, r: 0.006, u: 0.329 }, // 550
  "Vro-": { A: 0.010, R: 0.781, r: 0.045, u: 0.000, x: 0.164 }, // 19310
  "Vrol": { A: 0.002, R: 0.933, r: 0.030, x: 0.035 }, // 11527
  "Vrp-": { A: 0.063, R: 0.311, r: 0.027, x: 0.600 }, // 6854
  "Vrpl": { A: 0.073, R: 0.052, r: 0.007, u: 0.009, x: 0.859 }, // 3752
  "Vu!o-": { u: 1.000 }, // 158
  "Vu!ol": { u: 1.000 }, // 163
  "Vu!pl": { u: 1.000 }, // 89
  "Vuo-": { A: 0.110, u: 0.033, x: 0.857 }, // 892
  "Vuol": { A: 0.099, u: 0.049, x: 0.853 }, // 1078
  "Vupl": { A: 0.097, u: 0.044, x: 0.860 }, // 676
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
