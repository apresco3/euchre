import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { EQUITY_SCALE, type EquityName, equityTable, winProbability, winProbabilityError } from "../../src/lab/equity";
import { EQUITY_DATA } from "../../src/lab/equityTable";

/**
 * Gathers what the long runs wrote into the small files kept under
 * scripts/lab/results/ (the playouts themselves are not kept in the
 * repository; the seeds are, so any of it can be played again).
 *
 *   node scripts/lab/run.mjs scripts/lab/report.ts equity forced=<dir>
 *   node scripts/lab/run.mjs scripts/lab/report.ts calibration dir=<dir>
 *
 * The sweeps over many positions are read by scripts/lab/rules.ts.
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
