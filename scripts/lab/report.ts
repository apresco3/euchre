import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { EQUITY_SCALE, type EquityName, equityTable, winProbability, winProbabilityError } from "../../src/lab/equity";
import { EQUITY_DATA } from "../../src/lab/equityTable";

/**
 * Gathers what the long runs wrote into the small files kept under
 * scripts/lab/results/ (the playouts themselves are not kept in the
 * repository; the seeds are, so any of it can be played again).
 *
 *   node scripts/lab/run.mjs scripts/lab/report.ts equity forced=<dir>
 *   node scripts/lab/run.mjs scripts/lab/report.ts donationSweep dir=<dir>
 *   node scripts/lab/run.mjs scripts/lab/report.ts rules dir=<dir>
 *   node scripts/lab/run.mjs scripts/lab/report.ts calibration dir=<dir>
 */

const RESULTS = "scripts/lab/results";
const pct = (x: number, places = 1) => Math.round(x * 100 * 10 ** places) / 10 ** places;
const round = (x: number, places = 3) => Math.round(x * 10 ** places) / 10 ** places;
const lines = (dir: string, pattern: RegExp): Record<string, unknown>[] =>
  readdirSync(dir)
    .filter((n) => pattern.test(n))
    .sort()
    .flatMap((n) => readFileSync(`${dir}/${n}`, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>));
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);
const errorOf = (xs: number[]) => {
  const m = mean(xs);
  return xs.length > 1 ? Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / (xs.length - 1) / xs.length) : 0;
};
const save = (name: string, value: unknown) => {
  writeFileSync(`${RESULTS}/${name}`, JSON.stringify(value, null, 1) + "\n");
  console.log(`-> ${RESULTS}/${name}`);
};

