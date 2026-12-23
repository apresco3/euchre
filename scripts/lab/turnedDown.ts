import { appendFileSync, existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { type Card, type Suit, SUITS, cardKey, effectiveSuit, parseCard, sameColorSuit } from "../../src/engine/cards";
import { type HandState, applyAction, dealHand } from "../../src/engine/hand";
import { deckFor } from "../../src/engine/match";
import { mixSeed } from "../../src/engine/rng";
import { observe } from "../../src/engine/view";
import { BOT_LEVELS, chooseAction } from "../../src/ai/search";
import { CHUNK_DEALS, type LabChunk, type LabJob, prepare, runChunk, summarize } from "../../src/lab/evaluate";
import { LAB_DEALER } from "../../src/lab/position";
import { describe } from "../../src/lab/testing";
import { type Gap, errorOf, gapOf, mean, round, trueShares, winValue } from "./rulesStats";

/**
 * "The dealer turned a suit down and trump was named in round 2: don't lead
 * the turned-down suit on the first trick, the dealer is probably out of it."
 *
 *   node scripts/lab/shards.mjs procs=3 shards=6 per=800 first=1000001 -- scripts/lab/turnedDown.ts leadTurnedDown out=<dir>/lead-a-{i}.jsonl
 *   node scripts/lab/shards.mjs procs=3 shards=6 per=5000 first=9000001 -- scripts/lab/turnedDown.ts facts out=<dir>/facts-{i}.jsonl
 *   node scripts/lab/run.mjs scripts/lab/turnedDown.ts report dir=<dir>
 *
 * The example hand is `turnedDownLead` in specs.ts, run with batch.ts and
 * collected into <dir>/example.json.
 *
 * `leadTurnedDown` plays every opening lead out on the same deals, one JSON
 * line a position; `facts` only looks at the hands as they were dealt, and
 * at what became of each ace had it been led. `report` reads both into
 * scripts/lab/results/turnedDown.json. As in the other sweeps there are two
 * sets on different seeds; the groups were written down before either was played.
 */

const keys = (cs: readonly Card[]) => cs.map(cardKey).join(" ");

interface SweepArgs {
  readonly first?: number;
  readonly seeds?: number;
  readonly out: string;
  readonly deals?: number;
  readonly strength?: "fast" | "full";
  /** Any number but 0 plays the same positions on other deals. */
  readonly salt?: number;
  /** 1: only hands holding the turned-down suit's ace and another side suit's. */
  readonly aces?: number;
  /** Only hands named by these places, e.g. S3S4. */
  readonly callers?: string;
}

/** A hand dealt by the lab's dealer and bid by Expert bots, at the opening lead; null unless trump was named in round 2, not alone. */
function openingLead(seed: number, worthBidding: (dealt: HandState) => boolean = () => true): HandState | null {
  let s = dealHand(deckFor(seed, 0xf7), LAB_DEALER);
  if (!worthBidding(s)) return null;
  for (let k = 0; s.phase !== "play"; k++) {
    if (s.phase === "done") return null;
    s = applyAction(s, chooseAction(observe(s, s.turn), { ...BOT_LEVELS.expert, seed: mixSeed(mixSeed(seed, 0xf7), k) }).action);
    if (s.phase === "discard") return null;
  }
  return s.alone || !s.log.some((e) => e.action.type === "callTrump") ? null : s;
}

/** What a report wants to know of a spot besides the cards. */
const about = (s: HandState, seed: number) => ({
  seed,
  caller: `S${s.maker! + 1}`,
  upcard: cardKey(s.upcard),
  down: s.upcard.suit,
  trump: s.trump!,
  hand: keys(s.hands[0]!),
});

export function leadTurnedDown({ first = 1, seeds = 50, out, deals = 96, strength = "fast", salt = 0, aces = 0, callers = "" }: SweepArgs): void {
  for (let seed = first; seed < first + seeds; seed++) {
    const spot = openingLead(seed, (s) => !aces || (s.hands[0]!.some((c) => c.rank === "A" && c.suit === s.upcard.suit) && s.hands[0]!.filter((c) => c.rank === "A").length > 1));
    if (!spot) continue;
    const trump = spot.trump!;
    const down = spot.upcard.suit;
    const suitOf = (c: Card) => effectiveSuit(c, trump);
    const mine = spot.hands[0]!;
    if (!mine.some((c) => suitOf(c) === down) || mine.every((c) => suitOf(c) === down)) continue;
    if (callers && !callers.includes(`S${spot.maker! + 1}`)) continue;
    if (aces && !(mine.some((c) => c.rank === "A" && suitOf(c) === down) && mine.some((c) => c.rank === "A" && suitOf(c) !== down && suitOf(c) !== trump))) continue;
    const job = prepare(describe(spot), { seed: salt ? mixSeed(seed, salt) : seed, strength });
    const chunks: LabChunk[] = [];
    for (let i = 0; i * CHUNK_DEALS < deals; i++) chunks.push(runChunk(job, i));
    const expert = chooseAction(observe(spot, 0), { ...BOT_LEVELS.expert, seed: mixSeed(seed, 0xf8) }).action;
    appendFileSync(
      out,
      JSON.stringify({
        ...about(spot, seed),
        // What an Expert leads here.
        expert: expert.type === "play" ? cardKey(expert.card) : "",
        // Every card in hand, in the order of `points`; cards that are the same move share their figures.
        leads: job.actions.map((a) => (a.type === "play" ? cardKey(a.card) : "")),
        strength,
        ...(salt ? { salt } : {}),
        ...perDeal(job, chunks),
      }) + "\n",
    );
  }
}

/** Every deal's hand points for each option, one digit a deal (points + 4), the same deals in the same order for all; `inflate` widens the errors where the deals were not evenly weighted. */
function perDeal(job: LabJob, chunks: LabChunk[]): { points: string[]; inflate: number } {
  const digits = (i: number) => chunks.map((c) => c.points[job.sameAs[i]!]!.map((p) => p + 4).join("")).join("");
  const r = summarize(job, chunks);
  return { points: job.actions.map((_, i) => digits(i)), inflate: round(Math.sqrt(r.deals / Math.max(1, r.effectiveDeals)), 4) };
}

/**
 * The hands themselves, no sampling: in each suit but trump, how many cards
 * the leader and the dealer held, and for each of the leader's off-suit
 * aces who took the trick when it was led and Expert bots played the rest of it.
 */
export function facts({ first = 1, seeds = 50, out }: SweepArgs): void {
  for (let seed = first; seed < first + seeds; seed++) {
    const spot = openingLead(seed);
    if (!spot) continue;
    const trump = spot.trump!;
    const count = (seat: number, suit: Suit) => spot.hands[seat]!.filter((c) => effectiveSuit(c, trump) === suit).length;
    const suits = SUITS.filter((s) => s !== trump).map((suit) => {
      const ace = spot.hands[0]!.find((c) => c.rank === "A" && c.suit === suit);
      return { suit, held: [0, 1, 2, 3].map((seat) => count(seat, suit)).join(""), ...(ace ? { ace: leadAce(spot, ace, seed) } : {}) };
    });
    appendFileSync(out, JSON.stringify({ ...about(spot, seed), trumps: [0, 1, 2, 3].map((seat) => count(seat, trump)).join(""), suits }) + "\n");
  }
}

/** Who takes the first trick when this ace is led (S1 to S4), and who trumped it, if anyone. */
function leadAce(spot: HandState, ace: Card, seed: number): { won: string; trumped: string } {
  let s = applyAction(spot, { type: "play", card: ace });
  for (let k = 0; s.tricks.length === 0; k++) s = applyAction(s, chooseAction(observe(s, s.turn), { ...BOT_LEVELS.expert, seed: mixSeed(mixSeed(seed, 0xf9), k) }).action);
  const trick = s.tricks[0]!;
  // The lead has passed to whoever took the trick.
  return { won: `S${s.turn + 1}`, trumped: trick.plays.filter((p) => effectiveSuit(p.card, s.trump!) === s.trump).map((p) => `S${p.seat + 1}`).join(" ") };
}

// ---------- the report ----------

interface Row {
  readonly seed: number;
  readonly caller: string;
  readonly upcard: string;
  readonly down: Suit;
  readonly trump: Suit;
  readonly hand: string;
  readonly expert: string;
  readonly leads: readonly string[];
  readonly points: readonly string[];
  readonly inflate: number;
}
interface FactRow extends Omit<Row, "leads" | "points" | "inflate" | "expert"> {
  readonly trumps: string;
  readonly suits: readonly { readonly suit: Suit; readonly held: string; readonly ace?: { readonly won: string; readonly trumped: string } }[];
}

const read = <R>(dir: string, name: string): R[] =>
  readdirSync(dir)
    .filter((n) => n.startsWith(`${name}-`) && /^\d+\.jsonl$/.test(n.slice(name.length + 1)))
    .sort()
    .flatMap((n) => readFileSync(`${dir}/${n}`, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as R));

const suitIn = (c: string, trump: Suit) => effectiveSuit(parseCard(c), trump);
const rankOf = (c: string) => c.slice(0, -1);
const where = (r: Row, test: (card: string, suit: Suit) => boolean) => r.leads.map((_, i) => i).filter((i) => test(r.leads[i]!, suitIn(r.leads[i]!, r.trump)));
const downs = (r: Row) => where(r, (_, s) => s === r.down);
const sides = (r: Row) => where(r, (_, s) => s !== r.down && s !== r.trump);
const others = (r: Row) => where(r, (_, s) => s !== r.down);
const trumpsOf = (r: Row) => where(r, (_, s) => s === r.trump);
const downAce = (r: Row) => where(r, (c, s) => s === r.down && rankOf(c) === "A");
const sideAces = (r: Row) => where(r, (c, s) => s !== r.down && s !== r.trump && rankOf(c) === "A");
const topIs = (rank: "A" | "K" | "lower") => (r: Row) => {
  const ranks = downs(r).map((i) => rankOf(r.leads[i]!));
  return (ranks.includes("A") ? "A" : ranks.includes("K") ? "K" : "lower") === rank;
};

/**
 * The best of some leads against the best of others. Which are best is
 * judged on one half of the deals and measured on the other, both ways
 * round, so a lucky lead gets no credit for having been picked.
 */
function best(r: Row, ours: readonly number[], theirs: readonly number[], value?: (points: number) => number): Gap {
  const n = r.points[0]!.length;
  const half = Math.floor(n / 2);
  const total = (i: number, from: number, to: number) => {
    let sum = 0;
    for (let k = from; k < to; k++) sum += r.points[i]!.charCodeAt(k);
    return sum;
  };
  const pick = (among: readonly number[], from: number, to: number) => among.reduce((b, i) => (total(i, from, to) > total(b, from, to) ? i : b), among[0]!);
  const crossed = (among: readonly number[]) => r.points[pick(among, half, n)]!.slice(0, half) + r.points[pick(among, 0, half)]!.slice(half);
  return gapOf(crossed(ours), crossed(theirs), r.inflate, value);
}

type Test = (r: Row) => boolean;
const hasSideAce: Test = (r) => sideAces(r).length > 0;
const jackUp: Test = (r) => rankOf(r.upcard) === "J";
const nextNamed: Test = (r) => r.trump === sameColorSuit(r.down);
const alone = (r: Row, i: number) => r.leads.filter((c) => suitIn(c, r.trump) === suitIn(r.leads[i]!, r.trump)).length === 1;
const CALLERS: Record<string, Test> = {
  "S1 (the leader) named trump": (r) => r.caller === "S1",
  "S2 (the dealer's partner) named trump": (r) => r.caller === "S2",
  "S3 (the leader's partner) named trump": (r) => r.caller === "S3",
  "S4 (the dealer) named trump": (r) => r.caller === "S4",
};
const UPCARD: Record<string, Test> = { "a jack was turned down": jackUp, "a lower card was turned down": (r) => !jackUp(r), "an ace or king was turned down": (r) => ["A", "K"].includes(rankOf(r.upcard)), "a queen, ten or nine was turned down": (r) => ["Q", "10", "9"].includes(rankOf(r.upcard)) };
const COLOUR: Record<string, Test> = { "trump is the other suit of the turned-down colour (next)": nextNamed, "trump is of the other colour": (r) => !nextNamed(r) };
const and = (label: string, test: Test, groups: Record<string, Test>) => Object.fromEntries(Object.entries(groups).map(([l, t]) => [`${label}, ${l}`, (r: Row) => test(r) && t(r)]));
const ACE_OR_NOT: Record<string, Test> = { "an ace in another side suit": hasSideAce, "no ace in another side suit": (r) => !hasSideAce(r) };
const GROUPS: Record<string, Test> = {
  "best turned-down card: the ace": topIs("A"),
  "best turned-down card: the king": topIs("K"),
  "best turned-down card: lower": topIs("lower"),
  ...ACE_OR_NOT,
  ...and("the ace", topIs("A"), ACE_OR_NOT),
  ...and("the king", topIs("K"), ACE_OR_NOT),
  ...and("lower", topIs("lower"), ACE_OR_NOT),
  ...CALLERS,
  ...and("the ace", topIs("A"), CALLERS),
  ...and("the ace, no ace in another side suit", (r) => topIs("A")(r) && !hasSideAce(r), CALLERS),
  ...UPCARD,
  ...COLOUR,
};
const ACE_GROUPS: Record<string, Test> = {
  ...CALLERS,
  ...UPCARD,
  ...COLOUR,
  "both aces alone in their suits": (r) => alone(r, downAce(r)[0]!) && sideAces(r).some((i) => alone(r, i)),
  "the turned-down ace alone, the other with a card below it": (r) => alone(r, downAce(r)[0]!) && !sideAces(r).some((i) => alone(r, i)),
  "the other ace alone, the turned-down one with a card below it": (r) => !alone(r, downAce(r)[0]!) && sideAces(r).some((i) => alone(r, i)),
};

const average = (gaps: readonly Gap[], places = 3) => ({ n: gaps.length, mean: round(mean(gaps.map((g) => g.mean)), places), error: round(errorOf(gaps.map((g) => g.mean)), places) });
const shareText = (gaps: readonly Gap[], scale: { line: number; reach: number }) => {
  const s = trueShares(gaps, scale);
  return `better ${s.better.percent}±${s.better.error}, about equal ${Math.max(0, 100 - s.better.percent - s.worse.percent)}, worse ${s.worse.percent}±${s.worse.error}`;
};
const POINTS = { line: 0.05, reach: 4 };
const WIN = { line: 1, reach: 60 };

function table(a: readonly Row[], b: readonly Row[], gap: (r: Row) => Gap, groups: Record<string, Test>, scale = POINTS, places = 3): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries({ all: () => true, ...groups }).map(([label, test]) => {
      const held = b.filter(test).map(gap);
      return [label, { lookedAt: average(a.filter(test).map(gap), places), heldOut: average(held, places), ...(held.length >= 60 ? { shares: shareText(held, scale) } : {}) }];
    }),
  );
}

