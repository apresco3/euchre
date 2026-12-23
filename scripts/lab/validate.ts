import { appendFileSync, writeFileSync } from "node:fs";
import { type Card, type Suit } from "../../src/engine/cards";
import { type Action, type HandState, type LoggedAction, type Seat, type Trick, actionEquals, applyAction, dealHand, nextSeat, teamOf } from "../../src/engine/hand";
import { deckFor } from "../../src/engine/match";
import { createRng, mixSeed } from "../../src/engine/rng";
import { type PlayerView, observe } from "../../src/engine/view";
import { bidStrength } from "../../src/ai/heuristic";
import { RolloutEvaluator } from "../../src/ai/rollout";
import { sampleDeal } from "../../src/ai/sampler";
import { BOT_LEVELS, chooseAction } from "../../src/ai/search";
import { CHUNK_DEALS, compare, evaluatePosition, prepare, runChunk, summarize } from "../../src/lab/evaluate";
import { LAB_DEALER, type LabPosition, requirePosition } from "../../src/lab/position";
import { describe } from "../../src/lab/testing";
import { playOut } from "./equity";
import { questions } from "./specs";

/**
 * Checks on the lab itself. Each writes JSON (a file, or a line per case)
 * that scripts/lab/report.ts gathers.
 *
 *   node scripts/lab/run.mjs scripts/lab/validate.ts symmetry out=<file>
 *   node scripts/lab/run.mjs scripts/lab/validate.ts convergence out=<file>
 *   node scripts/lab/shards.mjs procs=3 shards=3 per=14 -- scripts/lab/validate.ts calibration out=<dir>/cal-{i}.jsonl
 */

const round4 = (x: number) => Math.round(x * 1e4) / 1e4;

/** Suits renamed: the two colours swapped, and the suits of each colour swapped. The game is the same game. */
const RENAMED: Record<Suit, Suit> = { spades: "diamonds", clubs: "hearts", hearts: "spades", diamonds: "clubs" };
const renameCard = (c: Card): Card => ({ suit: RENAMED[c.suit], rank: c.rank });
const renameAction = (a: Action): Action => (a.type === "callTrump" ? { ...a, suit: RENAMED[a.suit] } : a.type === "play" || a.type === "discard" ? { ...a, card: renameCard(a.card) } : a);

function renamed(p: LabPosition): LabPosition {
  return {
    ...p,
    upcard: renameCard(p.upcard),
    hand: p.hand.map(renameCard),
    ...(p.bids ? { bids: p.bids.map(renameAction) } : {}),
    ...(p.tricks ? { tricks: p.tricks.map((t) => t.map(renameCard)) } : {}),
    ...(p.discard ? { discard: renameCard(p.discard) } : {}),
  };
}

/** The same view with everyone moved `by` seats round the table. */
function rotated(view: PlayerView, by: number): PlayerView {
  const seat = (s: Seat): Seat => ((s + by) % 4) as Seat;
  const sizes = [0, 0, 0, 0];
  view.handSizes.forEach((n, s) => (sizes[seat(s as Seat)] = n));
  const trick = (t: Trick): Trick => ({ leader: seat(t.leader), plays: t.plays.map((p) => ({ seat: seat(p.seat), card: p.card })), winner: t.winner === null ? null : seat(t.winner) });
  return {
    ...view,
    seat: seat(view.seat),
    dealer: seat(view.dealer),
    turn: seat(view.turn),
    maker: view.maker === null ? null : seat(view.maker),
    sittingOut: view.sittingOut === null ? null : seat(view.sittingOut),
    handSizes: sizes,
    bids: view.bids.map((b): LoggedAction => ({ seat: seat(b.seat), action: b.action })),
    tricks: view.tricks.map(trick),
    trick: view.trick ? trick(view.trick) : null,
  };
}

/**
 * Renaming the suits or turning the table must not change an answer by
 * more than chance. Each of the debated questions is run three times on
 * different deals: as it is, with the suits renamed, and with everyone
 * moved one seat round (so the deciding side is the other team inside the
 * engine). Every option's expected points should agree within the errors:
 * z is the gap over its standard error, and over many options should look
 * like a standard normal (about 5% beyond 2, a root mean square near 1).
 */