/** The equity table's main figures, how Expert bots' hands end by caller, and the table against matches played from forced scores. */
export function equity({ forced }: { forced?: string }): void {
  const kept = JSON.parse(readFileSync("scripts/lab/data/equity-counts.json", "utf8")) as Record<string, { hands: number; counts: Record<string, number> }>;
  const out: Record<string, unknown> = { about: "Chances are in percent for the side named, before a hand is dealt; ± is one standard error from the number of hands behind the table." };
  for (const name of Object.keys(EQUITY_DATA.tables) as EquityName[]) {
    const table = equityTable(name);
    const cell = (us: number, them: number, weDeal: boolean) => ({ win: pct(winProbability(table, us, them, weDeal), 2), error: pct(winProbabilityError(table, us, them, weDeal), 2) });
    const scores = [[0, 0], [9, 9], [8, 8], [6, 6], [9, 6], [9, 7], [8, 6], [9, 5], [9, 8], [7, 2], [6, 4], [3, 1], [1, 0], [4, 4], [5, 5], [7, 7]] as const;
    out[name] = {
      hands: (EQUITY_DATA.tables[name] as { hands: number }).hands,
      leaderDealing: Object.fromEntries(scores.map(([a, b]) => [`${a}-${b}`, cell(a, b, true)])),
      leaderNotDealing: Object.fromEntries(scores.map(([a, b]) => [`${a}-${b}`, cell(a, b, false)])),
      // What one more point is worth near the middle of a game: the average rise in the chance of winning from x–y to x+1–y, over scores 2 to 7.
      pointWorth: pct(mean([2, 3, 4, 5, 6, 7].flatMap((x) => [2, 3, 4, 5, 6, 7].flatMap((y) => [true, false].map((d) => winProbability(table, x + 1, y, d) - winProbability(table, x, y, d))))), 2),
      dealing: (EQUITY_DATA.tables[name] as { dealing: number[] }).dealing.map((n) => n / (EQUITY_SCALE / 100)),
    };
  }
  // How hands end, by who called.
  for (const name of ["blind", "noStick"]) {
    const k = kept[name];
    if (!k) continue;
    const places = [0, 1, 2, 3].map((place) => {
      const of = (test: (key: string) => boolean) => Object.entries(k.counts).filter(([key]) => key[0] === String(place) && test(key)).reduce((n, [, c]) => n + c, 0);
      const calls = of(() => true);
      const alone = of((key) => key[2] === "1");
      return {
        place: `S${place + 1}`,
        callsShareOfHands: pct(calls / k.hands),
        round1: pct(of((key) => key[1] === "1") / k.hands),
        round2: pct(of((key) => key[1] === "2") / k.hands),
        made: pct(of((key) => key[3] !== "0") / calls),
        euchred: pct(of((key) => key[3] === "0") / calls),
        march: pct(of((key) => key[3] === "2" && key[2] === "0") / calls),
        aloneShareOfCalls: pct(alone / calls),
        loneSweepsOfLoneCalls: pct(of((key) => key[2] === "1" && key[3] === "2") / Math.max(1, alone)),
        loneSweepsShareOfHands: pct(of((key) => key[2] === "1" && key[3] === "2") / k.hands, 2),
      };
    });
    const all = (test: (key: string) => boolean) => Object.entries(k.counts).filter(([key]) => test(key)).reduce((n, [, c]) => n + c, 0);
    (out[name] as Record<string, unknown>).byCaller = places;
    (out[name] as Record<string, unknown>).thrownIn = pct((k.counts.thrown ?? 0) / k.hands, 2);
    (out[name] as Record<string, unknown>).loneSweeps = {
      dealingSide: pct(all((key) => (key[0] === "1" || key[0] === "3") && key[2] === "1" && key[3] === "2") / k.hands, 2),
      otherSide: pct(all((key) => (key[0] === "0" || key[0] === "2") && key[2] === "1" && key[3] === "2") / k.hands, 2),
    };
    const jackHands = all((key) => key[4] === "j");
    if (jackHands > 0) {
      (out[name] as Record<string, unknown>).loneSweepsJackUp = {
        hands: jackHands,
        dealingSide: pct(all((key) => key[4] === "j" && (key[0] === "1" || key[0] === "3") && key[2] === "1" && key[3] === "2") / jackHands, 2),
        otherSide: pct(all((key) => key[4] === "j" && (key[0] === "0" || key[0] === "2") && key[2] === "1" && key[3] === "2") / jackHands, 2),
      };
    }
  }
  if (forced && existsSync(forced)) {
    const table = equityTable("blind");
    const cells = new Map<string, { games: number; wins: number; hands: number }>();
    for (const row of lines(forced, /^f-.*\.json$/) as unknown as { dealer: number; other: number; seeds: number; wins: number; hands: number }[]) {
      const key = `${row.dealer}-${row.other}`;
      const c = cells.get(key) ?? { games: 0, wins: 0, hands: 0 };
      cells.set(key, { games: c.games + row.seeds, wins: c.wins + row.wins, hands: c.hands + row.hands });
    }
    out.matchesFromForcedScores = {
      about: "Expert bots playing games out from a score (the dealing side's points first): the dealing side's share of wins with a 95% interval, beside the table's figure. z is the gap in standard errors (of the matches and the table together).",
      rows: [...cells.entries()].map(([key, c]) => {
        const [dealer, other] = key.split("-").map(Number) as [number, number];
        const p = c.wins / c.games;
        const se = Math.sqrt((p * (1 - p)) / c.games);
        const predicted = winProbability(table, dealer, other, true);
        return { dealingSide: dealer, otherSide: other, games: c.games, played: pct(p), low: pct(p - 1.96 * se), high: pct(p + 1.96 * se), table: pct(predicted), z: round((p - predicted) / Math.hypot(se, winProbabilityError(table, dealer, other, true)), 2) };
      }),
    };
  }
  save("equity.json", out);
}

interface DonationRow {
  seed: number;
  place: number;
  hand: string;
  upcard: string;
  jackUp: boolean;
  trumps: number;
  stopper: boolean;
  offAces: number;
  round2: number;
  deals: number;
  cost: number;
  costError: number;
  orderEuchred: number;
  passOppLoner: number;
  passScores: number;
  gap: { mean: number[][]; error: number[][] };
}

