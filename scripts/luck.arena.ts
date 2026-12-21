import { it } from "vitest";
import { type Seat, SEATS, dealHand, teamOf } from "../src/engine/hand";
import { type MatchState, deckFor, firstDealerFor } from "../src/engine/match";
import { SUITS, effectiveSuit, isLeftBower, isRightBower } from "../src/engine/cards";
import { matchHands, replayHand } from "../src/engine/timeline";
import { handValue } from "../src/ai/heuristic";
import type { BotLevel } from "../src/ai/search";
import { DEFAULT_ANALYSIS, type DecisionReview, type GameReview, buildHandReview, decisionSeed, optionsFor, reviewDecision, summarize, withTable } from "../src/analysis/analyze";
import { dealValue } from "../src/analysis/dealValue";
import { DEAL_PLAYOUTS, dealSeed, splitLuck } from "../src/analysis/luck";
import { type Bot, env, levelBot, playMatch, randomBot, rulesBot, selected } from "./lib";

/**
 * Checks "Cards or play?" (src/analysis/luck.ts), the split of a game's
 * result into cards and play, and the fairness of the deal itself.
 *
 *   RUN=luck npm run arena          # bot games, each reviewed as the app reviews it, and split
 *   RUN=luck-edge npm run arena     # what dealing is worth (DEALER_EDGE), and deal values by seat
 *   RUN=luck-deals npm run arena    # dealt hand strength by seat over many deals: no playouts, a few seconds
 *
 * `RUN=luck`: GAMES games (default 2) from FIRST_SEED (default 1). Every
 * seat is a table bot (TABLE=casual|strong|expert, default expert) except
 * that WHO=rules|random|casual|strong puts that player in the reviewed seat,
 * as a stand-in for a person who gives points away; ALL=rules|random seats
 * that player everywhere (the review still plays hands out with the TABLE's
 * bots, as it does for a shared game). The reviewed seat goes
 * round the table with the seed (SEAT=0..3 fixes it), so the figures can be
 * compared by seat. Each game is reviewed with the app's own settings and
 * seeds (the same numbers the app shows for that game) and prints one
 * `LUCK {...}` row. Every AGAIN-th game (default 4; 0 for none) is reviewed
 * a second time on other seeds, for how far the figures move between runs.
 * A game takes two or three minutes of one core, so shard it:
 *
 *   SHARDS=8 SEEDS=10 RUN=luck sh scripts/shards.sh > luck.log   # SEEDS is the games per shard
 *   node scripts/luck.mjs < luck.log                              # the report
 *
 * (`shards.sh` prints nothing useful for this script by itself; run the
 * shards by hand as below to keep the rows.)
 *
 *   for i in 0 1 2 3 4 5 6 7; do FIRST_SEED=$((1 + i * 10)) GAMES=10 RUN=luck npm run arena > luck-$i.log & done; wait
 *   cat luck-*.log | node scripts/luck.mjs
 *
 * `RUN=luck-edge`: DEALS deals (default 400), PLAYOUTS playouts each
 * (default 8), prints `EDGE {...}` rows for luck.mjs: the mean value of a
 * deal to the dealer's side, and by table seat.
 */

const PLAYERS: Record<string, Bot> = { random: randomBot, rules: rulesBot, casual: levelBot("casual"), strong: levelBot("strong"), expert: levelBot("expert") };

declare const process: { cpuUsage(): { user: number } };
const cpuSeconds = () => process.cpuUsage().user / 1e6;

/**
 * The review of `seat`'s game as the app's worker pool makes it (same
 * settings, same seed for every decision and deal), or, with a `salt`, the
 * same review on other seeds.
 */
function reviewGame(match: MatchState, seat: Seat, level: BotLevel, salt = 0): GameReview {
  const options = withTable({ ...DEFAULT_ANALYSIS, level }, seat);
  const hands = matchHands(match).map((finished, i) => {
    const handNumber = i + 1;
    const states = replayHand(match, handNumber, finished);
    const reviews: DecisionReview[] = finished.log.map(({ seat: actor, action }, step) =>
      reviewDecision(states[step]!, action, step, optionsFor(options, actor === seat), decisionSeed((match.seed ^ salt) >>> 0, handNumber, step)),
    );
    const deal = dealValue(states[0]!, dealSeed((match.seed ^ salt) >>> 0, handNumber), options.dealPlayouts ?? DEAL_PLAYOUTS);
    return { ...buildHandReview(handNumber, states, seat, reviews, true), deal };
  });
  return summarize(seat, hands);
}

