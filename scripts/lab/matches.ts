import { writeFileSync } from "node:fs";
import { createDeck } from "../../src/engine/cards";
import { type HandState, type Seat, type Team, applyAction, dealHand, nextSeat, teamOf } from "../../src/engine/hand";
import { createRng, mixSeed, shuffle } from "../../src/engine/rng";
import { observe } from "../../src/engine/view";
import { BOT_LEVELS, chooseAction } from "../../src/ai/search";
import { type EquityName, type EquityTable, equityTable, leafValues } from "../../src/lab/equity";

/**
 * Matches between Expert bots from a chosen score, for checking the equity
 * table against play and for setting bots that play to the score against
 * bots that don't.
 *
 *   # the dealing side's share of wins from 9-6 (dealer's score first), 1200 games
 *   node scripts/lab/run.mjs scripts/lab/matches.ts forced dealer=9 other=6 seeds=1200 out=<file>
 *   # duplicate matches, score-aware Experts against plain ones, from 0-0
 *   node scripts/lab/run.mjs scripts/lab/matches.ts duplicate seeds=500 first=1 out=<file>
 *
 * Every game's deals come from its seed: hand h of game `seed` is the deck
 * shuffled with mixSeed(mixSeed(seed, MATCH_SALT), h).
 */

const MATCH_SALT = 9311;

/** Which sides play to the score, and with which table: null plays every hand for points. */
type Aware = readonly [EquityTable | null, EquityTable | null];

interface Played {
  readonly winner: Team;
  readonly hands: number;
  readonly scores: readonly [number, number];
}

/** One game to 10 from `scores`, `dealer` dealing the first hand. */
export function playGame(seed: number, scores: readonly [number, number], dealer: Seat, aware: Aware, salt: number): Played {
  const s: [number, number] = [scores[0], scores[1]];
  let d = dealer;
  for (let h = 1; ; h++) {
    const deck = shuffle(createDeck(), createRng(mixSeed(mixSeed(seed, MATCH_SALT), h)));
    let hand: HandState = dealHand(deck, d);
    const leaf = [0, 1].map((team) => (aware[team] ? leafValues(aware[team]!, s, d) : undefined));
    for (let k = 0; hand.phase !== "done"; k++) {
      const own = leaf[teamOf(hand.turn)];
      hand = applyAction(hand, chooseAction(observe(hand, hand.turn), { ...BOT_LEVELS.expert, seed: mixSeed(mixSeed(salt, h), k), ...(own ? { leaf: own } : {}) }).action);
    }
    const r = hand.result!;
    if (r.kind === "played") {
      s[r.scoringTeam] += r.points;
      if (s[r.scoringTeam] >= 10) return { winner: r.scoringTeam, hands: h, scores: s };
    }
    d = nextSeat(d);
  }
}

const table = (name: string | undefined): EquityTable | null => (name && name !== "none" ? equityTable(name as EquityName) : null);

/** Games from a forced score: how often the side dealing the first hand wins. `aware` names a table for everyone to play to. */
export function forced({ dealer = 0, other = 0, seeds = 100, first = 1, out, aware }: { dealer?: number; other?: number; seeds?: number; first?: number; out?: string; aware?: string }): void {
  const t = table(aware);
  let wins = 0;
  let hands = 0;
  const started = Date.now();
  for (let seed = first; seed < first + seeds; seed++) {
    // The dealing side sits South/North in half the games and West/East in the other half.
    const seat = (seed % 4) as Seat;
    const team = teamOf(seat);
    const scores: [number, number] = team === 0 ? [dealer, other] : [other, dealer];
    const game = playGame(seed, scores, seat, [t, t], mixSeed(seed, dealer * 10 + other));
    if (game.winner === team) wins++;
    hands += game.hands;
  }
  const result = { kind: "forced", dealer, other, aware: aware ?? "none", first, seeds, wins, hands, seconds: Math.round((Date.now() - started) / 1000) };
  if (out) writeFileSync(out, JSON.stringify(result) + "\n");
  console.log(JSON.stringify(result));
}

/**
 * Duplicate matches: every seed is played twice on the same cards, bots A
 * as South/North and then as West/East. A plays to the score with table
 * `a` (default "blind": the table of players who don't), B with `b`
 * (default none: plain Experts). `us`/`them` start every game at a score.
 */
export function duplicate({ seeds = 50, first = 1, out, a = "blind", b = "none", start = 0 }: { seeds?: number; first?: number; out?: string; a?: string; b?: string; start?: number }): void {
  const [ta, tb] = [table(a), table(b)];
  const t = { kind: "duplicate", a, b, start, first, seeds, games: 0, wins: 0, pairs: 0, pairSquares: 0, hands: 0, seconds: 0 };
  const started = Date.now();
  for (let seed = first; seed < first + seeds; seed++) {
    let pairWins = 0;
    for (const aTeam of [0, 1] as const) {
      const game = playGame(seed, [start, start], (seed % 4) as Seat, aTeam === 0 ? [ta, tb] : [tb, ta], mixSeed(seed, 2 + aTeam));
      t.games++;
      t.hands += game.hands;
      if (game.winner === aTeam) pairWins++;
    }
    t.pairs++;
    t.wins += pairWins;
    t.pairSquares += pairWins * pairWins;
  }
  t.seconds = Math.round((Date.now() - started) / 1000);
  if (out) writeFileSync(out, JSON.stringify(t) + "\n");
  console.log(JSON.stringify(t));
}