export function symmetry({ out, deals = 600 }: { out?: string; deals?: number }): void {
  const rows: unknown[] = [];
  const zs: number[] = [];
  for (const [i, item] of questions.entries()) {
    const only = item.options!.only!;
    const base = evaluatePosition(item.position, { seed: 1000 + i, deals, strength: "fast", only });
    const suits = evaluatePosition(renamed(item.position), { seed: 2000 + i, deals, strength: "fast", only: only.map(renameAction) });
    // Turned one seat: straight to the evaluator, since a lab position always has the dealer in the same seat.
    const job = prepare(item.position, { seed: 3000 + i, strength: "fast", only });
    const turned = new RolloutEvaluator(rotated(job.valid.view, 1), {
      playerSamples: 16,
      bidSamples: 16,
      discardSamples: 0,
      exactTricks: 2,
      seed: 3000 + i,
      ownLaterBids: "bot",
      sampling: { oversample: 32, spread: 24, maxOversample: 1024, trust: { floor: 0.02, bySuit: true }, plays: { floor: 0.1 } },
    });
    job.played.forEach((on, k) => {
      if (!on) turned.retire(k);
    });
    for (let d = 0; d < deals; d += CHUNK_DEALS) turned.add(CHUNK_DEALS);
    const stat = (xs: readonly number[]) => {
      const m = xs.reduce((a, b) => a + b, 0) / xs.length;
      return { mean: m, error: Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / (xs.length - 1) / xs.length) };
    };
    base.options.forEach((o, k) => {
      if (!job.played[k]) return;
      const s = suits.options.find((x) => actionEquals(x.action, renameAction(o.action)))!;
      const t = stat(turned.perDeal[k]!);
      // An option that ends the same way on every deal (a hopeless lone hand) has no error to measure a gap in.
      const z = (gap: number, error: number) => (error > 0 ? gap / error : 0);
      const zSuits = z(s.points.mean - o.points.mean, Math.hypot(s.points.error, o.points.error));
      const zTurned = z(t.mean - o.points.mean, Math.hypot(t.error, o.points.error));
      if (o.points.error > 0) zs.push(zSuits, zTurned);
      rows.push({ question: item.id, option: o.action, asGiven: round4(o.points.mean), suitsRenamed: round4(s.points.mean), tableTurned: round4(t.mean), error: round4(o.points.error), zSuits: round4(zSuits), zTurned: round4(zTurned) });
    });
    console.log(`${item.id} done`);
  }
  const rms = Math.sqrt(zs.reduce((a, z) => a + z * z, 0) / zs.length);
  const result = { deals, comparisons: zs.length, rootMeanSquareZ: round4(rms), beyondTwo: zs.filter((z) => Math.abs(z) > 2).length, largest: round4(Math.max(...zs.map(Math.abs))), rows };
  if (out) writeFileSync(out, JSON.stringify(result, null, 1) + "\n");
  console.log(JSON.stringify({ ...result, rows: undefined }));
}

/**
 * Are the stated errors the real ones? Two questions are each run on many
 * independent seeds; the spread of the answers from seed to seed is set
 * beside the standard error each run states, and the share of runs whose
 * 95% interval takes in the pooled answer is counted.
 */
export function convergence({ out, runs = 40, deals = 200 }: { out?: string; runs?: number; deals?: number }): void {
  const results: unknown[] = [];
  for (const id of ["q01-thin-first-seat-order", "q04-next-or-cross-first-seat"]) {
    const item = questions.find((q) => q.id === id)!;
    const [first, second] = item.grid!;
    const gaps: { mean: number; error: number; win: number; winError: number }[] = [];
    for (let r = 0; r < runs; r++) {
      const job = prepare(item.position, { seed: 7000 + r, strength: "fast", only: item.options!.only });
      const chunks = Array.from({ length: deals / CHUNK_DEALS }, (_, i) => runChunk(job, i));
      const index = (a: Action) => job.actions.findIndex((x) => actionEquals(x, a));
      const c = compare(job, chunks, index(first), index(second));
      gaps.push({ mean: c.points.mean, error: c.points.error, win: c.win.mean, winError: c.win.error });
    }
    const pooled = gaps.reduce((a, g) => a + g.mean, 0) / runs;
    const pooledWin = gaps.reduce((a, g) => a + g.win, 0) / runs;
    const spread = Math.sqrt(gaps.reduce((a, g) => a + (g.mean - pooled) ** 2, 0) / (runs - 1));
    const spreadWin = Math.sqrt(gaps.reduce((a, g) => a + (g.win - pooledWin) ** 2, 0) / (runs - 1));
    const stated = gaps.reduce((a, g) => a + g.error, 0) / runs;
    const statedWin = gaps.reduce((a, g) => a + g.winError, 0) / runs;
    const covered = gaps.filter((g) => Math.abs(g.mean - pooled) <= 1.96 * g.error).length / runs;
    results.push({ question: id, runs, deals, pooledGap: round4(pooled), spreadBetweenRuns: round4(spread), statedError: round4(stated), ratio: round4(spread / stated), pooledWinGap: round4(pooledWin), spreadWin: round4(spreadWin), statedWinError: round4(statedWin), intervalsCoveringPooled: round4(covered) });
    console.log(JSON.stringify(results[results.length - 1]));
  }
  if (out) writeFileSync(out, JSON.stringify(results, null, 1) + "\n");
}

