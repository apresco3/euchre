import { readFileSync } from "node:fs";
import { type Card, type Suit, effectiveSuit, sameColorSuit } from "../../src/engine/cards";
import { type Action, type HandState, type Seat, dealHand, legalActions, applyAction, teamOf } from "../../src/engine/hand";
import { deckFor } from "../../src/engine/match";
import { type PlayerView, observe } from "../../src/engine/view";
import type { Mover } from "./duel";

/**
 * A strong stranger to play against: the network of euchre-lab (github.com/Meskupie/euchre-lab, MIT licence,
 * (c) its author), trained by playing itself 130 million hands. It has nothing of our bots in it, so faults
 * that all of ours share show against it. For the lab only: neither its code nor its weights are part of this
 * project. `weights.bin` is the tensors of its models/euchre.pt one after another (32-bit floats).
 *
 * This is its forward pass and its way of seeing a hand, written anew. It is given what the seat can see.
 */

const SUIT_OF: readonly Suit[] = ["spades", "hearts", "clubs", "diamonds"];
/** Trump first, the suit of its colour, then the other two in the order S H C D. */
const frame = (t: Suit): Suit[] => [t, sameColorSuit(t), ...SUIT_OF.filter((s) => s !== t && s !== sameColorSuit(t))];

const DOWN = ["A", "K", "Q", "J", "10", "9"] as const;
const ORDER = new Map<Suit, Map<string, number>>();
for (const t of SUIT_OF) {
  const [, n, a, b] = frame(t);
  const cards = [`J${t}`, `J${n}`, ...DOWN.filter((r) => r !== "J").map((r) => r + t), ...DOWN.filter((r) => r !== "J").map((r) => r + n), ...DOWN.map((r) => r + a), ...DOWN.map((r) => r + b)];
  ORDER.set(t, new Map(cards.map((c, i) => [c, i])));
}
const at = (ref: Suit, c: Card): number => ORDER.get(ref)!.get(c.rank + c.suit)!;

// Where each part of what is seen begins (its encode.py, without the score at the end, which this model doesn't read).
const PHASE = 0, STICK = 4, DEALER = 5, HAND = 9, ALT = 33, UPCARD = 105, TAKEN = 129, BIDS1 = 130, BIDS2 = 142, TRUMP_REL = 154, MAKER = 157, ALONE = 161, OUT = 162, DISCARD = 166, CUR = 190, LEADER = 286, LED = 290, HIST = 294, PLAYED = 710, UNSEEN = 806, VOIDS = 830, WON_US = 842, WON_THEM = 848, TRICK_NO = 854, SIZE = 859;

