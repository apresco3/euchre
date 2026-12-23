import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { SUITS, type Suit, effectiveSuit } from "../../src/engine/cards";
import { type Action, type HandState, actionEquals, applyAction, teamOf } from "../../src/engine/hand";
import { mixSeed } from "../../src/engine/rng";
import { observe } from "../../src/engine/view";
import { BID_FEATURES, HONEST_FEATURES, bidFeatures, honestFeatures, honestResult, modelLikelihood, playingHand, sureTricks } from "../../src/ai/bidmodel";
import { bidLikelihood, bidPosition, bidStrength, handValue, heuristicAction, nextSuit } from "../../src/ai/heuristic";
import { EXPERT_HOLDING } from "../../src/ai/holding";
import { BOT_LEVELS, evaluatePerDeal, mean } from "../../src/ai/search";
import { DoubleDummy, positionOf } from "../../src/ai/solver";
import { bot } from "./duel";
import { type Row, isAlone, naturalDeal, pointsOf, stateOf, unpack } from "./bids";

const lines = (dir: string, prefix: string) => readdirSync(dir).filter((n) => n.startsWith(prefix)).flatMap((n) => readFileSync(`${dir}/${n}`, "utf8").split("\n").filter((l) => l.endsWith("}")));
export const load = (dir: string, prefix = "truth-"): Row[] => lines(dir, prefix).map((l) => JSON.parse(l) as Row);
interface Natural { seed: number; salt?: number; log: Action[]; tricks: number }

/** One choice among alternatives, each scored by a stretch of the weights: `at` where it starts, `x` its numbers. The first alternative with no numbers scores 0. */
interface Choice { readonly alts: readonly { at: number; x: Float64Array | null }[]; readonly chosen: number }

const scoresOf = (c: Choice, w: Float64Array) => c.alts.map((a) => (a.x ? a.x.reduce((t, v, i) => t + v * w[a.at + i]!, 0) : 0));
/** What the fit makes smallest: the surprise at every choice made, and the pull to 0. */
function cost(data: readonly Choice[], w: Float64Array, prior: number): number {
  let sum = 0;
  for (const v of w) sum += (prior * v * v) / 2;
  for (const c of data) {
    const s = scoresOf(c, w);
    const top = Math.max(...s);
    sum += top + Math.log(s.reduce((t, v) => t + Math.exp(v - top), 0)) - s[c.chosen]!;
  }
  return sum;
}

/** Newton's method for a softmax over alternatives, with a small pull to 0. */
function fitSoftmax(data: readonly Choice[], size: number, prior = 1): { w: Float64Array; surprise: number } {
  const w = new Float64Array(size);
  let surprise = 0;
  for (let round = 0; round < 25; round++) {
    const g = new Float64Array(size);
    const h = Array.from({ length: size }, () => new Float64Array(size));
    for (let i = 0; i < size; i++) {
      g[i] = -prior * w[i]!;
      h[i]![i] = prior;
    }
    surprise = 0;
    for (const c of data) {
      const scores = scoresOf(c, w);
      const top = Math.max(...scores);
      const e = scores.map((s) => Math.exp(s - top));
      const sum = e.reduce((a, b) => a + b, 0);
      const p = e.map((v) => v / sum);
      surprise -= Math.log(p[c.chosen]!);
      c.alts.forEach((a, k) => {
        if (!a.x) return;
        const r = (k === c.chosen ? 1 : 0) - p[k]!;
        for (let i = 0; i < a.x.length; i++) if (a.x[i]) g[a.at + i]! += r * a.x[i]!;
        c.alts.forEach((b, j) => {
          if (!b.x) return;
          const q = (k === j ? p[k]! : 0) - p[k]! * p[j]!;
          if (Math.abs(q) < 1e-9) return;
          for (let i = 0; i < a.x!.length; i++) if (a.x![i]) for (let l = 0; l < b.x.length; l++) if (b.x[l]) h[a.at + i]![b.at + l]! += q * a.x![i]! * b.x[l]!;
        });
      });
    }
    const step = solve(h, g);
    const now = cost(data, w, prior);
    let share = 1;
    let next = w;
    for (; share > 1e-4; share /= 2) {
      next = w.map((v, i) => v + share * step[i]!);
      if (cost(data, next, prior) <= now) break;
    }
    w.set(next);
    if (step.every((v) => Math.abs(v) < 1e-5)) break;
  }
  return { w, surprise: surprise / data.length };
}