/**
 * Donating over many hands: where ordering the upcard to the opposing
 * dealer on a hand that loses points by it raises the chance of winning.
 * A hand counts as a donation when ordering costs at least 0.2 points.
 */
export function donationSweep({ dir, name = "donation-sweep.json" }: { dir: string; name?: string }): void {
  const rows = (lines(dir, /\.jsonl$/) as unknown as DonationRow[]).filter((r) => r.cost <= -0.2);
  const SCORES = [[9, 6], [9, 7], [8, 6], [9, 5], [9, 8], [8, 7], [7, 7], [7, 2], [6, 6], [4, 4], [3, 1], [1, 0], [0, 0], [6, 9], [0, 9]] as const;
  const summary = (group: DonationRow[]) => ({
    hands: group.length,
    pointsCost: round(mean(group.map((r) => r.cost))),
    pointsCostError: round(errorOf(group.map((r) => r.cost))),
    euchredWhenOrdering: pct(mean(group.map((r) => r.orderEuchred))),
    oppLoneSweepAfterPass: pct(mean(group.map((r) => r.passOppLoner)), 2),
    // Change in the chance of winning from donating, in percentage points, averaged over the hands; ± is one standard error of that average.
    winChange: Object.fromEntries(SCORES.map(([us, them]) => [`${us}-${them}`, { mean: round(mean(group.map((r) => r.gap.mean[us]![them]! / 100)), 2), error: round(errorOf(group.map((r) => r.gap.mean[us]![them]! / 100)), 2) }])),
    // Scores (yours first) at which the average hand of the group gains at least two standard errors.
    scoresWhereItHelps: allScores().filter(([us, them]) => {
      const xs = group.map((r) => r.gap.mean[us]![them]! / 100);
      return mean(xs) - 2 * errorOf(xs) > 0;
    }).map(([us, them]) => `${us}-${them}`),
  });
  const groups: Record<string, (r: DonationRow) => boolean> = {
    "S1, jack up": (r) => r.place === 1 && r.jackUp,
    "S1, no jack up": (r) => r.place === 1 && !r.jackUp,
    "S3, jack up": (r) => r.place === 3 && r.jackUp,
    "S3, no jack up": (r) => r.place === 3 && !r.jackUp,
    "S1, jack up, no trump in hand": (r) => r.place === 1 && r.jackUp && r.trumps === 0,
    "S1, jack up, one trump, no stopper": (r) => r.place === 1 && r.jackUp && r.trumps === 1 && !r.stopper,
    "S1, jack up, a stopper": (r) => r.place === 1 && r.jackUp && r.stopper,
    "S1, jack up, an off-suit ace": (r) => r.place === 1 && r.jackUp && r.offAces > 0,
    "S1, jack up, no off-suit ace": (r) => r.place === 1 && r.jackUp && r.offAces === 0,
    "S1, jack up, a fair round-2 call (strength 5 or more)": (r) => r.place === 1 && r.jackUp && r.round2 >= 5,
    "S1, jack up, no round-2 call (under 4)": (r) => r.place === 1 && r.jackUp && r.round2 < 4,
    "S1, no jack up, no stopper, no off-suit ace": (r) => r.place === 1 && !r.jackUp && !r.stopper && r.offAces === 0,
    "S1, no jack up, a stopper or an off-suit ace": (r) => r.place === 1 && !r.jackUp && (r.stopper || r.offAces > 0),
  };
  // Single hands that seem to gain away from the usual scores, with no jack up: candidates only, each on few deals.
  const usual = new Set(["9-6", "9-7", "8-6"]);
  const odd = rows
    .filter((r) => r.place === 1 && !r.jackUp)
    .flatMap((r) => allScores().filter(([us, them]) => !usual.has(`${us}-${them}`) && r.gap.mean[us]![them]! - 2.5 * r.gap.error[us]![them]! > 0).map(([us, them]) => ({ seed: r.seed, hand: r.hand, upcard: r.upcard, score: `${us}-${them}`, gain: r.gap.mean[us]![them]! / 100, error: r.gap.error[us]![them]! / 100, deals: r.deals })));
  save(name, {
    about: "First-round hands with the opponents dealing on which ordering up loses at least 0.2 points a hand ('donations'), by group. winChange is donating minus passing in percentage points of the chance of winning, your side's score first. Play inside the hand is for points at every score.",
    groups: Object.fromEntries(Object.entries(groups).map(([label, test]) => [label, summary(rows.filter(test))])),
    noJackGainsAwayFromTheUsualScores: { tested: rows.filter((r) => r.place === 1 && !r.jackUp).length * 97, found: odd.length, note: "Each is one hand on few deals, flagged at 2.5 standard errors; about 0.6% of the cells tested would be flagged by chance alone.", list: odd.slice(0, 40) },
  });
}

