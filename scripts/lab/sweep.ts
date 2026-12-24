import { appendFileSync } from "node:fs";
import { type Card, type Suit, SUITS, cardKey, createDeck, effectiveSuit, sameColorSuit } from "../../src/engine/cards";
import { type Action, type HandState, type Seat, actionEquals, applyAction, dealHand, partnerOf, teamOf } from "../../src/engine/hand";
import { deckFor } from "../../src/engine/match";
import { createRng, mixSeed, shuffle } from "../../src/engine/rng";
import { observe } from "../../src/engine/view";
import { bidPosition, bidStrength } from "../../src/ai/heuristic";
import { BOT_LEVELS, type BotLevel, chooseAction } from "../../src/ai/search";
import { CHUNK_DEALS, type LabChunk, type LabJob, type LabOptions, prepare, runChunk, summarize } from "../../src/lab/evaluate";
import { LAB_DEALER, type LabPosition, type Place } from "../../src/lab/position";
import { describe } from "../../src/lab/testing";
import { ORDER, PASS, call } from "./batch";
import { tableOf } from "./specs";

/**
 * Questions asked of many random positions at once, each position given a
 * modest number of deals: the answer is in the average and the spread over
 * positions, not in any one of them. Every function appends one JSON line
 * per position to `out`, so shards can run side by side and be read
 * together (scripts/lab/rules.ts).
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

/**
 * Every deal's hand points for each option, one digit a deal (points + 4),
 * the same deals in the same order for all of them. Everything a report
 * needs (gaps, errors, the chance of winning at any score, one half of the
 * deals against the other) can be worked out from it; `inflate` is what the
 * errors are to be multiplied by where the deals were not evenly weighted.
 */
function perDeal(job: LabJob, chunks: LabChunk[], options: number[]): { points: string[]; inflate: number } {
  const digits = (i: number) => chunks.map((c) => c.points[job.sameAs[i]!]!.map((p) => p + 4).join("")).join("");
  const r = summarize(job, chunks);
  return { points: options.map(digits), inflate: round4(Math.sqrt(r.deals / Math.max(1, r.effectiveDeals))) };
}

const indexOf = (job: LabJob, action: Action) => job.actions.findIndex((a) => actionEquals(a, action));

interface SweepArgs {
  readonly first?: number;
  readonly seeds?: number;
  readonly out: string;
  readonly deals?: number;
  readonly strength?: "fast" | "full";
  readonly level?: BotLevel;
  /** leadTrump: 1 looks only at S1's opening lead when S3 has ordered the upcard into the dealer's hand (about 1 deal in 40). */
  readonly s3order?: number;
  /** donation: 1 keeps only deals with a jack turned up, 0 only those without. */
  readonly jack?: number;
  /** donation: the place of the player thinking of donating, 1 or 3. */
  readonly place?: number;
  /** 1: everyone in the playouts plays to the score `us`–`them` (the figures are then good for that score only). */
  readonly aware?: number;
  readonly us?: number;
  readonly them?: number;
  /** Any number but 0 plays the same positions on other deals. */
  readonly salt?: number;
}

/** The deals' seed, how hard the playouts think, and the score they are played to. */
const labOptions = ({ strength = "fast", aware = 0, salt = 0 }: SweepArgs, seed: number): LabOptions => ({ seed: salt ? mixSeed(seed, salt) : seed, strength, ...(aware ? { scoreAware: true } : {}) });
const scoreOf = ({ us, them }: SweepArgs): { score?: [number, number] } => (us === undefined || them === undefined ? {} : { score: [us, them] });
/** What was asked for beyond the ordinary run, written on every row. */
const run = ({ strength = "fast", aware = 0, us, them, salt = 0 }: SweepArgs) => ({ strength, ...(aware ? { aware: `${us}-${them}` } : {}), ...(salt ? { salt } : {}) });

/**
 * Ordering the upcard to the opposing dealer on a hand that has no business
 * calling, against passing, at every score. One random hand per seed; hands
 * a bot would think of ordering on their merits (strength 5.5 or more) are
 * left out, since ordering those is not a donation.
 */
export function donation(args: SweepArgs): void {
  const { first = 1, seeds = 50, out, deals = 120, level = "expert", jack, place = 1 } = args;
  for (let seed = first; seed < first + seeds; seed++) {
    const deck = shuffle(createDeck(), createRng(mixSeed(seed, 0xd07a7e)));
    const hand = deck.slice(0, 5);
    const upcard = deck[5]!;
    if (jack !== undefined && (upcard.rank === "J") !== (jack === 1)) continue;
    const seat = (place - 1) as Seat;
    const trump = upcard.suit;
    const strengthHere = bidStrength(hand, trump, { seat, dealer: LAB_DEALER, upcard, round: 1 });
    if (strengthHere >= 5.5) continue;
    const position: LabPosition = { position: place as Place, upcard, hand, ...scoreOf(args), ...(level === "expert" ? {} : { table: tableOf(level) }) };
    const job = prepare(position, { ...labOptions(args, seed), only: [PASS, ORDER] });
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
        handStrength: round4(strengthHere),
        orderEuchred: round4(ordered.outcomes.euchred),
        // After a pass: how often the other side goes alone and sweeps, makes a march, and how often your side ends up scoring.
        passOppLoner: round4(passed.outcomes.oppLoner),
        passOppMarch: round4(passed.outcomes.oppMarch),
        passScores: round4(passed.scores),
        ...run(args),
        // Passing, then ordering up.
        ...perDeal(job, chunks, [0, 1]),
      }) + "\n",
    );
  }
}

