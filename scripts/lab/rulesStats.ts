import { type EquityTable, equityTable, winAfter } from "../../src/lab/equity";

/** Statistics for the sweeps over many positions (scripts/lab/sweep.ts, read by scripts/lab/rules.ts). */

export const mean = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);
/** Standard error of the average over positions: it takes in both the luck of the deals and how much positions differ. */
export const errorOf = (xs: readonly number[]) => {
  const m = mean(xs);
  return xs.length > 1 ? Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / (xs.length - 1) / xs.length) : 0;
};
export const round = (x: number, places = 3) => Math.round(x * 10 ** places) / 10 ** places;

/** One position's gap between two options, known only from some deals. */
export interface Gap {
  readonly mean: number;
  readonly error: number;
}

/** The gap in some value of the hand's points, deal by deal, from the digits a sweep keeps (points + 4). */
export function gapOf(first: string, second: string, inflate: number, value: (points: number) => number = (p) => p): Gap {
  const v = Array.from({ length: 9 }, (_, i) => value(i - 4));
  let sum = 0;
  let squares = 0;
  const n = first.length;
  for (let i = 0; i < n; i++) {
    const d = v[first.charCodeAt(i) - 48]! - v[second.charCodeAt(i) - 48]!;
    sum += d;
    squares += d * d;
  }
  const m = sum / n;
  return { mean: m, error: Math.sqrt(Math.max(0, squares - n * m * m) / (n - 1) / n) * inflate };
}

const blind = (): EquityTable => equityTable("blind");
/** What a hand's points are worth in percent of winning from `us`–`them`; `weDealNext` for the side of S1 and S3. */
export const winValue = (us: number, them: number, weDealNext: boolean, table = blind()) => (points: number) => 100 * winAfter(table, us, them, points, weDealNext);

/**
 * How many positions truly have a gap above a line, within it, and below
 * minus it. Counting the measured gaps would not do: with about 100 deals a
 * position's gap is known to ±0.15 or so, which scatters positions over the
 * line both ways. Instead the spread of the true gaps is worked out that
 * best explains the measured ones, each with its own error (deconvolution:
 * a mixture of narrow normal curves on a fixed grid, weights by
 * expectation-maximisation), and the shares are read off that. The error is
 * from doing it again on positions drawn with replacement.
 */
export function trueShares(gaps: readonly Gap[], { line = 0.05, reach = 3, resamples = 24 } = {}): Shares {
  // The curves are narrower than the line, or their own width would put positions over it.
  const width = line / 2;
  const [low, high] = [Math.max(-reach, Math.min(...gaps.map((g) => g.mean))), Math.min(reach, Math.max(...gaps.map((g) => g.mean)))];
  const centres: number[] = [];
  for (let k = Math.floor(low / line); k <= Math.ceil(high / line); k++) centres.push(k * line);
  const fit = (sample: readonly Gap[]) => {
    const like = sample.map((g) => {
      const sd = Math.hypot(width, g.error);
      return centres.map((c) => Math.exp(-0.5 * ((g.mean - c) / sd) ** 2) / sd + 1e-12);
    });
    let w = centres.map(() => 1 / centres.length);
    for (let k = 0; k < 300; k++) {
      const next = centres.map(() => 0);
      for (const l of like) {
        let total = 0;
        for (let j = 0; j < w.length; j++) total += w[j]! * l[j]!;
        for (let j = 0; j < w.length; j++) next[j]! += (w[j]! * l[j]!) / total;
      }
      w = next.map((x) => x / sample.length);
    }
    const above = (x: number) => w.reduce((a, wj, j) => a + wj * (1 - normal((x - centres[j]!) / width)), 0);
    return [above(line), above(0), 1 - above(-line)] as const;
  };
  const [better, over, worse] = fit(gaps);
  const rng = lcg(gaps.length);
  const again = Array.from({ length: resamples }, () => fit(gaps.map(() => gaps[Math.floor(rng() * gaps.length)]!)));
  const spread = (k: 0 | 1 | 2) => {
    const xs = again.map((r) => r[k]);
    return Math.sqrt(mean(xs.map((x) => (x - mean(xs)) ** 2)));
  };
  const share = (x: number, k: 0 | 1 | 2) => ({ percent: round(100 * x, 0), error: round(100 * spread(k), 1) });
  return { better: share(better, 0), betterAtAll: share(over, 1), worse: share(worse, 2) };
}

export interface Shares {
  /** Percent of positions where the first option is better by more than the line, better by anything, and worse by more than the line. */
  readonly better: { readonly percent: number; readonly error: number };
  readonly betterAtAll: { readonly percent: number; readonly error: number };
  readonly worse: { readonly percent: number; readonly error: number };
}

function lcg(seed: number): () => number {
  let a = (seed * 2654435761 + 12345) >>> 0;
  return () => {
    a = (Math.imul(a, 1664525) + 1013904223) >>> 0;
    return a / 4294967296;
  };
}

/** The normal curve's share below z (Abramowitz and Stegun 26.2.17). */
function normal(z: number): number {
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const tail = Math.exp((-z * z) / 2) * 0.3989422804 * t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return z > 0 ? 1 - tail : tail;
}
