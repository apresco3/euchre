import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { type Card, cardKey, createDeck } from "../../src/engine/cards";
import { type Action, type HandState, type Rules, type Seat, type Team, actionEquals, applyAction, dealHand, nextSeat, teamOf } from "../../src/engine/hand";
import { createRng, mixSeed, shuffle } from "../../src/engine/rng";
import { type PlayerView, observe } from "../../src/engine/view";
import { BOT_LEVELS, type BotLevel, type LeafValues, chooseAction, evaluatePerDeal, mean, pickIndex } from "../../src/ai/search";
import { type EquityName, type EquityTable, equityTable, leafValues, tableFor, winProbability } from "../../src/lab/equity";

/**
 * Matches between Expert bots from a chosen score, for checking the equity
 * table against play and for setting bots that play to the score against
 * bots that don't.
 *
 *   # the dealing side's share of wins from 9-6 (dealer's score first), 1200 games
 *   node scripts/lab/run.mjs scripts/lab/matches.ts forced dealer=9 other=6 seeds=1200 out=<file>
 *   # duplicate matches, score-aware Experts against plain ones, from 0-0 and from 9-6 and 6-9
 *   node scripts/lab/run.mjs scripts/lab/matches.ts duplicate starts=0-0,9-6,6-9 seeds=500 first=1 out=<file>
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

/** The leaf that gives back which way each deal ended (LeafValues' own order) instead of what that is worth. */
const ENDINGS: LeafValues = [0, 1].map(() => [0, 1, 2, 3, 4, 5, 6, 7, 8]);
const POINTS = [-2, 1, 2, 4, 2, -1, -2, -4, 0];

/**
 * A level's choices for one seed, each position searched once however often
 * the games of that seed come to it. A search deals and solves the same
 * whatever the hand is worth, so its endings are kept and read off for
 * points or for any score: the same move chooseAction makes (`checkChooser`
 * holds it to that), for a fraction of the work. (Only Expert's: the other
 * levels do more than search, so theirs are kept whole, one for each score.)
 */
function chooser(salt: number, level: BotLevel = "expert"): (hand: HandState, h: number, k: number, leaf: readonly number[]) => Action {
  const seen = new Map<string, { view: PlayerView; actions: Action[]; endings: number[][] }>();
  const whole = new Map<string, Action>();
  const entire = (hand: HandState, h: number, k: number, leaf: readonly number[]): Action => {
    const key = `${h} ${leaf.join()} ${JSON.stringify(hand.log)}`;
    let action = whole.get(key);
    if (!action) whole.set(key, (action = chooseAction(observe(hand, hand.turn), { ...BOT_LEVELS[level], seed: mixSeed(mixSeed(salt, h), k), leaf: [leaf, leaf] }).action));
    return action;
  };
  if (level !== "expert") return entire;
  return (hand, h, k, leaf) => {
    // A bid, and a lone caller's card, is scored by chances of each ending and not by one ending a deal.
    if (hand.phase === "bid1" || hand.phase === "bid2" || hand.alone) return entire(hand, h, k, leaf);
    const key = `${h} ${JSON.stringify(hand.log)}`;
    let e = seen.get(key);
    if (!e) {
      const view = observe(hand, hand.turn);
      const { actions, perDeal } = evaluatePerDeal(view, { ...BOT_LEVELS.expert, seed: mixSeed(mixSeed(salt, h), k), leaf: ENDINGS });
      seen.set(key, (e = { view, actions, endings: perDeal }));
    }
    const values = e.actions.map((action, i) => ({ action, value: mean(e.endings[i]!.map((x) => leaf[x]!)) }));
    return values[pickIndex(values, e.view, BOT_LEVELS.expert)]!.action;
  };
}

/** The kind of a changed move, by the move made for points and the one made for the score. */
function changeKind(hand: HandState, plain: Action, aware: Action): string {
  if (hand.phase === "play") return hand.maker !== null && teamOf(hand.maker) === teamOf(hand.turn) ? "card, making" : "card, defending";
  if (hand.phase === "discard") return "discard";
  if (aware.type === "pass") return "passes instead of calling";
  if (plain.type === "pass") return isAlone(aware) ? "calls alone instead of passing" : "calls instead of passing";
  if (isAlone(plain) !== isAlone(aware)) return isAlone(aware) ? "goes alone" : "takes partner along";
  return "names another suit";
}
const isAlone = (a: Action) => (a.type === "orderUp" || a.type === "callTrump") && a.alone;

/** The first move of a game that playing to the score changed. */
interface Change {
  readonly hand: number;
  readonly dealer: Seat;
  readonly seat: Seat;
  readonly score: readonly [number, number];
  readonly kind: string;
  readonly held: string;
  readonly up: string;
  readonly log: string;
  readonly plain: string;
  readonly aware: string;
}

const show = (a: Action) => (a.type === "play" || a.type === "discard" ? cardKey(a.card) : `${a.type}${a.type === "callTrump" ? ` ${a.suit}` : ""}${isAlone(a) ? " alone" : ""}`);

