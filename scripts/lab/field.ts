import { type Card, type Suit, SUITS, cardEquals, createDeck } from "../../src/engine/cards";
import { appendFileSync, readFileSync } from "node:fs";
import { type Action, type HandState, type LoggedAction, type Seat, SEATS, applyAction, dealHand, legalActions, teamOf } from "../../src/engine/hand";
import { deckFor } from "../../src/engine/match";
import { createRng, mixSeed } from "../../src/engine/rng";
import { type PlayerView, bidRounds, observe } from "../../src/engine/view";
import { type SearchOptions, BOT_LEVELS, EXPERT_SAMPLING, chooseAction } from "../../src/ai/search";
import { type BidShift, BID_FEATURES, bidFeatures, modelLikelihood, playingHand } from "../../src/ai/bidmodel";
import { BID_WEIGHTS } from "../../src/ai/bidWeights";
import { sampleDeal } from "../../src/ai/sampler";
import { bidPosition } from "../../src/ai/heuristic";
import { read } from "./arenaReview";

/**
 * How everyone else at the arena bids, taken together, against how our bot thinks they do (modelLikelihood): from
 * what our own seat was shown (arena/games). Nobody is told apart, and nothing here says who played.
 *
 *   node scripts/lab/run.mjs scripts/lab/field.ts rates file=arena/games/2026-12-23.jsonl
 */

export interface SeenHand {
  readonly view: PlayerView;
  /** Our five cards as dealt. */
  readonly mine: readonly Card[];
  readonly scores: readonly [number, number] | null;
  readonly key: string;
}

const has = (cards: readonly Card[], c: Card) => cards.some((x) => cardEquals(x, c));

/** Each recorded hand as our seat last saw it. */
export function hands(file: string): SeenHand[] {
  const last = new Map<string, ReturnType<typeof read>[number]>();
  for (const r of read(file)) last.set(`${r.game}/${r.hand}`, r);
  return [...last].map(([key, r]) => {
    const v = r.view;
    const played = [...v.tricks, ...(v.trick ? [v.trick] : [])].flatMap((t) => t.plays.filter((p) => p.seat === v.seat).map((p) => p.card));
    let mine = [...v.hand, ...played, ...(v.discarded ? [v.discarded] : [])];
    if (v.pickedUp && v.dealer === v.seat) mine = mine.filter((c) => !cardEquals(c, v.upcard));
    return { view: v, mine, scores: r.scores, key };
  }).filter((h) => h.mine.length === 5);
}

const kind = (e: LoggedAction) => (e.action.type === "pass" ? "pass" : "alone" in e.action && e.action.alone ? "alone" : "partner");
const BID = (e: LoggedAction) => e.action.type === "pass" || e.action.type === "orderUp" || e.action.type === "callTrump";

