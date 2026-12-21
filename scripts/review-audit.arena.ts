import { it } from "vitest";

/**
 * Checks on how far the review's numbers can be trusted, each run by name:
 *
 *   RUN=review-audit     one bidding spot (by default hand 6 of the all-rule-bot match 777, or SPOT=...):
 *                        PART=review the review as shown, PART=values its numbers on a fixed number of deals,
 *                        PART=posterior where its deals put the key cards, PART=truth playouts by the table
 *                        bots on deals where the others' bids fit MODEL=bots|rules|none
 *   RUN=review-scan      reviews South's bids in whole matches and flags numbers that look too sure
 *   RUN=bid-calibration  how well the bid model predicts the bots' real bids
 *   RUN=lead-audit       an opening lead: the review against playouts
 *   RUN=sampling-cost    time spent drawing the review's deals
 *
 * OVERSAMPLE, SPREAD, MAXOVER, FLOOR and BYSUIT override how the review draws its deals (see lib.ts).
 */
import { type Action, type HandState, type Seat, actionEquals, applyAction, dealHand, legalActions, nextSeat, teamOf } from "../src/engine/hand";
import { handWith } from "../src/engine/testing";
import { applyMatchAction, createMatch, deckFor, nextHand } from "../src/engine/match";
import { createRng, mixSeed } from "../src/engine/rng";
import { matchHands, replayHand } from "../src/engine/timeline";
import { type PlayerView, observe } from "../src/engine/view";
import { bidLikelihood, heuristicAction, nextSuit } from "../src/ai/heuristic";
import { RolloutEvaluator } from "../src/ai/rollout";
import { bidWeight, sampleDeal, sampleDeals } from "../src/ai/sampler";
import { BOT_LEVELS, type BotLevel, chooseAction, mean } from "../src/ai/search";
import { DEFAULT_ANALYSIS, reviewDecision, decisionSeed } from "../src/analysis/analyze";
import { env, playMatch, samplingFromEnv, searchBot, selected } from "./lib";

const card = (c: { rank: string; suit: string }) => c.rank + c.suit[0]!.toUpperCase();
const cards = (cs: readonly { rank: string; suit: string }[]) => cs.map(card).join(" ");
export const actionName = (a: Action) =>
  a.type === "pass" ? "pass" : a.type === "orderUp" ? `orderUp${a.alone ? "!" : ""}` : a.type === "callTrump" ? `${a.suit}${a.alone ? "!" : ""}` : `${a.type} ${card(a.card)}`;

/** A match played by the rule-based bot in every seat. */
export function rulesMatch(seed: number) {
  let s = createMatch({ seed });
  while (true) {
    if (s.hand.phase === "done") {
      if (s.winner !== null) return s;
      s = nextHand(s);
      continue;
    }
    s = applyMatchAction(s, heuristicAction(observe(s.hand, s.hand.turn)));
  }
}

/** The 777 spot: hand 6, South's round-2 bid. */
export function spot777(): { before: HandState; step: number; chosen: Action } {
  const match = rulesMatch(777);
  const finished = matchHands(match)[5]!;
  const states = replayHand(match, 6, finished);
  const step = finished.log.findIndex((e, i) => e.seat === 0 && states[i]!.phase === "bid2");
  return { before: states[step]!, step, chosen: finished.log[step]!.action };
}

/** SPOT="dealer|seat|hand|upcard|passes": a bidding spot by the player's cards; the rest is dealt arbitrarily and re-dealt by the sampler. */
function customSpot(text: string): { before: HandState; step: number; chosen: Action } {
  const [dealer, seat, hand, up, passes] = text.split("|") as [string, string, string, string, string];
  const used = new Set([...hand.split(" "), up]);
  const rest = deckFor(1, 1).map(card).filter((c) => !used.has(c));
  const hands = ["", "", "", ""] as [string, string, string, string];
  for (let s = 0; s < 4; s++) hands[s] = s === Number(seat) ? hand : rest.splice(0, 5).join(" ");
  let state = handWith({ dealer: Number(dealer) as Seat, hands, upcard: up, kitty: rest.join(" ") });
  for (let i = 0; i < Number(passes); i++) state = applyAction(state, { type: "pass" });
  if (state.turn !== Number(seat)) throw new Error(`It would be seat ${state.turn}'s turn`);
  return { before: state, step: Number(passes), chosen: { type: "pass" } };
}

/** "pass", "orderUp", "orderUp!", "clubs", "clubs!" (the ! is alone). */
function parseOption(o: string): Action {
  const alone = o.endsWith("!");
  const name = o.replace("!", "");
  if (name === "pass") return { type: "pass" };
  if (name === "orderUp") return { type: "orderUp", alone };
  return { type: "callTrump", suit: name as never, alone };
}