function allScores(): [number, number][] {
  const out: [number, number][] = [];
  for (let us = 0; us < 10; us++) for (let them = 0; them < 10; them++) out.push([us, them]);
  return out;
}

/** The players' rules of thumb, over the positions the sweeps found. */
export function rules({ dir }: { dir: string }): void {
  const out: Record<string, unknown> = {};
  type Lead = { leader: string; maker: string; round: number; trick: number; trumps: number; bower: boolean; gain: number; error: number };
  const leads = lines(dir, /^lead-.*\.jsonl$/) as unknown as Lead[];
  const leadSummary = (group: Lead[]) => ({
    positions: group.length,
    // Points gained by the best trump lead over the best other lead, averaged; and how often each is clearly better (two standard errors) in a single position.
    gain: round(mean(group.map((r) => r.gain))),
    gainError: round(errorOf(group.map((r) => r.gain))),
    trumpClearlyBetter: pct(group.filter((r) => r.gain - 2 * r.error > 0).length / Math.max(1, group.length)),
    otherClearlyBetter: pct(group.filter((r) => r.gain + 2 * r.error < 0).length / Math.max(1, group.length)),
  });
  out.leadTrumpToPartnersCall = {
    about: "The maker's partner on lead, no trump led yet, holding a trump and something else. gain is the best trump lead minus the best other lead, in points.",
    all: leadSummary(leads),
    "opening lead": leadSummary(leads.filter((r) => r.trick === 1)),
    "after the first trick": leadSummary(leads.filter((r) => r.trick > 1)),
    "holding a bower": leadSummary(leads.filter((r) => r.bower)),
    "no bower": leadSummary(leads.filter((r) => !r.bower)),
    "one trump": leadSummary(leads.filter((r) => r.trumps === 1)),
    "two or more trump": leadSummary(leads.filter((r) => r.trumps >= 2)),
    "S1 leading to S3's order into the dealer": leadSummary(leads.filter((r) => r.leader === "S1" && r.maker === "S3" && r.round === 1 && r.trick === 1)),
    "S1 leading to S3's round-2 call": leadSummary(leads.filter((r) => r.leader === "S1" && r.maker === "S3" && r.round === 2 && r.trick === 1)),
    "dealer's side called": leadSummary(leads.filter((r) => r.maker === "S2" || r.maker === "S4")),
  };
  type Next = { nextCards: number; strength: number; gain: number; error: number; euchred: number };
  const nexts = lines(dir, /^next-.*\.jsonl$/) as unknown as Next[];
  const nextSummary = (group: Next[]) => ({
    hands: group.length,
    gain: round(mean(group.map((r) => r.gain))),
    gainError: round(errorOf(group.map((r) => r.gain))),
    euchred: pct(mean(group.map((r) => r.euchred))),
    callClearlyBetter: pct(group.filter((r) => r.gain - 2 * r.error > 0).length / Math.max(1, group.length)),
    passClearlyBetter: pct(group.filter((r) => r.gain + 2 * r.error < 0).length / Math.max(1, group.length)),
  });
  out.nextWithTheJack = {
    about: "First to act in round 2 holding the jack of the turned-down suit's colour (the would-be right bower of next). gain is naming next minus passing, in points.",
    all: nextSummary(nexts),
    "the jack alone": nextSummary(nexts.filter((r) => r.nextCards === 1)),
    "the jack and one more": nextSummary(nexts.filter((r) => r.nextCards === 2)),
    "the jack and two or more": nextSummary(nexts.filter((r) => r.nextCards >= 3)),
  };
  type Nine = { place: string; round: number; points: number; atNine: number[]; atNineError: number[]; level: number };
  const nines = lines(dir, /^nine-.*\.jsonl$/) as unknown as Nine[];
  const nineSummary = (group: Nine[]) => ({
    positions: group.length,
    pointsForCalling: round(mean(group.map((r) => r.points))),
    pointsError: round(errorOf(group.map((r) => r.points))),
    winChangeAtLevelScore: round(mean(group.map((r) => r.level / 100)), 2),
    // Calling minus passing in percentage points of the chance of winning when the other side has 9, by your own score.
    winChangeWhenTheyHaveNine: [0, 3, 6, 8, 9].map((us) => ({ yourScore: us, mean: round(mean(group.map((r) => r.atNine[us]! / 100)), 2), error: round(errorOf(group.map((r) => r.atNine[us]! / 100)), 2), callBetterShare: pct(group.filter((r) => r.atNine[us]! > 0).length / Math.max(1, group.length)) })),
  });
  out.callAnythingWhenTheyHaveNine = {
    about: "Bidding spots where an Expert passed a hand that is not hopeless: the hand's best call against the pass. The playouts are for points at every score.",
    all: nineSummary(nines),
    "round 1": nineSummary(nines.filter((r) => r.round === 1)),
    "round 2": nineSummary(nines.filter((r) => r.round === 2)),
    "dealer's side (S2, S4)": nineSummary(nines.filter((r) => r.place === "S2" || r.place === "S4")),
    "other side (S1, S3)": nineSummary(nines.filter((r) => r.place === "S1" || r.place === "S3")),
  };
  save("rules.json", out);
}

