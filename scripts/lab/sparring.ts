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
