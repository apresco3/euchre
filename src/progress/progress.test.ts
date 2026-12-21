import { describe, expect, it } from "vitest";
import type { BotLevel } from "../ai/search";
import { legalActions } from "../engine/hand";
import { type MatchState, applyMatchAction, createMatch, nextHand } from "../engine/match";
import { encodeMatch } from "../engine/record";
import { type HistoryEntry, historyEntry } from "../game/history";
import { emptyProgress, gameKey, withResult } from "../puzzles/store";
import { BADGES, type BadgeContext, earned, matchFacts } from "./badges";
import { matchHeadline } from "./coach";
import { GOAL_TARGETS, goalsMet, weekGoals, weekOf } from "./goals";
import { type World, applyEvent, finishMatch, puzzlesCounted, seeded } from "./index";
import { mergeBadges, mergeProgressStates, mergeRating } from "./merge";
import { BOT_RATINGS, MIN_RATING, PROVISIONAL_GAMES, START_RATING, expectedWin, kFactor, ratingChange } from "./rating";
import { type GameRating, type ProgressState, RECENT_LIMIT, emptyProgressState, emptyRating, parseProgressState, parseProgressText, syncedPart, unratedReason, withGame, withUnrated } from "./store";

/** A whole match of legal moves picked by a fixed rule, so the same seed always gives the same game. */
function played(seed: number): MatchState {
  let match = createMatch({ seed });
  let x = seed;
  while (match.winner === null) {
    if (match.hand.phase === "done") match = nextHand(match);
    const actions = legalActions(match.hand);
    x = (Math.imul(x, 1103515245) + 12345) >>> 0;
    match = applyMatchAction(match, actions[(x >>> 8) % actions.length]!);
  }
  return match;
}
function findMatch(test: (m: MatchState) => boolean, from = 1): MatchState {
  for (let seed = from; seed < from + 3000; seed++) {
    const m = played(seed);
    if (test(m)) return m;
  }
  throw new Error("no such match");
}
const WIN = findMatch((m) => m.winner === 0);
const LOSS = findMatch((m) => m.winner === 1);

const TODAY = { y: 2026, m: 12, d: 21 }; // a Monday
const world = (history: readonly HistoryEntry[] = [], extra: Partial<World> = {}): World => ({ history, practice: emptyProgress(), dailyStreak: 0, today: TODAY, ...extra });
const fresh = (): ProgressState => ({ ...emptyProgressState(), seeded: true });
const game = (k: string, at: number, w: boolean, d: number, l: BotLevel = "expert") => ({ k, s: at, at, l, w, d });

