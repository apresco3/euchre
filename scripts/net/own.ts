import { appendFileSync, readFileSync } from "node:fs";
import { type Card, type Suit, RANKS, createDeck, effectiveSuit, sameColorSuit } from "../../src/engine/cards";
import { type Action, type HandState, type Seat, applyAction, dealHand, legalActions, teamOf } from "../../src/engine/hand";
import { createRng } from "../../src/engine/rng";
import { type PlayerView, observe } from "../../src/engine/view";

/**
 * Our own network (train.py) on this side: what it is shown of a hand, its 33 actions, and its forward pass.
 * euchre.c shows it hands in training; `sample` here and check.py see to it that both show the very same.
 */

const SUITS4: readonly Suit[] = ["spades", "hearts", "clubs", "diamonds"];
const DOWN = ["A", "K", "Q", "J", "10", "9"] as const;
const frame = (t: Suit): Suit[] => [t, sameColorSuit(t), ...SUITS4.filter((s) => s !== t && s !== sameColorSuit(t))];
const PLACE = new Map<Suit, Map<string, number>>(
  SUITS4.map((t) => {
    const f = frame(t);
    const cards = [`J${f[0]}`, `J${f[1]}`, ...f.flatMap((s, i) => DOWN.filter((r) => i > 1 || r !== "J").map((r) => r + s))];
    return [t, new Map(cards.map((c, i) => [c, i]))];
  }),
);
export const placeIn = (ref: Suit, c: Card): number => PLACE.get(ref)!.get(c.rank + c.suit)!;

const F = { phase: 0, dealer: 4, up: 8, picked: 32, hand: 33, alt: 57, bids: 129, trumpRel: 153, maker: 156, alone: 160, out: 161, disc: 165, played: 189, trick: 285, led: 381, leader: 385, when: 389, leaders: 509, winners: 525, voids: 541, us: 553, them: 559, no: 565, unseen: 570, size: 594 } as const;
export const SIZE = F.size;

/** The numbers of the bits that are on. */
export function see(v: PlayerView): number[] {
  const on = new Set<number>();
  const rel = (s: Seat): number => (s - v.seat + 4) % 4;
  const ref = v.trump ?? v.upcard.suit;
  const f = frame(ref);
  const bidding = v.phase === "bid1" || v.phase === "bid2";
  on.add(F.phase + ["bid1", "bid2", "discard", "play"].indexOf(v.phase)).add(F.dealer + rel(v.dealer)).add(F.up + placeIn(ref, v.upcard));
  if (v.pickedUp) on.add(F.picked);
  const seen = new Set<number>();
  for (const c of v.hand) {
    on.add(F.hand + placeIn(ref, c));
    seen.add(placeIn(ref, c));
    if (bidding) for (let k = 1; k < 4; k++) on.add(F.alt + 24 * (k - 1) + placeIn(f[k]!, c));
  }
  let round = 0;
  for (const { seat, action } of v.bids) {
    const kind = action.type === "pass" ? 0 : (action as { alone: boolean }).alone ? 2 : 1;
    on.add(F.bids + 12 * round + 3 * rel(seat) + kind);
    if (action.type === "pass" && seat === v.dealer) round = 1;
  }
  if (!v.pickedUp || v.seat === v.dealer || v.phase !== "play") seen.add(placeIn(ref, v.upcard));
  if (v.trump) {
    on.add(F.trumpRel + Math.min(2, frame(v.upcard.suit).indexOf(v.trump))).add(F.maker + rel(v.maker!));
    if (v.alone) on.add(F.alone).add(F.out + rel(v.sittingOut!));
    if (v.discarded) {
      on.add(F.disc + placeIn(ref, v.discarded));
      seen.add(placeIn(ref, v.discarded));
    }
  }
  if (v.phase === "play") {
    const trump = v.trump!;
    const won = [0, 0];
    const now = v.trick && v.trick.plays.length > 0 ? v.trick : null;
    [...v.tricks, ...(now ? [now] : [])].forEach((t, k) => {
      const led = effectiveSuit(t.plays[0]!.card, trump);
      for (const { seat, card } of t.plays) {
        const at = placeIn(ref, card);
        seen.add(at);
        on.add(F.played + 24 * rel(seat) + at).add(F.when + 24 * k + at);
        if (t === now) on.add(F.trick + 24 * rel(seat) + at);
        if (seat !== v.seat && effectiveSuit(card, trump) !== led) on.add(F.voids + 4 * (rel(seat) - 1) + f.indexOf(led));
      }
      if (t === now) on.add(F.led + f.indexOf(led));
      else {
        on.add(F.leaders + 4 * k + rel(t.leader)).add(F.winners + 4 * k + rel(t.winner!));
        won[teamOf(t.winner!)]!++;
      }
    });
    on.add(F.leader + rel(v.trick ? v.trick.leader : v.turn));
    on.add(F.us + won[teamOf(v.seat)]!).add(F.them + won[1 - teamOf(v.seat)]!).add(F.no + v.tricks.length);
  }
  for (let c = 0; c < 24; c++) if (!seen.has(c)) on.add(F.unseen + c);
  return [...on].sort((a, b) => a - b);
}

