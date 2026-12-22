import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { type Suit, effectiveSuit, parseCard } from "../../src/engine/cards";
import type { LabPosition } from "../../src/lab/position";
import { type Gap, errorOf, gapOf, mean, round, trueShares, winValue } from "./rulesStats";

/**
 * Reads the sweeps over many positions (scripts/lab/sweep.ts) into the
 * small files kept under scripts/lab/results/: the players' rules of thumb
 * (`rules`) and donating (`donationSweep`).
 *
 *   node scripts/lab/run.mjs scripts/lab/rules.ts rules dir=<dir>
 *   node scripts/lab/run.mjs scripts/lab/rules.ts donationSweep dir=<dir>
 *
 * The rows come in two sets on different seeds, files `<name>-a-*.jsonl` and
 * `<name>-b-*.jsonl`. Groups were chosen by looking at set a; set b was
 * played afterwards and only measures them. The groups are the same for both.
 */

const RESULTS = "scripts/lab/results";

interface Row {
  readonly seed: number;
  readonly points: readonly string[];
  readonly inflate: number;
  readonly deals: number;
}
type Groups<R> = Record<string, (r: R) => boolean>;

const read = <R extends Row>(dir: string, name: string): R[] =>
  readdirSync(dir)
    .filter((n) => n.startsWith(`${name}-`) && /^\d+\.jsonl$/.test(n.slice(name.length + 1)))
    .sort()
    .flatMap((n) => readFileSync(`${dir}/${n}`, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as R));

const save = (name: string, value: unknown) => {
  // One line for each innermost object, so the files stay short and still diff.
  const text = JSON.stringify(value, null, 1).replace(/\{[^{}]*\}/g, (m) => m.replace(/\s*\n\s*/g, " "));
  writeFileSync(`${RESULTS}/${name}`, text + "\n");
  console.log(`-> ${RESULTS}/${name} (${Math.round(text.length / 1000)} kB)`);
};

const seedsOf = (rows: readonly Row[]) => ({ rows: rows.length, seeds: rows.length ? `${Math.min(...rows.map((r) => r.seed))}-${Math.max(...rows.map((r) => r.seed))}` : "none", deals: rows[0]?.points[0]!.length ?? 0 });
const average = (gaps: readonly Gap[], places = 3) => ({ n: gaps.length, mean: round(mean(gaps.map((g) => g.mean)), places), error: round(errorOf(gaps.map((g) => g.mean)), places) });
const POINTS = { line: 0.05, reach: 4 };
const WIN = { line: 1, reach: 60 };

/** Every group's gap in both sets, and from the held-out set the shares of positions, luck of the deals taken out. */
function table<R extends Row>(a: readonly R[], b: readonly R[], gap: (r: R) => Gap, groups: Groups<R>, scale: typeof POINTS = POINTS, places = 3): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries({ all: () => true, ...groups }).map(([label, test]) => {
      const held = b.filter(test).map(gap);
      const shares = held.length >= 60 ? trueShares(held, scale) : null;
      return [
        label,
        {
          lookedAt: average(a.filter(test).map(gap), places),
          heldOut: average(held, places),
          ...(shares ? { shares: `better ${shares.better.percent}±${shares.better.error}, about equal ${Math.max(0, 100 - shares.better.percent - shares.worse.percent)}, worse ${shares.worse.percent}±${shares.worse.error}` } : {}),
        },
      ];
    }),
  );
}

// ---------- leading trump to partner's call ----------

interface LeadRow extends Row {
  readonly leader: string;
  readonly maker: string;
  readonly round: number;
  readonly trick: number;
  readonly trump: Suit;
  readonly trumps: number;
  readonly leads: readonly string[];
  readonly expert: string;
  readonly position: LabPosition;
}

const isTrump = (c: string, trump: Suit) => effectiveSuit(parseCard(c), trump) === trump;
const rankOf = (c: string) => c.slice(0, -1);
const suitLetter = (s: Suit) => s[0]!.toUpperCase();

/**
 * The best of some options against the best of others. Which are best is
 * judged on one half of the deals and measured on the other, both ways
 * round, so a lucky lead gets no credit for having been picked.
 */
