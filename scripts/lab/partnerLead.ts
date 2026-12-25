import { appendFileSync, readFileSync } from "node:fs";
import { quickPass } from "../../src/ai/heuristic";
import { partnerLead } from "../../src/ai/partnerLead";
import { RolloutEvaluator } from "../../src/ai/rollout";
import { type ActionValue, BOT_LEVELS, type BotLevel, chooseAction } from "../../src/ai/search";
import { type Card, cardEquals, cardKey, effectiveSuit, parseCard } from "../../src/engine/cards";
import { type Action, type HandState, applyAction, dealHand, legalActions, teamOf } from "../../src/engine/hand";
import { deckFor } from "../../src/engine/match";
import { mixSeed } from "../../src/engine/rng";
import { observe } from "../../src/engine/view";

/**
 * Trump led to a partner who ordered up from third seat (src/ai/partnerLead.ts), against what the bots led
 * before they had the rule. Expert bots bid the deals themselves; in the rule's spots each lead is played
 * out on the true cards by bots of one level, each seeing only its own. The same spots go through the
 * review's playouts of the two leads, before anything is corrected, to see how far short they are.
 *
 *   node scripts/lab/shards.mjs procs=1 shards=10 per=16000 first=1 -- scripts/lab/partnerLead.ts play out=<dir>/p-{i}.jsonl review=12
 *   node scripts/lab/run.mjs scripts/lab/partnerLead.ts report files=<a,b,...>
 */
interface Row {
  readonly n: number;
  readonly up: string;
  /** The rule's card, what the bots led without it, and the search's best side card. */
  readonly rule: string;
  readonly old: string;
  readonly strong: string;
  readonly side: string;
  /** Hand points, the rule's card then the other: against the old lead where it differs, and against the side card in every spot (`all` only where that was not the old lead). */
  readonly expert?: readonly [number, number];
  readonly strongs?: readonly [number, number];
  readonly all?: readonly [number, number];
  readonly casuals: readonly [number, number];
  /** The review's playouts of the rule's card and of the side card. */
  readonly review?: readonly (readonly number[])[];
}

const cardOf = (a: Action): Card => (a as Extract<Action, { type: "play" }>).card;

function move(s: HandState, level: BotLevel, seed: number, samples?: number): Action {
  const legal = legalActions(s);
  return legal.length === 1 ? legal[0]! : chooseAction(observe(s, s.turn), { ...BOT_LEVELS[level], leadsToPartner: false, ...(samples ? { samples } : {}), seed: mixSeed(seed, s.log.length) }).action;
}

/** Hand points for the leader's side when `card` is led and bots of one level play on. */
function playedOut(start: HandState, card: Card, level: BotLevel, seed: number, samples?: number): number {
  let s = applyAction(start, { type: "play", card });
  while (s.phase !== "done") s = applyAction(s, move(s, level, seed, samples));
  const r = s.result!;
  return r.kind === "thrownIn" ? 0 : r.scoringTeam === teamOf(start.turn) ? r.points : -r.points;
}

/** Deal `n` as it came to the opening lead, where partner ordered up and the rule has a card to lead; null for any other. */
function spot(n: number, seed: number): HandState | null {
  const passes = (s: HandState) => quickPass(observe(s, s.turn)) || move(s, "expert", seed).type === "pass";
  const start = dealHand(deckFor(n, 0x1ead), 3);
  const second = applyAction(start, { type: "pass" });
  const third = applyAction(second, { type: "pass" });
  let s = applyAction(third, { type: "orderUp", alone: false });
  while (s.phase === "discard") s = applyAction(s, legalActions(s)[0]!);
  // (The rule goes by the leader's own cards, so it can be asked before the slow part, which is the bids.)
  if (!partnerLead(observe(s, s.turn)) || quickPass(observe(third, third.turn))) return null;
  const call = move(third, "expert", seed);
  if (call.type !== "orderUp" || call.alone || !passes(start) || !passes(second)) return null;
  s = applyAction(third, call);
  return applyAction(s, move(s, "expert", seed));
}