export function actionPlace(v: PlayerView, a: Action): number {
  if (a.type === "play" || a.type === "discard") return placeIn(v.trump!, a.card);
  if (a.type === "pass") return 24;
  if (a.type === "orderUp") return a.alone ? 26 : 25;
  return (a.alone ? 30 : 27) + frame(v.upcard.suit).indexOf(a.suit) - 1;
}

/** Hands played at random by this project's rules, move by move, for check.py to play again by euchre.c's. */
export function sample({ out, hands = 3000 }: { out: string; hands?: number }): void {
  const rng = createRng(20261223);
  const no = (c: Card) => SUITS4.indexOf(c.suit) * 6 + RANKS.indexOf(c.rank);
  let text = "";
  for (let n = 0; n < hands; n++) {
    const deck = createDeck();
    for (let i = 23; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [deck[i], deck[j]] = [deck[j]!, deck[i]!];
    }
    let s: HandState = dealHand(deck, (n % 4) as Seat);
    const cards = [...s.hands.flat(), s.upcard, ...s.kitty].map(no);
    const moves: unknown[] = [];
    // (Calls held back, or nearly every hand would be ordered up at once; and alone as often as not.)
    while (s.phase !== "done") {
      const v = observe(s, s.turn);
      const all = legalActions(s);
      const pass = all.find((a) => a.type === "pass");
      const a = pass && rng() < 0.75 ? pass : all[Math.floor(rng() * all.length)]!;
      moves.push([s.turn, all.map((x) => actionPlace(v, x)).sort((x, y) => x - y), actionPlace(v, a), see(v)]);
      s = applyAction(s, a);
    }
    const r = s.result!;
    text += `${JSON.stringify([cards, s.dealer, moves, r.kind === "played" ? (r.scoringTeam === 0 ? r.points : -r.points) : null])}\n`;
  }
  appendFileSync(out, text);
}

/** The network: numbers in one after another, as train.py writes them (`export`), after a line that says its shape. */
export class OwnNet {
  private readonly t: Float32Array[] = [];
  private readonly w: number;
  private readonly blocks: number;
  constructor(file: string) {
    const raw = (readFileSync as unknown as (f: string) => Uint8Array)(file);
    const all = new Float32Array((raw.buffer as ArrayBuffer).slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
    [this.w, this.blocks] = [all[0]!, all[1]!];
    const { w } = this;
    let from = 2;
    for (const n of [w * SIZE, w, ...Array.from({ length: this.blocks }, () => [w, w, w * w, w, w * w, w]).flat(), w, w, 33 * w, 33]) {
      this.t.push(all.subarray(from, from + n));
      from += n;
    }
    if (from > all.length) throw new Error("the file is too short for its shape");
  }
  private norm(x: Float32Array, g: Float32Array, b: Float32Array): Float32Array {
    let m = 0;
    for (const e of x) m += e;
    m /= x.length;
    let v = 0;
    for (const e of x) v += (e - m) ** 2;
    const d = 1 / Math.sqrt(v / x.length + 1e-5);
    return x.map((e, i) => (e - m) * d * g[i]! + b[i]!);
  }
  private linear(x: Float32Array, m: Float32Array, b: Float32Array): Float32Array {
    const out = new Float32Array(b.length);
    for (let r = 0; r < b.length; r++) {
      let s = b[r]!;
      for (let i = 0, o = r * x.length; i < x.length; i++) s += m[o + i]! * x[i]!;
      out[r] = s;
    }
    return out;
  }
  /** Points expected for the player's side less points against, for each of the 33 actions. */
  values(v: PlayerView): Float32Array {
    const { t, w } = this;
    const bits = see(v);
    let x = Float32Array.from(t[1]!);
    for (let r = 0; r < w; r++) for (const i of bits) x[r]! += t[0]![r * SIZE + i]!;
    for (let k = 0; k < this.blocks; k++) {
      const [ng, nb, am, ab, bm, bb] = t.slice(2 + 6 * k, 8 + 6 * k) as [Float32Array, Float32Array, Float32Array, Float32Array, Float32Array, Float32Array];
      const h = this.linear(this.linear(this.norm(x, ng, nb), am, ab).map((e) => Math.max(0, e)), bm, bb);
      x = x.map((e, i) => e + h[i]!);
    }
    const e = 2 + 6 * this.blocks;
    return this.linear(this.norm(x, t[e]!, t[e + 1]!).map((z) => Math.max(0, z)), t[e + 2]!, t[e + 3]!);
  }
  pick(s: HandState): Action {
    const v = observe(s, s.turn);
    const q = this.values(v);
    return legalActions(s).reduce((best, a) => (q[actionPlace(v, a)]! > q[actionPlace(v, best)]! ? a : best));
  }
}
