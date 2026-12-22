import { afterEach, describe, expect, it } from "vitest";
import { accuracyFor } from "../analysis/analyze";
import type { DecisionReview, GameReview } from "../analysis/analyze";
import type { HistoryEntry } from "../game/history";
import { type Day, addDays, dayKey, dayOf } from "../puzzles/daily";
import { emptyProgress } from "../puzzles/store";
import { type BadgeContext, nextBadges } from "./badges";
import { type HabitsState, PUZZLES_A_DAY, absorbed, emptyHabits, mergeHabits, parseHabits, parseHabitsText, streakLine, streakOf, withActivity, withBest } from "./habits";
import { MIN_DECISIONS, type SkillGame, accuracyOf, mergeSkillGames, parseSkillGames, recapText, skillKind, skillProfile, skillTally, weekLabel, weekRecap, withSkillGame } from "./skills";
import { emptyRating } from "./store";

/** Node's, for the tests that move the time zone (the project has no Node types). */
declare const process: { env: Record<string, string | undefined> };

const TODAY: Day = { y: 2026, m: 12, d: 21 }; // a Monday
const ago = (n: number) => addDays(TODAY, -n);
/** A state with a game on each of the days given as "days ago". */
const playedAgo = (...days: number[]): HabitsState => days.reduce((s, n) => withActivity(s, "game", ago(n)), emptyHabits());
const statuses = (s: HabitsState, today = TODAY) => streakOf(s, today).days.map((d) => d.status[0]).join("");