function solve(a: Float64Array[], b: Float64Array): Float64Array {
  const n = b.length;
  const m = a.map((row, i) => Float64Array.from([...row, b[i]!]));
  for (let i = 0; i < n; i++) {
    let p = i;
    for (let r = i + 1; r < n; r++) if (Math.abs(m[r]![i]!) > Math.abs(m[p]![i]!)) p = r;
    [m[i], m[p]] = [m[p]!, m[i]!];
    for (let r = 0; r < n; r++) {
      if (r === i) continue;
      const f = m[r]![i]! / m[i]![i]!;
      if (f) for (let k = i; k <= n; k++) m[r]![k]! -= f * m[i]![k]!;
    }
  }
  return Float64Array.from({ length: n }, (_, i) => m[i]![n]! / m[i]![i]!);
}

const show = (w: Float64Array, from = 0, n = w.length) => `[${[...w.slice(from, from + n)].map((x) => Math.round(1000 * x) / 1000).join(", ")}]`;

/** The bid model's data: every bid of the hands in `dir`, by round and place. */
export function bidChoices(dir: string, prefix = "natural-"): Choice[][] {
  const by: Choice[][] = Array.from({ length: 8 }, () => []);
  for (const line of lines(dir, prefix)) {
    const { seed, log } = JSON.parse(line) as Natural;
    let s = naturalDeal(seed);
    for (const action of log) {
      if (s.phase !== "bid1" && s.phase !== "bid2") break;
      const round = s.phase === "bid1" ? 1 : 2;
      const seat = s.turn;
      const place = bidPosition(seat, s.dealer);
      const stuck = round === 2 && seat === s.dealer && s.rules.stickTheDealer;
      const cards = playingHand(s.hands[seat]!, seat, s.dealer, s.upcard, round);
      const alts: { at: number; x: Float64Array | null }[] = stuck ? [] : [{ at: 0, x: null }];
      let chosen = 0;
      for (const suit of round === 1 ? [s.upcard.suit] : SUITS.filter((x) => x !== s.upcard.suit)) {
        const x = new Float64Array(BID_FEATURES);
        bidFeatures(cards, suit, s.upcard, round, x);
        if ((action.type === "orderUp" || (action.type === "callTrump" && action.suit === suit))) chosen = alts.length + (action.alone ? 1 : 0);
        alts.push({ at: 0, x }, { at: BID_FEATURES, x });
      }
      by[(round - 1) * 4 + place]!.push({ alts, chosen });
      s = applyAction(s, action);
    }
  }
  return by;
}

function honestChoice(s: HandState, tricks: number): { alone: boolean; choice: Choice | null } {
  const dd = new DoubleDummy(s.trump!, s.sittingOut, teamOf(s.maker!)).solve(positionOf(s));
  const x = new Float64Array(HONEST_FEATURES);
  honestFeatures(s, dd, x);
  // What can't happen is not among the alternatives.
  const { making, defending } = sureTricks(s);
  const [noSweep, noEuchre, euchred] = [defending >= 1, making >= 3, defending >= 3];
  if ((euchred && tricks >= 3) || (noSweep && tricks === 5) || (noEuchre && tricks < 3)) throw new Error("Settled by trump, and yet it happened");
  if (euchred) return { alone: s.alone, choice: null };
  const alts = [{ at: 0, x: null }, ...(noEuchre ? [] : [{ at: 0, x }]), ...(noSweep ? [] : [{ at: HONEST_FEATURES, x }])];
  return { alone: s.alone, choice: { alts, chosen: tricks < 3 ? 1 : tricks === 5 ? alts.length - 1 : 0 } };
}