function bestAgainstBest(r: Row, ours: readonly number[], theirs: readonly number[]): Gap {
  const half = Math.floor(r.points[0]!.length / 2);
  const total = (i: number, from: number, to: number) => {
    let sum = 0;
    for (let k = from; k < to; k++) sum += r.points[i]!.charCodeAt(k);
    return sum;
  };
  const pick = (among: readonly number[], from: number, to: number) => among.reduce((best, i) => (total(i, from, to) > total(best, from, to) ? i : best), among[0]!);
  const crossed = (among: readonly number[]) => r.points[pick(among, half, r.points[0]!.length)]!.slice(0, half) + r.points[pick(among, 0, half)]!.slice(half);
  return gapOf(crossed(ours), crossed(theirs), r.inflate);
}

const where = (r: LeadRow, test: (card: string) => boolean) => r.leads.map((_, i) => i).filter((i) => test(r.leads[i]!));
const trumpsOf = (r: LeadRow) => where(r, (c) => isTrump(c, r.trump));
const othersOf = (r: LeadRow) => where(r, (c) => !isTrump(c, r.trump));
const offAces = (r: LeadRow) => where(r, (c) => rankOf(c) === "A" && !isTrump(c, r.trump));
const jacks = (r: LeadRow) => where(r, (c) => rankOf(c) === "J" && isTrump(c, r.trump));
const lower = (r: LeadRow) => where(r, (c) => rankOf(c) !== "J" && isTrump(c, r.trump));
const hasRight = (r: LeadRow) => r.leads.includes(`J${suitLetter(r.trump)}`);
const onlyLeft = (r: LeadRow) => !hasRight(r) && jacks(r).length > 0;
const from = (leader: string, maker: string, bidRound: number) => (r: LeadRow) => r.leader === leader && r.maker === maker && r.round === bidRound;

const LEAD_GROUPS: Groups<LeadRow> = {
  "S1 opens after S3 ordered into the dealer's hand": from("S1", "S3", 1),
  "S1 opens after S3 named a suit in round 2": from("S1", "S3", 2),
  "S3 to S1's round-2 call (trump not led yet)": from("S3", "S1", 2),
  "S4 (dealer) to S2's order": from("S4", "S2", 1),
  "S2 to the dealer's pick-up": from("S2", "S4", 1),
  "one trump": (r) => r.trumps === 1,
  "two or more trump": (r) => r.trumps >= 2,
  "one trump, no off-suit ace": (r) => r.trumps === 1 && offAces(r).length === 0,
  "one trump, one off-suit ace": (r) => r.trumps === 1 && offAces(r).length === 1,
  "two or more trump, no off-suit ace": (r) => r.trumps >= 2 && offAces(r).length === 0,
  "two or more trump and an off-suit ace": (r) => r.trumps >= 2 && offAces(r).length > 0,
  "two off-suit aces": (r) => offAces(r).length >= 2,
  "holding the right": hasRight,
  "holding the left, not the right": onlyLeft,
  "one trump, the ace or king": (r) => r.trumps === 1 && ["A", "K"].includes(rankOf(r.leads[trumpsOf(r)[0]!]!)),
  "one trump, the ace or king, no off-suit ace": (r) => r.trumps === 1 && offAces(r).length === 0 && ["A", "K"].includes(rankOf(r.leads[trumpsOf(r)[0]!]!)),
  "S3 to S1's round-2 call with one trump": (r) => from("S3", "S1", 2)(r) && r.trumps === 1,
  "first trick": (r) => r.trick === 1,
  "second trick": (r) => r.trick === 2,
  "third or fourth trick": (r) => r.trick >= 3,
  "the Expert led trump": (r) => isTrump(r.expert, r.trump),
  "the Expert led something else": (r) => !isTrump(r.expert, r.trump),
};

const S3_GROUPS: Groups<LeadRow> = {
  "one trump": (r) => r.trumps === 1,
  "two or more trump": (r) => r.trumps >= 2,
  "an off-suit ace": (r) => offAces(r).length > 0,
  "no off-suit ace": (r) => offAces(r).length === 0,
  "holding the right": hasRight,
  "holding the left, not the right": onlyLeft,
  "no bower": (r) => jacks(r).length === 0,
};