describe("the day streak", () => {
  it("is nothing for a new player, with today open and no word of anything lost", () => {
    const s = streakOf(emptyHabits(), TODAY);
    expect(s).toMatchObject({ current: 0, best: 0, playedToday: false });
    expect(s.days).toHaveLength(7);
    expect(s.days.at(-1)).toMatchObject({ key: "2026-12-21", status: "today", today: true });
    expect(streakLine(s)).not.toMatch(/lost|broke|missed|fail/i);
  });

  it("counts the days played in a row, and today doesn't count against it until it is over", () => {
    expect(streakOf(playedAgo(3, 2, 1), TODAY)).toMatchObject({ current: 3, best: 3, playedToday: false });
    expect(statuses(playedAgo(3, 2, 1))).toBe("mmmccct");
    expect(streakOf(playedAgo(3, 2, 1, 0), TODAY)).toMatchObject({ current: 4, playedToday: true });
  });

  it("counts a day once whatever was done on it, and says what", () => {
    let s = withActivity(emptyHabits(), "game", TODAY);
    s = withActivity(s, "game", TODAY);
    s = withActivity(s, "daily", TODAY);
    s = withActivity(s, "today", TODAY);
    const streak = streakOf(s, TODAY);
    expect(streak.current).toBe(1);
    expect(streak.days.at(-1)!.did).toBe("a game, the daily puzzle, Today's deal");
  });

  it("covers one missed day between played days, without adding it to the run", () => {
    const s = playedAgo(4, 3, 1, 0);
    expect(statuses(s)).toBe("mmccfcc");
    expect(streakOf(s, TODAY)).toMatchObject({ current: 4, best: 4 });
  });

  it("covers yesterday while today is still open, and starts over once two days in a row have gone by", () => {
    const s = playedAgo(4, 3, 2);
    expect(statuses(s)).toBe("mmcccft");
    expect(streakOf(s, TODAY).current).toBe(3);
    const later = streakOf(s, addDays(TODAY, 1));
    expect(later.current).toBe(0);
    expect(later.best).toBe(3);
    expect(later.days.map((d) => d.status[0]).join("")).toBe("mcccmmt");
    expect(streakLine(later)).toBe("A new run starts with whatever you play today. Your best is 3 days.");
  });

  it("covers one miss in any seven days: a second one sooner starts a new run", () => {
    // Played 10..7, missed 6, played 5..3, missed 2 (four days after the covered one), played 1, 0.
    const s = playedAgo(10, 9, 8, 7, 5, 4, 3, 1, 0);
    expect(statuses(s)).toBe("fcccmcc");
    expect(streakOf(s, TODAY)).toMatchObject({ current: 2, best: 7 });
    // Seven days apart, both are covered.
    const spaced = playedAgo(10, 9, 7, 6, 5, 4, 3, 2, 0);
    expect(streakOf(spaced, TODAY).days.filter((d) => d.status === "forgiven")).toHaveLength(1);
    expect(streakOf(spaced, TODAY)).toMatchObject({ current: 9, best: 9 });
    const tooSoon = playedAgo(9, 8, 6, 5, 4, 3, 2, 0);
    expect(streakOf(tooSoon, TODAY)).toMatchObject({ current: 1, best: 7 });
  });

  it("never covers a day before the first one played, or a gap of two", () => {
    expect(statuses(playedAgo(3, 0))).toBe("mmmcmmc");
    expect(streakOf(playedAgo(3, 0), TODAY)).toMatchObject({ current: 1, best: 1 });
  });

  it("keeps the best run after a long gap, also when its days are no longer listed", () => {
    const old = withBest(playedAgo(40, 39, 38, 37, 36), ago(36));
    expect(old.best).toBe(5);
    const now = streakOf({ days: {}, best: old.best }, TODAY);
    expect(now).toMatchObject({ current: 0, best: 5 });
    const back = streakOf(withActivity(old, "daily", TODAY), TODAY);
    expect(back).toMatchObject({ current: 1, best: 5, playedToday: true });
    expect(streakLine(back)).toBe("Today is in: a new run has started. Your best is 5 days.");
  });

  it("needs a few puzzles for a day to count, and one Rush or the daily at once", () => {
    let s = emptyHabits();
    for (let i = 1; i < PUZZLES_A_DAY; i++) {
      s = withActivity(s, "puzzle", TODAY);
      expect(streakOf(s, TODAY).playedToday).toBe(false);
    }
    s = withActivity(s, "puzzle", TODAY);
    expect(streakOf(s, TODAY).playedToday).toBe(true);
    expect(s.tries).toEqual({});
    expect(withActivity(s, "puzzle", TODAY)).toBe(s);
    expect(streakOf(withActivity(emptyHabits(), "daily", TODAY), TODAY).playedToday).toBe(true);
  });

  it("leaves a date later than today alone until the calendar reaches it (a clock set back, a flight west over the date line)", () => {
    const s = withActivity(playedAgo(2, 1), "game", addDays(TODAY, 1));
    expect(streakOf(s, TODAY)).toMatchObject({ current: 2, playedToday: false });
    // Once that day comes it counts, and the day between is the one day off that is covered.
    expect(streakOf(s, addDays(TODAY, 1))).toMatchObject({ current: 3, playedToday: true });
    // A clock a year fast for a day doesn't stretch the run or the best.
    const wild = withActivity(playedAgo(1, 0), "game", addDays(TODAY, 365));
    expect(streakOf(wild, TODAY)).toMatchObject({ current: 2, best: 2 });
    expect(withBest(wild, TODAY).best).toBe(2);
  });

  it("reads back only well-formed days", () => {
    const parsed = parseHabits({ days: { "2026-12-21": 3, "2026-02-30": 1, nope: 1, "2026-12-20": -1, "2026-12-19": 999 }, tries: { "2026-12-21": 50, x: 1 }, best: 4, skills: 7 });
    expect(parsed.days).toEqual({ "2026-12-21": 3, "2026-12-19": 999 & 31 });
    expect(parsed.tries).toEqual({ "2026-12-21": PUZZLES_A_DAY });
    expect(parsed.best).toBe(4);
    expect(parseHabitsText("{")).toEqual(emptyHabits());
    expect(parseHabitsText(JSON.stringify({ v: 1, ...playedAgo(1) }))).toEqual(playedAgo(1));
  });
});