/**
 * Duplicate matches from chosen scores: A plays to the score with table `a`
 * ("blind", the table of players who don't; "none" plays for points, "even"
 * goes through the score-aware path with plain points), the others for
 * points. Every seed is played with A as South/North and again as West/East
 * on the same cards, A starting on the first figure of each of `starts`
 * and the others on the second. Beside each game the same one is played with A for
 * points too (same cards, same seeds for every search), so the gain is a
 * paired difference: games only part where A's play does. Figures are kept
 * seed by seed (`plain` and `aware`, A's wins of 2 as digits).
 */
export function duplicate({ seeds = 50, first = 1, starts = "0-0", a = "blind", level = "expert", stick = 1, out }: { seeds?: number; first?: number; starts?: string; a?: string; level?: BotLevel; stick?: number; out?: string }): void {
  const rules: Rules = { stickTheDealer: stick !== 0, pointsToWin: 10 };
  const equity = a === "even" || a === "none" ? null : stick ? table(a) : equityTable("noStick");
  const cells = starts.split(",").map((start) => ({ start, plain: "", aware: "", hands: 0, oneHand: [] as number[], changes: [] as (Change & { seed: number; aTeam: Team; before: boolean; after: boolean })[] }));
  const worth = tableFor(rules);
  const began = Date.now();
  for (let seed = first; seed < first + seeds; seed++) {
    const choose = chooser(mixSeed(seed, MATCH_SALT + 1), level);
    const decks: Card[][] = [];
    const dealer = (seed % 4) as Seat;
    const play = (scores: readonly [number, number], awareTeam: Team | null) => {
      const s: [number, number] = [scores[0], scores[1]];
      let d = dealer;
      let change: Change | null = null;
      let oneHand = 0;
      for (let h = 1; ; h++) {
        const deck = (decks[h] ??= shuffle(createDeck(), createRng(mixSeed(mixSeed(seed, MATCH_SALT), h))));
        let hand = dealHand(deck, d, rules);
        const leaf = awareTeam === null || a === "none" ? null : equity ? leafValues(equity, s, d)[awareTeam]! : POINTS;
        for (let k = 0; hand.phase !== "done"; k++) {
          const own = leaf && teamOf(hand.turn) === awareTeam ? leaf : null;
          const action = choose(hand, h, k, own ?? POINTS);
          if (own && !change) {
            const plain = choose(hand, h, k, POINTS);
            if (!actionEquals(plain, action)) change = { hand: h, dealer: d, seat: hand.turn, score: [s[0], s[1]], kind: changeKind(hand, plain, action), held: hand.hands[hand.turn]!.map(cardKey).join(" "), up: cardKey(hand.upcard), log: hand.log.map((e) => `${e.seat}:${show(e.action)}`).join(" "), plain: show(plain), aware: show(action) };
          }
          hand = applyAction(hand, action);
        }
        const r = hand.result!;
        d = nextSeat(d);
        if (r.kind === "played") s[r.scoringTeam] += r.points;
        if (h === 1) oneHand = winProbability(worth, s[0], s[1], teamOf(d) === 0);
        if (Math.max(s[0], s[1]) >= 10) return { winner: (s[0] >= 10 ? 0 : 1) as Team, hands: h, change, oneHand };
      }
    };
    for (const cell of cells) {
      const [us, them] = cell.start.split("-").map(Number) as [number, number];
      const wins = { plain: 0, aware: 0 };
      let gained = 0;
      for (const aTeam of [0, 1] as const) {
        const scores: [number, number] = aTeam === 0 ? [us, them] : [them, us];
        const plain = play(scores, null);
        const aware = play(scores, aTeam);
        if (plain.winner === aTeam) wins.plain++;
        if (aware.winner === aTeam) wins.aware++;
        cell.hands += aware.hands;
        gained += (aware.oneHand - plain.oneHand) * (aTeam === 0 ? 1 : -1);
        if (aware.change) cell.changes.push({ seed, aTeam, before: plain.winner === aTeam, after: aware.winner === aTeam, ...aware.change });
      }
      cell.plain += wins.plain;
      cell.aware += wins.aware;
      cell.oneHand.push(Math.round((gained / 2) * 1e5) / 1e5);
    }
  }
  const result = { kind: "duplicate", a, level, stick: rules.stickTheDealer, first, seeds, seconds: Math.round((Date.now() - began) / 1000), cells };
  if (out) writeFileSync(out, JSON.stringify(result) + "\n");
  for (const c of cells) console.log(`${c.start}: ${summary([c])}`);
  console.log(`${result.seconds}s`);
}

type Cell = { start: string; plain: string; aware: string; oneHand: number[]; changes: (Change & { before: boolean; after: boolean })[] };

/** A mean and its 95% margin, in per cent. */
function percent(xs: readonly number[]): [number, number] {
  const m = mean(xs);
  const error = Math.sqrt(xs.reduce((t, x) => t + (x - m) ** 2, 0) / (xs.length - 1) / xs.length);
  return [Math.round(10000 * m) / 100, Math.round(19600 * error) / 100];
}

