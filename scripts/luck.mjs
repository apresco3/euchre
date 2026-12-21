// Reads the LUCK rows of `RUN=luck` and the EDGE rows of `RUN=luck-edge` (stdin) and prints the
// checks on "Cards or play?" (src/analysis/luck.ts). See scripts/luck.arena.ts.
//   cat luck-*.log | node scripts/luck.mjs
import { readFileSync } from "node:fs";

const lines = readFileSync(0, "utf8").split("\n");
const rowsOf = (tag) => lines.filter((l) => l.includes(`${tag} {`)).map((l) => JSON.parse(l.slice(l.indexOf(`${tag} {`) + tag.length + 1)));
const luck = rowsOf("LUCK");
const edge = rowsOf("EDGE");

const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
const sd = (xs) => {
  const m = mean(xs);
  return Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / Math.max(1, xs.length - 1));
};
const se = (xs) => sd(xs) / Math.sqrt(xs.length);
const pm = (xs, digits = 2) => (xs.length ? `${mean(xs) >= 0 ? "+" : ""}${mean(xs).toFixed(digits)} ± ${se(xs).toFixed(digits)}` : "-");
const corr = (xs, ys) => {
  const [mx, my] = [mean(xs), mean(ys)];
  let sxy = 0, sxx = 0, syy = 0;
  xs.forEach((x, i) => {
    sxy += (x - mx) * (ys[i] - my);
    sxx += (x - mx) ** 2;
    syy += (ys[i] - my) ** 2;
  });
  return sxy / Math.sqrt(sxx * syy);
};
const slope = (xs, ys) => {
  const [mx, my] = [mean(xs), mean(ys)];
  let sxy = 0, sxx = 0;
  xs.forEach((x, i) => {
    sxy += (x - mx) * (ys[i] - my);
    sxx += (x - mx) ** 2;
  });
  return sxy / sxx;
};
const SEATS = ["South", "West", "North", "East"];
const PLACES = ["own deal", "left's deal", "partner's deal", "right's deal"];

if (edge.length) {
  // Value to the dealer's side.
  const toDealer = edge.map((r) => (r.dealer % 2 === 0 ? r.value : -r.value));
  console.log(`Dealer's edge: an average deal is worth ${pm(toDealer, 3)} hand points to the dealer's side (${edge.length} deals; Expert bots in every seat, the review's stand-ins).`);
  console.log(`  by dealer's seat: ${SEATS.map((name, s) => `${name} ${pm(toDealer.filter((_, i) => edge[i].dealer === s), 3)}`).join(", ")}`);
  const e = mean(toDealer);
  const rel = (r) => r.value - (r.dealer % 2 === 0 ? e : -e);
  console.log(`  deal value to South & North, less the dealer's edge: ${pm(edge.map(rel), 3)}; spread of one deal ${sd(edge.map(rel)).toFixed(2)}`);
  console.log(`  mean standard error of one deal's value: ${mean(edge.map((r) => r.error)).toFixed(3)}`);
}