/** The same positions measured twice, matched by seed. */
function paired(base: readonly Row[], again: readonly Row[], can: Test, gap: (r: Row) => Gap) {
  const first = new Map(base.map((r) => [r.seed, r]));
  const both = again.filter((r) => can(r) && first.has(r.seed)).map((r) => [gap(first.get(r.seed)!), gap(r)] as const);
  const change = both.map(([x, y]) => y.mean - x.mean);
  return { positions: both.length, sweep: round(mean(both.map((p) => p[0].mean))), check: round(mean(both.map((p) => p[1].mean))), change: round(mean(change)), changeError: round(errorOf(change)), sharesFromTheSweep: shareText(both.map((p) => p[0]), POINTS), sharesFromTheCheck: shareText(both.map((p) => p[1]), POINTS) };
}

/** A share in percent with its standard error, and what it is of. */
const share = (xs: readonly boolean[]) => {
  const p = mean(xs.map(Number));
  return { percent: round(100 * p, 1), error: round(100 * Math.sqrt((p * (1 - p)) / Math.max(1, xs.length)), 1), n: xs.length };
};

function dealt(rows: readonly FactRow[]) {
  type Spot = { r: FactRow; s: FactRow["suits"][number]; mine: number; dealer: number };
  const spots = (rs: readonly FactRow[], down: boolean, test: (x: Spot) => boolean = () => true): Spot[] =>
    rs.flatMap((r) => r.suits.filter((s) => (s.suit === r.down) === down).map((s) => ({ r, s, mine: Number(s.held[0]), dealer: Number(s.held[3]) }))).filter(test);
  const out = (x: Spot) => x.dealer === 0;
  const both = (rs: readonly FactRow[], test: (x: Spot) => boolean, what: (x: Spot) => boolean) => ({ turnedDown: share(spots(rs, true, test).map(what)), anotherSideSuit: share(spots(rs, false, test).map(what)) });
  const by = (caller: string) => rows.filter((r) => r.caller === caller);
  const has = (n: number) => (x: Spot) => x.mine === n;
  const holds = (x: Spot) => x.mine > 0;
  // The dealer has no card of the suit and at least one trump to use.
  const canTrump = (x: Spot) => out(x) && Number(x.r.trumps[3]) > 0;
  const led = (rs: readonly FactRow[], what: (a: { won: string; trumped: string }) => boolean, test: (x: Spot) => boolean = () => true) => both(rs, (x) => x.s.ace !== undefined && test(x), (x) => what(x.s.ace!));
  const everyWay = (what: (rs: readonly FactRow[]) => unknown) => ({ all: what(rows), ...Object.fromEntries(["S1", "S2", "S3", "S4"].map((c) => [`${c} named trump`, what(by(c))])), "a jack was turned down": what(rows.filter((r) => rankOf(r.upcard) === "J")), "a lower card was turned down": what(rows.filter((r) => rankOf(r.upcard) !== "J")) });
  const twoAces = rows.filter((r) => r.suits.some((s) => s.suit === r.down && s.ace) && r.suits.some((s) => s.suit !== r.down && s.ace));
  return {
    about: "The hands as they were really dealt, wherever trump was named in round 2 (nobody alone); no sampling. The other side suits are the two that are neither trump nor turned down, each counted once.",
    hands: rows.length,
    seeds: `${Math.min(...rows.map((r) => r.seed))}-${Math.max(...rows.map((r) => r.seed))}`,
    whoNamedTrump: Object.fromEntries(["S1", "S2", "S3", "S4"].map((c) => [c, share(rows.map((r) => r.caller === c))])),
    dealerIsOutOfIt: { about: "Where the leader holds at least one card of the suit.", ...everyWay((rs) => both(rs, holds, out)), "leader holds one": both(rows, has(1), out), "leader holds two": both(rows, has(2), out), "leader holds three": both(rows, has(3), out), "leader holds the ace": both(rows, (x) => x.s.ace !== undefined, out) },
    dealerIsOutOfItAndHasTrump: everyWay((rs) => both(rs, holds, canTrump)),
    outOfIt: { about: "Each player, where the leader holds at least one card of the suit.", ...Object.fromEntries([1, 2, 3].map((seat) => [`S${seat + 1}`, both(rows, holds, (x) => x.s.held[seat] === "0")])) },
    anAceLedWinsTheTrick: { about: "Each off-suit ace of the leader's, led on the real deal with Expert bots playing the rest of the trick: how often the ace itself takes the trick.", ...everyWay((rs) => led(rs, (a) => a.won === "S1")), "leader holds the ace alone": led(rows, (a) => a.won === "S1", has(1)), "leader holds the ace and one more": led(rows, (a) => a.won === "S1", has(2)), "the same hands, holding both aces": led(twoAces, (a) => a.won === "S1") },
    theLeadersSideWinsTheTrick: everyWay((rs) => led(rs, (a) => a.won === "S1" || a.won === "S3")),
    theDealerTrumpsTheAce: everyWay((rs) => led(rs, (a) => a.trumped.includes("S4"))),
    theDealersPartnerTrumpsTheAce: everyWay((rs) => led(rs, (a) => a.trumped.includes("S2"))),
  };
}