/** A hand from `seed` dealt by the lab's dealer and bid and played by Expert bots, with every position on the way. */
function expertHand(seed: number, salt: number, enough: (s: HandState) => boolean = () => false): HandState[] {
  const states = [dealHand(deckFor(seed, salt), LAB_DEALER)];
  for (let k = 0; states[states.length - 1]!.phase !== "done" && !enough(states[states.length - 1]!); k++) {
    const s = states[states.length - 1]!;
    states.push(applyAction(s, chooseAction(observe(s, s.turn), { ...BOT_LEVELS.expert, seed: mixSeed(mixSeed(seed, salt), k) }).action));
  }
  return states;
}

/**
 * "Partner named trump and it hasn't been led: lead trump." The first time
 * in a hand that the maker's partner is on lead with a choice between a
 * trump and something else, no trump having been led: every lead played out
 * on the same deals (the report picks the best trump and the best other lead
 * on one half of the deals and measures them on the other half).
 */
export function leadTrump(args: SweepArgs): void {
  const { first = 1, seeds = 50, out, deals = 96, s3order = 0 } = args;
  for (let seed = first; seed < first + seeds; seed++) {
    // For S3's order only the bidding matters, and one card after it (what the Expert led).
    const states = expertHand(seed, 0xf1, (s) => s3order === 1 && s.phase === "play" && (s.maker !== 2 || s.log.some((e) => e.action.type === "play") || s.log.some((e) => e.action.type === "callTrump")));
    if (s3order === 1 && !states.some((s) => s.phase === "play" && s.maker === 2 && s.log.some((e) => e.action.type === "orderUp"))) continue;
    const spot = states.find((s) => {
      if (s.phase !== "play" || s.alone || s.trick!.plays.length > 0 || s.turn !== partnerOf(s.maker!)) return false;
      const trump = s.trump!;
      if (s.tricks.some((t) => effectiveSuit(t.plays[0]!.card, trump) === trump)) return false;
      const mine = s.hands[s.turn]!;
      return mine.some((c) => effectiveSuit(c, trump) === trump) && mine.some((c) => effectiveSuit(c, trump) !== trump);
    });
    if (!spot) continue;
    const trump = spot.trump!;
    const at = describe(spot);
    const job = prepare(at, labOptions(args, seed));
    const chunks = playOut(job, deals);
    const led = states[states.indexOf(spot) + 1]!;
    const expertLed = led.log[led.log.length - 1]!.action.type === "play" ? led.log[led.log.length - 1]!.action : null;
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
        position: at,
        // What the Expert that played the hand led here.
        expert: expertLed && expertLed.type === "play" ? cardKey(expertLed.card) : "",
        // Every card in hand, in the order of `points`; cards that are the same move share their figures.
        leads: job.actions.map((a) => (a.type === "play" ? cardKey(a.card) : "")),
        sameAs: job.sameAs,
        ...run(args),
        ...perDeal(job, chunks, job.actions.map((_, i) => i)),
      }) + "\n",
    );
  }
}

/**
 * "A suit is turned down and first to act holds the jack of the other suit
 * of its colour: name that suit." Random such hands: naming next against
 * passing, and the hand's strongest other suit beside them. Hands on which an
 * Expert would have ordered up in round 1 are left out (they
 * would not have been passed, so the question never comes up).
 */