for (const who of [...new Set(luck.map((r) => `${r.who} at a table of ${r.table}`))]) {
  const rows = luck.filter((r) => `${r.who} at a table of ${r.table}` === who);
  const n = rows.length;
  const col = (k) => rows.map((r) => r[k]);
  const hands = rows.flatMap((r) => r.hands);
  console.log(`\n${who} in the reviewed seat: ${n} games, ${hands.length} hands, ${(mean(col("won")) * 100).toFixed(0)}% won. Hand points for the reviewed side, per game, mean ± standard error.`);
  console.log(`  result ${pm(col("result"))}  =  cards ${pm(col("cards"))}  +  own play ${pm(col("you"))}  +  partner's ${pm(col("partner"))}  +  opponents' ${pm(col("opponents"))}`);
  console.log(`  cards  =  dealt ${pm(col("dealt"))}  +  whose deal ${pm(col("turn"))}  +  fell ${pm(col("fell"))}`);
  console.log(`  spread over games (sd): result ${sd(col("result")).toFixed(2)}, cards ${sd(col("cards")).toFixed(2)}, dealt ${sd(col("dealt")).toFixed(2)}, fell ${sd(col("fell")).toFixed(2)}, play ${sd(rows.map((r) => r.you + r.partner + r.opponents)).toFixed(2)}`);
  if (rows.every((r) => r.even)) {
    const naive = rows.map((r) => -r.lost[0] - r.lost[2] + r.lost[1] + r.lost[3]);
    console.log(`  play, all four seats together: ${pm(rows.map((r) => r.you + r.partner + r.opponents))} (even-handed estimate, which the split uses); ${pm(naive)} from the review's plain points given up`);
    console.log(`  even-handed points given up per game: reviewed seat ${pm(rows.map((r) => r.even[0]))}, left ${pm(rows.map((r) => r.even[1]))}, partner ${pm(rows.map((r) => r.even[2]))}, right ${pm(rows.map((r) => r.even[3]))}`);
  }
  console.log(`  points given up per game: reviewed seat ${pm(rows.map((r) => r.lost[0]))}, left ${pm(rows.map((r) => r.lost[1]))}, partner ${pm(rows.map((r) => r.lost[2]))}, right ${pm(rows.map((r) => r.lost[3]))}`);
  console.log(`  cards by reviewed seat: ${SEATS.map((name, s) => `${name} ${pm(rows.filter((r) => r.seat === s).map((r) => r.cards))} (${rows.filter((r) => r.seat === s).length})`).join(", ")}`);
  console.log(`  cards by first dealer:  ${PLACES.map((name, p) => `${name} ${pm(rows.filter((r) => (r.firstDealer - r.seat + 4) % 4 === p).map((r) => r.cards))}`).join(", ")}`);
  const play = rows.map((r) => r.you + r.partner + r.opponents);
  console.log(`  correlation with the result: cards ${corr(col("cards"), col("result")).toFixed(2)}, dealt ${corr(col("dealt"), col("result")).toFixed(2)}, play ${corr(play, col("result")).toFixed(2)}; cards with play ${corr(col("cards"), play).toFixed(2)}`);
  const ahead = rows.filter((r) => r.cards > 0);
  const behind = rows.filter((r) => r.cards < 0);
  console.log(`  won ${((100 * mean(ahead.map((r) => r.won))) || 0).toFixed(0)}% of the ${ahead.length} games where the cards favoured the side, ${((100 * mean(behind.map((r) => r.won))) || 0).toFixed(0)}% of the ${behind.length} where they didn't`);
  console.log(`  share of the result's variance: cards ${((sd(col("cards")) ** 2 / sd(col("result")) ** 2) * 100).toFixed(0)}%, play ${((sd(play) ** 2 / sd(col("result")) ** 2) * 100).toFixed(0)}% (they overlap by their correlation)`);
  // Per hand.
  const h = (k) => hands.map((x) => x[k]);
  console.log(`  per hand: dealt ${pm(h(2), 3)}, fell ${pm(h(3), 3)}; sd dealt ${sd(h(2)).toFixed(2)}, fell ${sd(h(3)).toFixed(2)}, result ${sd(h(1)).toFixed(2)}; correlation of dealt with the hand's result ${corr(h(2), h(1)).toFixed(2)}; result on dealt slope ${slope(h(2), h(1)).toFixed(2)}`);
  console.log(`  per hand by dealer: ${PLACES.map((name, p) => `${name}: dealt ${pm(hands.filter((x) => x[0] === p).map((x) => x[2]), 3)}, fell ${pm(hands.filter((x) => x[0] === p).map((x) => x[3]), 3)}`).join("; ")}`);
  console.log(`  mean standard error of a hand's dealt: ${mean(h(5)).toFixed(3)}; of a game's, about ${Math.sqrt(mean(rows.map((r) => r.hands.reduce((a, x) => a + x[5] ** 2, 0)))).toFixed(2)}`);
  const twice = rows.filter((r) => r.again);
  if (twice.length) {
    // Two independent reviews of one game differ by √2 times the sampling error of either.
    const err = (k) => (Math.sqrt(mean(twice.map((r) => (r[k] - r.again[k]) ** 2))) / Math.SQRT2).toFixed(2);
    console.log(`  sampling error of one game's figures (${twice.length} games reviewed twice on different seeds): cards ${err("cards")}, own play ${err("you")}, partner's ${err("partner")}, opponents' ${err("opponents")}, dealt ${err("dealt")}, fell ${err("fell")}`);
    const half = (x) => Math.round(x * 2) / 2;
    const whole = (x) => Math.round(x);
    console.log(`  the cards figure, rounded, was the same in both reviews: to a half point ${((100 * twice.filter((r) => half(r.cards) === half(r.again.cards)).length) / twice.length).toFixed(0)}%, to a whole point ${((100 * twice.filter((r) => whole(r.cards) === whole(r.again.cards)).length) / twice.length).toFixed(0)}%; within one point ${((100 * twice.filter((r) => Math.abs(r.cards - r.again.cards) <= 1).length) / twice.length).toFixed(0)}%`);
  }
  console.log(`  time: review ${mean(col("seconds")).toFixed(0)} s of one core a game, of which the deals' playouts ${mean(col("dealSeconds")).toFixed(1)} s (${((100 * mean(col("dealSeconds"))) / mean(col("seconds"))).toFixed(1)}%); ${(mean(col("dealSeconds")) / mean(rows.map((r) => r.hands.length))).toFixed(2)} s a hand`);
}