// ---------- next with the jack ----------

interface NextRow extends Row {
  readonly hand: string;
  readonly upcard: string;
  readonly next: Suit;
  readonly nextCards: number;
  readonly handStrength: number;
  readonly otherStrength: number;
}
const nextAces = (r: NextRow) => r.hand.split(" ").filter((c) => rankOf(c) === "A" && !isTrump(c, r.next)).length;
const nextLeft = (r: NextRow) => r.hand.split(" ").filter((c) => rankOf(c) === "J" && isTrump(c, r.next)).length === 2;
const NEXT_GROUPS: Groups<NextRow> = {
  "the jack alone": (r) => r.nextCards === 1,
  "the jack alone, no off-suit ace": (r) => r.nextCards === 1 && nextAces(r) === 0,
  "the jack alone, one off-suit ace": (r) => r.nextCards === 1 && nextAces(r) === 1,
  "the jack alone, two or more off-suit aces": (r) => r.nextCards === 1 && nextAces(r) >= 2,
  "the jack and one more": (r) => r.nextCards === 2,
  "the jack and one more, no off-suit ace": (r) => r.nextCards === 2 && nextAces(r) === 0,
  "the jack and one more, an off-suit ace": (r) => r.nextCards === 2 && nextAces(r) > 0,
  "the jack and two or more": (r) => r.nextCards >= 3,
  "both bowers": nextLeft,
  "the other suit looks as good or better": (r) => r.otherStrength >= r.handStrength,
  "the other suit looks better by a point or more": (r) => r.otherStrength >= r.handStrength + 1,
};

// ---------- calling when they have nine ----------

interface NineRow extends Row {
  readonly place: string;
  readonly round: number;
  readonly handStrength: number;
  readonly upcard: string;
  readonly callEuchred: number;
}
const NINE_GROUPS: Groups<NineRow> = {
  "S1, round 1": (r) => r.place === "S1" && r.round === 1,
  "S2, round 1 (partner deals)": (r) => r.place === "S2" && r.round === 1,
  "S3, round 1": (r) => r.place === "S3" && r.round === 1,
  "S4, round 1 (picking up)": (r) => r.place === "S4" && r.round === 1,
  "round 2 (nearly all S1)": (r) => r.round === 2,
  "the weaker half (strength under 5.5)": (r) => r.handStrength < 5.5,
  "the stronger half (5.5 or more)": (r) => r.handStrength >= 5.5,
};
const dealsNext = (r: { place: string | number }) => ["S1", "S3", 1, 3].includes(r.place);
const callGap = (us: number, them: number) => (r: Row & { place: string | number }) => gapOf(r.points[1]!, r.points[0]!, r.inflate, winValue(us, them, dealsNext(r)));
const pointGap = (r: Row) => gapOf(r.points[1]!, r.points[0]!, r.inflate);

// ---------- how far the figures can be trusted ----------

/** The same positions measured twice: pairs by seed, the average of each and of the change. */
function paired<R extends Row>(base: readonly R[], again: readonly R[], gap: (r: R) => Gap, gapAgain = gap, places = 3) {
  const first = new Map(base.map((r) => [r.seed, r]));
  const both = again.filter((r) => first.has(r.seed)).map((r) => [gap(first.get(r.seed)!), gapAgain(r)] as const);
  if (both.length === 0) return null;
  const change = both.map(([x, y]) => y.mean - x.mean);
  return { positions: both.length, sweep: round(mean(both.map((p) => p[0].mean)), places), check: round(mean(both.map((p) => p[1].mean)), places), change: round(mean(change), places), changeError: round(errorOf(change), places) };
}

/** Rows for the same cards in the same position, before and after a change. */
function samePlace(before: readonly LeadRow[], after: readonly LeadRow[], gap: (r: LeadRow) => Gap) {
  const place = new Map(before.map((r) => [r.seed, JSON.stringify(r.position)]));
  return paired(before, after.filter((r) => place.get(r.seed) === JSON.stringify(r.position)), gap);
}