type PassModel = "bots" | "rules" | "none";

/** Deals from the player's information on which `model` players would have bid as they did. */
function dealsFor(view: PlayerView, count: number, seed: number, model: PassModel): { deals: HandState[]; tries: number } {
  const rng = createRng(seed);
  const out: HandState[] = [];
  let tries = 0;
  for (; out.length < count; tries++) {
    const deal = sampleDeal(view, rng);
    let fits = true;
    if (model !== "none") {
      let s: HandState = { ...deal, phase: "bid1", turn: nextSeat(deal.dealer), log: [] };
      for (const [i, bid] of view.bids.entries()) {
        if (bid.seat !== view.seat) {
          const v = observe(s, s.turn);
          const would = model === "rules" ? heuristicAction(v) : chooseAction(v, { samples: 48, seed: mixSeed(seed, tries * 16 + i) }).action;
          if (!actionEquals(would, bid.action)) {
            fits = false;
            break;
          }
        }
        s = applyAction(s, bid.action);
      }
    }
    if (fits) out.push(deal);
  }
  return { deals: out, tries };
}

const CODES = ["euchred", "one", "march", "loner", "oppEuchred", "oppOne", "oppMarch", "oppLoner", "thrownIn"];

function playOut(deal: HandState, option: Action, team: number, seed: number, samples: number): { points: number; code: number; aloneTried: boolean } {
  const bot = searchBot(samples);
  let s = applyAction(deal, option);
  for (let k = 0; s.phase !== "done"; k++) s = applyAction(s, bot.act(s, mixSeed(seed, k)));
  const r = s.result!;
  if (r.kind !== "played") return { points: 0, code: 8, aloneTried: false };
  const mine = r.makers === team;
  const res = r.makerTricks < 3 ? 0 : r.makerTricks < 5 ? 1 : r.alone ? 3 : 2;
  return { points: r.scoringTeam === team ? r.points : -r.points, code: (mine ? 0 : 4) + res, aloneTried: r.alone && !mine };
}

function where(deals: HandState[], me: Seat, key: string): string {
  const n = deals.length;
  const count = [0, 0, 0, 0, 0];
  for (const d of deals) {
    let found = 4;
    d.hands.forEach((h, s) => {
      if (h.some((c) => card(c) === key)) found = s;
    });
    count[found]!++;
  }
  return `${key}: ` + count.map((c, i) => (i === me ? null : `${i === 4 ? "kitty" : "seat" + i} ${((100 * c) / n).toFixed(0)}%`)).filter(Boolean).join(" ");
}

/**
 * Audits one bidding spot: the review's numbers, where the review's sampler
 * puts the key cards, and brute-force truth under different models of how
 * the others bid.
 *   RUN=review-audit PART=review|posterior|truth MODEL=bots|rules|none DEALS=200 SHARD=i/n npm run arena
 */