const r3 = (x: number) => +x.toFixed(3);

function figures(review: GameReview) {
  const split = splitLuck(review)!;
  const lost = (s: Seat) => r3(review.players[s]!.pointsLost);
  return {
    result: split.result,
    cards: r3(split.cards),
    you: r3(split.you),
    partner: r3(split.partner),
    opponents: r3(split.opponents),
    dealt: r3(split.dealt!),
    turn: r3(split.turn),
    fell: r3(split.fell!),
    // Points given up by each seat as the review shows them, in table order from the reviewed one: self, left, partner, right.
    lost: [0, 1, 2, 3].map((k) => lost(((review.seat + k) % 4) as Seat)),
    // The same by the even-handed estimate the split uses (evenLoss in analyze.ts).
    even: [0, 1, 2, 3].map((k) => r3(review.hands.reduce((n, h) => n + [...h.decisions, ...(h.others ?? [])].reduce((m, d) => (d.seat === (review.seat + k) % 4 ? m + (d.evenLoss ?? d.loss) : m), 0), 0))),
    split,
  };
}

it.runIf(selected("luck"))("cards or play: bot games reviewed and split", () => {
  const games = Number(env.GAMES ?? env.SEEDS ?? 2);
  const first = Number(env.FIRST_SEED ?? 1);
  const level = (env.TABLE ?? "expert") as BotLevel;
  const again = Number(env.AGAIN ?? 4);
  const all = env.ALL;
  const who = all ? `${all} everywhere` : (env.WHO ?? level);
  const south = PLAYERS[all ?? env.WHO ?? level]!;
  const rest = PLAYERS[all ?? level]!;
  for (let seed = first; seed < first + games; seed++) {
    const seat = (env.SEAT !== undefined ? Number(env.SEAT) : seed % 4) as Seat;
    const match = playMatch(seed, (s) => (s === seat ? south : rest));
    const start = cpuSeconds();
    const review = reviewGame(match, seat, level);
    const seconds = cpuSeconds() - start;
    const t = cpuSeconds();
    matchHands(match).forEach((h, i) => dealValue(replayHand(match, i + 1, h)[0]!, dealSeed(match.seed, i + 1)));
    const dealSeconds = cpuSeconds() - t;
    const { split, ...f } = figures(review);
    const team = teamOf(seat);
    const row: Record<string, unknown> = {
      seed,
      seat,
      who,
      table: level,
      firstDealer: firstDealerFor(seed),
      won: match.winner === team ? 1 : 0,
      ...f,
      // Per hand: dealer's place from the reviewed seat (0 self, 1 left, 2 partner, 3 right), result, dealt, fell, cards, standard error of dealt.
      hands: split.hands.map((h) => [(h.dealer - seat + 4) % 4, h.result, r3(h.dealt!), r3(h.fell!), r3(h.cards), r3(h.dealtError ?? 0)]),
      seconds: +seconds.toFixed(1),
      dealSeconds: +dealSeconds.toFixed(2),
    };
    if (again > 0 && (seed - first) % again === 0) {
      const { split: _, ...g } = figures(reviewGame(match, seat, level, 0x9e3779b9));
      row.again = g;
    }
    console.log(`LUCK ${JSON.stringify(row)}`);
  }
});

it.runIf(selected("luck-edge"))("what dealing is worth, and deal values by seat", () => {
  const deals = Number(env.DEALS ?? 400);
  const first = Number(env.FIRST_SEED ?? 1);
  const playouts = Number(env.PLAYOUTS ?? 8);
  // Deals exactly as matches make them: hand `n` of the match with seed `s`, the dealer going round from the seed's first.
  for (let i = 0; i < deals; i++) {
    const seed = first + Math.floor(i / 8);
    const handNumber = 1 + (i % 8);
    const dealer = ((firstDealerFor(seed) + handNumber - 1) % 4) as Seat;
    const start = dealHand(deckFor(seed, handNumber), dealer);
    const v = dealValue(start, dealSeed(seed, handNumber), playouts);
    // Value to team 0 (South and North), and who dealt.
    console.log(`EDGE ${JSON.stringify({ seed, hand: handNumber, dealer, value: r3(v.value), error: r3(v.error) })}`);
  }
});