describe("days, time zones and clocks", () => {
  const zone = process.env.TZ;
  afterEach(() => {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  });
  const at = (iso: string) => dayOf(new Date(iso));

  it("is the calendar day the device showed when the thing was done", () => {
    process.env.TZ = "America/New_York";
    expect(dayKey(at("2026-12-22T03:30:00Z"))).toBe("2026-12-21");
    process.env.TZ = "Pacific/Auckland";
    expect(dayKey(at("2026-12-22T03:30:00Z"))).toBe("2026-12-22");
  });

  it("runs straight through the days the clocks change", () => {
    process.env.TZ = "America/New_York";
    // 8 March 2026 has 23 hours there, 1 November 25: one play late each evening.
    for (const [first, days] of [["2026-03-06", 5], ["2026-10-30", 5]] as const) {
      let s = emptyHabits();
      const start = new Date(`${first}T23:30:00`);
      for (let i = 0; i < days; i++) s = withActivity(s, "game", dayOf(new Date(start.getFullYear(), start.getMonth(), start.getDate() + i, 23, 30)));
      const last = dayOf(new Date(start.getFullYear(), start.getMonth(), start.getDate() + days - 1, 23, 45));
      expect(streakOf(s, last).current).toBe(days);
    }
  });

  it("keeps a run going on a trip east, where a calendar day is skipped", () => {
    // Monday evening in Los Angeles, then a flight to Auckland that lands on Wednesday: Tuesday never happened.
    process.env.TZ = "America/Los_Angeles";
    let s = withActivity(withActivity(emptyHabits(), "game", at("2026-12-14T04:00:00Z")), "game", at("2026-12-15T04:00:00Z"));
    expect(Object.keys(s.days).sort()).toEqual(["2026-12-13", "2026-12-14"]);
    process.env.TZ = "Pacific/Auckland";
    const landed = new Date("2026-12-15T20:00:00Z"); // Wednesday morning there
    expect(dayKey(dayOf(landed))).toBe("2026-12-16");
    s = withActivity(s, "game", dayOf(landed));
    const streak = streakOf(s, dayOf(landed));
    expect(streak.current).toBe(3);
    expect(streak.days.at(-2)!.status).toBe("forgiven");
  });

  it("isn't upset by a trip west, where a day comes round twice", () => {
    process.env.TZ = "Pacific/Auckland";
    let s = withActivity(playedAgo(), "game", at("2026-12-15T22:00:00Z")); // Wednesday the 16th there
    s = withActivity(s, "game", addDays(at("2026-12-15T22:00:00Z"), -1));
    process.env.TZ = "America/Los_Angeles";
    const landed = dayOf(new Date("2026-12-16T02:00:00Z")); // Tuesday the 15th again
    expect(dayKey(landed)).toBe("2026-12-15");
    expect(streakOf(s, landed)).toMatchObject({ current: 1, playedToday: true });
    expect(streakOf(s, addDays(landed, 1))).toMatchObject({ current: 2, playedToday: true });
  });

  it("days already written down don't move when the time zone does", () => {
    process.env.TZ = "Asia/Tokyo";
    const s = withActivity(emptyHabits(), "game", at("2026-12-20T16:00:00Z")); // the 21st in Tokyo
    process.env.TZ = "America/Los_Angeles";
    expect(Object.keys(parseHabitsText(JSON.stringify({ v: 1, ...s })).days)).toEqual(["2026-12-21"]);
  });
});

const entry = (at: number, extra: Partial<HistoryEntry> = {}): HistoryEntry => ({
  at,
  code: `c${at}`,
  level: "expert",
  scores: [10, 6],
  won: true,
  tally: { hands: 9, yourCalls: 2, yourCallsMade: 2, teamCalls: 4, teamCallsMade: 3, euchresFor: 1, euchresAgainst: 1, lonersTried: 0, lonersMade: 0 },
  ...extra,
});
const noon = (day: Day) => new Date(day.y, day.m - 1, day.d, 12).getTime();