interface Collected {
  readonly id: string;
  readonly title: string;
  readonly code: string;
  readonly result: { readonly engine: string; readonly deals: number; readonly strength: string; readonly options: readonly { readonly action: { readonly card: Card }; readonly points: Gap; readonly win: Gap }[] };
  readonly grid: { readonly points: Gap; readonly gap: number[][]; readonly gapError: number[][] };
}
/** The example hand's runs, cut down to each lead's figures and the gap between the two aces (hearts minus clubs). */
const example = (file: string) =>
  existsSync(file)
    ? (JSON.parse(readFileSync(file, "utf8")) as Collected[]).map((x) => ({
        id: x.id,
        title: x.title,
        code: x.code,
        engine: x.result.engine,
        deals: x.result.deals,
        strength: x.result.strength,
        leads: Object.fromEntries(x.result.options.map((o) => [cardKey(o.action.card), { points: round(o.points.mean), error: round(o.points.error), win: round(100 * o.win.mean, 1) }])),
        turnedDownAceMinusTheOther: { points: round(x.grid.points.mean), error: round(x.grid.points.error), winAtNilNil: x.grid.gap[0]![0], winError: x.grid.gapError[0]![0] },
      }))
    : undefined;

const seedsOf = (rows: readonly Row[]) => ({ rows: rows.length, seeds: rows.length === 0 ? "none" : `${Math.min(...rows.map((r) => r.seed))}-${Math.max(...rows.map((r) => r.seed))}`, deals: rows[0]?.points[0]!.length ?? 0 });