/** Deals of the hidden cards on which Expert bots would really have made the bids so far (the player's own are a given). */
function fitting(view: PlayerView, count: number, seed: number, maxTries: number): { deals: HandState[]; tries: number } {
  const rng = createRng(seed);
  const deals: HandState[] = [];
  let tries = 0;
  for (; deals.length < count && tries < maxTries; tries++) {
    const deal = sampleDeal(view, rng);
    let s: HandState = { ...deal, phase: "bid1", turn: nextSeat(deal.dealer), log: [] };
    let fits = true;
    for (const [i, bid] of view.bids.entries()) {
      if (bid.seat !== view.seat) {
        const would = chooseAction(observe(s, s.turn), { ...BOT_LEVELS.expert, seed: mixSeed(seed, tries * 16 + i) }).action;
        if (!actionEquals(would, bid.action)) {
          fits = false;
          break;
        }
      }
      s = applyAction(s, bid.action);
    }
    if (fits) deals.push(deal);
  }
  return { deals, tries };
}

/**
 * The lab's value of calling against passing, set beside what happens when
 * Expert bots really play the spot: deals are kept only if the bots would
 * have made the bids so far, and each option is then played to the end by
 * the table's bots. One bidding spot per seed, taken from hands the bots
 * bid themselves, at a decision that is not clear-cut and has at least one
 * bid before it (so that reading the bidding matters).
 */
export function calibration({ first = 1, seeds = 10, out, deals = 120, labDeals = 400, reading, labOnly = 0 }: { first?: number; seeds?: number; out: string; deals?: number; labDeals?: number; reading?: "holding" | "cutoffs"; labOnly?: number }): void {
  for (let seed = first; seed < first + seeds; seed++) {
    let s = dealHand(deckFor(seed, 0xca1), LAB_DEALER);
    let spot: HandState | null = null;
    for (let k = 0; s.phase === "bid1" || s.phase === "bid2"; k++) {
      const view = observe(s, s.turn);
      const round = s.phase === "bid1" ? 1 : 2;
      const stuck = round === 2 && s.turn === s.dealer;
      const strength = round === 1 ? bidStrength(view.hand, s.upcard.suit, { seat: s.turn, dealer: s.dealer, upcard: s.upcard, round }) : 5;
      if (s.log.length >= 1 + (seed % 3) && !stuck && strength >= 4 && strength <= 7.5) {
        spot = s;
        break;
      }
      s = applyAction(s, chooseAction(view, { ...BOT_LEVELS.expert, seed: mixSeed(seed, k) }).action);
    }
    if (!spot) continue;
    const view = observe(spot, spot.turn);
    // The call in question: ordering up, or the suit the Expert's own search likes best.
    let call: Action = { type: "orderUp", alone: false };
    if (spot.phase === "bid2") {
      const values = chooseAction(view, { ...BOT_LEVELS.expert, samples: 200, bidSamples: 200, seed: 3 }).values.filter((v) => v.action.type === "callTrump" && !v.action.alone);
      call = values.reduce((a, b) => (b.value > a.value ? b : a)).action;
    }
    const pass: Action = { type: "pass" };
    const position = describe(spot);
    requirePosition(position);
    const job = prepare(position, { seed, strength: "fast", only: [pass, call], ...(reading ? { reading } : {}) });
    const chunks = Array.from({ length: Math.ceil(labDeals / CHUNK_DEALS) }, (_, i) => runChunk(job, i));
    const index = (a: Action) => job.actions.findIndex((x) => actionEquals(x, a));
    const lab = compare(job, chunks, index(call), index(pass)).points;
    const result = summarize(job, chunks);
    if (labOnly) {
      // The lab's side alone, for setting another reading of the bidding beside playouts already made (same seeds, same spots).
      appendFileSync(out, JSON.stringify({ seed, reading: reading ?? "holding", lab: round4(lab.mean), labError: round4(lab.error), labKept: round4(result.kept) }) + "\n");
      continue;
    }
    const fit = fitting(view, deals, mixSeed(seed, 0xf17), deals * 60);
    if (fit.deals.length < 30) continue;
    const team = teamOf(view.seat);
    const diffs = fit.deals.map((deal, d) => {
      const points = [call, pass].map((option) => {
        const r = playOut(applyAction(deal, option), "expert", mixSeed(seed * 1000 + d, 0xbee)).result!;
        return r.kind !== "played" ? 0 : r.scoringTeam === team ? r.points : -r.points;
      });
      return points[0]! - points[1]!;
    });
    const mean = diffs.reduce((a, b) => a + b, 0) / diffs.length;
    const error = Math.sqrt(diffs.reduce((a, x) => a + (x - mean) ** 2, 0) / (diffs.length - 1) / diffs.length);
    appendFileSync(
      out,
      JSON.stringify({
        seed,
        place: `S${spot.turn + 1}`,
        round: spot.phase === "bid1" ? 1 : 2,
        bidsBefore: spot.log.length,
        call,
        lab: round4(lab.mean),
        labError: round4(lab.error),
        labKept: round4(result.kept),
        played: round4(mean),
        playedError: round4(error),
        playedDeals: diffs.length,
        playedKept: round4(fit.deals.length / fit.tries),
        z: round4((lab.mean - mean) / Math.hypot(lab.error, error)),
      }) + "\n",
    );
  }
}
