// Adds up RESULT lines from shards of `RUN=duel` or `RUN=matches` (one JSON object per line on stdin).
import { readFileSync } from "node:fs";

const rows = readFileSync(0, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
if (rows.length === 0) {
  console.log("no results");
  process.exit(1);
}
if (rows[0].counts) {
  // Play-model counts: add up and print the table of shares.
  const all = {};
  for (const r of rows) for (const [key, row] of Object.entries(r.counts)) for (const [kind, n] of Object.entries(row)) ((all[key] ??= {})[kind] = (all[key][kind] ?? 0) + n);
  for (const key of Object.keys(all).sort()) {
    const row = all[key];
    const total = Object.values(row).reduce((a, b) => a + b, 0);
    if (total < 30) continue;
    const kinds = Object.keys(row).sort();
    // Half a play is added to each kind seen, so nothing counted reads as certain.
    const shares = kinds.map((k) => `${k}: ${((row[k] + 0.5) / (total + 0.5 * kinds.length)).toFixed(3)}`).join(", ");
    console.log(`  "${key}": { ${shares} }, // ${total}`);
  }
  process.exit(0);
}
const t = {};
for (const r of rows) for (const [k, v] of Object.entries(r)) t[k] = typeof v === "number" ? (t[k] ?? 0) + v : v;
const pct = (x, d) => (d ? `${((100 * x) / d).toFixed(1)}%` : "-");
if (t.games !== undefined) {
  // Matches: pairs of games on the same cards. The error bar on the win rate comes from the pairs.
  const p = t.wins / t.games;
  const pairVar = Math.max(0, t.pairSquares / t.pairs - (t.wins / t.pairs) ** 2) / 4;
  const se = Math.sqrt(pairVar / t.pairs);
  const mean = t.points / t.hands;
  const m = t.pairPoints / t.pairs;
  const seHand = Math.sqrt(Math.max(0, t.pairPointSquares / t.pairs - m * m) / t.pairs) / (t.hands / t.pairs);
  console.log(
    `${t.a} vs ${t.b}: won ${t.wins}/${t.games} = ${(100 * p).toFixed(1)}% ± ${(100 * se).toFixed(1)}; ${mean.toFixed(3)} ± ${seHand.toFixed(3)} points/hand over ${t.hands} hands; ` +
      `${t.a} euchred ${pct(t.euchred, t.calls)} of its calls, loners ${t.lonerMarches}/${t.loners} swept; ${t.seconds}s of cpu`,
  );
} else {
  const mean = t.sum / t.n;
  const se = Math.sqrt(Math.max(0, t.squares / t.n - mean * mean) / t.n);
  console.log(
    `${t.a} vs ${t.b}: ${mean >= 0 ? "+" : ""}${mean.toFixed(4)} ± ${se.toFixed(4)} points/hand for ${t.a} over ${t.n} deals played both ways (${pct(t.differ, t.n)} differed); ` +
      `${t.a} called ${t.aCalls} euchred ${pct(t.aEuchred, t.aCalls)} loners ${t.aLoners}; ${t.b} called ${t.bCalls} euchred ${pct(t.bEuchred, t.bCalls)} loners ${t.bLoners}; ` +
      `${(t.playMs / t.playMoves).toFixed(1)} ms per card played (both bots, forced cards included); ${t.seconds}s of cpu`,
  );
}