describe("the game rating", () => {
  it("expects an even game against a table of your own rating, and less against a stronger one", () => {
    expect(expectedWin(BOT_RATINGS.strong, "strong")).toBeCloseTo(0.5);
    expect(expectedWin(START_RATING, "expert")).toBeLessThan(0.15);
    expect(expectedWin(START_RATING, "casual")).toBeCloseTo(0.5);
    expect(expectedWin(1400, "casual")).toBeGreaterThan(0.9);
  });

  it("pays more for beating stronger bots and charges less for losing to them", () => {
    const win = (l: BotLevel) => ratingChange(START_RATING, 20, l, true);
    const loss = (l: BotLevel) => ratingChange(START_RATING, 20, l, false);
    expect(win("expert")).toBeGreaterThan(win("strong"));
    expect(win("strong")).toBeGreaterThan(win("casual"));
    expect(loss("expert")).toBeGreaterThan(loss("strong"));
    expect(loss("strong")).toBeGreaterThan(loss("casual"));
    expect(win("casual")).toBeGreaterThanOrEqual(1);
    expect(loss("expert")).toBeLessThanOrEqual(-1);
  });

  it("is in whole points, moves faster while settling, and a win and a loss at even odds cancel", () => {
    expect(kFactor(0)).toBeGreaterThan(kFactor(PROVISIONAL_GAMES));
    for (const level of ["casual", "strong", "expert"] as const) {
      for (const rating of [700, 1000, 1234, 1600, 2100]) {
        expect(Number.isInteger(ratingChange(rating, 3, level, true))).toBe(true);
        expect(ratingChange(rating, 3, level, true)).toBeGreaterThan(0);
        expect(ratingChange(rating, 3, level, false)).toBeLessThan(0);
      }
    }
    expect(ratingChange(1300, 30, "strong", true)).toBe(12);
    expect(ratingChange(1300, 30, "strong", false)).toBe(-12);
  });

  it("never goes under the floor", () => {
    expect(ratingChange(MIN_RATING, 30, "casual", false)).toBe(0);
    expect(ratingChange(MIN_RATING + 1, 0, "casual", false)).toBe(-1);
  });

  it("keeps the count, the wins, the streak and the best", () => {
    let g = emptyRating();
    g = withGame(g, { k: "a", s: 1, at: 1, l: "expert", w: true }).game;
    g = withGame(g, { k: "b", s: 2, at: 2, l: "expert", w: true }).game;
    const top = g.rating;
    g = withGame(g, { k: "c", s: 3, at: 3, l: "expert", w: false }).game;
    expect(g).toMatchObject({ games: 3, wins: 2, streak: 0, bestStreak: 2, peak: top });
    expect(g.rating).toBeLessThan(top);
    expect(g.recent.map((r) => r.k)).toEqual(["c", "b", "a"]);
    expect(g.rating).toBe(START_RATING + g.recent.reduce((n, r) => n + r.d, 0));
  });

  it("settles near a level's rating for a player who wins half their games there", () => {
    let g = emptyRating();
    for (let i = 0; i < 400; i++) g = withGame(g, { k: `g${i}`, s: i, at: i, l: "strong", w: i % 2 === 0 }).game;
    expect(Math.abs(g.rating - BOT_RATINGS.strong)).toBeLessThan(30);
    expect(g.recent.length).toBe(RECENT_LIMIT);
  });
});

