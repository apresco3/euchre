import { appendFileSync } from "node:fs";
import { type Card, type Suit, SUITS, cardKey, createDeck, effectiveSuit, sameColorSuit } from "../../src/engine/cards";
import { type Action, type HandState, type Seat, actionEquals, applyAction, dealHand, partnerOf, teamOf } from "../../src/engine/hand";
import { deckFor } from "../../src/engine/match";
import { createRng, mixSeed, shuffle } from "../../src/engine/rng";
import { observe } from "../../src/engine/view";
import { bidPosition, bidStrength } from "../../src/ai/heuristic";
import { BOT_LEVELS, type BotLevel, chooseAction } from "../../src/ai/search";
import { CHUNK_DEALS, type LabChunk, type LabJob, type LabOptions, compare, prepare, runChunk, scoreGrid, summarize } from "../../src/lab/evaluate";
import { LAB_DEALER, type LabPosition, type Place } from "../../src/lab/position";
import { describe } from "../../src/lab/testing";
import { ORDER, PASS, call } from "./batch";
import { tableOf } from "./specs";

/**
 * Questions asked of many random positions at once, each position given a
 * modest number of deals: the answer is in the average and the spread over
 * positions, not in any one of them. Every function appends one JSON line
 * per position to `out`, so shards can run side by side and be read
 * together (scripts/lab/report.ts).
 *
 *   node scripts/lab/shards.mjs procs=3 shards=6 per=100 -- scripts/lab/sweep.ts donation out=<dir>/donation-{i}.jsonl jack=1
 */

const round4 = (x: number) => Math.round(x * 1e4) / 1e4;
const keys = (cs: readonly Card[]) => cs.map(cardKey).join(" ");

function playOut(job: LabJob, deals: number): LabChunk[] {
  const chunks: LabChunk[] = [];
  for (let i = 0; i * CHUNK_DEALS < deals; i++) chunks.push(runChunk(job, i));
  return chunks;
}

/** The gap between two options at every score, cut down to what a report needs: mean and error, in ten-thousandths. */
function gapGrid(job: LabJob, chunks: LabChunk[], first: number, second: number): { mean: number[][]; error: number[][] } {
  const grid = scoreGrid(job, chunks, first, second);
  return { mean: grid.map((row) => row.map((c) => Math.round(c.mean * 1e4))), error: grid.map((row) => row.map((c) => Math.round(c.error * 1e4))) };
}

interface SweepArgs {
  readonly first?: number;
  readonly seeds?: number;
  readonly out: string;
  readonly deals?: number;
  readonly strength?: "fast" | "full";
  readonly level?: BotLevel;
  /** donation: 1 keeps only deals with a jack turned up, 0 only those without. */
  readonly jack?: number;
  /** donation: the place of the player thinking of donating, 1 or 3. */
  readonly place?: number;
  readonly aware?: number;
}

/**
 * Ordering the upcard to the opposing dealer on a hand that has no business
 * calling, against passing, at every score. One random hand per seed; hands
 * a bot would think of ordering on their merits (strength 5.5 or more) are
 * left out, since ordering those is not a donation.
 */
export function donation({ first = 1, seeds = 50, out, deals = 120, strength = "fast", level = "expert", jack, place = 1 }: SweepArgs): void {
  for (let seed = first; seed < first + seeds; seed++) {
    const deck = shuffle(createDeck(), createRng(mixSeed(seed, 0xd07a7e)));
    const hand = deck.slice(0, 5);
    const upcard = deck[5]!;
    if (jack !== undefined && (upcard.rank === "J") !== (jack === 1)) continue;
    const seat = (place - 1) as Seat;
    const trump = upcard.suit;
    const strengthHere = bidStrength(hand, trump, { seat, dealer: LAB_DEALER, upcard, round: 1 });
    if (strengthHere >= 5.5) continue;
    const position: LabPosition = { position: place as Place, upcard, hand, ...(level === "expert" ? {} : { table: tableOf(level) }) };
    const job = prepare(position, { seed, strength, only: [PASS, ORDER] } satisfies LabOptions);
    const chunks = playOut(job, deals);
    const r = summarize(job, chunks);
    const [passed, ordered] = [r.options[0]!, r.options[1]!];
    const trumps = hand.filter((c) => effectiveSuit(c, trump) === trump);
    const round2 = Math.max(...SUITS.filter((s) => s !== trump).map((s) => bidStrength(hand, s, { seat, dealer: LAB_DEALER, upcard, round: 2 })));
    appendFileSync(
      out,
      JSON.stringify({
        seed,
        place,
        level,
        hand: keys(hand),
        upcard: cardKey(upcard),
        jackUp: upcard.rank === "J",
        trumps: trumps.length,
        // A card that takes a trick against a lone hand more often than not: a bower, or the ace or king with another trump.
        stopper: trumps.some((c) => c.rank === "J") || (trumps.length >= 2 && trumps.some((c) => c.rank === "A" || c.rank === "K")),
        offAces: hand.filter((c) => c.rank === "A" && effectiveSuit(c, trump) !== trump).length,
        round2: round4(round2),
        deals: r.deals,
        passPoints: round4(passed.points.mean),
        orderPoints: round4(ordered.points.mean),
        cost: compare(job, chunks, 1, 0).points.mean,
        costError: round4(compare(job, chunks, 1, 0).points.error),
        orderEuchred: round4(ordered.outcomes.euchred),
        // After a pass: how often the other side goes alone and sweeps, makes a march, and how often your side ends up scoring.
        passOppLoner: round4(passed.outcomes.oppLoner),
        passOppMarch: round4(passed.outcomes.oppMarch),
        passScores: round4(passed.scores),
        gap: gapGrid(job, chunks, 1, 0),
      }) + "\n",
    );
  }
}

