import { appendFileSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { type Card, cardEquals, createDeck, effectiveSuit, isLeftBower, isRightBower } from "../../src/engine/cards";
import { type Action, type HandState, SEATS, type Seat, applyAction, dealHand, partnerOf, teamOf } from "../../src/engine/hand";
import { createRng, mixSeed, shuffle } from "../../src/engine/rng";
import { type PlayerView, observe } from "../../src/engine/view";
import { bestDiscard, handValue } from "../../src/ai/heuristic";
import { OUTCOME_POINTS, REVIEW_SAMPLING, type RolloutOptions, rollout } from "../../src/ai/rollout";
import { type DiscardTrust, type SamplingOptions, sampleDeals } from "../../src/ai/sampler";
import { BOT_LEVELS, type BotLevel, EXPERT_SAMPLING, chooseAction } from "../../src/ai/search";
import { DEFAULT_ANALYSIS, accuracyFor, analyzeMatch, reviewDecision, summarize } from "../../src/analysis/analyze";
import { scoresBefore } from "../../src/analysis/scoreScale";
import { recheck } from "../../src/puzzles/generate.ts";
import { type PuzzleData, actionToken } from "../../src/puzzles/puzzle";
import { prepare, samplingFor } from "../../src/lab/evaluate";
import { type Bot, levelBot, playMatch, randomBot, rulesBot } from "../lib";
import type { BatchItem } from "./batch";

const round4 = (x: number) => Math.round(x * 1e4) / 1e4;

/**
 * What the dealer is taken to have thrown away.
 *
 * Left to itself (without SamplingOptions.discard, as everything was until
 * engine lab-2), the sampler fills a dealer's discard with any unseen card,
 * however unlikely (the ace of trump included), so in the deals a play is
 * judged on the opposing dealer holds a worse hand than a dealer would.
 * This counts how often, and plays a listed position out both on such
 * deals and on the same deals with the discard
 * chosen again from the dealer's six cards by the bots' own rule:
 *
 *   node scripts/lab/run.mjs scripts/lab/discard.ts check spec=questions id=q13 deals=10000 seed=7 out=scripts/lab/results/discard.json
 *
 * Choosing again is exact for the bidding: the bids are weighed by the five
 * cards the dealer was dealt, which stay as they were.
 */
export async function check({ spec, id, deals = 2000, seed = 1, out }: { spec: string; id: string; deals?: number; seed?: number; out?: string }): Promise<void> {
  const items = ((await import("./specs")) as unknown as Record<string, readonly BatchItem[]>)[spec] ?? [];
  const item = items.find((i) => i.id.startsWith(id));
  if (!item) throw new Error(`Nothing called ${id} in ${spec}`);
  const job = prepare(item.position, { ...item.options, seed });
  const { view } = job.valid;
  const trump = view.trump;
  if (!trump || !view.pickedUp || view.dealer === view.seat) throw new Error("The question only comes up when another player has picked up");
  // Drawn as they were before the sampler came to read the discard itself (SamplingOptions.discard).
  const sampling = { ...samplingFor(job.valid), discard: undefined };
  const options: Omit<RolloutOptions, "deals"> = { playerSamples: 16, bidSamples: 16, discardSamples: 0, exactTricks: 2, seed, sampling, ownLaterBids: "bot", table: job.valid.table };
  const drawn: HandState[] = [];
  for (let k = 0; drawn.length < deals; k++) drawn.push(...sampleDeals(view, 8, createRng(mixSeed(seed, k + 1)), sampling));

  const again = drawn.map((deal) => {
    const six = [...deal.hands[deal.dealer]!, deal.discarded!];
    const thrown = bestDiscard(six, trump);
    return { ...deal, discarded: thrown, hands: deal.hands.map((h, s) => (s === deal.dealer ? six.filter((c) => !cardEquals(c, thrown)) : h)) };
  });
  const isTrump = (s: HandState) => effectiveSuit(s.discarded!, trump) === trump;
  const share = (list: readonly HandState[], test: (s: HandState) => boolean) => list.filter(test).length / list.length;
  const team = teamOf(view.seat);
  const stat = (list: readonly number[]) => {
    const mean = list.reduce((a, b) => a + b, 0) / list.length;
    return { mean: round4(mean), error: round4(Math.sqrt(list.reduce((a, b) => a + (b - mean) ** 2, 0) / (list.length - 1) / list.length)) };
  };
  const read = (list: readonly HandState[]) => {
    const points = job.actions.map((action, i) => (job.played[i] ? list.map((deal, d) => OUTCOME_POINTS[rollout(applyAction(deal, action), team, options, mixSeed(seed, 7919 * (d + 1)), new Map())]!) : []));
    const means = points.map((p) => (p.length ? stat(p).mean : -Infinity));
    const top = points[means.indexOf(Math.max(...means))]!;
    return {
      discardIsTrump: round4(share(list, isTrump)),
      discardIsOffAce: round4(share(list, (s) => s.discarded!.rank === "A" && !isTrump(s))),
      dealersTrumps: round4(list.reduce((n, s) => n + s.hands[s.dealer]!.filter((c) => effectiveSuit(c, trump) === trump).length, 0) / list.length),
      options: job.actions.flatMap((action, i) => (points[i]!.length ? [{ action, points: stat(points[i]!), behindBest: stat(points[i]!.map((x, d) => top[d]! - x)) }] : [])),
    };
  };
  const result = { id: item.id, title: item.title, deals, seed, asSampled: read(drawn), chosenAgain: read(again) };
  console.log(JSON.stringify(result, null, 1));
  if (out) writeFileSync(out, JSON.stringify(result, null, 1) + "\n");
}

/**
 * What dealers of each level throw, by how much less the hand is worth for
 * it than for the best throw (handValue, the rule's own measure): for every
 * such gap, how many of the six cards had it and how many of them went.
 *
 *   node scripts/lab/run.mjs scripts/lab/discard.ts throws level=expert seeds=20000 out=<file>
 */
export function throws({ level = "expert", seeds = 2000, first = 1, out }: { level?: BotLevel; seeds?: number; first?: number; out?: string }): void {
  const bins = new Map<string, { cards: number; thrown: number }>();
  let n = 0;
  const kinds: Record<string, number> = {};
  const seen: { gaps: number[]; thrown: number }[] = [];
  for (let seed = first; seed < first + seeds; seed++) {
    let hand = dealHand(shuffle(createDeck(), createRng(mixSeed(seed, 0xd15c))), (seed % 4) as Seat);
    for (let k = 0; hand.phase === "bid1"; k++) hand = applyAction(hand, chooseAction(observe(hand, hand.turn), { ...BOT_LEVELS[level], seed: mixSeed(seed, k) }).action);
    if (hand.phase !== "discard") continue;
    const trump = hand.trump!;
    const six = hand.hands[hand.dealer]!;
    const action = chooseAction(observe(hand, hand.turn), { ...BOT_LEVELS[level], seed: mixSeed(seed, 99) }).action;
    if (action.type !== "discard") throw new Error("a discard was due");
    const worth = six.map((c) => handValue(six.filter((x) => x !== c), trump));
    const best = Math.max(...worth);
    const equal = worth.filter((w) => best - w < 1e-9).length;
    n++;
    seen.push({ gaps: worth.map((w) => best - w), thrown: six.findIndex((c) => cardEquals(c, action.card)) });
    six.forEach((c, i) => {
      const gap = best - worth[i]!;
      const key = gap < 1e-9 ? `best of ${equal}` : (Math.round(gap * 10) / 10).toFixed(1);
      const bin = bins.get(key) ?? { cards: 0, thrown: 0 };
      bin.cards++;
      if (cardEquals(c, action.card)) {
        bin.thrown++;
        const kind = cardEquals(c, hand.upcard) ? "the upcard" : effectiveSuit(c, trump) === trump ? "a trump" : c.rank === "A" ? "an off ace" : gap < 1e-9 ? "the rule's card" : "another card";
        kinds[kind] = (kinds[kind] ?? 0) + 1;
      }
      bins.set(key, bin);
    });
  }
  // The sampler's model: a card goes in proportion to e^(−gap/softness), but for a share `floor` of throws that could be any of the six.
  let fit = { softness: 0, floor: 0, logLikelihood: -Infinity };
  for (const softness of [0.05, 0.06, 0.07, 0.08, 0.09, 0.1, 0.12, 0.15, 0.18, 0.2, 0.22, 0.25, 0.28, 0.3, 0.35, 0.4, 0.5])
    for (const floor of [0.0005, 0.001, 0.002, 0.003, 0.005, 0.01, 0.02, 0.03, 0.05, 0.08, 0.12]) {
      let sum = 0;
      for (const { gaps, thrown } of seen) {
        const parts = gaps.map((g) => Math.exp(-g / softness));
        sum += Math.log(floor / 6 + ((1 - floor) * parts[thrown]!) / parts.reduce((a, b) => a + b, 0));
      }
      if (sum > fit.logLikelihood) fit = { softness, floor, logLikelihood: round4(sum / 1) };
    }
  console.log(`best fit: softness ${fit.softness}, floor ${fit.floor} (log-likelihood a throw ${(fit.logLikelihood / n).toFixed(4)})`);
  const result = { level, first, seeds, discards: n, fit, kinds, bins: Object.fromEntries([...bins].sort((a, b) => a[0].localeCompare(b[0]))) };
  if (out) writeFileSync(out, JSON.stringify(result) + "\n");
  console.log(JSON.stringify(result.kinds), n);
  for (const [k, b] of Object.entries(result.bins)) console.log(`${k.padStart(10)}: ${b.thrown} of ${b.cards} = ${((100 * b.thrown) / b.cards).toFixed(2)}% (share of throws ${((100 * b.thrown) / n).toFixed(1)}%)`);
}

/**
 * How well the deals drawn in the middle of a hand match the hand as it
 * was. Expert bots play out hands in which the dealer picked up; at each
 * card another player is about to play, deals are drawn with the discard
 * read and with it left unread, and set beside the real hand.
 *
 *   node scripts/lab/shards.mjs procs=3 shards=3 per=400 -- scripts/lab/discard.ts truth out=<dir>/truth-{i}.json
 *   node scripts/lab/run.mjs scripts/lab/discard.ts truths dir=<dir> out=scripts/lab/results/discard-truth.json
 *
 * For yes-or-no facts (the dealer holds the left bower) the score is the
 * squared gap between the share of deals that say yes and the fact (Brier:
 * lower is better), and `said` against `was` shows whether it leans.
 */
export function truth({ seeds = 100, first = 1, level = "expert", deals = 120, out }: { seeds?: number; first?: number; level?: BotLevel; deals?: number; out?: string }): void {
  const ways: Record<string, SamplingOptions> = { unread: { ...REVIEW_SAMPLING, discard: undefined }, read: REVIEW_SAMPLING };
  const style = SEATS.map(() => level);
  for (const key of Object.keys(ways)) ways[key] = { ...ways[key]!, trust: { ...ways[key]!.trust!, styles: style }, plays: { ...ways[key]!.plays!, styles: style }, ...(ways[key]!.discard ? { discard: { ...ways[key]!.discard!, styles: style } } : {}) };
  /** rows: seed, tricks played, then for each fact and way the figure said and the figure it was. */
  const rows: TruthRow[] = [];
  for (let seed = first; seed < first + seeds; seed++) {
    let hand = dealHand(shuffle(createDeck(), createRng(mixSeed(seed, 0x7247))), (seed % 4) as Seat);
    for (let k = 0; hand.phase !== "done"; k++) {
      const view = observe(hand, hand.turn);
      if (hand.phase === "play") {
        if (!view.pickedUp) break;
        if (view.dealer !== view.seat) {
          const real = facts(hand, hand);
          const said = Object.fromEntries(Object.entries(ways).map(([name, sampling]) => {
            const drawn = sampleDeals(view, deals, createRng(mixSeed(seed, 1000 + k)), sampling).map((d) => facts(d, hand));
            return [name, Object.fromEntries(Object.keys(real).map((f) => [f, round4(drawn.reduce((n, d) => n + d[f]!, 0) / drawn.length)]))];
          }));
          rows.push({ seed, tricks: hand.tricks.length, was: real, said });
        }
      }
      hand = applyAction(hand, chooseAction(view, { ...BOT_LEVELS[level], seed: mixSeed(seed, k) }).action);
    }
  }
  if (out) writeFileSync(out, JSON.stringify(rows) + "\n");
  else sumTruth(rows);
}

interface TruthRow {
  readonly seed: number;
  readonly tricks: number;
  readonly was: Record<string, number>;
  readonly said: Record<string, Record<string, number>>;
}

/** What is asked of a deal, about the cards the real `hand` still has hidden. A bower or ace already played is left out by being 0 both ways. */
function facts(deal: HandState, hand: HandState): Record<string, number> {
  const trump = hand.trump!;
  const held = deal.hands[hand.dealer]!;
  const dealerHas = (test: (c: Card) => boolean) => held.filter(test).length;
  const isTrump = (c: Card) => effectiveSuit(c, trump) === trump;
  const partner = deal.hands[partnerOf(hand.dealer)]!;
  return {
    "dealer's trumps": dealerHas(isTrump),
    "dealer holds the right": dealerHas((c) => isRightBower(c, trump)),
    "dealer holds the left": dealerHas((c) => isLeftBower(c, trump)),
    "dealer holds the ace of trump": dealerHas((c) => c.suit === trump && c.rank === "A"),
    "dealer's off aces": dealerHas((c) => c.rank === "A" && !isTrump(c)),
    "dealer's partner's trumps": partner.filter(isTrump).length,
    "discard is trump": isTrump(deal.discarded!) ? 1 : 0,
    "discard is an off ace": deal.discarded!.rank === "A" && !isTrump(deal.discarded!) ? 1 : 0,
    "discard is a 9 or 10 off trump": (deal.discarded!.rank === "9" || deal.discarded!.rank === "10") && !isTrump(deal.discarded!) ? 1 : 0,
  };
}

function sumTruth(rows: readonly TruthRow[]): Record<string, unknown> {
  const names = Object.keys(rows[0]!.was);
  const result: Record<string, unknown> = { decisions: rows.length, hands: new Set(rows.map((r) => r.seed)).size };
  // Errors are by hand: the decisions of one hand go together.
  const byHand = (value: (r: TruthRow) => number) => {
    const hands = new Map<number, number[]>();
    for (const r of rows) hands.set(r.seed, [...(hands.get(r.seed) ?? []), value(r)]);
    const mean = rows.reduce((n, r) => n + value(r), 0) / rows.length;
    const parts = [...hands.values()].map((l) => l.reduce((a, b) => a + b - mean, 0));
    return { mean: round4(mean), error: round4(Math.sqrt(parts.reduce((a, b) => a + b * b, 0)) / rows.length) };
  };
  for (const f of names)
    result[f] = {
      was: byHand((r) => r.was[f]!).mean,
      ...Object.fromEntries(Object.keys(rows[0]!.said).map((way) => [way, { said: byHand((r) => r.said[way]![f]!).mean, leansBy: byHand((r) => r.said[way]![f]! - r.was[f]!), squaredGap: byHand((r) => (r.said[way]![f]! - r.was[f]!) ** 2) }])),
      betterBy: byHand((r) => (r.said.unread![f]! - r.was[f]!) ** 2 - (r.said.read![f]! - r.was[f]!) ** 2),
    };
  console.log(JSON.stringify(result, null, 1));
  return result;
}

export function truths({ dir, out }: { dir: string; out?: string }): void {
  const rows = readdirSync(dir).filter((f) => /^truth.*\.json$/.test(f)).flatMap((f) => JSON.parse(readFileSync(`${dir}/${f}`, "utf8")) as TruthRow[]);
  const result = sumTruth(rows);
  if (out) writeFileSync(out, JSON.stringify(result, null, 1) + "\n");
}

/** Time to draw deals with the discard read and unread, in microseconds a deal drawn. */
export function speed({ views = 60, times = 5 }: { views?: number; times?: number }): void {
  const list: PlayerView[] = [];
  for (let seed = 1; list.length < views; seed++) {
    let hand = dealHand(shuffle(createDeck(), createRng(mixSeed(seed, 0x7247))), (seed % 4) as Seat);
    for (let k = 0; hand.phase !== "done"; k++) {
      const view = observe(hand, hand.turn);
      if (hand.phase === "play" && !view.pickedUp) break;
      if (hand.phase === "play" && view.dealer !== view.seat) list.push(view);
      hand = applyAction(hand, chooseAction(view, { ...BOT_LEVELS.strong, seed: k }).action);
    }
  }
  for (const [name, preset] of [["expert", EXPERT_SAMPLING], ["review", REVIEW_SAMPLING]] as const)
    for (let round = 0; round < 2; round++) {
      const spent = { read: 0, unread: 0 };
      const drawn = { read: 0, unread: 0 };
      for (let t = 0; t < times; t++)
        for (const view of list)
          for (const way of t % 2 ? (["read", "unread"] as const) : (["unread", "read"] as const)) {
            const from = performance.now();
            sampleDeals(view, 96, createRng(t), { ...preset, ...(way === "read" ? {} : { discard: undefined }), report: (d) => (drawn[way] += d.candidates) });
            spent[way] += performance.now() - from;
          }
      console.log(`${name}: unread ${(spent.unread / list.length / times).toFixed(3)} ms a decision (${Math.round(drawn.unread / list.length / times)} candidates), read ${(spent.read / list.length / times).toFixed(3)} ms (${Math.round(drawn.read / list.length / times)})`);
    }
}

/**
 * Bots that read the discard against bots that don't, on the same cards:
 * every deal is played twice, the readers sitting North and South once and
 * East and West once, every other thing (the seeds of the searches too) the
 * same, so a deal on which the reading changes no card counts nothing.
 *
 *   node scripts/lab/shards.mjs procs=3 shards=3 per=3000 -- scripts/lab/discard.ts duel level=expert out=<dir>/duel-expert-{i}.json
 *   node scripts/lab/run.mjs scripts/lab/discard.ts duels dir=<dir> out=scripts/lab/results/discard-duel.json
 */
export function duel({ level = "expert", seeds = 100, first = 1, out }: { level?: BotLevel; seeds?: number; first?: number; out: string }): void {
  const reader = BOT_LEVELS[level];
  const plain = { ...reader, sampling: { ...reader.sampling, discard: undefined } };
  const gains: number[] = [];
  let pickedUp = 0;
  for (let seed = first; seed < first + seeds; seed++) {
    const known = new Map<string, Action>();
    /** Points for the readers' side. */
    const play = (readers: 0 | 1) => {
      let hand = dealHand(shuffle(createDeck(), createRng(mixSeed(seed, 0xd0e1))), (seed % 4) as Seat);
      for (let k = 0; hand.phase !== "done"; k++) {
        const view = observe(hand, hand.turn);
        const differs = hand.phase === "play" && view.pickedUp && view.dealer !== view.seat;
        const options = differs && teamOf(hand.turn) !== readers ? plain : reader;
        // The two games go the same way until the reading makes a difference.
        const key = `${options === plain ? "p" : "r"}${JSON.stringify(hand.log)}${JSON.stringify([hand.tricks, hand.trick])}`;
        let action = known.get(key);
        if (!action) known.set(key, (action = chooseAction(view, { ...options, seed: mixSeed(seed, k) }).action));
        hand = applyAction(hand, action);
      }
      if (readers === 0 && hand.discarded) pickedUp++;
      const r = hand.result!;
      return r.kind === "thrownIn" ? 0 : r.scoringTeam === readers ? r.points : -r.points;
    };
    gains.push(play(0) + play(1));
  }
  writeFileSync(out, JSON.stringify({ level, first, seeds, pickedUp, gains }) + "\n");
}

export function duels({ dir, out }: { dir: string; out?: string }): void {
  const by = new Map<string, { deals: number; pickedUp: number; gains: number[] }>();
  for (const f of readdirSync(dir).filter((x) => /^duel.*\.json$/.test(x))) {
    const d = JSON.parse(readFileSync(`${dir}/${f}`, "utf8")) as { level: string; seeds: number; pickedUp: number; gains: number[] };
    const t = by.get(d.level) ?? { deals: 0, pickedUp: 0, gains: [] };
    by.set(d.level, { deals: t.deals + d.seeds, pickedUp: t.pickedUp + d.pickedUp, gains: [...t.gains, ...d.gains] });
  }
  const result = Object.fromEntries([...by].map(([level, t]) => {
    // Each deal was played twice: half its gain is the readers' edge in points a hand.
    const edge = t.gains.map((g) => g / 2);
    const mean = edge.reduce((a, b) => a + b, 0) / edge.length;
    const error = Math.sqrt(edge.reduce((a, b) => a + (b - mean) ** 2, 0) / (edge.length - 1) / edge.length);
    const share = t.pickedUp / t.deals;
    return [level, { deals: t.deals, pickedUp: t.pickedUp, changed: t.gains.filter((g) => g !== 0).length, better: t.gains.filter((g) => g > 0).length, worse: t.gains.filter((g) => g < 0).length, pointsAHand: { mean: round4(mean), error: round4(error) }, pointsAHandPickedUp: { mean: round4(mean / share), error: round4(error / share) } }];
  }));
  console.log(JSON.stringify(result, null, 1));
  if (out) writeFileSync(out, JSON.stringify(result, null, 1) + "\n");
}

/** Runs `f` with nobody reading discards, neither the review nor the bots inside its playouts: as things were. */
function unread<T>(f: () => T): T {
  const presets = [EXPERT_SAMPLING, REVIEW_SAMPLING, BOT_LEVELS.strong.sampling] as { discard?: DiscardTrust }[];
  const kept = presets.map((p) => p.discard);
  presets.forEach((p) => (p.discard = undefined));
  try {
    return f();
  } finally {
    presets.forEach((p, i) => (p.discard = kept[i]));
  }
}

const PLAYERS: Record<string, Bot> = { random: randomBot, rules: rulesBot, casual: levelBot("casual"), expert: levelBot("expert") };

/**
 * Whole games reviewed twice, with the discard read and with it unread, one
 * JSON line a decision. South is `who` among Expert bots.
 *
 *   node scripts/lab/shards.mjs procs=3 shards=3 per=8 -- scripts/lab/discard.ts review who=rules out=<dir>/review-rules-{i}.jsonl
 *   node scripts/lab/run.mjs scripts/lab/discard.ts reviews dir=<dir> out=scripts/lab/results/discard-review.json
 *
 * `again=1` reviews with the discard read both times, on other deals the
 * second time: how many grades change by the luck of the deals alone.
 */
export function review({ who = "rules", seeds = 4, first = 1, again = 0, out }: { who?: string; seeds?: number; first?: number; again?: number; out: string }): void {
  for (let seed = first; seed < first + seeds; seed++) {
    const match = playMatch(seed, (seat) => (seat === 0 ? PLAYERS[who]! : PLAYERS.expert!));
    const options = { ...DEFAULT_ANALYSIS, allSeats: false };
    const look = () => analyzeMatch(match, 0, options);
    /** The same decisions on other deals. */
    const lookAgain = () => {
      const first = look();
      const hands = first.hands.map((hand) => ({ ...hand, decisions: hand.decisions.map((d) => reviewDecision(d.before, d.chosen, d.step, options, mixSeed(seed, hand.handNumber * 1000 + d.step), scoresBefore(match, hand.handNumber))) }));
      return summarize(0, hands);
    };
    const was = performance.now();
    const before = again ? lookAgain() : unread(look);
    const mid = performance.now();
    const after = look();
    const end = performance.now();
    after.hands.forEach((hand, h) =>
      hand.decisions.forEach((d, i) => {
        const old = before.hands[h]!.decisions[i]!;
        if (d.grade === "forced" && old.grade === "forced") return;
        const pickup = d.before.phase === "play" && d.before.discarded !== null && d.before.dealer !== 0;
        appendFileSync(out, JSON.stringify({ who, again, seed, hand: h, step: d.step, phase: d.before.phase, pickup, was: { grade: old.grade, loss: round4(old.loss), best: actionToken(old.best) }, now: { grade: d.grade, loss: round4(d.loss), best: actionToken(d.best) }, chosen: actionToken(d.chosen) }) + "\n");
      }),
    );
    console.log(`${who} ${seed}: ${after.hands.length} hands, accuracy ${before.accuracy.toFixed(1)} -> ${after.accuracy.toFixed(1)}, ${((mid - was) / 1000).toFixed(0)}s and ${((end - mid) / 1000).toFixed(0)}s`);
  }
}

interface ReviewRow {
  readonly who: string;
  readonly again: number;
  readonly seed: number;
  readonly pickup: boolean;
  readonly phase: string;
  readonly was: { readonly grade: string; readonly loss: number; readonly best: string };
  readonly now: { readonly grade: string; readonly loss: number; readonly best: string };
}

export function reviews({ dir, out }: { dir: string; out?: string }): void {
  const rows = readdirSync(dir).filter((f) => /^review.*\.jsonl$/.test(f)).flatMap((f) => readFileSync(`${dir}/${f}`, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as ReviewRow));
  const bad = new Set(["inaccuracy", "mistake", "blunder"]);
  const result: Record<string, unknown> = {};
  for (const again of [0, 1])
    for (const who of [...new Set(rows.map((r) => r.who))]) {
      const all = rows.filter((r) => r.who === who && r.again === again);
      if (!all.length) continue;
      const mean = (list: ReviewRow[], f: (r: ReviewRow) => number) => (list.length ? list.reduce((n, r) => n + f(r), 0) / list.length : 0);
      const part = (list: ReviewRow[]) => ({
        decisions: list.length,
        gradeChanged: round4(mean(list, (r) => +(r.was.grade !== r.now.grade))),
        intoOrOutOfAMistake: round4(mean(list, (r) => +(bad.has(r.was.grade) !== bad.has(r.now.grade)))),
        bestMoveChanged: round4(mean(list, (r) => +(r.was.best !== r.now.best))),
        lossWas: round4(mean(list, (r) => r.was.loss)),
        lossNow: round4(mean(list, (r) => r.now.loss)),
      });
      const games = [...new Set(all.map((r) => r.seed))];
      // By game: the decisions of one game go together.
      const shifts = games.map((g) => mean(all.filter((r) => r.seed === g), (r) => r.now.loss - r.was.loss));
      const shift = shifts.reduce((a, b) => a + b, 0) / games.length;
      result[`${who}${again ? ", the same review on other deals" : ""}`] = {
        games: games.length,
        accuracyWas: round4(accuracyFor(mean(all, (r) => r.was.loss))),
        accuracyNow: round4(accuracyFor(mean(all, (r) => r.now.loss))),
        lossShift: { mean: round4(shift), error: round4(Math.sqrt(shifts.reduce((a, b) => a + (b - shift) ** 2, 0) / Math.max(1, games.length - 1) / games.length)) },
        afterAnothersPickup: part(all.filter((r) => r.pickup)),
        everythingElse: part(all.filter((r) => !r.pickup)),
      };
    }
  console.log(JSON.stringify(result, null, 1));
  if (out) writeFileSync(out, JSON.stringify(result, null, 1) + "\n");
}

/** Puzzles of a pack scored again on the same fresh deals' seeds with the discard unread, beside generate.mjs's `recheck`: whether the reading moved one, or it only got in by luck. */
export function puzzles({ ids, pack = "src/puzzles/pack.json", deals = 960 }: { ids: string; pack?: string; deals?: number }): void {
  const wanted = ids.split(",");
  for (const p of (JSON.parse(readFileSync(pack, "utf8")) as PuzzleData[]).filter((q) => wanted.includes(q.id))) {
    const { was, now, fault } = unread(() => recheck(p, deals));
    console.log(`${p.id}: ${was.best} ${was.loss} -> unread, ${deals} deals: ${now.best} ${now.loss} ±${now.err}${fault ? `  ** ${fault}` : ""}`);
  }
}