describe("rating a finished match", () => {
  it("rates a game once: the same match again changes nothing and says what it did the first time", () => {
    const first = finishMatch(fresh(), world(), WIN, "expert", 1000);
    expect(first.outcome).toMatchObject({ unrated: null, before: START_RATING, fresh: true, games: 1, streak: 1, provisional: true });
    expect(first.outcome.delta).toBeGreaterThan(0);
    expect(first.outcome.after).toBe(first.state.game.rating);
    expect(first.outcome.badges.map((b) => b.id)).toEqual(expect.arrayContaining(["first-win", "beat-expert"]));

    const again = finishMatch(first.state, world([historyEntry(WIN, "expert", 1000)]), WIN, "expert", 2000);
    expect(again.state).toEqual(first.state);
    expect(again.outcome).toMatchObject({ unrated: null, fresh: false, before: first.outcome.before, after: first.outcome.after, delta: first.outcome.delta });
    // The badges it unlocked are shown again (a reload at the result), not unlocked again.
    expect(again.outcome.badges.map((b) => b.id)).toEqual(first.outcome.badges.map((b) => b.id));
  });

  it("says what an earlier game did even after later ones", () => {
    const a = finishMatch(fresh(), world(), WIN, "expert", 1000);
    const b = finishMatch(a.state, world(), LOSS, "expert", 2000);
    const again = finishMatch(b.state, world(), WIN, "expert", 3000);
    expect(again.outcome).toMatchObject({ before: a.outcome.before, after: a.outcome.after, delta: a.outcome.delta, fresh: false });
    expect(again.state.game.rating).toBe(b.state.game.rating);
  });

  it("does not rate the same deals played again, whatever the moves", () => {
    const first = finishMatch(fresh(), world(), WIN, "expert", 1000);
    // Another game on the same seed (found by a different rule for picking moves would do; here: marked as seen).
    const other = findMatch((m) => m.winner === 0 && m.seed !== WIN.seed, WIN.seed + 1);
    const marked = withUnrated(first.state, other.seed);
    const replay = finishMatch(marked, world(), other, "expert", 2000);
    expect(replay.outcome).toMatchObject({ unrated: "replay", delta: 0, before: first.outcome.after, after: first.outcome.after, streak: 0 });
    expect(replay.state.game).toEqual(first.state.game);
    expect(unratedReason(first.state, "another-key", WIN.seed)).toBe("replay");
    expect(unratedReason(first.state, gameKey(encodeMatch(WIN)), WIN.seed)).toBe("again");
    expect(unratedReason(first.state, "another-key", 123456)).toBeNull();
  });

  it("gives a game with friends its badges but no rating", () => {
    const { state, outcome } = finishMatch(fresh(), world(), WIN, "strong", 1000, true);
    expect(outcome).toMatchObject({ unrated: "friends", delta: 0, after: START_RATING });
    expect(state.game.games).toBe(0);
    expect(Object.keys(state.badges)).toEqual(expect.arrayContaining(["first-win", "beat-strong"]));
  });

  it("takes points for a loss, breaks the streak and unlocks no win badge", () => {
    const won = finishMatch(fresh(), world(), WIN, "casual", 1000);
    const lost = finishMatch(won.state, world(), LOSS, "casual", 2000);
    expect(lost.outcome.delta).toBeLessThan(0);
    expect(lost.outcome.streak).toBe(0);
    expect(lost.state.game).toMatchObject({ games: 2, wins: 1, streak: 0, bestStreak: 1 });
    expect(lost.outcome.badges.map((b) => b.id)).not.toContain("beat-expert");
  });

  it("refuses a match that isn't over", () => {
    expect(() => finishMatch(fresh(), world(), createMatch({ seed: 5 }), "expert", 1)).toThrow();
  });

  it("starts a new device's rating from the history, once, and not from the match being rated", () => {
    const history = [historyEntry(LOSS, "strong", 500), historyEntry(WIN, "expert", 1000)];
    const started = seeded(emptyProgressState(), history);
    expect(started.seeded).toBe(true);
    expect(started.game).toMatchObject({ games: 2, wins: 1 });
    expect(started.game.recent.map((r) => r.at)).toEqual([1000, 500]);
    expect(seeded(started, [...history, historyEntry(findMatch((m) => m.winner === 0, 50), "casual", 9)])).toBe(started);

    // A first game ever: it is in the history by the time it is rated, and still counts as new.
    const first = finishMatch(emptyProgressState(), world([historyEntry(WIN, "expert", 1000)]), WIN, "expert", 1000);
    expect(first.outcome).toMatchObject({ fresh: true, games: 1, before: START_RATING });
    expect(first.outcome.badges.map((b) => b.id)).toContain("first-win");
  });
});