it.runIf(selected("luck-deals"))("dealt hand strength by seat", () => {
  const deals = Number(env.DEALS ?? 400_000);
  const first = Number(env.FIRST_SEED ?? 1);
  /** Per measure, per group: sum and sum of squares. */
  const measures = ["jacks", "aces", "trump in the upcard's suit", "right bower of the upcard's suit", "either bower of the upcard's suit", "hand value, best suit as trump", "hand value, upcard's suit as trump"] as const;
  const tally = () => measures.map(() => SEATS.map(() => ({ n: 0, sum: 0, squares: 0 })));
  const bySeat = tally();
  const byPlace = tally();
  let dealt = 0;
  for (let seed = first; dealt < deals; seed++) {
    for (let handNumber = 1; handNumber <= 8 && dealt < deals; handNumber++, dealt++) {
      const dealer = ((firstDealerFor(seed) + handNumber - 1) % 4) as Seat;
      const hand = dealHand(deckFor(seed, handNumber), dealer);
      const up = hand.upcard;
      for (const seat of SEATS) {
        const cards = hand.hands[seat]!;
        const place = (seat - dealer + 4) % 4;
        const x = [
          cards.filter((c) => c.rank === "J").length,
          cards.filter((c) => c.rank === "A").length,
          cards.filter((c) => effectiveSuit(c, up.suit) === up.suit).length,
          cards.some((c) => isRightBower(c, up.suit)) ? 1 : 0,
          cards.some((c) => isRightBower(c, up.suit) || isLeftBower(c, up.suit)) ? 1 : 0,
          Math.max(...SUITS.map((s) => handValue(cards, s))),
          // The hand alone: nobody has picked the upcard up.
          handValue(cards, up.suit),
        ];
        x.forEach((v, m) => {
          for (const cell of [bySeat[m]![seat]!, byPlace[m]![place]!]) {
            cell.n++;
            cell.sum += v;
            cell.squares += v * v;
          }
        });
      }
    }
  }
  const show = (cell: { n: number; sum: number; squares: number }) => {
    const mean = cell.sum / cell.n;
    const se = Math.sqrt(Math.max(0, cell.squares / cell.n - mean * mean) / cell.n);
    return `${mean.toFixed(4)} ± ${se.toFixed(4)}`;
  };
  /** Largest gap between two groups, in standard errors of that gap. */
  const spread = (cells: { n: number; sum: number; squares: number }[]) => {
    let worst = 0;
    for (const a of cells)
      for (const b of cells) {
        const [ma, mb] = [a.sum / a.n, b.sum / b.n];
        const se = Math.sqrt(Math.max(0, a.squares / a.n - ma * ma) / a.n + Math.max(0, b.squares / b.n - mb * mb) / b.n);
        if (se > 0) worst = Math.max(worst, Math.abs(ma - mb) / se);
      }
    return worst.toFixed(1);
  };
  console.log(`${dealt} deals as matches make them (seeds ${first}.., hands 1-8 of each; dealer from the seed, passing left). Mean per hand ± standard error.`);
  console.log(`By seat at the table (the same shuffle deals every seat; nothing looks at who sits where):`);
  measures.forEach((name, m) => console.log(`  ${name.padEnd(36)} South ${show(bySeat[m]![0]!)}  West ${show(bySeat[m]![1]!)}  North ${show(bySeat[m]![2]!)}  East ${show(bySeat[m]![3]!)}  widest gap ${spread(bySeat[m]!)} se`));
  console.log(`By place from the dealer:`);
  measures.forEach((name, m) => console.log(`  ${name.padEnd(36)} dealer ${show(byPlace[m]![0]!)}  left ${show(byPlace[m]![1]!)}  across ${show(byPlace[m]![2]!)}  right ${show(byPlace[m]![3]!)}  widest gap ${spread(byPlace[m]!)} se`));
});