/** Every called hand played by the bots: the natural ones, and the calls scored in the fitting half of the benchmark. */
export function honestChoices(dir: string, prefix = "natural-", truth: string | null = "truth-", forced = "forced-"): { partner: Choice[]; alone: Choice[] } {
  const out = { partner: [] as Choice[], alone: [] as Choice[] };
  const add = (s: HandState, tricks: number) => {
    const { alone, choice } = honestChoice(s, tricks);
    if (choice) out[alone ? "alone" : "partner"].push(choice);
  };
  for (const line of [...lines(dir, prefix), ...lines(dir, forced)]) {
    const { seed, salt, log, tricks } = JSON.parse(line) as Natural;
    if (tricks < 0) continue;
    let s = naturalDeal(seed, salt);
    for (const a of log) s = applyAction(s, a);
    add(s, tricks);
  }
  if (truth)
    for (const row of load(dir, truth)) {
      if (row.seed % 2 === 0) continue;
      const base = stateOf(row.seed, row.log);
      const view = observe(base, base.turn);
      row.options.forEach((option, i) => {
        if (option.type === "pass") return;
        row.deals.forEach((text, d) => {
          let s = applyAction(unpack(view, base, text), option);
          if (s.phase === "discard") s = applyAction(s, heuristicAction(observe(s, s.turn)));
          const p = pointsOf(row.real[i]![d]!, teamOf(s.maker!));
          add(s, p < 0 ? 0 : p === 1 ? 3 : 5);
        });
      });
    }
  return out;
}

export function fit({ dir, natural = "natural-", truth = "truth-", forced = "forced-", also = "", lone = "" }: { dir: string; natural?: string; truth?: string; forced?: string; also?: string; lone?: string }): void {
  const seats = bidChoices(dir, natural).map((data, i) => {
    const { w, surprise } = fitSoftmax(data, 2 * BID_FEATURES);
    console.log(`bids round ${i < 4 ? 1 : 2} place ${i % 4}: ${data.length} bids, surprise ${surprise.toFixed(4)}`);
    return `  { partner: ${show(w, 0, BID_FEATURES)}, alone: ${show(w, BID_FEATURES, BID_FEATURES)} }`;
  });
  const honest = honestChoices(dir, natural, truth === "none" ? null : truth, forced);
  // Hands gathered with an earlier lot of bidders tell as much about card play.
  for (const other of also.split(",").filter(Boolean)) {
    const more = honestChoices(other, natural, truth === "none" ? null : truth, forced);
    honest.partner = honest.partner.concat(more.partner);
    honest.alone = honest.alone.concat(more.alone);
  }
  // Lone hands played as they are now, where the others were gathered before lone play changed.
  if (lone) honest.alone = honestChoices(lone, natural, null, forced).alone;
  const results = (["partner", "alone"] as const).map((k) => {
    const { w, surprise } = fitSoftmax(honest[k], 2 * HONEST_FEATURES);
    console.log(`results ${k}: ${honest[k].length} hands, surprise ${surprise.toFixed(4)}`);
    return `{ euchred: ${show(w, 0, HONEST_FEATURES)}, all: ${show(w, HONEST_FEATURES, HONEST_FEATURES)} }`;
  });
  writeFileSync(
    "src/ai/bidWeights.ts",
    `// Generated by scripts/lab/bidfit.ts (\`fit\`). Do not edit by hand. See bidmodel.ts for what the numbers are.

export interface BidWeights {
  readonly partner: readonly number[];
  readonly alone: readonly number[];
}
export interface HonestWeights {
  readonly euchred: readonly number[];
  readonly all: readonly number[];
}

/** By round, then place in the bidding (0 left of the dealer … 3 the dealer): log-odds of calling with partner, and alone, against passing, by bidFeatures. */
export const BID_WEIGHTS: { readonly round1: readonly BidWeights[]; readonly round2: readonly BidWeights[] } = {
 round1: [
${seats.slice(0, 4).join(",\n")},
 ],
 round2: [
${seats.slice(4).join(",\n")},
 ],
};

/** Log-odds that the makers are euchred, and that they take all five, against three or four tricks, by honestFeatures: with partner, and alone. */
export const FROM_FACE_UP: HonestWeights = ${results[0]};
export const ALONE_FROM_FACE_UP: HonestWeights = ${results[1]};
`,
  );
}

const stats = (xs: readonly number[]) => {
  const m = mean(xs);
  return { m, e: Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / Math.max(1, xs.length - 1) / xs.length) };
};
const pm = (xs: readonly number[]) => { const s = stats(xs); return `${s.m.toFixed(4)} ±${s.e.toFixed(4)}`; };

/**
 * Scores ways of bidding on the benchmark (`gather` in bids.ts): points lost a decision against the best option,
 * clear calls passed and clear passes called. `bots` as in duel.ts, with ; between them.
 */