describe("badges", () => {
  const ctx = (over: Partial<BadgeContext> = {}): BadgeContext => ({ game: emptyRating(), history: [], practice: emptyProgress(), dailyStreak: 0, rush: emptyProgressState().rush, weekDone: false, held: {}, ...over });

  it("has a unique id for every badge and nothing for a new player", () => {
    expect(new Set(BADGES.map((b) => b.id)).size).toBe(BADGES.length);
    expect(earned(ctx())).toEqual([]);
  });

  it("reads a match from South's chair", () => {
    for (let seed = 1; seed < 40; seed++) {
      const m = played(seed);
      const f = matchFacts(m);
      expect(f.won).toBe(m.winner === 0);
      expect(f.scores).toEqual([m.scores[0], m.scores[1]]);
      const entry = historyEntry(m, "expert", 1);
      expect(f.euchresFor).toBe(entry.tally.euchresFor);
      expect(f.euchresAgainst).toBe(entry.tally.euchresAgainst);
      expect(f.lonersMade).toBe(entry.tally.lonersMade);
      expect(f.hands).toBe(entry.tally.hands);
      // The last hand took the winner to ten from the score before it.
      expect(f.before[m.winner!]).toBeLessThan(10);
      expect(f.worstDeficit).toBeGreaterThanOrEqual(Math.max(0, m.scores[1] - m.scores[0]));
      expect(matchHeadline(f).length).toBeGreaterThan(5);
    }
  });

  it("unlocks match badges from what happened in the match", () => {
    const facts = { ...matchFacts(WIN), won: true, marches: 1, lonersStopped: 1, stuckMade: 1, worstDeficit: 6, lonersMade: 1, euchresFor: 3, scores: [10, 0] as const };
    const got = earned(ctx({ match: { facts, level: "strong" } }));
    expect(got).toEqual(expect.arrayContaining(["first-win", "beat-strong", "march", "loner", "stop-loner", "euchres-3", "stuck", "comeback", "shutout"]));
    expect(got).not.toContain("beat-expert");
    const lost = earned(ctx({ match: { facts: { ...facts, won: false, scores: [4, 10] }, level: "strong" } }));
    expect(lost).not.toContain("first-win");
    expect(lost).not.toContain("comeback");
    expect(lost).not.toContain("shutout");
    expect(lost).toContain("march");
  });

  it("makes Full house of the three levels, held or just won", () => {
    const facts = matchFacts(WIN);
    expect(earned(ctx({ held: { "beat-casual": 1, "beat-strong": 2 }, match: { facts, level: "expert" } }))).toContain("all-levels");
    expect(earned(ctx({ held: { "beat-casual": 1 }, match: { facts, level: "expert" } }))).not.toContain("all-levels");
    // Through the event: the badge that completes it and Full house arrive together.
    const state = { ...fresh(), badges: { "beat-casual": 1, "beat-strong": 2, "first-win": 1 } };
    const { outcome } = finishMatch(state, world(), WIN, "expert", 99);
    expect(outcome.badges.map((b) => b.id)).toEqual(expect.arrayContaining(["beat-expert", "all-levels"]));
  });

  it("unlocks review badges from a finished review and from the history's accuracies", () => {
    const grades = { great: 1, best: 30, good: 4, inaccuracy: 1, mistake: 0, blunder: 0, forced: 9 };
    const { state, result } = applyEvent(fresh(), world(), { kind: "reviewFinished", accuracy: 96.2, grades }, 5);
    expect(result.unlocked.map((b) => b.id)).toEqual(["reviewed-1", "great", "clean", "acc-95"]);
    expect(state.badges.clean).toBe(5);
    // Held already: nothing is unlocked twice, and the date stays.
    const again = applyEvent(state, world(), { kind: "reviewFinished", accuracy: 99, grades }, 9);
    expect(again.result.unlocked).toEqual([]);
    expect(again.state.badges.clean).toBe(5);
    // A blunder, or only a few decisions, is no clean game.
    expect(applyEvent(fresh(), world(), { kind: "reviewFinished", accuracy: 80, grades: { ...grades, blunder: 1 } }, 5).result.unlocked.map((b) => b.id)).not.toContain("clean");
    expect(applyEvent(fresh(), world(), { kind: "reviewFinished", accuracy: 99, grades: { ...grades, best: 3, good: 0, inaccuracy: 0 } }, 5).result.unlocked.map((b) => b.id)).not.toContain("clean");

    const entry = (code: string, accuracy: number): HistoryEntry => ({ ...historyEntry(LOSS, "expert", 1), code, accuracy });
    const five = ["a", "b", "c", "d", "e"].map((c) => entry(c, 91));
    expect(earned(ctx({ history: five }))).toEqual(expect.arrayContaining(["reviewed-1", "acc-90x5"]));
    expect(earned(ctx({ history: five.slice(1) }))).not.toContain("acc-90x5");
    expect(earned(ctx({ history: [...five, ...five, entry("z", 95)].map((e, i) => ({ ...e, code: `k${i}` })) }))).toEqual(expect.arrayContaining(["reviewed-10", "acc-95"]));
  });

  it("unlocks practice badges from practice progress, the daily streak and Puzzle Rush", () => {
    let practice = emptyProgress();
    for (let i = 0; i < 10; i++) practice = withResult(practice, { id: `g${i}`, cat: "bidding", level: 3 }, true);
    practice = withResult(practice, { id: "mabc-1-2", cat: "leads", level: 2 }, true);
    const got = earned(ctx({ practice, dailyStreak: 7 }));
    expect(got).toEqual(expect.arrayContaining(["fix", "pz-streak-5", "pz-streak-10", "daily-3", "daily-7"]));
    expect(got).not.toContain("daily-30");
    expect(got).not.toContain("pack-50");
    expect(got.includes("pz-1400")).toBe(practice.rating >= 1400);

    const rush = applyEvent(fresh(), world(), { kind: "puzzleRush", score: 12 }, 7);
    expect(rush.result.rush).toEqual({ previousBest: 0, best: 12, isBest: true, runs: 1 });
    expect(rush.result.unlocked.map((b) => b.id)).toEqual(["rush-10"]);
    const worse = applyEvent(rush.state, world(), { kind: "puzzleRush", score: 4, mode: "timed" }, 8);
    expect(worse.result.rush).toEqual({ previousBest: 12, best: 12, isBest: false, runs: 2 });
    expect(worse.state.rush.survival).toEqual({ best: 0, runs: 0 });
  });

  it("unlocks streak, games and rating badges from the rating", () => {
    const g: GameRating = { ...emptyRating(), games: 50, wins: 30, bestStreak: 5, peak: 1612, rating: 1580 };
    expect(earned(ctx({ game: g }))).toEqual(["streak-3", "streak-5", "games-10", "games-50", "rating-1400", "rating-1600"]);
  });
});

