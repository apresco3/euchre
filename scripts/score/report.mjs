// Reads the lines scripts/score/games.ts writes and says what counting the match score did to the grades:
//
//   node scripts/score/report.mjs /tmp/rules-*.jsonl /tmp/expert-*.jsonl [top=10] [scale=0.24] [power=1.5]
//
// Prints, by player: accuracy before and after, the grades that changed and at which scores, the biggest
// changes, what other ways of turning win chance into points would have given on the same deals, and the
// time the two reviews took.
import { readFileSync } from "node:fs";

const files = process.argv.slice(2).filter((a) => !a.includes("=") || a.includes("/"));
const args = Object.fromEntries(process.argv.slice(2).filter((a) => a.includes("=") && !a.includes("/")).map((a) => a.split("=")));
const TOP = Number(args.top ?? 10);
const SCALE = Number(args.scale ?? 0.24);
const POWER = Number(args.power ?? 1.5);
const rows = files.flatMap((f) => readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)));
const games = rows.filter((r) => r.game);
const moves = rows.filter((r) => !r.game);

const LINES = [0.03, 0.12, 0.3, 0.6];
const NAMES = ["best", "good", "inaccuracy", "mistake", "blunder"];
const step = (loss) => LINES.filter((t) => loss >= t).length;
const stepOf = (grade) => (grade === "great" ? 0 : NAMES.indexOf(grade));
const accuracy = (mean, scale = SCALE, power = POWER) => 100 * Math.exp(-Math.pow(Math.max(0, mean) / scale, power));
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const sd = (xs) => (xs.length > 1 ? Math.sqrt(xs.reduce((a, x) => a + (x - mean(xs)) ** 2, 0) / (xs.length - 1)) : 0);
const f = (n, d = 2) => n.toFixed(d);

const players = [...new Set(games.map((g) => g.who))];
console.log(`${games.length} games, ${moves.length} decisions with a choice\n`);

console.log("Accuracy (the curve given: scale " + SCALE + ", power " + POWER + ")");
for (const who of players) {
  const mine = moves.filter((m) => m.who === who);
  const g = games.filter((x) => x.who === who);
  const perGame = (key) => g.map((x) => accuracy(mean(mine.filter((m) => m.seed === x.seed).map((m) => m[key].loss))));
  const before = mean(mine.map((m) => m.old.loss));
  const after = mean(mine.map((m) => m.now.loss));
  const [a, b] = [perGame("old"), perGame("now")];
  console.log(
    `  ${who.padEnd(7)} ${g.length} games, ${mine.length} decisions: points given up per decision ${f(before, 4)} -> ${f(after, 4)}; accuracy of the pooled mean ${f(accuracy(before), 1)} -> ${f(accuracy(after), 1)}; ` +
      `per game ${f(mean(a), 1)} ±${f(sd(a), 1)} -> ${f(mean(b), 1)} ±${f(sd(b), 1)} (range ${f(Math.min(...b), 0)} to ${f(Math.max(...b), 0)}); a game moved by ${f(mean(a.map((x, i) => Math.abs(x - b[i]))), 1)} on average, ${f(Math.max(...a.map((x, i) => Math.abs(x - b[i]))), 1)} at most`,
  );
}

console.log("\nGrades, before -> after (rows before, columns after)");
const matrix = NAMES.map(() => NAMES.map(() => 0));
for (const m of moves) matrix[stepOf(m.old.grade)][stepOf(m.now.grade)]++;
console.log("  " + "".padEnd(11) + NAMES.map((n) => n.slice(0, 6).padStart(8)).join(""));
matrix.forEach((r, i) => console.log("  " + NAMES[i].padEnd(11) + r.map((n) => String(n).padStart(8)).join("")));
const changed = moves.filter((m) => stepOf(m.old.grade) !== stepOf(m.now.grade));
const flag = (m, key) => stepOf(m[key].grade) >= 2;
console.log(`  ${changed.length} of ${moves.length} grades changed (${f((100 * changed.length) / moves.length, 1)}%); ${changed.filter((m) => flag(m, "old") !== flag(m, "now")).length} across the line between Good and Inaccuracy; ${changed.filter((m) => Math.abs(stepOf(m.old.grade) - stepOf(m.now.grade)) >= 2).length} by two grades or more`);
const bestMoved = moves.filter((m) => m.old.best !== m.now.best);
console.log(`  the recommended move changed on ${bestMoved.length}; the score changed the answer (as the review says it) on ${moves.filter((m) => m.now.matters === "answer").length} and the size on ${moves.filter((m) => m.now.matters === "size").length}`);