export function report({ dir }: { dir: string }): void {
  const lead = { a: read<Row>(dir, "lead-a"), b: read<Row>(dir, "lead-b") };
  const extra = { a: read<Row>(dir, "aces-a"), b: read<Row>(dir, "aces-b") };
  const late = { a: read<Row>(dir, "late-a"), b: read<Row>(dir, "late-b") };
  const withSide = { a: lead.a.filter((r) => sides(r).length > 0), b: lead.b.filter((r) => sides(r).length > 0) };
  const twoAces: Test = (r) => downAce(r).length > 0 && hasSideAce(r);
  const aces = { a: [...lead.a.filter(twoAces), ...extra.a], b: [...lead.b.filter(twoAces), ...extra.b] };
  const against = { sides: (r: Row) => best(r, downs(r), sides(r)), any: (r: Row) => best(r, downs(r), others(r)), all: (r: Row) => best(r, downs(r), r.leads.map((_, i) => i)), aces: (r: Row) => best(r, downAce(r), sideAces(r)) };
  const byLate: Test = (r) => ["S3", "S4"].includes(r.caller) && sides(r).length > 0;
  const lateSide = { a: [...lead.a, ...late.a].filter(byLate), b: [...lead.b, ...late.b].filter(byLate) };
  const lateGroups = Object.fromEntries(["S3", "S4"].flatMap((c) => Object.entries({ [`${c} named trump`]: () => true, ...and(`${c} named trump`, () => true, { "the ace": topIs("A"), "the king": topIs("K"), lower: topIs("lower") }) }).map(([l, t]) => [l, (r: Row) => r.caller === c && t(r)])));
  const sameRank = (rank: string) => (r: Row) => ({ ours: where(r, (c, s) => s === r.down && rankOf(c) === rank), theirs: where(r, (c, s) => s !== r.down && s !== r.trump && rankOf(c) === rank) });
  const kings = sameRank("K");
  const kingRows = (rs: readonly Row[]) => rs.filter((r) => kings(r).ours.length > 0 && kings(r).theirs.length > 0);
  const everything = [...lead.a, ...lead.b];
  const picks = (rs: readonly Row[]) => ({ theTurnedDownSuit: share(rs.map((r) => suitIn(r.expert, r.trump) === r.down)), anotherSideSuit: share(rs.map((r) => ![r.down, r.trump].includes(suitIn(r.expert, r.trump)))), trump: share(rs.map((r) => suitIn(r.expert, r.trump) === r.trump)) });
  const [many, full, fullAces] = [read<Row>(dir, "many-lead"), read<Row>(dir, "full-lead"), read<Row>(dir, "full-aces")];
  const manyAces = read<Row>(dir, "many-aces");
  const value = {
    about: "The suit the dealer turned down, led to the first trick after trump was named in round 2 (scripts/lab/turnedDown.ts). The leader is S1, first to act, and holds at least one card of the turned-down suit and something else; every lead is played out on the same deals. Positive: the turned-down suit is the better lead. lookedAt is a first set, heldOut a second on fresh seeds; the groups were written down before either was played.",
    shares: "Shares are percent of held-out positions where the turned-down suit is truly better by more than 0.05 points (or 1 point of win chance), about equal, or worse by more than that, with the scatter from each position's few deals taken out first (deconvolution, scripts/lab/rulesStats.ts); ± is from resampling positions.",
    limits: "Expert bots in every seat with lighter playouts, played for points at 0-0, stick the dealer on, nobody alone. Errors are one standard error over positions. A gap under 0.05 points or 1 point of win chance is not a finding.",
    seeds: { lead: [seedsOf(lead.a), seedsOf(lead.b)], twoAcesOnly: [seedsOf(extra.a), seedsOf(extra.b)], namedByS3OrS4Only: [seedsOf(late.a), seedsOf(late.b)] },
    againstTheBestOtherSideSuit: { about: "The best lead in the turned-down suit minus the best lead in another side suit (trump left out), in points; hands with no other side suit are left out.", ...table(withSide.a, withSide.b, against.sides, GROUPS) },
    againstTheBestOtherLead: { about: "The best lead in the turned-down suit minus the best other lead of any kind, trump included, in points.", ...table(lead.a, lead.b, against.any, GROUPS) },
    againstTheBestLeadOfAll: { about: "The best lead in the turned-down suit minus the best lead in the hand, itself included (so never truly above nothing): what always leading the suit would cost.", ...table(lead.a, lead.b, against.all, {}) },
    aceAgainstAce: { about: "Holding the turned-down suit's ace and another side suit's: the one ace minus the other, in points. The first sweep's hands of this kind with a sweep of their own.", ...table(aces.a, aces.b, against.aces, ACE_GROUPS) },
    aceAgainstAceWinChance: { about: "The same in percentage points of the chance of winning the game from 0-0.", ...table(aces.a, aces.b, (r) => best(r, downAce(r), sideAces(r), winValue(0, 0, true)), CALLERS, WIN, 2) },
    winChance: { about: "The best lead in the turned-down suit minus the best in another side suit, in percentage points of the chance of winning from 0-0.", ...table(withSide.a, withSide.b, (r) => best(r, downs(r), sides(r), winValue(0, 0, true)), CALLERS, WIN, 2) },
    kingAgainstKing: { about: "Holding both suits' kings: the turned-down one minus the other.", ...table(kingRows(lead.a), kingRows(lead.b), (r) => best(r, kings(r).ours, kings(r).theirs), {}) },
    namedByS3OrS4: { about: "The first sweep's hands named by S3 or S4 with a sweep of their own, as these are rare: against the best other side suit.", ...table(lateSide.a, lateSide.b, against.sides, lateGroups) },
    trumpAgainstSideSuits: { about: "For scale, on the same hands: the best trump lead minus the best other side suit.", ...table(withSide.a.filter((r) => trumpsOf(r).length > 0), withSide.b.filter((r) => trumpsOf(r).length > 0), (r) => best(r, trumpsOf(r), sides(r)), CALLERS) },
    whatExpertsLead: { about: "The Expert's own lead on the positions of both sets.", all: picks(everything), "holding the turned-down ace and no other": picks(everything.filter((r) => downAce(r).length > 0 && !hasSideAce(r))), "holding both aces": picks([...aces.a, ...aces.b]) },
    exampleHand: example(`${dir}/example.json`),
    dealt: dealt(read<FactRow>(dir, "facts")),
    checks: {
      about: "The first positions of the held-out sets again. manyDeals: on 600 other deals each. fullStrength: the table's own bots in the playouts.",
      manyDeals: { againstTheBestOtherSideSuit: paired(lead.b, many, (r) => sides(r).length > 0, against.sides), aceAgainstAce: paired(aces.b, manyAces, twoAces, against.aces) },
      fullStrength: { againstTheBestOtherSideSuit: paired(lead.b, full, (r) => sides(r).length > 0, against.sides), aceAgainstAce: paired(aces.b, fullAces, twoAces, against.aces) },
    },
  };
  // One line for each innermost object, so the file stays short and still diffs.
  const text = JSON.stringify(value, null, 1).replace(/\{[^{}]*\}/g, (m) => m.replace(/\s*\n\s*/g, " "));
  writeFileSync("scripts/lab/results/turnedDown.json", text + "\n");
  console.log(`-> scripts/lab/results/turnedDown.json (${Math.round(text.length / 1000)} kB)`);
}