describe("the week's goals", () => {
  it("runs Monday to Sunday", () => {
    expect(weekOf(TODAY).map((d) => d.d)).toEqual([21, 22, 23, 24, 25, 26, 27]);
    expect(weekOf({ y: 2026, m: 12, d: 27 })[0]).toEqual(TODAY);
    expect(weekOf({ y: 2027, m: 1, d: 1 })[0]).toEqual({ y: 2026, m: 12, d: 28 });
  });

  it("counts this week's games, reviews and puzzles, and nothing from last week", () => {
    const at = (d: number) => new Date(2026, 11, d, 12).getTime();
    const e = (d: number, i: number, accuracy?: number): HistoryEntry => ({ ...historyEntry(WIN, "expert", at(d)), code: `c${d}-${i}`, ...(accuracy === undefined ? {} : { accuracy }) });
    const history = [e(21, 0, 90), e(21, 1), e(22, 0, 80), e(20, 0, 99), e(14, 0)];
    const goals = weekGoals(history, { "2026-12-21": 4, "2026-12-23": 2, "2026-12-20": 30 }, TODAY);
    expect(goals.map((g) => [g.id, g.done, g.target])).toEqual([["games", 3, GOAL_TARGETS.games], ["reviews", 2, GOAL_TARGETS.reviews], ["puzzles", 6, GOAL_TARGETS.puzzles]]);
    expect(goalsMet(goals)).toBe(false);
    const full = weekGoals([0, 1, 2, 3, 4].map((i) => e(22, i, 90)), { "2026-12-24": 15 }, TODAY);
    expect(goalsMet(full)).toBe(true);
  });

  it("counts puzzles solved since the last look to today, and nothing on the first look or after a reset", () => {
    let practice = emptyProgress();
    practice = withResult(practice, { id: "g1", cat: "bidding", level: 1 }, true);
    const first = puzzlesCounted(fresh(), world([], { practice }));
    expect(first.days).toEqual({});
    expect(first.puzzlesSeen).toBe(1);
    practice = withResult(withResult(practice, { id: "g2", cat: "bidding", level: 1 }, true), { id: "g3", cat: "bidding", level: 1 }, false);
    practice = withResult(practice, { id: "g4", cat: "leads", level: 1 }, true);
    const later = puzzlesCounted(first, world([], { practice }));
    expect(later.days).toEqual({ "2026-12-21": 2 });
    expect(puzzlesCounted(later, world([], { practice }))).toBe(later);
    const reset = puzzlesCounted(later, world([], { practice: emptyProgress() }));
    expect(reset.days).toEqual({ "2026-12-21": 2 });
    expect(reset.puzzlesSeen).toBe(0);
  });
});