/** Calls made and calls our model expects, bid by bid, given our cards and the bids before. */
export function rates({ file, deals = 400 }: { file: string; deals?: number }): void {
  const all = hands(file);
  const table = new Map<string, { n: number; call: number; alone: number; pCall: number; pAlone: number; v: number }>();
  const add = (name: string, call: boolean, alone: boolean, pCall: number, pAlone: number) => {
    const t = table.get(name) ?? { n: 0, call: 0, alone: 0, pCall: 0, pAlone: 0, v: 0 };
    t.n++;
    t.call += +call;
    t.alone += +alone;
    t.pCall += pCall;
    t.pAlone += pAlone;
    t.v += pCall * (1 - pCall);
    table.set(name, t);
  };
  let ll = 0;
  let n = 0;
  all.forEach(({ view, mine, scores }, h) => {
    const rng = createRng(mixSeed(h, 0xf1e1d));
    const pool = createDeck().filter((c) => !has(mine, c) && !cardEquals(c, view.upcard));
    const others = SEATS.filter((s) => s !== view.seat);
    const dealt = Array.from({ length: deals }, () => {
      const p = pool.slice();
      for (let i = p.length - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        [p[i], p[j]] = [p[j]!, p[i]!];
      }
      return new Map<Seat, Card[]>(others.map((s, i) => [s, p.slice(5 * i, 5 * i + 5)]));
    });
    let w = new Array<number>(deals).fill(1);
    const rounds = bidRounds(view.bids, view.dealer);
    const level = scores === null || Math.max(...scores) < 7;
    view.bids.forEach((e, i) => {
      if (!BID(e) || e.seat === view.seat) return;
      const round = rounds[i]!;
      const stuck = round === 2 && view.rules.stickTheDealer && e.seat === view.dealer;
      const ctx = { seat: e.seat, dealer: view.dealer, upcard: view.upcard, round, stuck };
      const total = w.reduce((a, b) => a + b, 0);
      const like = dealt.map((d) => modelLikelihood(d.get(e.seat)!, e.action, ctx));
      const pass = stuck ? 0 : dealt.reduce((sum, d, k) => sum + w[k]! * modelLikelihood(d.get(e.seat)!, { type: "pass" }, ctx), 0) / total;
      const suits = round === 1 ? [view.upcard.suit] : (["spades", "hearts", "clubs", "diamonds"] as const).filter((s) => s !== view.upcard.suit);
      const alone = dealt.reduce((sum, d, k) => sum + w[k]! * suits.reduce((q, suit) => q + modelLikelihood(d.get(e.seat)!, round === 1 ? { type: "orderUp", alone: true } : { type: "callTrump", suit, alone: true }, ctx), 0), 0) / total;
      const k = kind(e);
      ll += Math.log(Math.max(1e-4, like.reduce((sum, l, q) => sum + w[q]! * l, 0) / total));
      n++;
      const place = bidPosition(e.seat, view.dealer) + 1;
      const side = teamOf(e.seat) === teamOf(view.seat) ? "partner" : "opponent";
      if (!stuck) for (const name of [`R${round} S${place}`, `R${round} ${side}`, "all", level ? "early score" : "late score", ...(round === 1 ? [`R1 up ${view.upcard.rank}`] : [])]) add(name, k !== "pass", k === "alone", 1 - pass, alone);
      else add("stuck dealer", true, k === "alone", 1, alone);
      w = w.map((x, q) => x * (0.02 + 0.98 * like[q]!));
    });
  });
  console.log(`${all.length} hands, ${n} bids by others, mean log-likelihood ${(ll / n).toFixed(4)}`);
  for (const [name, t] of [...table].sort()) {
    const z = (t.call - t.pCall) / Math.sqrt(Math.max(1e-9, t.v));
    console.log(`${name.padEnd(14)} n=${String(t.n).padStart(5)}  called ${(100 * t.call / t.n).toFixed(1)}% expected ${(100 * t.pCall / t.n).toFixed(1)}% (z ${z.toFixed(1)})  alone ${(100 * t.alone / t.n).toFixed(1)}% expected ${(100 * t.pAlone / t.n).toFixed(1)}%`);
  }
}

/** One bid of somebody else's on one possible deal: the log-odds of each call against passing, and which was made. */
interface Option {
  readonly partner: number;
  readonly alone: number;
}
interface SeenBid {
  /** 0 to 7: the round and the place in the bidding. */
  readonly spot: number;
  readonly stuck: boolean;
  readonly late: boolean;
  /** Which option was called (an index), or -1 for a pass, and whether alone. */
  readonly made: number;
  readonly alone: boolean;
  /** By deal, then by suit. */
  readonly odds: readonly (readonly Option[])[];
}

/** For each spot: how much likelier calls with partner and alone are than our model says (log-odds), how much a hand counts (1 as ours), and the same shift late in a game. */
export type Shift = readonly [partner: number, alone: number, scale: number, late: number];
const PARAMS = 4;
const START: Shift = [0, 0, 1, 0];

function likely(b: SeenBid, k: number, p: Float64Array, grad: Float64Array | null, scale: number): number {
  const o = 4 * b.spot;
  const late = b.late ? 1 : 0;
  let sum = b.stuck ? 0 : 1;
  let mine = b.made < 0 ? sum : 0;
  const d = [0, 0, 0, 0];
  const dm = [0, 0, 0, 0];
  b.odds[k]!.forEach((x, i) => {
    const a = Math.exp(p[o]! + p[o + 2]! * x.partner + late * p[o + 3]!);
    const l = Math.exp(p[o + 1]! + p[o + 2]! * x.alone + late * p[o + 3]!);
    sum += a + l;
    d[0]! += a;
    d[1]! += l;
    d[2]! += a * x.partner + l * x.alone;
    d[3]! += late * (a + l);
    if (i !== b.made) return;
    mine = b.alone ? l : a;
    dm[b.alone ? 1 : 0] = 1;
    dm[2] = b.alone ? x.alone : x.partner;
    dm[3] = late;
  });
  if (grad) for (let j = 0; j < 4; j++) grad[o + j]! += scale * (dm[j]! - d[j]! / sum);
  return mine / sum;
}

/**
 * Fits those few numbers to what was called, given every card seen later in the hand, and says how much better the
 * bids of hands kept aside are foretold with them.
 */
