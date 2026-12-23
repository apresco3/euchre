import { appendFileSync } from "node:fs";
import { type Card, SUITS, type Suit, cardEquals, cardKey, createDeck, parseCard } from "../../src/engine/cards";
import { type Action, type HandState, type Seat, applyAction, dealHand, teamOf } from "../../src/engine/hand";
import { deckFor } from "../../src/engine/match";
import { createRng, mixSeed } from "../../src/engine/rng";
import { type PlayerView, observe } from "../../src/engine/view";
import { bidPosition, bidStrength, plausibleBid, quickPass } from "../../src/ai/heuristic";
import { EXPERT_HOLDING } from "../../src/ai/holding";
import { type SamplingOptions, sampleDeals } from "../../src/ai/sampler";
import { BOT_LEVELS, type BotLevel, type SearchOptions, chooseAction, evaluatePerDeal, mean } from "../../src/ai/search";
import { DoubleDummy, makerTricksSoFar, positionOf, teamPoints } from "../../src/ai/solver";
import { heuristicAction } from "../../src/ai/heuristic";
import { honestResult, modelBid } from "../../src/ai/bidmodel";
import { validatePosition } from "../../src/lab/position";
import { cards } from "./batch";

const SALT = 0xb1d5;
export const isAlone = (a: Action) => (a.type === "orderUp" || a.type === "callTrump") && a.alone;
export const LAB: SamplingOptions = { oversample: 32, spread: 24, maxOversample: 1024, trust: { floor: 0.02, bySuit: true, holding: EXPERT_HOLDING }, plays: { floor: 0.1 }, discard: { floor: 0.02 } };

export type Bidder = (view: PlayerView, seed: number) => Action;
/** Plays a hand out with the Expert's bids and its cards on `samples` deals; returns points for team 0 and how the bidding went. */
export function playOn(start: HandState, seed: number, samples: number, bids: Map<string, Action>, level: SearchOptions | Omit<SearchOptions, "seed"> = BOT_LEVELS.expert): string {
  let s = start;
  for (let k = 0; s.phase !== "done"; k++) {
    const view = observe(s, s.turn);
    let action: Action;
    if (s.phase === "bid1" || s.phase === "bid2") {
      const key = `${s.turn}|${s.hands[s.turn]!.map(cardKey).sort().join()}|${s.log.length}`;
      action = bids.get(key)!;
      if (!action) bids.set(key, (action = quickPass(view) ? { type: "pass" } : chooseAction(view, { ...level, seed: mixSeed(seed, k) }).action));
    } else action = chooseAction(view, { ...BOT_LEVELS.expert, samples: s.phase === "discard" ? Math.min(48, samples) : samples, seed: mixSeed(seed, k) }).action;
    s = applyAction(s, action);
  }
  const r = s.result!;
  if (r.kind === "thrownIn") return "x";
  const call = s.log.find((e) => e.action.type === "orderUp" || e.action.type === "callTrump")!;
  const points = r.scoringTeam === 0 ? r.points : -r.points;
  return `${points}:${bidPosition(call.seat, s.dealer)}${call.action.type === "orderUp" ? 1 : 2}${r.alone ? "a" : ""}`;
}
export const pointsOf = (row: string, team: number) => (row === "x" ? 0 : Number(row.split(":")[0]) * (team === 0 ? 1 : -1));


/** What a hand is worth to team 0 played face up, with the bids still to come made by `act`. */
export function faceUp(start: HandState, act: (view: PlayerView, k: number) => Action, honest = false): string {
  let s = start;
  for (let k = 0; s.phase === "bid1" || s.phase === "bid2" || s.phase === "discard"; k++) {
    const view = observe(s, s.turn);
    s = applyAction(s, s.phase === "discard" ? heuristicAction(view) : act(view, k));
  }
  if (s.phase === "done") return "x";
  const tricks = makerTricksSoFar(s) + new DoubleDummy(s.trump!, s.sittingOut, teamOf(s.maker!)).solve(positionOf(s));
  const call = s.log.find((e) => e.action.type === "orderUp" || e.action.type === "callTrump")!;
  const [e, m, a] = honest ? honestResult(s, tricks) : [0, 0, 0];
  const points = honest ? (-2 * e + m + (s.alone ? 4 : 2) * a) * (teamOf(s.maker!) === 0 ? 1 : -1) : teamPoints(tricks, s.alone, teamOf(s.maker!), 0);
  return `${points}:${bidPosition(call.seat, s.dealer)}${call.action.type === "orderUp" ? 1 : 2}${s.alone ? "a" : ""}`;
}