/** A's share of wins playing to the score and for points, and the gain (seeds, not games, are independent). */
function shares(cells: readonly Pick<Cell, "plain" | "aware">[]) {
  const [plain, aware] = (["plain", "aware"] as const).map((k) => cells.flatMap((c) => [...c[k]].map((x) => Number(x) / 2)));
  return { games: 2 * aware!.length, toTheScore: percent(aware!), forPoints: percent(plain!), gain: percent(aware!.map((x, i) => x - plain![i]!)) };
}

function summary(cells: readonly Pick<Cell, "plain" | "aware">[]): string {
  const s = shares(cells);
  const of = ([m, e]: readonly [number, number]) => `${m.toFixed(2)}% ±${e.toFixed(2)}`;
  return `${s.games} games, to the score ${of(s.toTheScore)}, for points ${of(s.forPoints)}, gain ${of(s.gain)}`;
}

/**
 * Adds up `duplicate`'s files in `dir` into scripts/lab/results/matches.json:
 * the gain from each score, the same gain read off the match-equity table
 * after the first hand only (less noise, but it trusts the table), and the
 * games gained and lost by the kind of the first move that changed.
 */
export function duplicateReport({ dir, out = "scripts/lab/results/matches.json" }: { dir: string; out?: string }): void {
  const cells = new Map<string, Cell[]>();
  for (const name of readdirSync(dir).filter((n) => /^\w+-\d+\.json$/.test(n))) {
    const file = JSON.parse(readFileSync(`${dir}/${name}`, "utf8")) as { a: string; level?: BotLevel; stick: boolean; cells: Cell[] };
    for (const c of file.cells) {
      const key = `${c.start}${file.level && file.level !== "expert" ? `, ${file.level}` : ""}${file.stick ? "" : ", no stick"}${file.a === "blind" ? "" : `, ${file.a}`}`;
      cells.set(key, [...(cells.get(key) ?? []), c]);
    }
  }
  const starts = [...cells].map(([start, cs]) => {
    const games = cs.reduce((n, c) => n + 2 * c.plain.length, 0);
    const kinds = new Map<string, { changed: number; won: number; lost: number }>();
    for (const c of cs.flatMap((x) => x.changes)) {
      const k = kinds.get(c.kind) ?? { changed: 0, won: 0, lost: 0 };
      k.changed++;
      if (c.after && !c.before) k.won++;
      if (c.before && !c.after) k.lost++;
      kinds.set(c.kind, k);
    }
    const byKind = [...kinds].sort((x, y) => y[1].changed - x[1].changed).map(([kind, k]) => ({ kind, ...k, gain: Math.round((10000 * (k.won - k.lost)) / games) / 100 }));
    return { start, ...shares(cs), firstHandOnly: percent(cs.flatMap((c) => c.oneHand)), byKind };
  });
  writeFileSync(out, `{\n "note": "Per cent, with 95% margins. See duplicate and duplicateReport in scripts/lab/matches.ts.",\n "starts": [\n${starts.map((s) => "  " + JSON.stringify(s)).join(",\n")}\n ]\n}\n`);
  for (const [start, cs] of cells) {
    console.log(`${start}: ${summary(cs)}`);
    const s = starts.find((x) => x.start === start)!;
    console.log(`   first hand only: ${s.firstHandOnly.join(" ±")}`);
    for (const k of s.byKind) console.log(`   ${k.kind.padEnd(32)} changed ${k.changed}, won ${k.won}, lost ${k.lost}: ${k.gain}`);
  }
}

/** Holds `duplicate`'s shared searches to chooseAction itself, for points and to the score. */
export function checkChooser({ seeds = 20 }: { seeds?: number }): void {
  let moves = 0;
  for (let seed = 1; seed <= seeds; seed++) {
    const choose = chooser(seed);
    const dealer = (seed % 4) as Seat;
    const leaf = leafValues(equityTable("blind"), [9 - (seed % 3), 6 + (seed % 4)], dealer);
    let hand = dealHand(shuffle(createDeck(), createRng(seed)), dealer);
    for (let k = 0; hand.phase !== "done"; k++) {
      const options = { ...BOT_LEVELS.expert, seed: mixSeed(mixSeed(seed, 1), k) };
      const view = observe(hand, hand.turn);
      const plain = chooseAction(view, options).action;
      const aware = chooseAction(view, { ...options, leaf }).action;
      if (!actionEquals(plain, choose(hand, 1, k, POINTS)) || !actionEquals(aware, choose(hand, 1, k, leaf[teamOf(hand.turn)]!))) throw new Error(`Seed ${seed}, move ${k}: not chooseAction's move`);
      moves += 2;
      hand = applyAction(hand, seed % 2 ? plain : aware);
    }
  }
  console.log(`${moves} moves, all as chooseAction`);
}