export function nextWithJack(args: SweepArgs): void {
  const { first = 1, seeds = 50, out, deals = 96 } = args;
  for (let seed = first; seed < first + seeds; seed++) {
    const deck = shuffle(createDeck(), createRng(mixSeed(seed, 0xf5)));
    const upcard = deck[5]!;
    const next = sameColorSuit(upcard.suit);
    const hand = deck.slice(0, 5);
    if (!hand.some((c) => c.rank === "J" && c.suit === next)) continue;
    const dealt = dealHand(deck, LAB_DEALER);
    // The deck's first five cards must be the hand of the first to act.
    if (keys(dealt.hands[0]!) !== keys(hand) && !hand.every((c) => dealt.hands[0]!.some((d) => cardKey(d) === cardKey(c)))) throw new Error("The deal doesn't start with the first to act");
    if (chooseAction(observe(dealt, 0), { ...BOT_LEVELS.expert, seed: mixSeed(seed, 0xf5) }).action.type !== "pass") continue;
    const position: LabPosition = { position: 1, round: 2, upcard, hand, ...scoreOf(args) };
    const value = (s: Suit) => bidStrength(hand, s, { seat: 0, dealer: LAB_DEALER, upcard, round: 2 });
    const other = SUITS.filter((s) => s !== next && s !== upcard.suit).reduce((a, b) => (value(b) > value(a) ? b : a));
    const job = prepare(position, { ...labOptions(args, seed), only: [PASS, call(next), call(other)] });
    const chunks = playOut(job, deals);
    const [pass, named, green] = [indexOf(job, PASS), indexOf(job, call(next)), indexOf(job, call(other))];
    const r = summarize(job, chunks);
    appendFileSync(
      out,
      JSON.stringify({
        seed,
        hand: keys(hand),
        upcard: cardKey(upcard),
        next,
        nextCards: hand.filter((c) => effectiveSuit(c, next) === next).length,
        handStrength: round4(value(next)),
        other,
        otherStrength: round4(value(other)),
        euchred: round4(r.options[named]!.outcomes.euchred),
        march: round4(r.options[named]!.outcomes.march),
        deals: r.deals,
        ...run(args),
        // Passing, naming next, naming the other suit.
        ...perDeal(job, chunks, [pass, named, green]),
      }) + "\n",
    );
  }
}

/**
 * "Stuck as dealer, lean toward next": everyone has passed twice and the
 * dealer must name a suit. Random hands an Expert dealer would have turned
 * the card down on, each of the three suits named on the same deals.
 */
export function stuckDealer(args: SweepArgs): void {
  const { first = 1, seeds = 50, out, deals = 96 } = args;
  for (let seed = first; seed < first + seeds; seed++) {
    const deck = shuffle(createDeck(), createRng(mixSeed(seed, 0x57c)));
    let dealt: HandState = dealHand(deck, LAB_DEALER);
    const { upcard } = dealt;
    const hand = dealt.hands[LAB_DEALER]!;
    for (let i = 0; i < 3; i++) dealt = applyAction(dealt, PASS);
    if (chooseAction(observe(dealt, LAB_DEALER), { ...BOT_LEVELS.expert, seed: mixSeed(seed, 0x57c) }).action.type !== "pass") continue;
    const next = sameColorSuit(upcard.suit);
    const value = (s: Suit) => bidStrength(hand, s, { seat: LAB_DEALER, dealer: LAB_DEALER, upcard, round: 2 });
    const [green, weaker] = SUITS.filter((s) => s !== next && s !== upcard.suit).sort((a, b) => value(b) - value(a)) as [Suit, Suit];
    const position: LabPosition = { position: 4, upcard, hand, bids: new Array<Action>(7).fill(PASS), ...scoreOf(args) };
    const job = prepare(position, { ...labOptions(args, seed), only: [call(next), call(green), call(weaker)] });
    const chunks = playOut(job, deals);
    const at = [next, green, weaker].map((s) => indexOf(job, call(s)));
    const r = summarize(job, chunks);
    const about = (s: Suit) => ({ suit: s, cards: hand.filter((c) => effectiveSuit(c, s) === s).length, strength: round4(value(s)) });
    // Next, then the better and the worse of the other two by the strength of the hand in them.
    appendFileSync(out, JSON.stringify({ seed, hand: keys(hand), upcard: cardKey(upcard), next: about(next), green: about(green), weaker: about(weaker), euchred: at.map((i) => round4(r.options[i]!.outcomes.euchred)), deals: r.deals, ...run(args), ...perDeal(job, chunks, at) }) + "\n");
  }
}

/**
 * "When the other side has 9, call anything playable." Bidding spots where
 * an Expert passes on a hand that is not hopeless (within 2.5 of its
 * calling line): the best call against the pass, in points and in the
 * chance of winning with the other side on 9.
 */
export function callAtNine(args: SweepArgs): void {
  const { first = 1, seeds = 50, out, deals = 96 } = args;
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
    const at = describe(spot, scoreOf(args));
    const job = prepare(at, { ...labOptions(args, seed), only: [PASS, action] });
    const chunks = playOut(job, deals);
    const [pass, named] = [indexOf(job, PASS), indexOf(job, action)];
    const r = summarize(job, chunks);
    appendFileSync(
      out,
      JSON.stringify({
        seed,
        place: `S${spot.turn + 1}`,
        round: spot.phase === "bid1" ? 1 : 2,
        hand: keys(spot.hands[spot.turn]!),
        upcard: cardKey(spot.upcard),
        call: action,
        handStrength: round4(handStrength),
        position: at,
        // After a call: made or euchred; after a pass: how often the other side then makes a call.
        callEuchred: round4(r.options[named]!.outcomes.euchred),
        passTheyMake: round4(r.options[pass]!.outcomes.oppOne + r.options[pass]!.outcomes.oppMarch + r.options[pass]!.outcomes.oppLoner),
        deals: r.deals,
        ...run(args),
        // Passing, then calling.
        ...perDeal(job, chunks, [pass, named]),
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