describe("starting from what is already kept", () => {
  it("counts the days of finished games, daily puzzles and days with a few puzzles solved, and can be done again", () => {
    const sources = {
      history: [entry(noon(ago(1))), entry(noon(ago(2))), entry(noon(ago(2)) + 5)],
      daily: { [dayKey(ago(3))]: { id: "g1", solved: false }, [dayKey(ago(1))]: { id: "g2", solved: true } },
      puzzleDays: { [dayKey(ago(4))]: PUZZLES_A_DAY, [dayKey(ago(6))]: PUZZLES_A_DAY - 1 },
    };
    const s = absorbed(emptyHabits(), sources);
    expect(streakOf(s, TODAY)).toMatchObject({ current: 4, best: 4, playedToday: false });
    expect(streakOf(s, TODAY).days.map((d) => d.did)).toEqual(["", "", "puzzles", "the daily puzzle", "a game", "a game, the daily puzzle", ""]);
    expect(absorbed(s, sources)).toBe(s);
  });

  it("reads a game's day once: not again, a day later, after a flight east", () => {
    const at = noon(ago(1));
    const s = absorbed(emptyHabits(), { history: [entry(at)], daily: {}, puzzleDays: {} });
    // As that game's moment reads in a time zone where it is already the next day.
    const there = { history: [entry(at + 13 * 3600_000)], daily: {}, puzzleDays: {} };
    expect(Object.keys(absorbed(s, there).days)).toHaveLength(2);
    expect(absorbed(s, { ...there, counted: at + 13 * 3600_000 })).toBe(s);
    expect(Object.keys(absorbed(s, { history: [...there.history, entry(noon(TODAY) + 20 * 3600_000)], counted: at + 13 * 3600_000, daily: {}, puzzleDays: {} }).days)).toHaveLength(2);
  });
});

describe("merging two devices' days", () => {
  const phone: HabitsState = { ...withActivity(withActivity(playedAgo(3, 2), "daily", ago(2)), "puzzle", TODAY), best: 6 };
  const laptop: HabitsState = { ...withActivity(withActivity(playedAgo(2, 1), "puzzle", TODAY), "puzzle", TODAY), best: 2 };

  it("is every day either side has, with everything done on it and the longer best run", () => {
    const merged = mergeHabits(phone, laptop);
    expect(streakOf(merged, TODAY)).toMatchObject({ current: 3, best: 6 });
    expect(streakOf(merged, TODAY).days.at(-3)!.did).toBe("a game, the daily puzzle");
    expect(merged.tries).toEqual({ [dayKey(TODAY)]: 2 });
  });

  it("counts nothing twice: merging again, or the other way round, changes nothing", () => {
    const merged = mergeHabits(phone, laptop);
    expect(mergeHabits(merged, laptop)).toEqual(merged);
    expect(mergeHabits(merged, phone)).toEqual(merged);
    expect(mergeHabits(merged, merged)).toEqual(merged);
    expect(mergeHabits(laptop, phone)).toEqual(merged);
    expect(mergeHabits(phone, null)).toBe(phone);
  });

  it("drops a count of puzzles for a day that already counts for them", () => {
    let done = laptop;
    done = withActivity(done, "puzzle", TODAY);
    expect(mergeHabits(phone, done).tries).toEqual({});
    expect(streakOf(mergeHabits(phone, done), TODAY).playedToday).toBe(true);
  });
});

// The skill profile

type Fake = { phase: string; chosen: DecisionReview["chosen"]; best?: DecisionReview["best"]; loss: number; grade: DecisionReview["grade"]; plays?: number; maker?: number; provisional?: boolean };
const card = { rank: "A", suit: "spades" } as never;
const decision = (f: Fake): DecisionReview =>
  ({
    step: 0,
    seat: 0,
    before: { phase: f.phase, turn: 0, maker: f.maker ?? null, trick: f.phase === "play" ? { leader: 0, plays: Array.from({ length: f.plays ?? 0 }), winner: null } : null },
    chosen: f.chosen,
    best: f.best ?? f.chosen,
    loss: f.loss,
    grade: f.grade,
    ...(f.provisional ? { provisional: true } : {}),
  }) as unknown as DecisionReview;