it.runIf(selected("review-audit"))("audit the 777 spot", () => {
  const { before, step, chosen } = env.SPOT ? customSpot(env.SPOT) : spot777();
  const view = observe(before, before.turn);
  const part = env.PART ?? "review";
  console.log(`hand ${cards(view.hand)} up ${card(view.upcard)} dealer ${view.dealer} bids ${view.bids.map((b) => actionName(b.action)).join(",")} chosen ${actionName(chosen)}`);
  console.log(`truth hands: ${before.hands.map((h, i) => `${i}: ${cards(h)}`).join(" | ")} kitty ${cards(before.kitty)}`);
  if (part === "review") {
    for (const seedOffset of [0, 1, 2]) {
      const r = reviewDecision(before, chosen, step, DEFAULT_ANALYSIS, decisionSeed(777, 6, step) + seedOffset);
      console.log(`REVIEW seed+${seedOffset}: grade ${r.grade} loss ${r.loss.toFixed(2)} deals ${r.deals}`);
      for (const v of r.values) {
        const o = v.outcomes!;
        console.log(`  ${actionName(v.action).padEnd(10)} ${v.value.toFixed(2)}  ` + Object.entries(o).filter(([, p]) => p > 0.005).map(([k, p]) => `${k} ${(100 * p).toFixed(0)}%`).join(" "));
      }
    }
  }
  if (part === "values") {
    // The review's numbers on a fixed number of deals, for a given way of drawing them.
    const sampling = samplingFromEnv();
    const n = Number(env.DEALS ?? 400);
    for (const seed of (env.SEEDS ?? "11").split(",").map(Number)) {
      const ev = new RolloutEvaluator(view, { playerSamples: 16, bidSamples: 16, exactTricks: 2, seed, sampling });
      ev.actions.forEach((a, i) => {
        if (!(env.OPTIONS ?? "pass,clubs").split(",").includes(actionName(a))) ev.retire(i);
      });
      ev.add(n);
      ev.actions.forEach((a, i) => {
        if (ev.isRetired(i)) return;
        const o = ev.outcomes(i);
        console.log(`VALUES ${JSON.stringify(sampling)} seed ${seed} n=${n} ${actionName(a).padEnd(8)} ${mean(ev.perDeal[i]!).toFixed(2)}  ` + Object.entries(o).filter(([, p]) => p > 0.005).map(([k, p]) => `${k} ${(100 * p).toFixed(0)}%`).join(" "));
      });
    }
  }
  if (part === "posterior") {
    const rng = createRng(5);
    const raw: HandState[] = [];
    const w: number[] = [];
    for (let i = 0; i < 4000; i++) {
      const d = sampleDeal(view, rng);
      raw.push(d);
      w.push(bidWeight(view, d, samplingFromEnv().trust));
    }
    const sum = w.reduce((a, b) => a + b, 0);
    const ess = sum ** 2 / w.reduce((a, b) => a + b * b, 0);
    console.log(`weights: mean ${(sum / w.length).toFixed(4)} max ${Math.max(...w).toFixed(3)} ESS ${ess.toFixed(0)} of ${w.length}; share of weight in top 1%: ${([...w].sort((a, b) => b - a).slice(0, 40).reduce((a, b) => a + b, 0) / sum).toFixed(2)}`);
    const weighted = sampleDeals(view, 2000, createRng(6), { ...samplingFromEnv(), spread: 0, oversample: 16 });
    for (const model of (env.MODELS ?? "rules").split(",") as PassModel[]) {
      const { deals, tries } = dealsFor(view, Number(env.DEALS ?? 300), 9, model);
      console.log(`${model} rejection: accepted ${deals.length}/${tries}`);
      for (const k of ["JC", "AC", "QC", "AH", "AD", "JD", "JH"]) console.log(`  ${where(deals, view.seat, k)}`);
    }
    console.log("review sampler (weighted):");
    for (const k of ["JC", "AC", "QC", "AH", "AD", "JD", "JH"]) console.log(`  ${where(weighted, view.seat, k)}`);
    console.log("unweighted:");
    for (const k of ["JC", "AC", "QC", "AH", "AD", "JD", "JH"]) console.log(`  ${where(raw, view.seat, k)}`);
  }
  if (part === "truth") {
    const model = (env.MODEL ?? "bots") as PassModel;
    const [shard, shards] = (env.SHARD ?? "0/1").split("/").map(Number) as [number, number];
    const n = Number(env.DEALS ?? 100);
    const samples = Number(env.SAMPLES ?? 96);
    const { deals, tries } = dealsFor(view, n, 100 + shard, model);
    console.log(`TRIES ${model} ${shard} accepted ${n} of ${tries}`);
    if (!env.SPOT) for (const k of ["JC", "AC", "QC", "AH", "AD", "JD", "JH"]) console.log(`WHERE ${model} ${shard} ${where(deals, view.seat, k)}`);
    const options: Action[] = (env.OPTIONS ?? "pass,clubs").split(",").map(parseOption);
    for (const option of options) {
      const counts = new Array<number>(9).fill(0);
      let total = 0;
      let squares = 0;
      let tried = 0;
      deals.forEach((deal, d) => {
        const r = playOut(deal, option, teamOf(view.seat), mixSeed(1000 + shard, d), samples);
        counts[r.code]!++;
        total += r.points;
        squares += r.points ** 2;
        if (r.aloneTried) tried++;
      });
      console.log(`TRUTH ${model} ${shard}/${shards} ${actionName(option)} n=${n} sum=${total} sq=${squares} oppAloneTried=${tried} counts=${JSON.stringify(counts)} [${CODES.join(",")}]`);
    }
  }
});

/**
 * How well the bid model predicts the table bots' real bids: deals hands,
 * lets the bots bid, and prints for each bid the model's probability of the
 * bid that was made. LEVEL=expert|strong|casual, SEEDS, FIRST_SEED.
 *   RUN=bid-calibration npm run arena
 */