export function play({ out, seeds, first = 1, review = 0 }: { out: string; seeds: number; first?: number; review?: number }): void {
  for (let n = first; n < first + seeds; n++) {
    const seed = mixSeed(n, 0x1ead);
    const s = spot(n, seed);
    if (!s) continue;
    const view = observe(s, s.turn);
    const rule = partnerLead(view)!;
    const search = { leadsToPartner: false, seed: mixSeed(seed, s.log.length) };
    const { action, values } = chooseAction(view, { ...BOT_LEVELS.expert, ...search });
    const [old, strong] = [cardOf(action), cardOf(chooseAction(view, { ...BOT_LEVELS.strong, ...search }).action)];
    const side = cardOf(values.filter((v) => effectiveSuit(cardOf(v.action), s.trump) !== s.trump).reduce((a: ActionValue, b) => (b.value > a.value ? b : a)).action);
    const pair = (other: Card, level: BotLevel, samples?: number) => [playedOut(s, rule, level, seed, samples), playedOut(s, other, level, seed, samples)] as const;
    let looked: number[][] | undefined;
    if (review > 0) {
      const e = new RolloutEvaluator(view, { playerSamples: 16, bidSamples: 16, exactTricks: 2, table: { level: "expert", human: s.turn }, seed: mixSeed(seed, 0x77) });
      const two = [rule, side].map((c) => e.actions.findIndex((a) => cardEquals(cardOf(a), c)));
      e.actions.forEach((_, i) => two.includes(i) || e.retire(i));
      e.add(review);
      looked = two.map((i) => e.perDeal[i]!);
    }
    const row: Row = {
      n,
      up: cardKey(s.upcard),
      rule: cardKey(rule),
      old: cardKey(old),
      strong: cardKey(strong),
      side: cardKey(side),
      ...(cardEquals(old, rule) ? {} : { expert: pair(old, "expert") }),
      ...(cardEquals(old, side) ? {} : { all: pair(side, "expert", 24) }),
      ...(cardEquals(strong, rule) ? {} : { strongs: pair(strong, "strong") }),
      casuals: pair(side, "casual"),
      ...(looked ? { review: looked } : {}),
    };
    appendFileSync(out, `${JSON.stringify(row)}\n`);
  }
}

export function report({ files }: { files: string }): void {
  const rows = files.split(",").flatMap((f) => readFileSync(f, "utf8").trim().split("\n").map((l) => JSON.parse(l) as Row));
  const text = (xs: readonly number[], digits = 3) => {
    const m = xs.reduce((a, b) => a + b, 0) / xs.length;
    const error = Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / (xs.length - 1) / xs.length);
    return `${m >= 0 ? "+" : ""}${m.toFixed(digits)} ± ${error.toFixed(digits)} (${xs.length})`;
  };
  const gap = ([a, b]: readonly [number, number]) => a - b;
  const table = (r: Row) => (r.expert && r.old === r.side ? r.expert : r.all!);
  const share = (points: number, of: (r: Row) => readonly number[]) => `${((100 * rows.flatMap((r) => of(r)).filter((p) => p === points).length) / rows.flatMap((r) => of(r)).length).toFixed(1)}%`;
  console.log(`${rows.length} spots, hand points for the leader's side; ± is one standard error, the number of spots in brackets`);
  const isTrump = (r: Row, card: string) => effectiveSuit(parseCard(card), parseCard(r.up).suit) === parseCard(r.up).suit;
  for (const [name, of, was] of [["Expert", (r: Row) => r.expert, (r: Row) => r.old], ["Strong", (r: Row) => r.strongs, (r: Row) => r.strong]] as const) {
    console.log(`${name} with the rule less without: ${text(rows.flatMap((r) => (of(r) ? [gap(of(r)!)] : [])))} where the lead changes, ${text(rows.map((r) => (of(r) ? gap(of(r)!) : 0)))} over all the spots`);
    for (const [what, trump] of [["a side card", false], ["a lower trump", true]] as const) {
      const those = rows.filter((r) => of(r) && isTrump(r, was(r)) === trump);
      console.log(`  it led ${what} in ${((100 * those.length) / rows.length).toFixed(1)}% of the spots: ${text(those.map((r) => gap(of(r)!)))}`);
    }
  }
  console.log(`The rule's card less the best side card: Expert bots playing on ${text(rows.map((r) => gap(table(r))))}, Casual bots ${text(rows.map((r) => gap(r.casuals)))}`);
  for (const [what, points] of [["euchred", -2], ["all five", 2]] as const) console.log(`  ${what}: ${share(points, (r) => [table(r)[0]])} after the rule's card, ${share(points, (r) => [table(r)[1]])} after the side card`);
  const looked = rows.filter((r) => r.review);
  const mean = (xs: readonly number[], points?: number) => xs.reduce((a, p) => a + (points === undefined ? p : p === points ? 1 : 0), 0) / xs.length;
  if (looked.length === 0) return;
  console.log(`The review's playouts, uncorrected: ${text(looked.map((r) => mean(r.review![0]!) - mean(r.review![1]!)))}`);
  for (const [what, points] of [["euchred", -2], ["all five", 2]] as const) {
    console.log(`  ${what}, the rule's card less the side card: ${text(looked.map((r) => mean(r.review![0]!, points) - mean(r.review![1]!, points)), 4)}; at the table ${text(rows.map((r) => Number(table(r)[0] === points) - Number(table(r)[1] === points)), 4)}`);
  }
  console.log(`  after the rule's card: euchred ${mean(looked.flatMap((r) => r.review![0]!), -2).toFixed(3)}, one point ${mean(looked.flatMap((r) => r.review![0]!), 1).toFixed(3)}, all five ${mean(looked.flatMap((r) => r.review![0]!), 2).toFixed(3)}`);
}