const review = (decisions: Fake[], pending = false): GameReview => ({ seat: 0, hands: [{ decisions: decisions.map(decision) }], ...(pending ? { pending } : {}) }) as unknown as GameReview;

const PASS = { type: "pass" } as const;
const ORDER = { type: "orderUp", alone: false } as const;
const ALONE = { type: "orderUp", alone: true } as const;
const NAME = { type: "callTrump", suit: "hearts", alone: false } as const;
const PLAY = { type: "play", card } as const;
const DISCARD = { type: "discard", card } as const;

describe("the skill tally of a review", () => {
  it("sorts each decision into its kind", () => {
    const kind = (f: Fake) => skillKind(decision(f));
    expect(kind({ phase: "bid1", chosen: PASS, loss: 0, grade: "best" })).toBe("pass");
    expect(kind({ phase: "bid1", chosen: ORDER, loss: 0, grade: "best" })).toBe("order");
    expect(kind({ phase: "bid2", chosen: NAME, loss: 0, grade: "best" })).toBe("name");
    expect(kind({ phase: "bid1", chosen: ALONE, loss: 0, grade: "best" })).toBe("alone");
    expect(kind({ phase: "bid1", chosen: ORDER, best: ALONE, loss: 0.4, grade: "mistake" })).toBe("alone");
    expect(kind({ phase: "discard", chosen: DISCARD, loss: 0, grade: "best" })).toBe("discard");
    expect(kind({ phase: "play", chosen: PLAY, loss: 0, grade: "best" })).toBe("lead");
    expect(kind({ phase: "play", chosen: PLAY, plays: 2, maker: 2, loss: 0, grade: "best" })).toBe("follow");
    expect(kind({ phase: "play", chosen: PLAY, plays: 1, maker: 1, loss: 0, grade: "best" })).toBe("defend");
  });

  it("counts decisions, points given up, the sound ones and the great ones; forced moves are left out", () => {
    const tally = skillTally(
      review([
        { phase: "bid1", chosen: PASS, loss: 0, grade: "best" },
        { phase: "bid1", chosen: PASS, loss: 0.35, grade: "mistake" },
        { phase: "play", chosen: PLAY, loss: 0, grade: "great" },
        { phase: "play", chosen: PLAY, loss: 0.1, grade: "good" },
        { phase: "play", chosen: PLAY, loss: 0, grade: "forced" },
      ]),
    );
    expect(tally).toEqual({ pass: [2, 35, 1, 0], lead: [2, 10, 2, 1] });
  });

  it("keeps nothing from a review that isn't settled", () => {
    expect(skillTally(review([{ phase: "bid1", chosen: PASS, loss: 0, grade: "best" }], true))).toBeNull();
    expect(skillTally(review([{ phase: "bid1", chosen: PASS, loss: 0.2, grade: "inaccuracy", provisional: true }]))).toBeNull();
  });
});

const skillGame = (at: number, t: SkillGame["t"], r = at + 1): SkillGame => ({ at, r, t });