/** The shares worked out from the sweep's few deals against the shares seen on the same positions with many other deals. */
function shareCheck<R extends Row>(base: readonly R[], many: readonly R[], gap: (r: R) => Gap) {
  const wanted = new Set(many.map((r) => r.seed));
  const text = (s: ReturnType<typeof trueShares>) => `better ${s.better.percent}±${s.better.error}, worse ${s.worse.percent}±${s.worse.error}`;
  if (many.length === 0) return null;
  const few = base.filter((r) => wanted.has(r.seed)).map(gap);
  const lots = many.map(gap);
  const counted = (gs: Gap[]) => `better ${Math.round((100 * gs.filter((g) => g.mean > 0.05).length) / gs.length)}, worse ${Math.round((100 * gs.filter((g) => g.mean < -0.05).length) / gs.length)}`;
  return { positions: many.length, deals: many[0]!.points[0]!.length, fromTheSweep: text(trueShares(few, POINTS)), fromManyDeals: text(trueShares(lots, POINTS)), countedOnTheSweep: counted(few), countedOnManyDeals: counted(lots) };
}

const SHARES = "Shares are percent of held-out positions where the first option is truly better by more than 0.05 points (or 1 point of win chance), about equal, or worse by more than that. They are not a count of measured gaps: a position has about 100 deals, so the scatter from the deals is taken out first (deconvolution, scripts/lab/rulesStats.ts); ± is from resampling positions.";
const LIMITS = "Expert bots in every seat with lighter playouts, played for points, stick the dealer on. Errors are one standard error over positions. A gap under 0.05 points or 1 point of win chance is not a finding.";