export function fit({ file, deals = 120, pull = 40, steps = 160 }: { file: string; deals?: number; pull?: number; steps?: number }): void {
  const x = new Float64Array(BID_FEATURES);
  const dot = (w: readonly number[]) => w.reduce((sum, v, i) => sum + v * x[i]!, 0);
  const data = hands(file).flatMap(({ view, scores }, h) => {
    const rng = createRng(mixSeed(h, 0xf17));
    const rounds = bidRounds(view.bids, view.dealer);
    const played = SEATS.map((s) => [...view.tricks, ...(view.trick ? [view.trick] : [])].flatMap((t) => t.plays.filter((p) => p.seat === s).map((p) => p.card)));
    const seen = view.bids.flatMap((e, i) => (BID(e) && e.seat !== view.seat ? [{ e, round: rounds[i]! }] : []));
    if (seen.length === 0) return [];
    const possible = Array.from({ length: deals }, () => sampleDeal(view, rng));
    const late = scores !== null && Math.max(...scores) >= 7;
    return [seen.map(({ e, round }): SeenBid => {
      const suits: Suit[] = round === 1 ? [view.upcard.suit] : SUITS.filter((s) => s !== view.upcard.suit);
      const place = bidPosition(e.seat, view.dealer);
      const w = BID_WEIGHTS[round === 1 ? "round1" : "round2"][place]!;
      const odds = possible.map((d) => {
        let cards = [...d.hands[e.seat]!, ...played[e.seat]!];
        if (e.seat === view.dealer && view.pickedUp) {
          if (d.discarded) cards.push(d.discarded);
          cards = cards.filter((c) => !cardEquals(c, view.upcard));
        }
        const hold = playingHand(cards, e.seat, view.dealer, view.upcard, round);
        return suits.map((s): Option => {
          bidFeatures(hold, s, view.upcard, round, x);
          return { partner: dot(w.partner), alone: dot(w.alone) };
        });
      });
      const a = e.action;
      return { spot: (round - 1) * 4 + place, stuck: round === 2 && view.rules.stickTheDealer && e.seat === view.dealer, late, made: a.type === "pass" ? -1 : a.type === "orderUp" ? 0 : a.type === "callTrump" ? suits.indexOf(a.suit) : -1, alone: "alone" in a && a.alone, odds };
    })];
  });
  const value = (rows: readonly (readonly SeenBid[])[], p: Float64Array, grad: Float64Array | null): number => {
    let total = 0;
    for (const bids of rows) {
      const like = Array.from({ length: deals }, (_, k) => bids.reduce((q, b) => q * likely(b, k, p, null, 0), 1));
      const sum = like.reduce((a, b) => a + b, 0);
      total += Math.log(Math.max(1e-9, sum / deals));
      if (grad && sum > 0) for (let k = 0; k < deals; k++) if (like[k]! > sum * 1e-4) for (const b of bids) likely(b, k, p, grad, like[k]! / sum);
    }
    return total;
  };
  const start = () => Float64Array.from({ length: 8 * PARAMS }, (_, i) => START[i % PARAMS]!);
  const learn = (rows: readonly (readonly SeenBid[])[]) => {
    const p = start();
    const m = new Float64Array(p.length);
    const v = new Float64Array(p.length);
    for (let t = 1; t <= steps; t++) {
      const g = new Float64Array(p.length);
      value(rows, p, g);
      for (let i = 0; i < p.length; i++) {
        // Held towards our own bots' numbers, as if that many bids had been seen that agree with them.
        const pulled = g[i]! - pull * (p[i]! - START[i % PARAMS]!);
        m[i] = 0.9 * m[i]! + 0.1 * pulled;
        v[i] = 0.99 * v[i]! + 0.01 * pulled * pulled;
        p[i]! += (0.04 * (m[i]! / (1 - 0.9 ** t))) / (Math.sqrt(v[i]! / (1 - 0.99 ** t)) + 1e-9);
      }
    }
    return p;
  };
  const FOLDS = 4;
  let gain = 0;
  let gains = 0;
  const each: number[] = [];
  for (let f = 0; f < FOLDS; f++) {
    const p = learn(data.filter((_, i) => i % FOLDS !== f));
    for (const row of data.filter((_, i) => i % FOLDS === f)) {
      const d = value([row], p, null) - value([row], start(), null);
      each.push(d);
      gain += d;
      gains += row.length;
    }
  }
  const mean = gain / each.length;
  const se = Math.sqrt(each.reduce((s, d) => s + (d - mean) ** 2, 0)) / each.length;
  console.log(`${data.length} hands, ${gains} bids. Kept aside: log-likelihood a hand ${(value(data, start(), null) / data.length).toFixed(4)} as our bots bid, ${mean >= 0 ? "+" : ""}${mean.toFixed(4)} ±${se.toFixed(4)} better with the fit`);
  const p = learn(data);
  for (let s = 0; s < 8; s++) console.log(`R${(s >> 2) + 1} S${(s & 3) + 1}  partner ${p[4 * s]!.toFixed(2)}  alone ${p[4 * s + 1]!.toFixed(2)}  scale ${p[4 * s + 2]!.toFixed(2)}  late ${p[4 * s + 3]!.toFixed(2)}  (${data.flat().filter((b) => b.spot === s).length} bids)`);
  console.log(JSON.stringify([...p].map((q) => +q.toFixed(3))));
}