/** A hand from `seed` dealt by the lab's dealer and bid and played by Expert bots, with every position on the way. */
function expertHand(seed: number, salt: number): HandState[] {
  const states = [dealHand(deckFor(seed, salt), LAB_DEALER)];
  for (let k = 0; states[states.length - 1]!.phase !== "done"; k++) {
    const s = states[states.length - 1]!;
    states.push(applyAction(s, chooseAction(observe(s, s.turn), { ...BOT_LEVELS.expert, seed: mixSeed(mixSeed(seed, salt), k) }).action));
  }
  return states;
}

/** The better of some options on the first half of the chunks, so that the second half can measure it without the flattery of having been picked. */
function pickOnFirstHalf(job: LabJob, chunks: LabChunk[], among: number[]): number {
  const r = summarize(job, chunks.slice(0, Math.floor(chunks.length / 2)));
  return among.reduce((best, i) => (r.options[i]!.points.mean > r.options[best]!.points.mean ? i : best), among[0]!);
}

const secondHalf = (chunks: LabChunk[]): LabChunk[] => chunks.slice(Math.floor(chunks.length / 2)).map((c, i) => ({ ...c, index: i }));

/**
 * "Partner named trump and it hasn't been led: lead trump." The first time
 * in a hand that the maker's partner is on lead with a choice between a
 * trump and something else, no trump having been led: the best trump lead
 * against the best other lead.
 */
export function leadTrump({ first = 1, seeds = 50, out, deals = 96, strength = "fast" }: SweepArgs): void {
  for (let seed = first; seed < first + seeds; seed++) {
    const states = expertHand(seed, 0xf1);
    const spot = states.find((s) => {
      if (s.phase !== "play" || s.alone || s.trick!.plays.length > 0 || s.turn !== partnerOf(s.maker!)) return false;
      const trump = s.trump!;
      if (s.tricks.some((t) => effectiveSuit(t.plays[0]!.card, trump) === trump)) return false;
      const mine = s.hands[s.turn]!;
      return mine.some((c) => effectiveSuit(c, trump) === trump) && mine.some((c) => effectiveSuit(c, trump) !== trump);
    });
    if (!spot) continue;
    const trump = spot.trump!;
    const job = prepare(describe(spot), { seed, strength });
    const chunks = playOut(job, deals);
    const isTrump = (a: Action) => a.type === "play" && effectiveSuit(a.card, trump) === trump;
    const all = job.actions.map((_, i) => i);
    const bestTrump = pickOnFirstHalf(job, chunks, all.filter((i) => isTrump(job.actions[i]!)));
    const bestOther = pickOnFirstHalf(job, chunks, all.filter((i) => !isTrump(job.actions[i]!)));
    const gap = compare(job, secondHalf(chunks), bestTrump, bestOther).points;
    const mine = spot.hands[spot.turn]!;
    const call = spot.log.find((e) => e.action.type === "orderUp" || e.action.type === "callTrump")!;
    appendFileSync(
      out,
      JSON.stringify({
        seed,
        leader: `S${spot.turn + 1}`,
        maker: `S${spot.maker! + 1}`,
        round: call.action.type === "orderUp" ? 1 : 2,
        trick: spot.tricks.length + 1,
        hand: keys(mine),
        trump,
        trumps: mine.filter((c) => effectiveSuit(c, trump) === trump).length,
        bower: mine.some((c) => c.rank === "J" && effectiveSuit(c, trump) === trump),
        trumpLead: cardKey((job.actions[bestTrump] as Extract<Action, { type: "play" }>).card),
        otherLead: cardKey((job.actions[bestOther] as Extract<Action, { type: "play" }>).card),
        gain: round4(gap.mean),
        error: round4(gap.error),
        deals: chunks.length * CHUNK_DEALS,
      }) + "\n",
    );
  }
}