export function rules({ dir }: { dir: string }): void {
  const lead = { a: read<LeadRow>(dir, "lead-a"), b: read<LeadRow>(dir, "lead-b") };
  const s3 = { a: read<LeadRow>(dir, "s3order-a"), b: read<LeadRow>(dir, "s3order-b") };
  const next = { a: read<NextRow>(dir, "next-a"), b: read<NextRow>(dir, "next-b") };
  const nine = { a: read<NineRow>(dir, "nine-a"), b: read<NineRow>(dir, "nine-b") };
  const trumpGap = (r: LeadRow) => bestAgainstBest(r, trumpsOf(r), othersOf(r));
  const named = (r: Row) => gapOf(r.points[1]!, r.points[0]!, r.inflate);
  const twoTrumps = (test: (r: LeadRow) => boolean) => ({ a: lead.a.concat(s3.a).filter((r) => test(r) && lower(r).length > 0), b: lead.b.concat(s3.b).filter((r) => test(r) && lower(r).length > 0) });
  const [right, left] = [twoTrumps(hasRight), twoTrumps(onlyLeft)];
  const jackLow = (r: LeadRow) => bestAgainstBest(r, jacks(r), lower(r));
  const aces = { a: lead.a.filter((r) => offAces(r).length > 0), b: lead.b.filter((r) => offAces(r).length > 0) };
  const bare = next.b.concat(next.a).filter((r) => r.nextCards === 1);
  save("rules.json", {
    about: "Players' rules of thumb tested on many random positions (scripts/lab/sweep.ts). lookedAt is the set the groups were chosen on, heldOut a second set on fresh seeds.",
    shares: SHARES,
    limits: LIMITS,
    seeds: { leadTrump: [seedsOf(lead.a), seedsOf(lead.b)], s3order: [seedsOf(s3.a), seedsOf(s3.b)], nextWithJack: [seedsOf(next.a), seedsOf(next.b)], callAtNine: [seedsOf(nine.a), seedsOf(nine.b)] },
    leadTrump: {
      about: "Partner named trump, no trump has been led, and you are on lead with a choice: the best trump lead minus the best other lead, in points. Spots come from hands bid and played by Expert bots.",
      ...table(lead.a, lead.b, trumpGap, LEAD_GROUPS),
    },
    leadTrumpAgainstAnOffAce: { about: "The same spots where you hold an off-suit ace: the best trump lead minus leading the ace.", ...table(aces.a, aces.b, (r) => bestAgainstBest(r, trumpsOf(r), offAces(r)), { "one trump": (r) => r.trumps === 1, "two or more trump": (r) => r.trumps >= 2 }) },
    s3order: { about: "S3 orders the upcard into the opposing dealer's hand and S1, holding a trump and something else, opens: trump minus the best other lead. A sweep of its own, as these are rare.", ...table(s3.a, s3.b, trumpGap, S3_GROUPS) },
    whichTrump: {
      about: "Leading trump to partner's call with a bower and a lower trump: the bower minus the best lower trump. Both sweeps of leads together.",
      "with the right": table(right.a, right.b, jackLow, {}).all,
      "with the left only": table(left.a, left.b, jackLow, {}).all,
    },
    nextWithJack: {
      about: "First to act in round 2 with the jack of the turned-down suit's colour: naming next minus passing, in points. Hands an Expert would have ordered up on in round 1 are left out; going alone is not tried.",
      ...table(next.a, next.b, named, NEXT_GROUPS),
      againstTheOtherSuit: { about: "Naming next minus naming your strongest other suit.", ...table(next.a, next.b, (r) => gapOf(r.points[1]!, r.points[2]!, r.inflate), NEXT_GROUPS) },
      theOtherSuitAgainstPassing: { about: "Only where next is the jack alone: naming your strongest other suit minus passing.", ...table(next.a.filter((r) => r.nextCards === 1), next.b.filter((r) => r.nextCards === 1), (r) => gapOf(r.points[2]!, r.points[0]!, r.inflate), {}) },
      euchredNamingTheBareJack: round(100 * mean(bare.map((r) => (r as unknown as { euchred: number }).euchred)), 1),
    },
    callAtNine: {
      about: "Bidding spots where an Expert passed a hand that isn't hopeless (strength within about 2.5 of its calling line): calling minus passing. In points, then in percentage points of the chance of winning, your score first.",
      points: table(nine.a, nine.b, pointGap, NINE_GROUPS),
      ...Object.fromEntries([[0, 0], [0, 9], [3, 9], [6, 9], [7, 9], [8, 9], [9, 9]].map(([us, them]) => [`${us}-${them}`, table(nine.a, nine.b, callGap(us!, them!), NINE_GROUPS, WIN, 2)])),
    },
    beforeTheDiscardWasRead: {
      about: "leadTrump and s3order were first played with the lab dealing a picked-up card's discard as any unseen card (lab-1); every figure above is from lab-2, which deals it as a dealer would throw it. The same seeds under both, both sets together: trump minus the best other lead. Spots differ a little, as the Experts that play the hands read the discard too.",
      ...Object.fromEntries(
        ([["leadTrump", "lead", [...lead.a, ...lead.b], ["S1 opens after S3 ordered into the dealer's hand", "S1 opens after S3 named a suit in round 2", "S4 (dealer) to S2's order", "S2 to the dealer's pick-up", "one trump", "two or more trump"]], ["s3order", "s3order", [...s3.a, ...s3.b], []]] as const).map(([label, file, now, groups]) => {
          const before = existsSync(`${dir}/old`) ? [...read<LeadRow>(`${dir}/old`, `${file}-a`), ...read<LeadRow>(`${dir}/old`, `${file}-b`)] : [];
          const at = (test: (r: LeadRow) => boolean) => ({ before: average(before.filter(test).map(trumpGap)), after: average(now.filter(test).map(trumpGap)) });
          return [label, { all: at(() => true), ...Object.fromEntries(groups.map((g) => [g, at(LEAD_GROUPS[g]!)])), onTheSameSpots: samePlace(before, now, trumpGap) }];
        }),
      ),
    },
    checks: {
      about: "The first positions of the held-out set again. manyDeals: on 600 other deals each. fullStrength: with the table's own bots in the playouts. playedToTheScore: everyone in the playouts plays to the score instead of for points (win chance).",
      manyDeals: {
        leadTrump: shareCheck(lead.b, read<LeadRow>(dir, "many-lead"), trumpGap),
        nextWithJack: shareCheck(next.b, read<NextRow>(dir, "many-next"), named),
        callAtNine: shareCheck(nine.b, read<NineRow>(dir, "many-nine"), pointGap),
      },
      fullStrength: {
        leadTrump: paired(lead.b, read<LeadRow>(dir, "full-lead"), trumpGap),
        nextWithJack: paired(next.b, read<NextRow>(dir, "full-next"), named),
        callAtNine: paired(nine.b, read<NineRow>(dir, "full-nine"), pointGap),
        "callAtNine, win chance at 6-9": paired(nine.b, read<NineRow>(dir, "full-nine"), callGap(6, 9), undefined, 2),
        "callAtNine, win chance at 9-9": paired(nine.b, read<NineRow>(dir, "full-nine"), callGap(9, 9), undefined, 2),
      },
      playedToTheScore: Object.fromEntries(
        ([["aware69", 6], ["aware89", 8], ["aware99", 9]] as const).map(([name, us]) => {
          const rows = read<NineRow>(dir, `${name}-nine`);
          return [`callAtNine at ${us}-9`, { all: paired(nine.b, rows, callGap(us, 9), undefined, 2), ...Object.fromEntries(Object.entries(NINE_GROUPS).slice(0, 5).map(([label, test]) => [label, paired(nine.b, rows.filter(test), callGap(us, 9), undefined, 2)])) }];
        }),
      ),
    },
  });
}