export function encode(v: PlayerView): number[] {
  const idx: number[] = [];
  const me = v.seat;
  const rel = (s: Seat): number => (s - me + 4) % 4;
  const ref = v.trump ?? v.upcard.suit;
  const bidding = v.phase === "bid1" || v.phase === "bid2";
  const p = v.phase === "bid1" ? 0 : v.phase === "bid2" ? 1 : v.phase === "discard" ? 2 : 3;
  idx.push(PHASE + p);
  if (v.rules.stickTheDealer) idx.push(STICK);
  idx.push(DEALER + rel(v.dealer));
  for (const c of v.hand) idx.push(HAND + at(ref, c));
  if (bidding) frame(ref).slice(1).forEach((alt, k) => v.hand.forEach((c) => idx.push(ALT + 24 * k + at(alt, c))));
  idx.push(UPCARD + at(ref, v.upcard));
  if (v.pickedUp) idx.push(TAKEN);
  let passes = 0;
  for (const { seat, action } of v.bids) {
    const r = 3 * rel(seat);
    const alone = action.type !== "pass" && "alone" in action && action.alone;
    if (passes < 4) {
      if (action.type === "pass") passes++;
      idx.push(BIDS1 + r + (action.type === "pass" ? 0 : alone ? 2 : 1));
    } else idx.push(BIDS2 + r + (action.type === "pass" ? 0 : alone ? 2 : 1));
  }
  if (v.trump) {
    idx.push(TRUMP_REL + Math.min(frame(v.upcard.suit).indexOf(v.trump), 2), MAKER + rel(v.maker!));
    if (v.alone) idx.push(ALONE, OUT + rel(v.sittingOut!));
  }
  const unseen = new Set<number>(Array.from({ length: 24 }, (_, i) => i));
  for (const c of v.hand) unseen.delete(at(ref, c));
  if (!v.pickedUp || me === v.dealer || v.phase !== "play") unseen.delete(at(ref, v.upcard));
  if (v.discarded) {
    idx.push(DISCARD + at(ref, v.discarded));
    unseen.delete(at(ref, v.discarded));
  }
  if (v.phase === "play") {
    const trump = v.trump!;
    const fr = frame(ref);
    const voids = new Set<number>();
    const seen = (seat: Seat, card: Card, led: Suit | null): void => {
      idx.push(PLAYED + 24 * rel(seat) + at(ref, card));
      unseen.delete(at(ref, card));
      if (led && seat !== me && effectiveSuit(card, trump) !== led) voids.add(VOIDS + 4 * (rel(seat) - 1) + fr.indexOf(led));
    };
    const trick = v.trick;
    if (trick) {
      const led = trick.plays[0] ? effectiveSuit(trick.plays[0].card, trump) : null;
      for (const { seat, card } of trick.plays) {
        idx.push(CUR + 24 * rel(seat) + at(ref, card));
        seen(seat, card, led);
      }
      if (led) idx.push(LED + fr.indexOf(led));
    }
    idx.push(LEADER + rel(trick ? trick.leader : v.turn));
    const won = [0, 0];
    v.tricks.forEach((t, k) => {
      const base = HIST + 104 * k;
      const led = effectiveSuit(t.plays[0]!.card, trump);
      idx.push(base + rel(t.leader), base + 100 + rel(t.winner!));
      for (const { seat, card } of t.plays) {
        idx.push(base + 4 + 24 * rel(seat) + at(ref, card));
        seen(seat, card, led);
      }
      won[teamOf(t.winner!)]!++;
    });
    idx.push(...voids, WON_US + won[teamOf(me)]!, WON_THEM + won[1 - teamOf(me)]!, TRICK_NO + Math.min(v.tricks.length, 4));
  }
  for (const c of unseen) idx.push(UNSEEN + c);
  return idx;
}

/** The place of an action among the network's 33. */
function placeOf(v: PlayerView, a: Action): number {
  if (a.type === "play" || a.type === "discard") return at(v.trump!, a.card);
  if (a.type === "pass") return 24;
  if (a.type === "orderUp") return a.alone ? 26 : 25;
  return (a.alone ? 30 : 27) + frame(v.upcard.suit).indexOf(a.suit) - 1;
}