it.runIf(selected("bid-calibration"))("bid model calibration", () => {
  const level = BOT_LEVELS[(env.LEVEL ?? "expert") as BotLevel];
  const first = Number(env.FIRST_SEED ?? 1);
  const seeds = Number(env.SEEDS ?? 300);
  const rows: [number, number, number][] = [];
  for (let seed = first; seed < first + seeds; seed++) {
    let s = dealHand(deckFor(seed, 91), (seed % 4) as Seat);
    for (let k = 0; s.phase === "bid1" || s.phase === "bid2"; k++) {
      const view = observe(s, s.turn);
      const round = s.phase === "bid1" ? 1 : 2;
      const { action } = chooseAction(view, { ...level, seed: seed * 31 + k });
      const stuck = round === 2 && s.turn === s.dealer && s.rules.stickTheDealer;
      // Read as the review reads a bot of that level (plain, by style); STYLE=expert reads every level as an Expert.
      const ctx = { seat: s.turn, dealer: s.dealer, upcard: s.upcard, round, stuck, style: (env.STYLE ?? env.LEVEL ?? "expert") as BotLevel } as const;
      const pPass = stuck ? 0 : bidLikelihood(view.hand, { seat: s.turn, action: { type: "pass" } }, ctx);
      if (!stuck) rows.push([round, +pPass.toFixed(4), action.type === "pass" ? 1 : 0]);
      s = applyAction(s, action);
    }
  }
  console.log(`CALIB ${env.LEVEL ?? "expert"} ${JSON.stringify(rows)}`);
  // Passes predicted against passes made, in five bands of the prediction, and the log-likelihood per bid.
  for (const round of [1, 2]) {
    const here = rows.filter((r) => r[0] === round);
    const bands = [0, 0.2, 0.4, 0.6, 0.8].map((lo) => {
      const band = here.filter((r) => r[1] >= lo && (r[1] < lo + 0.2 || lo === 0.8));
      return `${lo.toFixed(1)}+: said ${(band.reduce((a, r) => a + r[1], 0) / band.length).toFixed(2)}, was ${(band.reduce((a, r) => a + r[2], 0) / band.length).toFixed(2)} (${band.length})`;
    });
    const ll = here.reduce((a, r) => a + Math.log(Math.min(1 - 1e-4, Math.max(1e-4, r[2] ? r[1] : 1 - r[1]))), 0) / here.length;
    console.log(`SUMMARY ${env.LEVEL ?? "expert"} read as ${env.STYLE ?? env.LEVEL ?? "expert"}, round ${round}: ${bands.join("; ")}; log-likelihood per bid ${ll.toFixed(3)}`);
  }
});

/**
 * Reviews South's bids in a few matches and flags numbers that look too
 * sure of themselves: a value beyond ±2 for a bid with partner, making a
 * call over 95% of the time without a bower, the opponents sweeping alone
 * over 15% of the time.
 *   RUN=review-scan SEEDS=777,778 WHO=rules|search npm run arena
 */
it.runIf(selected("review-scan"))("scan bidding reviews for extreme numbers", () => {
  const sampling = samplingFromEnv();
  for (const seed of (env.SEEDS ?? "777").split(",").map(Number)) {
    const match = env.WHO === "search" ? playMatch(seed, () => searchBot(96)) : rulesMatch(seed);
    matchHands(match).forEach((finished, h) => {
      const states = replayHand(match, h + 1, finished);
      finished.log.forEach((entry, step) => {
        const before = states[step]!;
        if (entry.seat !== 0 || (before.phase !== "bid1" && before.phase !== "bid2")) return;
        const r = reviewDecision(before, entry.action, step, { ...DEFAULT_ANALYSIS, sampling }, decisionSeed(match.seed, h + 1, step));
        if (r.grade === "forced") return;
        const view = observe(before, 0);
        const flags: string[] = [];
        const lines = r.values.map((v) => {
          const o = v.outcomes!;
          const alone = v.action.type !== "pass" && "alone" in v.action && v.action.alone;
          const suit = v.action.type === "orderUp" ? before.upcard.suit : v.action.type === "callTrump" ? v.action.suit : null;
          const made = o.makerOne + o.march + o.loner;
          const bowers = suit ? view.hand.filter((c) => c.rank === "J" && (c.suit === suit || c.suit === nextSuit(suit))).length : 0;
          if (!alone && Math.abs(v.value) > 2) flags.push(`${actionName(v.action)} value ${v.value.toFixed(2)}`);
          if (suit && !alone && made > 0.95 && bowers === 0) flags.push(`${actionName(v.action)} makes ${(100 * made).toFixed(0)}% without a bower`);
          if (o.oppLoner > 0.15) flags.push(`${actionName(v.action)} opponents' loner ${(100 * o.oppLoner).toFixed(0)}%`);
          return `    ${actionName(v.action).padEnd(10)} ${v.value.toFixed(2).padStart(6)}  ` + Object.entries(o).filter(([, p]) => p > 0.005).map(([k, p]) => `${k} ${(100 * p).toFixed(0)}%`).join(" ");
        });
        console.log(
          `SCAN seed ${seed} hand ${h + 1} ${before.phase} dealer ${before.dealer} up ${card(before.upcard)} hand ${cards(view.hand)} bids ${view.bids.map((b) => actionName(b.action)).join(",") || "-"}: ` +
            `chose ${actionName(entry.action)}, best ${actionName(r.best)}, ${r.grade} loss ${r.loss.toFixed(2)} ±${(r.lossError ?? 0).toFixed(2)} on ${r.deals} deals${flags.length ? "  FLAGS: " + flags.join("; ") : ""}\n${lines.join("\n")}`,
        );
      });
    });
  }
});

