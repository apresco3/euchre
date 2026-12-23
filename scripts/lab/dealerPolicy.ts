import { appendFileSync, readFileSync } from "node:fs";
import { mixSeed, createRng } from "../../src/engine/rng";
import { effectiveSuit, parseCard } from "../../src/engine/cards";
import { type Action, type HandState, applyAction, legalActions, teamOf } from "../../src/engine/hand";
import { observe } from "../../src/engine/view";
import { rollout } from "../../src/ai/rollout";
import { sampleDeals } from "../../src/ai/sampler";
import { BOT_LEVELS, chooseAction } from "../../src/ai/search";
import { prepare, samplingFor } from "../../src/lab/evaluate";
import { cards } from "./batch";

/**
 * "Order the right bower to your partner on two small trump?": a player says pass, since a dealer with
 * the right and one more always picks it up and might go alone. The hand again with the dealer bidding
 * by such rules after a pass, in place of the Expert's own bid, everything else as in the lab:
 *
 *   node scripts/lab/shards.mjs procs=5 shards=5 per=2000 first=1 -- scripts/lab/dealerPolicy.ts play out=<dir>/p-{i}.jsonl
 *   node scripts/lab/run.mjs scripts/lab/dealerPolicy.ts report files=<a,b,...>
 *
 * Policies: "bot" the Expert's bid; "always" picks up with any trump in hand, alone when the Expert would;
 * "eager" the same, and alone too with two or more trump in hand and an off-suit ace or the left.
 */
const HANDS = { "two-and-ace": "9S 10S AH 9D 10C", "two-no-ace": "9S 10S 9H 9D 10C", "left-and-two-aces": "JC 9S AH AD 10C", three: "9S 10S QS 9D 10C" } as const;
const POLICIES = ["bot", "always", "eager"] as const;
const PICK: Action = { type: "orderUp", alone: false };
const ALONE: Action = { type: "orderUp", alone: true };
const PASS: Action = { type: "pass" };

export function play({ out, seeds, first = 1, hand = "two-and-ace" }: { out: string; seeds: number; first?: number; hand?: keyof typeof HANDS }): void {
  const job = prepare({ position: 2, upcard: parseCard("JS"), hand: cards(HANDS[hand]), score: [0, 0], stickTheDealer: true, bids: [PASS] }, { seed: first, strength: "fast" });
  const view = job.valid.view;
  const me = teamOf(view.seat);
  const rolls = { playerSamples: 16, bidSamples: 16, discardSamples: 0, exactTricks: 2, seed: 1, ownLaterBids: "bot" as const, table: job.valid.table };
  const sampling = samplingFor(job.valid);
  let rows = "";
  for (let n = first; n < first + seeds; n++) {
    const seed = mixSeed(n, 0xdea1);
    const deal = sampleDeals(view, 1, createRng(seed), sampling)[0]!;
    const end = (s: HandState) => rollout(s, me, rolls, seed, new Map());
    const row: Record<string, unknown> = { n, order: end(applyAction(deal, PICK)) };
    let s = applyAction(deal, PASS);
    const expert = (x: HandState) => chooseAction(observe(x, x.turn), { ...BOT_LEVELS.expert, samples: 48, bidSamples: 48, seed: mixSeed(seed, x.log.length) }).action;
    const third = expert(s);
    s = applyAction(s, third);
    if (third.type !== "pass") {
      const code = end(s);
      row.third = 1;
      for (const p of POLICIES) row[p] = code;
    } else {
      const held = s.hands[s.turn]!;
      const trumps = held.filter((c) => effectiveSuit(c, "spades") === "spades").length;
      const strong = held.some((c) => (c.rank === "A" && c.suit !== "spades") || (c.rank === "J" && c.suit === "clubs"));
      const bid = expert(s);
      row.trumps = trumps;
      row.bid = bid.type === "pass" ? "pass" : "alone" in bid && bid.alone ? "alone" : "pick";
      if (!legalActions(s).some((a) => a.type === "pass")) throw new Error("the dealer can't pass");
      const by = { bot: bid, always: bid.type === "pass" && trumps >= 1 ? PICK : bid, eager: trumps >= 2 && strong ? ALONE : bid.type === "pass" && trumps >= 1 ? PICK : bid };
      const known = new Map<Action, number>();
      for (const p of POLICIES) {
        if (!known.has(by[p])) known.set(by[p], end(applyAction(s, by[p])));
        row[p] = known.get(by[p]);
      }
    }
    rows += `${JSON.stringify(row)}\n`;
    if (n % 50 === 0) {
      appendFileSync(out, rows);
      rows = "";
    }
  }
  appendFileSync(out, rows);
}

const POINTS = [-2, 1, 2, 4, 2, -1, -2, -4, 0];
export function report({ files }: { files: string }): void {
  const rows = files.split(",").flatMap((f) => readFileSync(f, "utf8").trim().split("\n").map((l) => JSON.parse(l) as Record<string, number | string>));
  const stat = (xs: number[]) => {
    const m = xs.reduce((a, b) => a + b, 0) / xs.length;
    return `${m.toFixed(3)} ±${Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / xs.length / xs.length).toFixed(3)}`;
  };
  const pt = (r: (typeof rows)[number], k: string) => POINTS[r[k] as number]!;
  console.log(rows.length, "deals; order", stat(rows.map((r) => pt(r, "order"))));
  for (const p of POLICIES) console.log(`pass, dealer "${p}"`, stat(rows.map((r) => pt(r, p))), " order minus pass", stat(rows.map((r) => pt(r, "order") - pt(r, p))), ` our lone march ${((100 * rows.filter((r) => r[p] === 3).length) / rows.length).toFixed(1)}%`);
  const seen = rows.filter((r) => r.bid);
  console.log(`third seat calls ${((100 * (rows.length - seen.length)) / rows.length).toFixed(1)}%`);
  for (const t of [0, 1, 2, 3, 4]) {
    const g = seen.filter((r) => r.trumps === t);
    if (g.length) console.log(`dealer holds ${t} trump beside the right: ${((100 * g.length) / seen.length).toFixed(1)}%  passes ${((100 * g.filter((r) => r.bid === "pass").length) / g.length).toFixed(0)}%, alone ${((100 * g.filter((r) => r.bid === "alone").length) / g.length).toFixed(0)}%;  order minus pass ${stat(g.map((r) => pt(r, "order") - pt(r, "bot")))}; always ${stat(g.map((r) => pt(r, "order") - pt(r, "always")))}`);
  }
}