/** The numbers `fit` prints, as the bots take them (early in a game). */
export const shiftOf = (p: readonly number[]): BidShift => Array.from({ length: 8 }, (_, i) => [p[4 * i]!, p[4 * i + 1]!, p[4 * i + 2]!] as const);

/** A bid drawn as the field makes them. */
function fieldBid(s: HandState, shift: BidShift, rng: () => number): Action {
  const legal = legalActions(s);
  const round = s.phase === "bid1" ? 1 : 2;
  const ctx = { seat: s.turn, dealer: s.dealer, upcard: s.upcard, round, stuck: round === 2 && s.rules.stickTheDealer && s.turn === s.dealer } as const;
  let r = rng();
  for (const a of legal) if ((r -= modelLikelihood(s.hands[s.turn]!, a, ctx, shift)) < 0) return a;
  return legal[0]!;
}

/**
 * One of our bots among three who bid like the field and play their cards like our Expert: knowing how the field
 * bids (A) against taking everyone for one of ours (B), on the same cards from the same seat. A row is the deal and
 * A's and B's points.
 */
export function among({ shift, out, first = 1, seeds = 100, samples = 48 }: { shift: string; out: string; first?: number; seeds?: number; samples?: number }): void {
  const field = shiftOf(JSON.parse(readFileSync(shift, "utf8")) as number[]);
  const plain: Omit<SearchOptions, "seed"> = BOT_LEVELS.expert;
  const knowing: Omit<SearchOptions, "seed"> = { ...plain, sampling: { ...EXPERT_SAMPLING, trust: { ...EXPERT_SAMPLING.trust!, shift: field } } };
  const others: Omit<SearchOptions, "seed"> = { ...plain, samples };
  let text = "";
  for (let n = first; n < first + seeds; n++) {
    for (const seat of SEATS) {
      const start = dealHand(deckFor(n, 0xf1e1), (n % 4) as Seat);
      const ends = [knowing, plain].map((mine) => {
        let s = start;
        while (s.phase !== "done") {
          const seed = mixSeed(mixSeed(n, 0xab), s.log.length);
          const bidding = s.phase === "bid1" || s.phase === "bid2";
          if (s.turn !== seat && bidding) s = applyAction(s, fieldBid(s, field, createRng(mixSeed(seed, s.turn))));
          else s = applyAction(s, chooseAction(observe(s, s.turn), { ...(s.turn === seat ? mine : others), seed }).action);
        }
        const r = s.result!;
        return r.kind === "played" ? (r.scoringTeam === teamOf(seat) ? r.points : -r.points) : 0;
      });
      text += `${JSON.stringify([n, seat, ...ends])}\n`;
    }
    if ((n - first) % 20 === 19 || n === first + seeds - 1) {
      appendFileSync(out, text);
      text = "";
    }
  }
}

export function amongReport({ files }: { files: string }): void {
  const rows = files.split(",").flatMap((f) => readFileSync(f, "utf8").trim().split("\n").map((l) => JSON.parse(l) as [number, Seat, number, number]));
  // The four seats of a deal go together.
  const by = new Map<number, number[]>();
  for (const [n, , a, b] of rows) by.set(n, [...(by.get(n) ?? []), a - b]);
  const xs = [...by.values()].map((d) => d.reduce((p, q) => p + q, 0) / d.length);
  const m = xs.reduce((p, q) => p + q, 0) / xs.length;
  const e = Math.sqrt(xs.reduce((p, x) => p + (x - m) ** 2, 0)) / xs.length;
  console.log(`${rows.length} hands (${xs.length} deals), different ${((100 * rows.filter(([, , a, b]) => a !== b).length) / rows.length).toFixed(1)}%: knowing the field ${m >= 0 ? "+" : ""}${m.toFixed(4)} ±${e.toFixed(4)} points a hand`);
}