describe("stored progress", () => {
  it("reads back what it wrote and drops what is malformed", () => {
    const { state } = finishMatch(fresh(), world(), WIN, "expert", 1000);
    expect(parseProgressText(JSON.stringify({ v: 1, ...state }))).toEqual(state);
    expect(parseProgressText("not json")).toEqual(emptyProgressState());
    expect(parseProgressText(JSON.stringify({ v: 2, ...state }))).toEqual(emptyProgressState());
    const odd = parseProgressState({ game: { rating: "high", games: -3, recent: [{ k: 5 }, game("a", 1, true, 9), game("a", 2, true, 9)] }, badges: { x: "yes", "first-win": 7 }, rush: { timed: { best: 9, runs: 0 } }, days: { tomorrow: 3, "2026-12-21": 2 } });
    expect(odd.game).toMatchObject({ rating: START_RATING, games: 1, wins: 1 });
    expect(odd.game.recent).toHaveLength(1);
    expect(odd.badges).toEqual({ "first-win": 7 });
    expect(odd.rush.timed).toEqual({ best: 9, runs: 1 });
    expect(odd.days).toEqual({ "2026-12-21": 2 });
  });

  it("sends the account everything but what belongs to the device", () => {
    expect(Object.keys(syncedPart(fresh())).sort()).toEqual(["badges", "days", "game", "rush"]);
  });
});