/**
 * An opening lead as maker: the review's value for each card against
 * playouts by the table bots from the same information.
 *   RUN=lead-audit HAND="JD AD QD QS JS" UP=9D DEALER=3 DEALS=300 PLAYER_SAMPLES=16 EXACT=2 npm run arena
 */
it.runIf(selected("lead-audit"))("opening lead: review against bot playouts", () => {
  const hand = env.HAND ?? "JD AD QD QS JS";
  const up = env.UP ?? "9D";
  const dealer = Number(env.DEALER ?? 3) as Seat;
  const used = new Set([...hand.split(" "), up]);
  const rest = deckFor(1, 1).map(card).filter((c) => !used.has(c));
  const hands = ["", "", "", ""] as [string, string, string, string];
  for (let s = 0; s < 4; s++) hands[s] = s === 0 ? hand : rest.splice(0, 5).join(" ");
  let state = handWith({ dealer, hands, upcard: up, kitty: rest.join(" ") });
  while (state.turn !== 0) state = applyAction(state, { type: "pass" });
  state = applyAction(state, { type: "orderUp", alone: false });
  state = applyAction(state, heuristicAction(observe(state, state.turn)));
  while (state.turn !== 0) state = applyAction(state, heuristicAction(observe(state, state.turn)));
  const view = observe(state, 0);
  const n = Number(env.DEALS ?? 300);
  const mode = env.MODE ?? "both";
  if (mode !== "truth") {
    const ev = new RolloutEvaluator(view, { playerSamples: Number(env.PLAYER_SAMPLES ?? 16), exactTricks: Number(env.EXACT ?? 2), seed: 5, sampling: samplingFromEnv() });
    ev.add(n);
    ev.actions.forEach((a, i) => console.log(`LEAD review ${actionName(a)} ${mean(ev.perDeal[i]!).toFixed(3)} ${JSON.stringify(ev.outcomeCounts[i])}`));
  }
  if (mode !== "review") {
    const deals = sampleDeals(view, n, createRng(77), samplingFromEnv());
    const bot = searchBot(Number(env.SAMPLES ?? 96));
    const legal = legalActions(deals[0]!);
    const totals = legal.map(() => 0);
    const counts = legal.map(() => new Array<number>(6).fill(0));
    deals.forEach((deal, d) => {
      legal.forEach((a, i) => {
        let s = applyAction(deal, a);
        for (let k = 0; s.phase !== "done"; k++) s = applyAction(s, bot.act(s, mixSeed(900 + d, k)));
        const r = s.result!;
        if (r.kind !== "played") return;
        totals[i]! += r.scoringTeam === 0 ? r.points : -r.points;
        counts[i]![r.makerTricks]!++;
      });
    });
    legal.forEach((a, i) => console.log(`LEAD playouts ${actionName(a)} ${(totals[i]! / n).toFixed(3)} tricks ${JSON.stringify(counts[i])}`));
  }
});

/** What drawing the review's deals costs: per batch of 40, at each of South's decisions in the 777 hand. RUN=sampling-cost */
it.runIf(selected("sampling-cost"))("cost of drawing the review's deals", () => {
  const match = rulesMatch(777);
  const finished = matchHands(match)[5]!;
  const states = replayHand(match, 6, finished);
  finished.log.forEach((entry, step) => {
    if (entry.seat !== 0) return;
    const view = observe(states[step]!, 0);
    const time = (options: Parameters<typeof sampleDeals>[3]) => {
      const start = performance.now();
      for (let i = 0; i < 20; i++) sampleDeals(view, 40, createRng(i), options);
      return (performance.now() - start) / 20;
    };
    console.log(`COST step ${step} ${view.phase} tricks ${view.tricks.length}: plain ${time(4).toFixed(2)} ms, review ${time(samplingFromEnv()).toFixed(2)} ms per 40 deals`);
  });
});