export function explain({ n = 400 }: { n?: number }): void {
  for (const [place, hand, up] of [[1, "9C QS 10C QC JC", "AC"], [1, "KD KH JS JC 10S", "KS"], [4, "9C 10H JD AS JC", "9H"]] as const) {
    const v = validatePosition({ position: place, upcard: parseCard(up), hand: cards(hand), score: [0, 0], stickTheDealer: true, bids: Array(place - 1).fill({ type: "pass" }) } as never) as any;
    const view: PlayerView = v.view ?? v.position?.view ?? v.valid?.view;
    const team = teamOf(view.seat);
    const deals = sampleDeals(view, n, createRng(5), LAB);
    for (const option of [{ type: "pass" }, { type: "orderUp", alone: false }] as Action[]) {
      const rows = deals.map((d, i) => {
        const s = applyAction(d, option);
        const bids = new Map<string, Action>();
        const real = playOn(s, mixSeed(7, i), 48, bids);
        const same = faceUp(s, (w) => {
          const key = `${w.seat}|${w.hand.map(cardKey).sort().join()}|${w.bids.length}`;
          return bids.get(key) ?? (() => { throw new Error("bid missing"); })();
        });
        return { real, same, quick: faceUp(s, (view) => modelBid(view), true), true: faceUp(s, (w) => bids.get(`${w.seat}|${w.hand.map(cardKey).sort().join()}|${w.bids.length}`)!, true) };
      });
      for (const k of ["quick", "true", "same", "real"] as const) {
        const paths = new Map<string, number[]>();
        for (const r of rows) { const p = r[k].split(":")[1] ?? "x"; paths.set(p, [...(paths.get(p) ?? []), pointsOf(r[k], team)]); }
        console.log(hand, up, option.type, k.padEnd(6), mean(rows.map((r) => pointsOf(r[k], team))).toFixed(2), [...paths].sort().map(([p, xs]) => `${p} ${((100 * xs.length) / n).toFixed(0)}%@${mean(xs).toFixed(2)}`).join("  "));
      }
    }
  }
}

const DECK = createDeck();
const code = (c: Card) => String.fromCharCode(97 + DECK.findIndex((d) => cardEquals(d, c)));
export const pack = (d: HandState) => [...d.hands, d.kitty].map((h) => h.map(code).join("")).join("|");
export const unpack = (view: PlayerView, base: HandState, text: string): HandState => {
  const [a, b, c, d, k] = text.split("|").map((h) => [...h].map((x) => DECK[x.charCodeAt(0) - 97]!));
  void view;
  return { ...base, hands: [a!, b!, c!, d!], kitty: k! };
};
export interface Row {
  seed: number; place: number; round: number; stuck: boolean; log: Action[]; hand: string; up: string;
  options: Action[]; search: number[]; deals: string[]; real: string[][]; dd: string[][];
}

/** The state a decision was taken in, from its seed and the bids before it. */
export function stateOf(seed: number, log: readonly Action[]): HandState {
  let s = dealHand(deckFor(seed, SALT), (seed % 4) as Seat);
  for (const a of log) s = applyAction(s, a);
  return s;
}

export function gather({ first = 1, seeds = 100, out, deals = 100, samples = 24 }: { first?: number; seeds?: number; out: string; deals?: number; samples?: number }): void {
  for (let seed = first; seed < first + seeds; seed++) {
    let s = stateOf(seed, []);
    for (let k = 0; s.phase === "bid1" || s.phase === "bid2"; k++) {
      const view = observe(s, s.turn);
      if (!quickPass(view)) {
        const wide = evaluatePerDeal(view, { ...BOT_LEVELS.expert, samples: 480, seed: mixSeed(seed, 900 + k) }, plausibleBid(view));
        const values = wide.perDeal.map(mean);
        const pass = wide.actions.findIndex((a) => a.type === "pass");
        const partner = wide.actions.map((_, i) => i).filter((i) => i !== pass && !isAlone(wide.actions[i]!)).sort((a, b) => values[b]! - values[a]!);
        const top = partner[0]!;
        const edge = pass < 0 ? NaN : values[top]! - values[pass]!;
        if (pass >= 0 && edge > -0.5 && edge < 1) {
          const keep = [pass, top];
          if (partner[1] !== undefined && values[top]! - values[partner[1]]! < 0.3) keep.push(partner[1]);
          const lone = wide.actions.findIndex((a) => isAlone(a) && (a.type !== "callTrump" || a.suit === (wide.actions[top] as typeof a).suit));
          if (lone >= 0 && values[top]! - values[lone]! < 0.4) keep.push(lone);
          const options = keep.map((i) => wide.actions[i]!);
          const hidden = sampleDeals(view, deals, createRng(mixSeed(seed, 700 + k)), LAB);
          const row: Row = { seed, place: bidPosition(s.turn, s.dealer), round: s.phase === "bid1" ? 1 : 2, stuck: false, log: s.log.map((e) => e.action), hand: view.hand.map(cardKey).join(" "), up: cardKey(view.upcard), options, search: keep.map((i) => Math.round(1000 * values[i]!) / 1000), deals: hidden.map(pack), real: options.map(() => []), dd: options.map(() => []) };
          hidden.forEach((deal, d) => {
            options.forEach((option, i) => {
              const bids = new Map<string, Action>();
              const start = applyAction(deal, option);
              row.real[i]!.push(playOn(start, mixSeed(mixSeed(seed, k), d), samples, bids));
              const path = faceUp(start, (w) => bids.get(`${w.seat}|${w.hand.map(cardKey).sort().join()}|${w.bids.length}`)!);
              row.dd[i]!.push(path.split(":")[0]!);
            });
          });
          appendFileSync(out, JSON.stringify(row) + "\n");
        }
      }
      s = applyAction(s, chooseAction(view, { ...BOT_LEVELS.expert, seed: mixSeed(seed, k) }).action);
    }
  }
}

