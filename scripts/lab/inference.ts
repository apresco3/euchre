import { writeFileSync } from "node:fs";
import { type Card, cardEquals, effectiveSuit, parseCard } from "../../src/engine/cards";
import { type HandState, type Seat, actionEquals, applyAction, nextSeat } from "../../src/engine/hand";
import { createRng, mixSeed } from "../../src/engine/rng";
import { observe } from "../../src/engine/view";
import { sampleDeal, sampleDeals } from "../../src/ai/sampler";
import { BOT_LEVELS, chooseAction } from "../../src/ai/search";
import { samplingFor } from "../../src/lab/evaluate";
import { requirePosition } from "../../src/lab/position";
import { cards } from "./batch";

/**
 * Where the lab thinks the cards are after a passed-out first round, set
 * beside where they really are when Expert bots do the passing.
 *
 *   node scripts/lab/run.mjs scripts/lab/inference.ts b1 out=<file> [up=10H] [truth=6000] [deals=20000]
 *
 * The spot is a player's simulator's: first to act holds JD 9D 9H KC 9C and
 * everyone has passed the turned-up heart. Two ways of getting at the same
 * thing are compared. "weighed": the lab's own way, deals drawn at random
 * and weighed by how likely each player was to pass with the cards dealt
 * (the summary of the bots' bidding in src/ai/heuristic.ts). "played":
 * deals drawn at random and kept only when three Expert bots, asked in
 * turn, really do pass (what a simulator that rejects deals does). If the
 * summary is a fair one the two agree.
 */
export function b1({ out, up = "10H", truth = 6000, deals = 20000, seed = 77 }: { out?: string; up?: string; truth?: number; deals?: number; seed?: number }): void {
  const hand = cards("JD 9D 9H KC 9C");
  const upcard = parseCard(up);
  const trump = "diamonds";
  const left = parseCard("JH");
  const ace = parseCard("AD");
  const valid = requirePosition({ position: 1, round: 2, upcard, hand });
  const tally = () => ({ n: 0, s3Trump: [0, 0, 0, 0, 0, 0], left: { S2: 0, S3: 0, S4: 0, buried: 0 }, ace: { S2: 0, S3: 0, S4: 0, buried: 0 } });
  const where = (deal: HandState, card: Card): "S2" | "S3" | "S4" | "buried" => {
    for (const seat of [1, 2, 3] as Seat[]) if (deal.hands[seat]!.some((c) => cardEquals(c, card))) return `S${seat + 1}` as "S2";
    return "buried";
  };
  const count = (t: ReturnType<typeof tally>, deal: HandState) => {
    t.n++;
    t.s3Trump[deal.hands[2]!.filter((c) => effectiveSuit(c, trump) === trump).length]!++;
    if (!cardEquals(upcard, left)) t.left[where(deal, left)]++;
    t.ace[where(deal, ace)]++;
  };

  // The lab's way.
  const weighed = tally();
  let candidates = 0;
  let effective = 0;
  for (let batch = 0; weighed.n < deals; batch++) {
    const sampling = samplingFor(valid, (drawn) => {
      candidates += drawn.candidates;
      effective += drawn.effective;
    });
    for (const deal of sampleDeals(valid.view, 200, createRng(mixSeed(seed, batch)), sampling)) count(weighed, deal);
  }

  // The rejecting way, with the real bots.
  const played = tally();
  const start = requirePosition({ position: 1, upcard, hand }).view;
  const rng = createRng(mixSeed(seed, 0xbeef));
  let tried = 0;
  for (; tried < truth; tried++) {
    const deal = sampleDeal(start, rng);
    // First to act passes (that is given); the other three are asked.
    let s: HandState = applyAction({ ...deal, phase: "bid1", turn: nextSeat(deal.dealer), log: [] }, { type: "pass" });
    let fits = true;
    for (let k = 0; k < 3 && fits; k++) {
      const would = chooseAction(observe(s, s.turn), { ...BOT_LEVELS.expert, seed: mixSeed(seed, tried * 8 + k) }).action;
      if (!actionEquals(would, { type: "pass" })) fits = false;
      else s = applyAction(s, would);
    }
    if (fits) count(played, deal);
  }
  const share = (x: number, n: number) => Math.round((1000 * x) / n) / 10;
  const shares = (t: ReturnType<typeof tally>) => ({
    deals: t.n,
    s3TrumpCount: t.s3Trump.map((x) => share(x, t.n)),
    leftBower: cardEquals(upcard, left) ? "turned down" : Object.fromEntries(Object.entries(t.left).map(([k, v]) => [k, share(v, t.n)])),
    aceOfTrump: Object.fromEntries(Object.entries(t.ace).map(([k, v]) => [k, share(v, t.n)])),
  });
  const result = {
    spot: `S1 holds JD 9D 9H KC 9C, ${up} turned down by everyone; diamonds would be trump`,
    unit: "percent of deals",
    weighed: { ...shares(weighed), candidates, keptShare: share(effective, candidates) },
    played: { ...shares(played), tried, reachedRound2: share(played.n, tried), errorNote: `about ±${(100 * Math.sqrt(0.25 / Math.max(1, played.n))).toFixed(1)} on each share` },
  };
  if (out) writeFileSync(out, JSON.stringify(result, null, 1) + "\n");
  console.log(JSON.stringify(result, null, 1));
}

/**
 * The "passing is undervalued if the passer defends badly" spot: first to
 * act holds JH KH AS QD 9D, the J♠ was turned down, and an opponent names
 * hearts. What does the Expert lead, and does the lab know the dealer is
 * short of spades?
 *
 *   node scripts/lab/run.mjs scripts/lab/inference.ts h out=<file>
 */
export function h({ out, seeds = 24, deals = 6000 }: { out?: string; seeds?: number; deals?: number }): void {
  const hand = cards("JH KH AS QD 9D");
  const result: Record<string, unknown> = {};
  for (const [name, bids] of [
    ["S2 names hearts", 5],
    ["the stuck dealer names hearts", 7],
  ] as const) {
    const valid = requirePosition({ position: 1, upcard: parseCard("JS"), hand, bids: [...new Array(bids).fill({ type: "pass" }), { type: "callTrump", suit: "hearts", alone: false }] });
    const leads: Record<string, number> = {};
    for (let seed = 1; seed <= seeds; seed++) {
      const action = chooseAction(valid.view, { ...BOT_LEVELS.expert, seed }).action;
      const key = action.type === "play" ? action.card.rank + action.card.suit[0]!.toUpperCase() : action.type;
      leads[key] = (leads[key] ?? 0) + 1;
    }
    // How many spades the dealer holds: as the lab deals (reading the bidding), and with the bidding ignored.
    const count = (sampling: Parameters<typeof sampleDeals>[3]) => {
      const spades = [0, 0, 0, 0, 0, 0];
      let n = 0;
      for (let batch = 0; n < deals; batch++) {
        for (const deal of sampleDeals(valid.view, 200, createRng(mixSeed(99, batch)), sampling)) {
          spades[deal.hands[3]!.filter((c) => effectiveSuit(c, "hearts") === "spades").length]!++;
          n++;
        }
      }
      return spades.map((x) => Math.round((1000 * x) / n) / 10);
    };
    result[name] = { expertLeadsOver: seeds, expertLeads: leads, dealerSpadeCountPercent: { readingTheBidding: count(samplingFor(valid)), ignoringTheBidding: count({ oversample: 1, trust: { floor: 1 } }) } };
  }
  if (out) writeFileSync(out, JSON.stringify(result, null, 1) + "\n");
  console.log(JSON.stringify(result, null, 1));
}