describe("the skill profile", () => {
  it("uses the review's own accuracy curve", () => {
    for (const loss of [0, 0.01, 0.05, 0.2, 0.6, 1.5]) expect(accuracyOf(loss)).toBeCloseTo(accuracyFor(loss), 10);
  });

  it("says nothing about strongest or weakest until there are enough games and decisions", () => {
    const one = { a: skillGame(1, { pass: [30, 30, 29, 0], lead: [30, 300, 22, 0] }) };
    expect(skillProfile(one)).toMatchObject({ games: 1, judged: false, strongest: null, work: null });
    expect(skillProfile({})).toMatchObject({ games: 0, judged: false });
    const thin = { a: skillGame(1, { pass: [3, 0, 3, 0] }), b: skillGame(2, { pass: [3, 0, 3, 0] }), c: skillGame(3, { lead: [MIN_DECISIONS, 0, MIN_DECISIONS, 0] }) };
    const p = skillProfile(thin);
    expect(p.judged).toBe(false);
    expect(p.rows.find((r) => r.kind === "pass")).toMatchObject({ n: 6, enough: false });
    expect(p.rows.find((r) => r.kind === "lead")).toMatchObject({ n: MIN_DECISIONS, enough: true });
  });

  it("names the kind that gives up least and the one that gives up most", () => {
    const games = {
      a: skillGame(1, { pass: [10, 10, 10, 0], lead: [10, 150, 7, 0], defend: [10, 40, 9, 1] }),
      b: skillGame(2, { pass: [10, 0, 10, 0], lead: [10, 90, 8, 0], defend: [10, 60, 9, 0] }),
      c: skillGame(3, { pass: [10, 5, 10, 0], lead: [10, 120, 7, 0], alone: [2, 100, 1, 0] }),
    };
    const p = skillProfile(games);
    expect(p.judged).toBe(true);
    expect(p.strongest!.kind).toBe("pass");
    expect(p.work!.kind).toBe("lead");
    expect(p.work!.practice).toBe("leads");
    expect(p.work!.loss).toBeCloseTo(0.12);
    expect(p.work!.sound).toBe(22);
    // Two decisions about going alone are too few to be called the weakest, whatever they cost.
    expect(p.rows.find((r) => r.kind === "alone")!.enough).toBe(false);
  });

  it("singles nothing out when every kind is close to the best", () => {
    const fine = Object.fromEntries([1, 2, 3].map((i) => [`g${i}`, skillGame(i, { pass: [10, 5, 10, 0], lead: [10, 10, 10, 0] })]));
    expect(skillProfile(fine)).toMatchObject({ judged: true, work: null });
    expect(skillProfile(fine).strongest!.kind).toBe("pass");
  });

  it("holds one tally a game: reviewing it again replaces it", () => {
    let games = withSkillGame({}, "k1", skillGame(10, { pass: [10, 50, 8, 0] }));
    games = withSkillGame(games, "k1", skillGame(10, { pass: [10, 30, 9, 0] }, 99));
    expect(Object.keys(games)).toEqual(["k1"]);
    expect(skillProfile(games).rows.find((r) => r.kind === "pass")).toMatchObject({ n: 10, sound: 9 });
  });

  it("merges two devices' tallies without counting a game twice, the later review standing on both", () => {
    const phone = { k1: skillGame(10, { pass: [10, 50, 8, 0] }, 20), k2: skillGame(30, { lead: [5, 0, 5, 0] }) };
    const laptop = { k1: skillGame(10, { pass: [10, 30, 9, 0] }, 40), k3: skillGame(50, { lead: [4, 10, 4, 0] }) };
    const a = mergeSkillGames(phone, laptop);
    const b = mergeSkillGames(laptop, phone);
    expect(a).toEqual(b);
    expect(Object.keys(a).sort()).toEqual(["k1", "k2", "k3"]);
    expect(a.k1!.t.pass).toEqual([10, 30, 9, 0]);
    expect(mergeSkillGames(a, laptop)).toEqual(a);
    // Games cleared from the history take their tallies with them.
    expect(Object.keys(mergeSkillGames(phone, laptop, 30)).sort()).toEqual(["k3"]);
    expect(Object.keys(mergeHabits({ ...emptyHabits(), skills: phone }, { ...emptyHabits(), skills: laptop }, 10).skills).sort()).toEqual(["k2", "k3"]);
  });

  it("lets a tally made with a later grading stand over an earlier review, and keeps the mark", () => {
    const old = { k1: skillGame(10, { pass: [10, 50, 8, 0] }, 90) };
    const now = { k1: { ...skillGame(10, { pass: [10, 20, 9, 0] }, 40), g: 2 } };
    expect(mergeSkillGames(old, now).k1).toEqual(now.k1);
    expect(mergeSkillGames(now, old).k1).toEqual(now.k1);
    expect(parseSkillGames(now).k1!.g).toBe(2);
    expect(parseSkillGames(old).k1!.g).toBeUndefined();
  });

  it("reads back only well-formed tallies", () => {
    const parsed = parseSkillGames({ ok: skillGame(5, { pass: [3, 10, 2, 1] }), bad: { at: 5, r: 6, t: { pass: [3, 10, 4, 0] } }, worse: { at: 5, r: 6, t: { pass: "x" } }, none: null });
    expect(Object.keys(parsed)).toEqual(["ok"]);
  });
});

