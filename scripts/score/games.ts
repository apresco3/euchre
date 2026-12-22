import { appendFileSync } from "node:fs";
import { DEFAULT_ANALYSIS, type DecisionReview, analyzeMatch } from "../../src/analysis/analyze";
import { scoresBefore } from "../../src/analysis/scoreScale";
import { encodeMatch } from "../../src/engine/record";
import type { Action } from "../../src/engine/hand";
import { type Bot, levelBot, playMatch, randomBot, rulesBot } from "../lib";

/**
 * Whole games reviewed twice, on plain points (as before the score counted)
 * and with the score, one JSON line a decision, for comparing the grades:
 *
 *   node scripts/lab/run.mjs scripts/score/games.ts run who=rules first=1 games=8 out=/tmp/rules-1.jsonl
 *
 * South is `who` (random, rules, casual, strong or expert) among Expert
 * bots. `node scripts/score/report.mjs <files>` reads the lines.
 */
const PLAYERS: Record<string, Bot> = { random: randomBot, rules: rulesBot, expert: levelBot("expert"), casual: levelBot("casual"), strong: levelBot("strong") };

const name = (a: Action) => (a.type === "pass" ? "pass" : a.type === "orderUp" ? `order${a.alone ? " alone" : ""}` : a.type === "callTrump" ? `${a.suit}${a.alone ? " alone" : ""}` : `${a.type} ${a.card.rank}${a.card.suit[0]}`);
const r4 = (n: number) => Math.round(n * 10000) / 10000;

function row(d: DecisionReview) {
  const m = d.match;
  return {
    grade: d.grade,
    loss: r4(d.loss),
    err: r4(d.lossError ?? 0),
    deals: d.deals ?? 0,
    chosen: name(d.chosen),
    best: name(d.best),
    values: d.values.map((v) => [name(v.action), r4(v.value), ...(v.points === undefined ? [] : [r4(v.points), r4(v.win!)])]),
    ...(m ? { win: r4(m.winLoss), winErr: r4(m.winLossError), point: r4(m.point), rate: r4(m.rate), pointsBest: name(m.pointsBest), pointsLoss: r4(m.pointsLoss), matters: m.matters ?? "" } : {}),
  };
}

export function run({ who = "rules", first = 1, games = 2, out = "" }: { who?: string; first?: number; games?: number; out?: string }): void {
  const south = PLAYERS[who];
  if (!south) throw new Error(`No such player: ${who}`);
  const table = levelBot("expert");
  for (let seed = first; seed < first + games; seed++) {
    const match = playMatch(seed, (seat) => (seat === 0 ? south : table));
    const options = { ...DEFAULT_ANALYSIS, allSeats: false };
    let t = performance.now();
    const old = analyzeMatch(match, 0, { ...options, plainPoints: true });
    const oldSeconds = (performance.now() - t) / 1000;
    t = performance.now();
    const now = analyzeMatch(match, 0, options);
    const nowSeconds = (performance.now() - t) / 1000;
    const lines: string[] = [];
    now.hands.forEach((hand, h) => {
      const scores = scoresBefore(match, hand.handNumber);
      hand.decisions.forEach((d, k) => {
        if (d.grade === "forced") return;
        const before = old.hands[h]!.decisions[k]!;
        lines.push(JSON.stringify({ who, seed, hand: hand.handNumber, step: d.step, phase: d.before.phase, dealer: d.before.dealer, us: scores[0], them: scores[1], old: row(before), now: row(d) }));
      });
    });
    const game = { game: true, who, seed, code: encodeMatch(match), hands: now.hands.length, won: match.winner === 0, oldAccuracy: r4(old.accuracy), accuracy: r4(now.accuracy), oldLost: r4(old.pointsLost.total), lost: r4(now.pointsLost.total), oldSeconds: r4(oldSeconds), seconds: r4(nowSeconds) };
    lines.push(JSON.stringify(game));
    if (out) appendFileSync(out, lines.join("\n") + "\n");
    console.log(`${who} seed ${seed}: ${now.hands.length} hands, accuracy ${old.accuracy.toFixed(1)} -> ${now.accuracy.toFixed(1)}, gave up ${old.pointsLost.total.toFixed(2)} -> ${now.pointsLost.total.toFixed(2)}, review ${oldSeconds.toFixed(0)} s -> ${nowSeconds.toFixed(0)} s`);
  }
}

/** Review time with and without the score on the same games, the scored review first and then second, so that neither always runs on a warm machine. */
export function time({ who = "rules", first = 1, games = 2 }: { who?: string; first?: number; games?: number }): void {
  const south = PLAYERS[who]!;
  const table = levelBot("expert");
  const total = { plain: 0, scored: 0 };
  for (let seed = first; seed < first + games; seed++) {
    const match = playMatch(seed, (seat) => (seat === 0 ? south : table));
    const options = { ...DEFAULT_ANALYSIS, allSeats: false };
    const run = (plainPoints: boolean) => {
      const t = performance.now();
      analyzeMatch(match, 0, { ...options, plainPoints });
      return (performance.now() - t) / 1000;
    };
    const order = (seed - first) % 2 === 0 ? [false, true, true, false] : [true, false, false, true];
    for (const plain of order) total[plain ? "plain" : "scored"] += run(plain);
    console.log(`seed ${seed}: plain ${total.plain.toFixed(1)} s, with the score ${total.scored.toFixed(1)} s so far`);
  }
  console.log(`TIME plain ${total.plain.toFixed(1)} s, with the score ${total.scored.toFixed(1)} s (${((100 * (total.scored - total.plain)) / total.plain).toFixed(1)}%)`);
}