// ---------- donating ----------

interface DonationRow extends Row {
  readonly place: number;
  readonly hand: string;
  readonly upcard: string;
  readonly jackUp: boolean;
  readonly trumps: number;
  readonly stopper: boolean;
  readonly offAces: number;
  readonly round2: number;
  readonly orderEuchred: number;
  readonly passOppLoner: number;
}

const DONATION_GROUPS: Groups<DonationRow> = {
  "no stopper, no off-suit ace": (r) => !r.stopper && r.offAces === 0,
  "no stopper, no off-suit ace, no round-2 call (under 4)": (r) => !r.stopper && r.offAces === 0 && r.round2 < 4,
  "no stopper, one off-suit ace": (r) => !r.stopper && r.offAces === 1,
  "no stopper, two or more off-suit aces": (r) => !r.stopper && r.offAces >= 2,
  "a stopper, no off-suit ace": (r) => r.stopper && r.offAces === 0,
  "a stopper": (r) => r.stopper,
  "no trump": (r) => r.trumps === 0,
  "one trump, not a bower": (r) => r.trumps === 1 && !r.stopper,
  "no stopper, at most one ace, a fair round-2 call (strength 5 or more)": (r) => !r.stopper && r.offAces < 2 && r.round2 >= 5,
  "no stopper, at most one ace, no round-2 call (under 5)": (r) => !r.stopper && r.offAces < 2 && r.round2 < 5,
};
const SCORES = [[9, 6], [9, 7], [8, 6], [9, 5], [9, 0], [8, 7], [9, 8], [7, 7], [7, 2], [6, 6], [0, 0], [6, 9]] as const;