console.log("\nWhere the grades changed: by what a point is worth at the score");
const bands = [[0, 0.03, "under 3% (all but decided)"], [0.03, 0.07, "3-7%"], [0.07, 0.11, "7-11%"], [0.11, 0.2, "11-20%"], [0.2, 1, "over 20% (9-8, 9-9)"]];
for (const [lo, hi, label] of bands) {
  const here = moves.filter((m) => m.now.point >= lo && m.now.point < hi);
  if (!here.length) continue;
  const ch = here.filter((m) => stepOf(m.old.grade) !== stepOf(m.now.grade));
  console.log(`  ${label.padEnd(28)} ${String(here.length).padStart(5)} decisions, ${String(ch.length).padStart(3)} changed (${f((100 * ch.length) / here.length, 1)}%), mean given up ${f(mean(here.map((m) => m.old.loss)), 3)} -> ${f(mean(here.map((m) => m.now.loss)), 3)}, deals ${f(mean(here.map((m) => m.old.deals)), 0)} -> ${f(mean(here.map((m) => m.now.deals)), 0)}`);
}
console.log("  by the leading side's score:");
for (const [label, test] of [["both under 6", (m) => Math.max(m.us, m.them) < 6], ["a side at 6 or 7", (m) => Math.max(m.us, m.them) >= 6 && Math.max(m.us, m.them) < 8], ["a side at 8", (m) => Math.max(m.us, m.them) === 8], ["a side at 9", (m) => Math.max(m.us, m.them) === 9]]) {
  const here = moves.filter(test);
  const ch = here.filter((m) => stepOf(m.old.grade) !== stepOf(m.now.grade));
  console.log(`  ${label.padEnd(28)} ${String(here.length).padStart(5)} decisions, ${String(ch.length).padStart(3)} changed (${f((100 * ch.length) / Math.max(1, here.length), 1)}%)`);
}

console.log(`\nThe ${TOP} biggest changes`);
const big = [...moves].sort((a, b) => Math.abs(b.now.loss - b.old.loss) - Math.abs(a.now.loss - a.old.loss)).slice(0, TOP);
for (const m of big) {
  console.log(`  ${m.who} seed ${m.seed} hand ${m.hand} step ${m.step} (${m.phase}), ${m.us}-${m.them}, dealer ${"SWNE"[m.dealer]}: ${m.now.chosen}; before ${m.old.grade} ${f(m.old.loss)} (best ${m.old.best}), now ${m.now.grade} ${f(m.now.loss)} ±${f(m.now.err)} (best ${m.now.best}); win chance given up ${f(100 * m.now.win, 1)}% ±${f(100 * m.now.winErr, 1)}, a point is ${f(100 * m.now.point, 1)}%, ${m.now.deals} deals${m.now.matters ? `, score changes the ${m.now.matters}` : ""}`);
  console.log(`      ${m.now.values.map((v) => `${v[0]} ${f(v[2] ?? v[1])}pts ${v[3] === undefined ? "" : f(100 * v[3], 1) + "%"}`).join(" | ")}`);
}

console.log("\nOther ways of counting the same win chance (same deals): mean given up per decision, accuracy, grades flagged");
const ways = {
  "plain points (before)": (m) => m.old.loss,
  "as built": (m) => m.now.loss,
  "local rate, floor 3%": (m) => m.now.win / Math.max(0.03, m.now.point),
  "3% to 12%": (m) => m.now.win / Math.min(0.12, Math.max(0.03, m.now.point)),
  "3% to 15%": (m) => m.now.win / Math.min(0.15, Math.max(0.03, m.now.point)),
  "3% to 20%": (m) => m.now.win / Math.min(0.2, Math.max(0.03, m.now.point)),
  "3% to 30%": (m) => m.now.win / Math.min(0.3, Math.max(0.03, m.now.point)),
  "win chance alone, 8.5% a point": (m) => m.now.win / 0.085,
};
for (const [label, of] of Object.entries(ways)) {
  const parts = players.map((who) => {
    const mine = moves.filter((m) => m.who === who);
    const losses = mine.map(of);
    const counts = NAMES.map((_, k) => losses.filter((l) => step(l) === k).length);
    return `${who} ${f(mean(losses), 4)} (${f(accuracy(mean(losses)), 1)}; ${counts.slice(2).join("/")})`;
  });
  const moved = moves.filter((m) => step(of(m)) !== stepOf(m.old.grade)).length;
  console.log(`  ${label.padEnd(32)} ${parts.join("  ")}  | ${moved} grades differ from before`);
}

console.log("\nReview time on one core, own seat only");
const t = (key) => games.reduce((n, g) => n + g[key], 0);
console.log(`  before ${f(t("oldSeconds"), 0)} s, now ${f(t("seconds"), 0)} s over ${games.length} games (${f((100 * (t("seconds") - t("oldSeconds"))) / t("oldSeconds"), 1)}%); deals per decision ${f(mean(moves.map((m) => m.old.deals)), 1)} -> ${f(mean(moves.map((m) => m.now.deals)), 1)}`);