const NATURAL = 0x2a7e;
/** Hands bid and played by the bots at full strength: the seed and every action (cards packed), for fitting. */
export function natural({ first = 1, seeds = 100, out, level = "expert" }: { first?: number; seeds?: number; out: string; level?: BotLevel }): void {
  let text = "";
  for (let seed = first; seed < first + seeds; seed++) {
    let s = dealHand(deckFor(seed, NATURAL), (seed % 4) as Seat);
    for (let k = 0; s.phase !== "done"; k++) s = applyAction(s, chooseAction(observe(s, s.turn), { ...BOT_LEVELS[level], seed: mixSeed(mixSeed(seed, NATURAL), k) }).action);
    const r = s.result!;
    text += JSON.stringify({ seed, log: s.log.filter((e) => e.action.type !== "play").map((e) => e.action), tricks: r.kind === "played" ? r.makerTricks : -1 }) + "\n";
    if (seed % 50 === 0) {
      appendFileSync(out, text);
      text = "";
    }
  }
  appendFileSync(out, text);
}
export const naturalDeal = (seed: number, salt = NATURAL): HandState => dealHand(deckFor(seed, salt), (seed % 4) as Seat);

const FORCED = 0x3f0c;
/**
 * Calls on hands of every kind, not only those a bot would call on: at one bid of each deal, picked at
 * random, the best suit is called, alone on a share (`lone`) of the hands that aren't hopeless for it, and the bots play it out.
 * (What a bot chose to call alone on is a lucky lot: numbers fitted to those alone flatter a weak lone hand.)
 */
export function forced({ first = 1, seeds = 100, out, lone = 0.5 }: { first?: number; seeds?: number; out: string; lone?: number }): void {
  let text = "";
  for (let seed = first; seed < first + seeds; seed++) {
    const rng = createRng(mixSeed(seed, FORCED + 1));
    let s = dealHand(deckFor(seed, FORCED), (seed % 4) as Seat);
    const at = Math.floor(rng() * 6);
    for (let k = 0; s.phase !== "done"; k++) {
      const view = observe(s, s.turn);
      const bidding = s.phase === "bid1" || s.phase === "bid2";
      if (bidding && k >= at && (!quickPass(view) || rng() < 0.4)) {
        const round = s.phase === "bid1" ? 1 : 2;
        const suits = round === 1 ? [s.upcard.suit] : SUITS.filter((x) => x !== s.upcard.suit);
        const worth = (suit: Suit) => bidStrength(view.hand, suit, { seat: s.turn, dealer: s.dealer, upcard: s.upcard, round });
        const suit = suits.reduce((a, b) => (worth(b) > worth(a) ? b : a));
        const alone = worth(suit) >= 5 && rng() < lone;
        s = applyAction(s, round === 1 ? { type: "orderUp", alone } : { type: "callTrump", suit, alone });
      } else if (bidding) s = applyAction(s, { type: "pass" });
      else s = applyAction(s, chooseAction(view, { ...BOT_LEVELS.expert, seed: mixSeed(mixSeed(seed, FORCED), k) }).action);
    }
    const r = s.result!;
    text += JSON.stringify({ seed, salt: FORCED, log: s.log.filter((e) => e.action.type !== "play").map((e) => e.action), tricks: r.kind === "played" ? r.makerTricks : -1 }) + "\n";
  }
  appendFileSync(out, text);
}