describe("merging progress from two devices", () => {
  const rated = (games: ReturnType<typeof game>[], start = emptyRating()): GameRating => {
    let g = start;
    for (const x of games) g = withGame(g, { k: x.k, s: x.s, at: x.at, l: x.l, w: x.w }).game;
    return g;
  };
  const withRating = (g: GameRating, over: Partial<ProgressState> = {}): ProgressState => ({ ...fresh(), game: g, ...over });

  it("keeps every badge with its earlier date", () => {
    expect(mergeBadges({ a: 5, b: 9 }, { b: 3, c: 7 })).toEqual({ a: 5, b: 3, c: 7 });
  });

  it("adds up what each device's games did since the last sync, counting none twice", () => {
    const base = rated([game("a", 1, true, 0), game("b", 2, false, 0)]);
    const phone = rated([game("p1", 10, true, 0), game("p2", 12, true, 0)], base);
    const laptop = rated([game("l1", 11, false, 0)], base);
    const onPhone = mergeRating(phone, laptop, base);
    const onLaptop = mergeRating(laptop, phone, base);
    const phoneDid = phone.rating - base.rating;
    const laptopDid = laptop.rating - base.rating;
    expect(onPhone.rating).toBe(base.rating + phoneDid + laptopDid);
    expect(onLaptop.rating).toBe(onPhone.rating);
    for (const merged of [onPhone, onLaptop]) {
      expect(merged).toMatchObject({ games: 5, wins: 3 });
      expect(merged.recent.map((r) => r.k)).toEqual(["p2", "l1", "p1", "b", "a"]);
      // p2 (a win) is the newest, then l1 (a loss): one win in a row.
      expect(merged.streak).toBe(1);
      expect(merged.peak).toBe(Math.max(phone.peak, laptop.peak));
    }
    // And it settles: merging the result again, either way round, changes nothing.
    expect(mergeRating(onPhone, onLaptop, onPhone)).toEqual(onPhone);
    // A write that didn't go through: the account still has the laptop's copy, which is then the base.
    expect(mergeRating(onPhone, laptop, laptop)).toEqual(onPhone);
    expect(mergeRating(onPhone, laptop, onPhone)).toEqual(onPhone);
  });

  it("does not count a game both devices hold", () => {
    const base = rated([game("a", 1, true, 0)]);
    const both = rated([game("x", 5, true, 0)], base);
    expect(mergeRating(both, both, base)).toEqual(both);
  });

  it("does not bring back games this device has dropped from its list but the base remembers", () => {
    const old = Array.from({ length: RECENT_LIMIT }, (_, i) => game(`o${i}`, i, i % 2 === 0, 0));
    const base = rated(old);
    const here = rated(Array.from({ length: RECENT_LIMIT }, (_, i) => game(`n${i}`, 1000 + i, true, 0)), base);
    expect(here.recent.every((r) => r.k.startsWith("n"))).toBe(true);
    const merged = mergeRating(here, base, base);
    expect(merged.rating).toBe(here.rating);
    expect(merged.games).toBe(here.games);
  });

  it("takes the other side's streak when only it has played, and the better bests", () => {
    const base = rated([game("a", 1, true, 0)]);
    const there = rated([game("t1", 5, true, 0), game("t2", 6, true, 0)], base);
    const merged = mergeRating(base, there, base);
    expect(merged).toMatchObject({ rating: there.rating, games: 3, wins: 3, streak: 3, bestStreak: 3 });
  });

  it("with nothing agreed yet, lets the side that has played more stand", () => {
    const here = rated([game("h", 1, true, 0)]);
    const there = rated([game("t1", 2, true, 0), game("t2", 3, false, 0), game("t3", 4, true, 0)]);
    const merged = mergeRating(here, there, null);
    expect(merged).toMatchObject({ rating: there.rating, games: 3, wins: 2 });
    expect(merged.recent.map((r) => r.k)).toEqual(["t3", "t2", "t1", "h"]);
    expect(mergeRating(there, here, null).rating).toBe(there.rating);
    // From then on that is the base, and the game that didn't count is never added.
    expect(mergeRating(merged, here, merged)).toEqual(merged);
  });

  it("merges the whole state: Puzzle Rush bests, runs and days add up; the device keeps its own flags", () => {
    const base = withRating(emptyRating(), { rush: { timed: { best: 5, runs: 2 }, survival: { best: 0, runs: 0 } }, days: { "2026-12-20": 3 } });
    const here = { ...base, badges: { a: 4 }, rush: { ...base.rush, timed: { best: 8, runs: 3 } }, days: { "2026-12-20": 5, "2026-12-21": 1 }, unrated: [7], puzzlesSeen: 12 };
    const there = { ...base, badges: { a: 2, b: 6 }, rush: { timed: { best: 6, runs: 4 }, survival: { best: 3, runs: 1 } }, days: { "2026-12-20": 4 } };
    const merged = mergeProgressStates(here, there, base);
    expect(merged.badges).toEqual({ a: 2, b: 6 });
    expect(merged.rush).toEqual({ timed: { best: 8, runs: 5 }, survival: { best: 3, runs: 1 } });
    expect(merged.days).toEqual({ "2026-12-21": 1, "2026-12-20": 6 });
    expect(merged.unrated).toEqual([7]);
    expect(merged.puzzlesSeen).toBe(12);
    // It settles: once the account has the merged copy, and also when that write failed (the account's old copy is then the base).
    expect(mergeProgressStates(merged, merged, merged)).toEqual(merged);
    expect(mergeProgressStates(merged, there, there)).toEqual(merged);
    // No account copy yet: the device's stands.
    expect(mergeProgressStates(here, null, null)).toBe(here);
    // No base: the larger count of each day and of runs, never the sum.
    expect(mergeProgressStates(here, there, null).days).toEqual({ "2026-12-21": 1, "2026-12-20": 5 });
    expect(mergeProgressStates(here, there, null).rush.timed).toEqual({ best: 8, runs: 4 });
  });
});