export async function bench({ dir, half = "even", bots = "before-expert;expert", repeats = 3, truth = "truth-" }: { dir: string; half?: string; bots?: string; repeats?: number; truth?: string }): Promise<void> {
  const rows = load(dir, truth).filter((r) => half === "all" || (r.seed % 2 === 0) === (half === "even"));
  const value = rows.map((r) => { const team = teamOf(stateOf(r.seed, r.log).turn); return r.real.map((xs) => xs.map((x) => pointsOf(x, team))); });
  const best = value.map((v) => {
    // The best option picked on one half of the deals and valued on the other, both ways.
    const part = (xs: number[], odd: number) => mean(xs.filter((_, i) => i % 2 === odd));
    return mean([0, 1].map((odd) => { const pick = v.reduce((b, xs, i) => (part(xs, odd) > part(v[b]!, odd) ? i : b), 0); return part(v[pick]!, 1 - odd); }));
  });
  const edges = value.map((v) => { const i = v.reduce((b, xs, k) => (k > 0 && (b === 0 || mean(xs) > mean(v[b]!)) ? k : b), 0); return stats(v[i]!.map((x, d) => x - v[0]![d]!)); });
  const clear = edges.map((e) => (Math.abs(e.m) >= 0.3 && Math.abs(e.m) > 2 * e.e ? Math.sign(e.m) : 0));
  console.log(`${rows.length} decisions (${half}), clear calls ${clear.filter((c) => c > 0).length}, clear passes ${clear.filter((c) => c < 0).length}`);
  let first: number[] | null = null;
  for (const name of bots.split(";")) {
    const act = await bot(name);
    let unknown = 0;
    let missed = 0;
    let rash = 0;
    const began = performance.now();
    const got = rows.map((r, n) => {
      const s = stateOf(r.seed, r.log);
      let sum = 0;
      for (let k = 0; k < repeats; k++) {
        const action = act(s, mixSeed(r.seed * 7 + r.log.length, 31 + k));
        let i = r.options.findIndex((o) => actionEquals(o, action));
        // A suit or a lone hand that was not played out: counted as the nearest that was.
        if (i < 0) { unknown++; i = Math.max(1, r.options.findIndex((o) => isAlone(o) === isAlone(action) && o.type !== "pass")); }
        if (clear[n]! > 0 && i === 0) missed++;
        if (clear[n]! < 0 && i !== 0) rash++;
        sum += mean(value[n]![i]!);
      }
      return sum / repeats;
    });
    const ms = (performance.now() - began) / rows.length / repeats;
    first ??= got;
    const pct = (x: number, of: number) => `${((100 * x) / repeats / Math.max(1, of)).toFixed(1)}%`;
    console.log(`${name.padEnd(14)} lost ${pm(got.map((g, i) => best[i]! - g))}  gain on first ${pm(got.map((g, i) => g - first![i]!))}  clear calls passed ${pct(missed, clear.filter((c) => c > 0).length)}  clear passes called ${pct(rash, clear.filter((c) => c < 0).length)}  not played out ${pct(unknown, rows.length)}  ${ms.toFixed(1)} ms`);
    for (const round of [1, 2]) console.log("   " + [0, 1, 2, 3].map((p) => { const at = rows.map((r, i) => (r.round === round && r.place === p ? i : -1)).filter((i) => i >= 0); return at.length > 5 ? `r${round}p${p} (${at.length}) ${pm(at.map((i) => got[i]! - first![i]!))}` : ""; }).join("  "));
  }
}