describe("last week's recap", () => {
  const lastWeek = (n: number) => noon(addDays({ y: 2026, m: 12, d: 14 }, n)); // Monday 14 December + n
  it("is nothing for a week without a finished game", () => {
    expect(weekRecap([entry(noon(TODAY))], {}, {}, TODAY)).toBeNull();
  });

  it("adds up the week's games, its accuracy against the week before, and the days played", () => {
    const history = [entry(lastWeek(0), { accuracy: 92 }), entry(lastWeek(2), { accuracy: 88, won: false, scores: [7, 10] }), entry(lastWeek(5)), entry(lastWeek(-3), { accuracy: 86 }), entry(noon(TODAY), { accuracy: 50 })];
    const days = { "2026-12-14": 1, "2026-12-16": 1, "2026-12-19": 1, "2026-12-18": 4, "2026-12-21": 1 };
    const games = { a: skillGame(lastWeek(0), { lead: [10, 90, 7, 0], pass: [9, 9, 9, 0] }), b: skillGame(lastWeek(-3), { defend: [10, 500, 2, 0] }) };
    const recap = weekRecap(history, games, days, TODAY)!;
    expect(recap).toMatchObject({ games: 3, wins: 2, reviewed: 2, days: 4, practice: "leads" });
    expect(recap.accuracy).toBeCloseTo(90);
    expect(recap.change).toBeCloseTo(4);
    expect(recap.best).toBe("92% accuracy in Monday's win");
    expect(recap.next).toMatch(/^Most of the points went on leads \(about 0\.90 over 10 decisions\)/);
    expect(weekLabel(recap)).toBe("Dec 14–20");
    expect(recapText(recap)).toBe("Euchre Room · week of Dec 14–20 · 3 games, 2 won · accuracy 90% (+4) · played 4 of 7 days · 92% accuracy in Monday's win");
  });

  it("puts a great move first, and suggests a review when none was done", () => {
    const history = [entry(lastWeek(1)), entry(lastWeek(3), { won: false, scores: [4, 10] })];
    const plain = weekRecap(history, {}, {}, TODAY)!;
    expect(plain).toMatchObject({ accuracy: null, change: null, best: "Won 10–6 on Tuesday", practice: null });
    expect(plain.next).toMatch(/^Review a game/);
    const great = weekRecap(history, { a: skillGame(lastWeek(1), { discard: [2, 0, 2, 1] }) }, {}, TODAY)!;
    expect(great.best).toBe("A great discard");
    expect(weekLabel({ from: { y: 2026, m: 12, d: 28 }, to: { y: 2027, m: 1, d: 3 } })).toBe("Dec 28 – Jan 3");
  });
});

describe("the badges to go for next", () => {
  const ctx = (extra: Partial<BadgeContext> = {}): BadgeContext => ({ game: emptyRating(), history: [], practice: emptyProgress(), dailyStreak: 0, rush: { timed: { best: 0, runs: 0 }, survival: { best: 0, runs: 0 } }, weekDone: false, held: {}, ...extra });

  it("starts a newcomer on three different things", () => {
    expect(nextBadges(ctx()).map((p) => p.badge.id)).toEqual(["first-win", "reviewed-1", "daily-3"]);
  });

  it("puts forward what is closest, one of a kind, and never one already held", () => {
    const next = nextBadges(ctx({ game: { ...emptyRating(), games: 8, streak: 2 }, dailyStreak: 2, held: { "first-win": 1, "reviewed-1": 1 } }));
    expect(next.map((p) => [p.badge.id, p.done, p.target])).toEqual([["games-10", 8, 10], ["daily-3", 2, 3], ["streak-3", 2, 3]]);
  });
});