export function donationSweep({ dir, name = "donation-sweep.json" }: { dir: string; name?: string }): void {
  const out: Record<string, unknown> = {
    about: "Ordering the upcard to the opposing dealer on a hand that shouldn't call (strength under 5.5, where an Expert starts at about 7), against passing. All such hands are kept, whatever ordering turned out to cost. Win figures are donating minus passing, in percentage points of the chance of winning, your score first.",
    stopper: "A bower, or the ace or king of trump with another trump.",
    shares: SHARES,
    limits: LIMITS,
  };
  const sets: [string, string, string][] = [["S1, jack turned up", "don1jack-a", "don1jack-b"], ["S1, no jack turned up", "don1none-a", "don1none-b"], ["S3, jack turned up", "don3jack-a", "don3jack-b"], ["S3, no jack turned up", "don3none-a", "don3none-b"]];
  for (const [label, first, second] of sets) {
    const [a, b] = [read<DonationRow>(dir, first), read<DonationRow>(dir, second)];
    const all = [...a, ...b];
    if (all.length === 0) continue;
    // The S3 sweeps are one set each, split by odd and even seeds.
    const [x, y] = a.length && b.length ? [a, b] : [all.filter((r) => r.seed % 2 === 0), all.filter((r) => r.seed % 2 === 1)];
    const main = label.startsWith("S1");
    const grid = (rows: DonationRow[]) => Array.from({ length: 10 }, (_, us) => Array.from({ length: 10 }, (_x, them) => average(rows.map(callGap(us, them)), 1)));
    /** Scores where a group gains at least a point, by two standard errors, in both sets. */
    const helps = (test: (r: DonationRow) => boolean) => {
      const [ga, gb] = [grid(x.filter(test)), grid(y.filter(test))];
      const cells: string[] = [];
      ga.forEach((row, us) => row.forEach((c, them) => {
        const d = gb[us]![them]!;
        if ((c.mean + d.mean) / 2 >= 1 && c.mean > 2 * c.error && d.mean > 2 * d.error) cells.push(`${us}-${them}`);
      }));
      return cells;
    };
    out[label] = {
      seeds: [seedsOf(a), seedsOf(b)],
      euchredWhenDonating: round(100 * mean(all.map((r) => r.orderEuchred)), 1),
      loneSweepAfterPassing: round(100 * mean(all.map((r) => r.passOppLoner)), 1),
      points: table(x, y, pointGap, DONATION_GROUPS),
      ...(main
        ? {
            win: Object.fromEntries(SCORES.map(([us, them]) => [`${us}-${them}`, table(x, y, callGap(us, them), us >= 8 && them >= 5 && them < 8 ? DONATION_GROUPS : {}, WIN, 2)])),
            scoresWhereItGainsAPointInBothSets: Object.fromEntries(Object.entries({ all: () => true, ...DONATION_GROUPS }).map(([g, test]) => [g, helps(test).join(" ") || "none"])),
            winAtEveryScore: { about: "Rows: your points 0 to 9; columns: theirs. All hands, both sets.", grid: grid(all).map((row) => row.map((c) => c.mean).join(" ")), "no stopper, no off-suit ace": grid(all.filter(DONATION_GROUPS["no stopper, no off-suit ace"]!)).map((row) => row.map((c) => c.mean).join(" ")) },
          }
        : { win: Object.fromEntries(SCORES.slice(0, 4).map(([us, them]) => [`${us}-${them}`, table(x, y, callGap(us, them), Object.fromEntries(Object.entries(DONATION_GROUPS).slice(0, 6)), WIN, 2)])) }),
    };
  }
  const base = read<DonationRow>(dir, "don1jack-b");
  const plain = read<DonationRow>(dir, "don1none-b");
  const weak = DONATION_GROUPS["no stopper, no off-suit ace"]!;
  const aware = (rows: DonationRow[], file: string, us: number, them: number) => {
    const again = read<DonationRow>(dir, file);
    return { all: paired(rows, again, callGap(us, them), undefined, 2), "no stopper, no off-suit ace": paired(rows, again.filter(weak), callGap(us, them), undefined, 2) };
  };
  const full = read<DonationRow>(dir, "full-don1jack");
  out.checks = {
    afterTheDiscardWasRead: {
      about: "The first held-out hands played again, same seeds, once the lab dealt a dealer's hidden discard as a dealer would throw it (lab-2; the sweeps above are lab-1).",
      "jack up, points": paired(base, read<DonationRow>(dir, "recheck-don1jack"), pointGap),
      "jack up, win at 9-6": paired(base, read<DonationRow>(dir, "recheck-don1jack"), callGap(9, 6), undefined, 2),
      "no jack up, points": paired(plain, read<DonationRow>(dir, "recheck-don1none"), pointGap),
      "no jack up, win at 9-6": paired(plain, read<DonationRow>(dir, "recheck-don1none"), callGap(9, 6), undefined, 2),
    },
    manyDeals: shareCheck(base, read<DonationRow>(dir, "many-don1jack"), pointGap),
    fullStrength: { points: paired(base, full, pointGap), "win at 9-6": paired(base, full, callGap(9, 6), undefined, 2), "win at 9-7": paired(base, full, callGap(9, 7), undefined, 2) },
    playedToTheScore: { "9-6, jack up": aware(base, "aware96-don1jack", 9, 6), "9-7, jack up": aware(base, "aware97-don1jack", 9, 7), "8-6, jack up": aware(base, "aware86-don1jack", 8, 6), "9-6, no jack up": aware(plain, "aware96-don1none", 9, 6) },
  };
  save(name, out);
}