const W = 512;
export class Net {
  private readonly t: Float32Array[] = [];
  constructor(file: string) {
    const raw = (readFileSync as unknown as (f: string) => Uint8Array)(file);
    const all = new Float32Array((raw.buffer as ArrayBuffer).slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
    const sizes = [W * SIZE, W, ...Array.from({ length: 4 }, () => [W, W, W * W, W, W * W, W]).flat(), W, W, 33 * W, 33, 231 * W, 231];
    let from = 0;
    for (const n of sizes) {
      this.t.push(all.subarray(from, from + n));
      from += n;
    }
    if (from !== all.length) throw new Error(`weights: ${all.length} numbers, not ${from}`);
  }

  private norm(x: Float32Array, w: Float32Array, b: Float32Array): Float32Array {
    let m = 0;
    for (const e of x) m += e;
    m /= W;
    let s = 0;
    for (const e of x) s += (e - m) ** 2;
    const d = 1 / Math.sqrt(s / W + 1e-5);
    return x.map((e, i) => (e - m) * d * w[i]! + b[i]!);
  }

  private linear(x: Float32Array, w: Float32Array, b: Float32Array): Float32Array {
    const out = new Float32Array(b.length);
    for (let r = 0; r < b.length; r++) {
      let s = b[r]!;
      const o = r * W;
      for (let i = 0; i < W; i++) s += w[o + i]! * x[i]!;
      out[r] = s;
    }
    return out;
  }

  /** Points for the acting team less points against, for each of the 33 actions. */
  values(idx: readonly number[]): Float32Array {
    const t = this.t;
    let x = Float32Array.from(t[1]!);
    for (let r = 0; r < W; r++) for (const i of idx) x[r]! += t[0]![r * SIZE + i]!;
    for (let k = 0; k < 4; k++) {
      const [nw, nb, aw, ab, bw, bb] = t.slice(2 + 6 * k, 8 + 6 * k) as [Float32Array, Float32Array, Float32Array, Float32Array, Float32Array, Float32Array];
      const h = this.linear(this.linear(this.norm(x, nw, nb), aw, ab).map((e) => Math.max(0, e)), bw, bb);
      x = x.map((e, i) => e + h[i]!);
    }
    return this.linear(this.norm(x, t[26]!, t[27]!).map((e) => Math.max(0, e)), t[28]!, t[29]!);
  }

  pick(s: HandState): { action: Action; value: number } {
    const legal = legalActions(s);
    const v = observe(s, s.turn);
    const q = this.values(encode(v));
    let best = legal[0]!;
    for (const a of legal) if (q[placeOf(v, a)]! > q[placeOf(v, best)]!) best = a;
    return { action: best, value: q[placeOf(v, best)]! };
  }
}

export function stranger(file: string): Mover {
  const net = new Net(file);
  return (s) => net.pick(s).action;
}

/** Whether this is the network as it was trained: playing itself, what it expects at every kind of decision should be what comes of it. */
export function check({ weights, hands = 1500 }: { weights: string; hands?: number }): void {
  const net = new Net(weights);
  const rows = new Map<string, { n: number; said: number; got: number; sq: number; miss: number }>();
  let calls = 0, lone = 0, euchred = 0, won = 0, ms = 0, moves = 0;
  for (let n = 1; n <= hands; n++) {
    let s = dealHand(deckFor(n, 77), (n % 4) as Seat);
    const seen: [string, number, number][] = [];
    while (s.phase !== "done") {
      const t0 = performance.now();
      const { action, value } = net.pick(s);
      ms += performance.now() - t0;
      moves++;
      seen.push([s.phase === "play" ? `trick ${s.tricks.length + 1}` : s.phase, teamOf(s.turn), value]);
      s = applyAction(s, action);
    }
    const r = s.result!;
    if (r.kind !== "played") continue;
    calls++;
    if (r.alone) lone++;
    if (r.scoringTeam !== r.makers) euchred++;
    else won += r.points;
    for (const [kind, team, value] of seen) {
      const got = r.scoringTeam === team ? r.points : -r.points;
      const row = rows.get(kind) ?? { n: 0, said: 0, got: 0, sq: 0, miss: 0 };
      rows.set(kind, { n: row.n + 1, said: row.said + value, got: row.got + got, sq: row.sq + (got - value) ** 2, miss: row.miss + got ** 2 });
    }
  }
  for (const [kind, r] of rows) console.log(`${kind.padEnd(8)} n ${r.n}: expects ${(r.said / r.n).toFixed(3)}, gets ${(r.got / r.n).toFixed(3)} (±${Math.sqrt(r.sq / r.n / r.n).toFixed(3)}); explains ${(100 * (1 - r.sq / r.miss)).toFixed(0)}% of the result`);
  console.log(`${calls} hands: alone ${((100 * lone) / calls).toFixed(1)}%, euchred ${((100 * euchred) / calls).toFixed(1)}%; ${(ms / moves).toFixed(1)} ms a move`);
}

/**
 * Where the difference between a bot of ours and the stranger comes from. Every deal is played by four of ours;
 * then once more for each kind of decision (`kinds`) with the first team's decisions of that kind alone made by the
 * stranger. What the team gains by it is what the stranger knows better there (or, below zero, worse).
 *
 *   node scripts/lab/run.mjs scripts/lab/sparring.ts swap weights=.. out=.. first=1 seeds=1000 a=expert
 */
type Kind = "bid1" | "bid2" | "discard" | "lead" | "follow" | "lone";
const kindOf = (s: HandState): Kind => (s.phase !== "play" ? (s.phase as "bid1" | "bid2" | "discard") : s.alone ? "lone" : s.trick && s.trick.plays.length > 0 ? "follow" : "lead");

export async function swap({ weights, out, first = 1, seeds = 200, a = "expert", kinds = "bid1,bid2,discard,lead,follow,lone" }: { weights: string; out: string; first?: number; seeds?: number; a?: string; kinds?: string }): Promise<void> {
  const { appendFileSync } = await import("node:fs");
  const { bot } = await import("./duel");
  const { mixSeed } = await import("../../src/engine/rng");
  const [ours, theirs] = [await bot(a), stranger(weights)];
  for (let n = first; n < first + seeds; n++) {
    const deal = dealHand(deckFor(n, 0x5a7), (n % 4) as Seat);
    const seed = mixSeed(n, 0x5a7);
    // A position met before is not thought over again: most of a hand is the same whichever kind is changed.
    const known = new Map<string, Action>();
    const hand = (kind: Kind | null, team: number): { points: number; changed: number } => {
      let s = deal;
      let key = "";
      let changed = 0;
      while (s.phase !== "done") {
        let mine = known.get(key);
        if (!mine) known.set(key, (mine = ours(s, mixSeed(seed, s.log.length))));
        let act = mine;
        if (kind !== null && teamOf(s.turn) === team && kindOf(s) === kind) {
          act = theirs(s, 0);
          if (JSON.stringify(act) !== JSON.stringify(mine)) changed++;
        }
        key += `${JSON.stringify(act)};`;
        s = applyAction(s, act);
      }
      const r = s.result!;
      return { points: r.kind !== "played" ? 0 : r.scoringTeam === team ? r.points : -r.points, changed };
    };
    const base = [hand(null, 0).points, hand(null, 1).points];
    const row: Record<string, number | number[]> = { n };
    for (const kind of kinds.split(",") as Kind[]) {
      const got = [0, 1].map((team) => hand(kind, team));
      row[kind] = [(got[0]!.points - base[0]! + got[1]!.points - base[1]!) / 2, (got[0]!.changed + got[1]!.changed) / 2];
    }
    appendFileSync(out, `${JSON.stringify(row)}\n`);
  }
}

export function swapReport({ files }: { files: string }): void {
  const rows = files.split(",").flatMap((f) => (readFileSync(f, "utf8") as string).trim().split("\n").map((l) => JSON.parse(l) as Record<string, [number, number]>));
  for (const kind of Object.keys(rows[0]!).filter((k) => k !== "n")) {
    const xs = rows.map((r) => r[kind]![0]);
    const m = xs.reduce((p, c) => p + c, 0) / xs.length;
    const e = Math.sqrt(xs.reduce((p, x) => p + (x - m) ** 2, 0)) / xs.length;
    console.log(`${kind.padEnd(8)} ${m >= 0 ? "+" : ""}${m.toFixed(4)} ±${e.toFixed(4)} a hand to the team that borrows it; ${(rows.reduce((p, r) => p + r[kind]![1], 0) / rows.length).toFixed(3)} choices a hand differ`);
  }
  console.log(`${rows.length} deals`);
}

/**
 * The bids alone, on many more deals: only a hand that is bid differently is played out. Each is logged with the
 * first bid that differed (who, what ours said, what the stranger said) and what the whole change came to.
 */
export async function bidswap({ weights, out, first = 1, seeds = 1000, a = "expert" }: { weights: string; out: string; first?: number; seeds?: number; a?: string }): Promise<void> {
  const { appendFileSync } = await import("node:fs");
  const { bot } = await import("./duel");
  const { mixSeed } = await import("../../src/engine/rng");
  const [ours, theirs] = [await bot(a), stranger(weights)];
  const name = (x: Action) => (x.type === "pass" ? "pass" : x.type === "orderUp" ? (x.alone ? "alone" : "order") : x.type === "callTrump" ? `${x.suit}${x.alone ? "+alone" : ""}` : x.type);
  for (let n = first; n < first + seeds; n++) {
    const deal = dealHand(deckFor(n, 0x5a7), (n % 4) as Seat);
    const seed = mixSeed(n, 0x5a7);
    const mine = (s: HandState) => ours(s, mixSeed(seed, s.log.length));
    const isBid = (s: HandState) => s.phase === "bid1" || s.phase === "bid2";
    let base = deal;
    while (isBid(base)) base = applyAction(base, mine(base));
    const finish = (from: HandState): HandState => {
      let s = from;
      while (s.phase !== "done") s = applyAction(s, mine(s));
      return s;
    };
    const points = (s: HandState, team: number) => (s.result!.kind !== "played" ? 0 : s.result!.scoringTeam === team ? s.result!.points : -s.result!.points);
    let ended: HandState | null = null;
    const rows: unknown[] = [];
    for (const team of [0, 1]) {
      let s = deal;
      let where: Record<string, unknown> | null = null;
      while (isBid(s)) {
        const own = teamOf(s.turn) === team ? theirs(s, 0) : mine(s);
        if (!where && teamOf(s.turn) === team) {
          const we = mine(s);
          if (JSON.stringify(we) !== JSON.stringify(own))
            where = { round: s.phase === "bid1" ? 1 : 2, place: ((s.turn - s.dealer + 3) % 4) + 1, we: name(we), they: name(own), up: s.upcard.rank + s.upcard.suit[0], hand: s.hands[s.turn]!.map((c) => c.rank + c.suit[0]).join(" ") };
        }
        s = applyAction(s, own);
      }
      if (!where) continue;
      ended ??= finish(base);
      rows.push({ n, team, ...where, gain: points(finish(s), team) - points(ended, team) });
    }
    appendFileSync(out, `${JSON.stringify({ n, rows })}\n`);
  }
}

export function bidswapReport({ files }: { files: string }): void {
  const deals = files.split(",").flatMap((f) => (readFileSync(f, "utf8") as string).trim().split("\n").map((l) => JSON.parse(l) as { n: number; rows: { round: number; place: number; we: string; they: string; up: string; gain: number }[] }));
  const tell = (label: string, pick: (r: (typeof deals)[number]["rows"][number]) => boolean) => {
    const xs = deals.map((d) => d.rows.filter(pick).reduce((p, r) => p + r.gain, 0) / 2);
    const of = deals.reduce((p, d) => p + d.rows.filter(pick).length, 0);
    if (of === 0) return;
    const m = xs.reduce((p, c) => p + c, 0) / xs.length;
    const e = Math.sqrt(xs.reduce((p, x) => p + (x - m) ** 2, 0)) / xs.length;
    console.log(`${label.padEnd(44)} ${String(of).padStart(5)} times  ${m >= 0 ? "+" : ""}${m.toFixed(4)} ±${e.toFixed(4)} a hand  (${((2 * m * deals.length) / of).toFixed(2)} each)`);
  };
  console.log(`${deals.length} deals`);
  tell("all", () => true);
  const call = (x: string) => x !== "pass";
  const lone = (x: string) => x.endsWith("alone");
  for (const round of [1, 2])
    for (const place of [1, 2, 3, 4]) {
      const at = (r: { round: number; place: number }) => r.round === round && r.place === place;
      tell(`round ${round} S${place}`, at);
      tell("    we call, they pass", (r) => at(r) && call(r.we) && !call(r.they));
      tell("    we pass, they call", (r) => at(r) && !call(r.we) && call(r.they) && !lone(r.they));
      tell("    we pass, they go alone", (r) => at(r) && !call(r.we) && lone(r.they));
      tell("    we take partner, they go alone", (r) => at(r) && call(r.we) && !lone(r.we) && lone(r.they));
      tell("    we go alone, they take partner", (r) => at(r) && lone(r.we) && call(r.they) && !lone(r.they));
      tell("    another suit", (r) => at(r) && call(r.we) && call(r.they) && lone(r.we) === lone(r.they));
    }
}