/**
 * "A suit is turned down and first to act holds the jack of the other suit
 * of its colour: name that suit." Random such hands: naming next against
 * passing, in points and at every score.
 */
export function nextWithJack({ first = 1, seeds = 50, out, deals = 96, strength = "fast" }: SweepArgs): void {
  for (let seed = first; seed < first + seeds; seed++) {
    const deck = shuffle(createDeck(), createRng(mixSeed(seed, 0xf5)));
    const upcard = deck[5]!;
    const next = sameColorSuit(upcard.suit);
    const hand = deck.slice(0, 5);
    if (!hand.some((c) => c.rank === "J" && c.suit === next)) continue;
    const position: LabPosition = { position: 1, round: 2, upcard, hand };
    const bid = call(next);
    const job = prepare(position, { seed, strength, only: [PASS, bid] });
    const chunks = playOut(job, deals);
    const [pass, named] = [job.actions.findIndex((a) => actionEquals(a, PASS)), job.actions.findIndex((a) => actionEquals(a, bid))];
    const gap = compare(job, chunks, named, pass);
    const r = summarize(job, chunks);
    appendFileSync(
      out,
      JSON.stringify({
        seed,
        hand: keys(hand),
        upcard: cardKey(upcard),
        next,
        nextCards: hand.filter((c) => effectiveSuit(c, next) === next).length,
        strength: round4(bidStrength(hand, next, { seat: 0, dealer: LAB_DEALER, upcard, round: 2 })),
        gain: round4(gap.points.mean),
        error: round4(gap.points.error),
        euchred: round4(r.options[named]!.outcomes.euchred),
        deals: r.deals,
      }) + "\n",
    );
  }
}

/**
 * "When the other side has 9, call anything playable." Bidding spots where
 * an Expert passes on a hand that is not hopeless (within 2.5 of its
 * calling line): the best call against the pass, in points and in the
 * chance of winning with the other side on 9.
 */
export function callAtNine({ first = 1, seeds = 50, out, deals = 96, strength = "fast" }: SweepArgs): void {
  for (let seed = first; seed < first + seeds; seed++) {
    const states = expertHand(seed, 0xf2);
    const spot = states.find((s, i) => {
      if (s.phase !== "bid1" && s.phase !== "bid2") return false;
      if (s.phase === "bid2" && s.turn === s.dealer) return false;
      const next = states[i + 1]!;
      if (next.log[next.log.length - 1]!.action.type !== "pass") return false;
      return bestCall(s).strength >= 4 && (seed + i) % 2 === 0;
    });
    if (!spot) continue;
    const { action, strength: handStrength } = bestCall(spot);
    const job = prepare(describe(spot), { seed, strength, only: [PASS, action] });
    const chunks = playOut(job, deals);
    const [pass, named] = [job.actions.findIndex((a) => actionEquals(a, PASS)), job.actions.findIndex((a) => actionEquals(a, action))];
    const gap = compare(job, chunks, named, pass);
    const grid = gapGrid(job, chunks, named, pass);
    appendFileSync(
      out,
      JSON.stringify({
        seed,
        place: `S${spot.turn + 1}`,
        round: spot.phase === "bid1" ? 1 : 2,
        hand: keys(spot.hands[spot.turn]!),
        upcard: cardKey(spot.upcard),
        call: action,
        strength: round4(handStrength),
        points: round4(gap.points.mean),
        pointsError: round4(gap.points.error),
        // Chance of winning, call minus pass, with the other side on 9 and your own side on 0 … 9; and at 0–0.
        atNine: grid.mean.map((row) => row[9]!),
        atNineError: grid.error.map((row) => row[9]!),
        level: grid.mean[0]![0]!,
        deals: chunks.length * CHUNK_DEALS,
      }) + "\n",
    );
  }
}

/** The call a hand would make if it had to: ordering up in round 1, its strongest suit in round 2. */
function bestCall(s: HandState): { action: Action; strength: number } {
  const hand = s.hands[s.turn]!;
  const ctx = { seat: s.turn, dealer: s.dealer, upcard: s.upcard };
  if (s.phase === "bid1") return { action: ORDER, strength: bidStrength(hand, s.upcard.suit, { ...ctx, round: 1 }) + (bidPosition(s.turn, s.dealer) === 3 ? 1.5 : 0) };
  let best: { suit: Suit; strength: number } | null = null;
  for (const suit of SUITS) {
    if (suit === s.upcard.suit) continue;
    const strength = bidStrength(hand, suit, { ...ctx, round: 2 });
    if (!best || strength > best.strength) best = { suit, strength };
  }
  return { action: call(best!.suit), strength: best!.strength + 1.5 };
}

/** Kept for symmetry with teamOf in reports. */
export const sideOf = (seat: Seat): "dealer" | "other" => (teamOf(seat) === teamOf(LAB_DEALER) ? "dealer" : "other");