/** How well the search's value of passing and of calling tells the played-out one, by round and place; `honest=0` takes the face-up results at their word. */
export function edges({ dir, half = "even", honest = 1, truth = "truth-" }: { dir: string; half?: string; honest?: number; truth?: string }): void {
  const rows = load(dir, truth).filter((r) => half === "all" || (r.seed % 2 === 0) === (half === "even"));
    const xs: { r: Row; pass: number; call: number }[] = rows.map((r) => {
      const s = stateOf(r.seed, r.log);
      const view = observe(s, s.turn);
      const { actions, perDeal } = evaluatePerDeal(view, { ...BOT_LEVELS.expert, honest: honest === 1, samples: 480, seed: mixSeed(r.seed, 5) }, (a) => r.options.slice(0, 2).some((o) => actionEquals(o, a)));
      const of = (o: Action) => mean(perDeal[actions.findIndex((a) => actionEquals(a, o))]!);
      const team = teamOf(view.seat);
      const real = (i: number) => mean(r.real[i]!.map((x) => pointsOf(x, team)));
      return { r, pass: of(r.options[0]!) - real(0), call: of(r.options[1]!) - real(1) };
    });
    const rms = (k: (x: (typeof xs)[number]) => number) => Math.sqrt(mean(xs.map((x) => k(x) ** 2))).toFixed(3);
    console.log(`too high by: pass ${pm(xs.map((x) => x.pass))} call ${pm(xs.map((x) => x.call))} edge ${pm(xs.map((x) => x.call - x.pass))}; rms edge ${rms((x) => x.call - x.pass)}`);
    for (const round of [1, 2]) for (const p of [0, 1, 2, 3]) {
      const g = xs.filter((x) => x.r.round === round && x.r.place === p);
      if (g.length > 5) console.log(`   r${round}p${p} (${g.length}) pass ${pm(g.map((x) => x.pass))} call ${pm(g.map((x) => x.call))} edge ${pm(g.map((x) => x.call - x.pass))}`);
    }

}

/** What honestResult says against what the hands came to, by kind of hand. */
export function calibrate({ dir, prefix = "forced-" }: { dir: string; prefix?: string }): void {
  const by = new Map<string, number[]>();
  for (const line of lines(dir, prefix)) {
    const { seed, salt, log, tricks } = JSON.parse(line) as Natural;
    if (tricks < 0) continue;
    let s = naturalDeal(seed, salt);
    for (const a of log) s = applyAction(s, a);
    const dd = new DoubleDummy(s.trump!, s.sittingOut, teamOf(s.maker!)).solve(positionOf(s));
    const [e, m, a] = honestResult(s, dd);
    const all = s.alone ? 4 : 2;
    const gap = -2 * e + m + all * a - (tricks < 3 ? -2 : tricks === 5 ? all : 1);
    const hand = s.hands[s.maker!]!;
    const v = handValue(hand, s.trump!);
    const kind = s.alone ? "alone" : "partner";
    const trumps = hand.filter((c) => effectiveSuit(c, s.trump!) === s.trump).length;
    for (const key of [kind, `${kind} worth ${Math.min(11, Math.max(3, Math.floor(v)))}`.replace(/(\d+)$/, (d) => d.padStart(2, "0")), `${kind} place ${bidPosition(s.maker!, s.dealer)} round ${s.trump === s.upcard.suit ? 1 : 2}`, `${kind} trumps ${trumps}`, `${kind} aces ${hand.filter((c) => c.rank === "A" && c.suit !== s.trump).length}`, `${kind} right ${hand.some((c) => c.rank === "J" && c.suit === s.trump)}`]) by.set(key, [...(by.get(key) ?? []), gap]);
  }
  for (const [key, xs] of [...by].sort()) if (xs.length > 40) console.log(key.padEnd(26), String(xs.length).padStart(6), "too high by", pm(xs));
}

/** The bots' own bids read three ways: average surprise (−log of the chance given to the bid made, a fiftieth kept back), lower is better. */
export function readings({ dir, prefix = "natural-" }: { dir: string; prefix?: string }): void {
  const by = new Map<string, number[][]>();
  for (const line of lines(dir, prefix)) {
    const { seed, salt, log } = JSON.parse(line) as Natural;
    let s = naturalDeal(seed, salt);
    for (const action of log) {
      if (s.phase !== "bid1" && s.phase !== "bid2") break;
      const round = s.phase === "bid1" ? (1 as const) : (2 as const);
      const ctx = { seat: s.turn, dealer: s.dealer, upcard: s.upcard, round, stuck: round === 2 && s.turn === s.dealer && s.rules.stickTheDealer };
      const entry = { seat: s.turn, action };
      const hand = s.hands[s.turn]!;
      const ways = [bidLikelihood(hand, entry, { ...ctx, bySuit: true }), bidLikelihood(hand, entry, { ...ctx, bySuit: true, holding: EXPERT_HOLDING }), modelLikelihood(hand, action, ctx)];
      const key = `round ${round} place ${bidPosition(s.turn, s.dealer)}`;
      (by.get(key) ?? by.set(key, []).get(key)!).push(ways.map((p) => -Math.log(0.02 + 0.98 * p)));
      s = applyAction(s, action);
    }
  }
  for (const [key, xs] of [...by].sort()) console.log(key, xs.length, "cut-offs", mean(xs.map((x) => x[0]!)).toFixed(4), "with holding", mean(xs.map((x) => x[1]!)).toFixed(4), "card by card", mean(xs.map((x) => x[2]!)).toFixed(4));
}

