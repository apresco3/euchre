// Compares the grades of two runs of `RUN=review-speed npm run arena` (their saved output):
//   node scripts/review-compare.mjs before.log after.log
// Several logs a side may be given as comma-separated lists. Prints how many decisions got the same
// grade, the mean and largest change in expected points given up, and the decisions whose grade moved.
import { readFileSync } from "node:fs";

const read = (files) =>
  new Map(
    files
      .split(",")
      .flatMap((file) =>
        readFileSync(file, "utf8")
          .split("\n")
          .filter((line) => line.startsWith("DECISIONS "))
          .flatMap((line) => JSON.parse(line.slice("DECISIONS ".length))),
      )
      .map((d) => [`${d.seed}/${d.hand}/${d.step}`, d]),
  );

const [before, after] = process.argv.slice(2).map(read);
if (!before || !after || before.size === 0 || after.size === 0) {
  console.log("usage: node scripts/review-compare.mjs before.log[,more.log] after.log[,more.log]");
  process.exit(1);
}
let both = 0;
let same = 0;
let shift = 0;
let worst = 0;
const moved = [];
for (const [key, b] of before) {
  const a = after.get(key);
  if (!a || b.grade === "forced") continue;
  both++;
  const change = Math.abs(a.loss - b.loss);
  shift += change;
  worst = Math.max(worst, change);
  if (a.grade === b.grade) same++;
  else moved.push(`  ${key} seat ${b.seat} ${b.phase}: ${b.grade} ${b.loss} (${b.deals} deals) -> ${a.grade} ${a.loss} (${a.deals} deals)`);
}
console.log(`${both} decisions with a choice in both runs (${before.size} and ${after.size} in all)`);
console.log(`same grade: ${same} (${((100 * same) / both).toFixed(1)}%); mean |change in loss| ${(shift / both).toFixed(4)}, largest ${worst.toFixed(4)}`);
if (moved.length > 0) console.log(`grades that moved:\n${moved.join("\n")}`);