/** The lab's call-versus-pass values against playouts by the table's bots on deals that really fit the bidding. */
export function calibration({ dir }: { dir: string }): void {
  type Row = { place: string; round: number; bidsBefore: number; lab: number; labError: number; labKept: number; played: number; playedError: number; playedKept: number; z: number };
  const rows = lines(dir, /^cal-.*\.jsonl$/) as unknown as Row[];
  const summary = (group: Row[]) => ({
    spots: group.length,
    meanAbsoluteGap: round(mean(group.map((r) => Math.abs(r.lab - r.played)))),
    // What chance alone would give for that, from the two errors.
    expectedFromNoise: round(mean(group.map((r) => Math.hypot(r.labError, r.playedError) * Math.sqrt(2 / Math.PI)))),
    meanSignedGap: round(mean(group.map((r) => r.lab - r.played))),
    signedGapError: round(errorOf(group.map((r) => r.lab - r.played))),
    rootMeanSquareZ: round(Math.sqrt(mean(group.map((r) => r.z * r.z))), 2),
    keptShareLab: pct(mean(group.map((r) => r.labKept))),
    keptSharePlayed: pct(mean(group.map((r) => r.playedKept))),
  });
  save("calibration.json", {
    about: "lab is the lab's value of calling minus passing (lighter playouts); played is the same from deals on which Expert bots really made the bids so far, each option then played out by the table's bots. Points per hand.",
    all: summary(rows),
    "round 1": summary(rows.filter((r) => r.round === 1)),
    "round 2": summary(rows.filter((r) => r.round === 2)),
    "one or two bids before": summary(rows.filter((r) => r.bidsBefore <= 2)),
    "three or more bids before": summary(rows.filter((r) => r.bidsBefore >= 3)),
    rows,
  });
}