/** The strength cut-offs (BOT_BIDDING, BOT_BIDDING_BY_SUIT in src/ai/heuristic.ts) that best sum up the bids of the hands in `dir`; printed, to be copied. */
export function cutoffs({ dir, prefix = "natural-" }: { dir: string; prefix?: string }): void {
  const rows: { round: 1 | 2; place: number; next: number; cross: number; called: boolean; alone: boolean }[] = [];
  for (const line of lines(dir, prefix)) {
    const { seed, salt, log } = JSON.parse(line) as Natural;
    let s = naturalDeal(seed, salt);
    for (const action of log) {
      if (s.phase !== "bid1" && s.phase !== "bid2") break;
      const round = s.phase === "bid1" ? (1 as const) : (2 as const);
      const of = (suit: Suit) => bidStrength(s.hands[s.turn]!, suit, { seat: s.turn, dealer: s.dealer, upcard: s.upcard, round });
      const next = nextSuit(s.upcard.suit);
      if (!(round === 2 && s.turn === s.dealer && s.rules.stickTheDealer)) rows.push({ round, place: bidPosition(s.turn, s.dealer), next: round === 1 ? of(s.upcard.suit) : of(next), cross: round === 1 ? -9 : Math.max(...SUITS.filter((x) => x !== next && x !== s.upcard.suit).map(of)), called: action.type !== "pass", alone: isAlone(action) });
      s = applyAction(s, action);
    }
  }
  const best = (xs: { a: number; b: number; yes: boolean }[], nexts: number[]) => {
    let top = { call: 0, soft: 1, next: 0, ll: -Infinity };
    for (const next of nexts)
      for (let call = 2.5; call <= 9.5; call += 0.1)
        for (let soft = 0.2; soft <= 2; soft += 0.1) {
          let ll = 0;
          for (const x of xs) {
            const p = Math.min(1 - 1e-6, Math.max(1e-6, 1 / (1 + Math.exp((call - Math.max(x.a + next, x.b)) / soft))));
            ll += Math.log(x.yes ? p : 1 - p);
          }
          if (ll > top.ll) top = { call: +call.toFixed(1), soft: +soft.toFixed(1), next, ll };
        }
    return top;
  };
  for (const round of [1, 2] as const)
    for (let place = 0; place < 4; place++) {
      const here = rows.filter((r) => r.round === round && r.place === place).slice(0, 5000);
      if (here.length < 50) continue;
      const xs = here.map((r) => ({ a: r.next, b: r.cross, yes: r.called }));
      const called = here.filter((r) => r.called).map((r) => Math.max(r.next, r.cross)).sort((a, b) => a - b);
      const { ll: _, next: __, ...plain } = best(xs, [0]);
      const suited = round === 2 ? best(xs, [-2, -1.5, -1, -0.5, 0, 0.5, 1, 1.5, 2, 2.5]) : null;
      console.log(`round ${round} place ${place} (${here.length}): ${JSON.stringify(plain)} weakest calls ${called.slice(0, 1).concat(called[Math.floor(called.length / 200)]!).map((x) => x.toFixed(1)).join(", ")}${suited ? ` by suit ${JSON.stringify({ call: suited.call, soft: suited.soft, next: suited.next })}` : ""}; calls ${((100 * called.length) / here.length).toFixed(0)}%`);
    }
  const calls = rows.filter((r) => r.called);
  const { call, soft } = best(calls.slice(0, 8000).map((r) => ({ a: Math.max(r.next, r.cross), b: -9, yes: r.alone })), [0]);
  const lone = calls.filter((r) => r.alone).map((r) => Math.max(r.next, r.cross)).sort((a, b) => a - b);
  console.log(`alone ${call} soft ${soft}; weakest ${lone[0]!.toFixed(1)}, one in 200 under ${lone[Math.floor(lone.length / 200)]!.toFixed(1)}; ${((100 * lone.length) / calls.length).toFixed(1)}% of calls`);
}
