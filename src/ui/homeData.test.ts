import { describe, expect, it } from "vitest";
import type { HistoryEntry } from "../game/history";
import { emptyHabits, streakOf } from "../progress/habits";
import { skillProfile } from "../progress/skills";
import { emptyRating } from "../progress/store";
import { type HomeInput, greetingFor, homeModel, whenText } from "./homeData";

const NOW = new Date(2026, 11, 21, 19, 0);
const TODAY = { y: 2026, m: 12, d: 21 };
const days = (...list: number[]) => streakOf({ days: Object.fromEntries(list.map((d) => [`2026-12-${String(d).padStart(2, "0")}`, 1])), best: 0 }, TODAY);
const TALLY = { hands: 9, yourCalls: 2, yourCallsMade: 1, teamCalls: 4, teamCallsMade: 3, euchresFor: 1, euchresAgainst: 1, lonersTried: 0, lonersMade: 0 };
const game = (more: Partial<HistoryEntry> = {}): HistoryEntry => ({ at: new Date(2026, 11, 20, 21).getTime(), code: "x", level: "expert", scores: [7, 10], won: false, tally: TALLY, ...more });
const NEW: HomeInput = {
  now: NOW,
  name: null,
  level: "strong",
  game: null,
  today: { state: "new", day: TODAY },
  daily: undefined,
  history: [],
  streak: streakOf(emptyHabits(), TODAY),
  rating: emptyRating(),
  skills: skillProfile({}),
  lastPlayed: null,
  online: { built: true, signedIn: false, dismissed: false },
};
const model = (more: Partial<HomeInput> = {}) => homeModel({ ...NEW, ...more });

describe("the home page", () => {
  it("is short for a new player: nothing that has no record behind it", () => {
    const m = model();
    expect(m).toMatchObject({ fresh: true, greeting: "Good evening", streak: null, rating: null, last: null, suggestion: null, signIn: false, friends: true });
    expect(m.welcome).toBeTruthy();
    expect(m.play).toEqual({ label: "Play", detail: "Strong bots", resumes: false });
    expect(m.challenges.map((c) => c.status)).toEqual(["Not played", "Not played"]);
  });

  it("greets by a name the player chose, never by a stand-in", () => {
    expect(greetingFor(new Date(2026, 0, 1, 8), "Ash")).toBe("Morning, Ash");
    expect(greetingFor(new Date(2026, 0, 1, 14), "Ash")).toBe("Afternoon, Ash");
    for (const name of [null, "Player", "guest", "Guest 12"]) expect(greetingFor(NOW, name)).toBe("Good evening");
    expect(greetingFor(NOW, "Guesty")).toBe("Evening, Guesty");
  });

  it("offers the game under way with its score", () => {
    const m = model({ game: { scores: [6, 4], level: "casual", hand: 8 } });
    expect(m.play).toEqual({ label: "Continue \u00b7 6\u20134", detail: "Casual bots \u00b7 hand 8", resumes: true });
    // The choice of bots is for the next game, not that one.
    expect(m.level).toBe("strong");
    expect(m.fresh).toBe(false);
  });

  it("says where each of today's challenges stands", () => {
    const at = (more: Partial<HomeInput>) => model(more).challenges.map((c) => [c.state, c.note]);
    expect(at({ today: { state: "playing", day: TODAY, hand: 3 } as HomeInput["today"] })[0]).toEqual(["playing", "Hand 3 of 4"]);
    expect(at({ today: { state: "done", day: TODAY, score: 2, bot: -1 } as HomeInput["today"] })[0]).toEqual(["done", "You +2, the bot \u22121"]);
    expect(at({ daily: { id: "p", solved: true } })[1]).toEqual(["done", "Solved first try"]);
    expect(at({ daily: { id: "p", solved: false } })[1]).toEqual(["done", "Missed. A new one tomorrow"]);
  });

  it("shows as many gold dots as the streak says, a carried-over day told apart", () => {
    const gold = (s: HomeInput["streak"]) => model({ streak: s }).streak!.days.filter((d) => d.status === "counted").length;
    const five = days(16, 17, 18, 19, 20);
    expect(model({ streak: five }).streak!.name).toBe("5-day streak");
    expect(model({ streak: five }).streak!.days).toHaveLength(5);
    const over = days(17, 18, 20, 21);
    expect(gold(over)).toBe(over.current);
    expect(model({ streak: over }).streak!.days.map((d) => d.status)).toEqual(["counted", "counted", "forgiven", "counted", "counted"]);
    // Longer than the week shown: the number alone.
    expect(model({ streak: days(10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21) }).streak!.days).toEqual([]);
    // A run that has ended isn't mentioned.
    expect(model({ streak: days(2, 3, 4) }).streak).toBeNull();
  });

  it("shows the rating once a game was rated, its line once there are a few", () => {
    const rated = (n: number) => ({ ...emptyRating(), rating: 1210, games: n, recent: Array.from({ length: n }, (_, i) => ({ k: `${i}`, s: i, at: 100 - i, l: "expert" as const, w: true, d: 10 })) });
    expect(model({ rating: rated(1) }).rating).toEqual({ value: 1210, change: 10, series: [] });
    expect(model({ rating: rated(4) }).rating!.series).toEqual([1170, 1180, 1190, 1200, 1210]);
  });

  it("sums up the last game, by its mistakes once it has been reviewed", () => {
    const last = (more: Partial<HistoryEntry> = {}) => model({ history: [game(more)] }).last!;
    expect(last()).toMatchObject({ title: "Lost 7\u201310", detail: "Expert bots \u00b7 yesterday" });
    expect(last({ accuracy: 84, mistakes: 3 }).detail).toBe("3 mistakes \u00b7 Expert bots \u00b7 yesterday");
    expect(last({ accuracy: 97, mistakes: 0 }).detail).toMatch(/^No mistakes/);
    // Reviewed before mistakes were kept with the game.
    expect(last({ accuracy: 84.2 }).detail).toMatch(/^84% accuracy/);
    expect(whenText(new Date(2026, 11, 2).getTime(), NOW)).toBe("Dec 2");
  });

  it("offers an account quietly: after a game, until it is closed or taken up, where there are accounts", () => {
    const offered = (more: Partial<HomeInput["online"]>, history = [game()]) => model({ history, online: { built: true, signedIn: false, dismissed: false, ...more } }).signIn;
    expect(offered({})).toBe(true);
    expect(offered({}, [])).toBe(false);
    expect(offered({ dismissed: true })).toBe(false);
    expect(offered({ signedIn: true })).toBe(false);
    expect(offered({ built: false })).toBe(false);
    expect(model({ online: { built: false, signedIn: false, dismissed: false } }).friends).toBe(false);
  });

  it("suggests one thing at most, from enough reviews", () => {
    const skills = skillProfile(Object.fromEntries([1, 2, 3].map((n) => [`g${n}`, { at: n, r: n, t: { lead: [12, 180, 6, 0], follow: [20, 10, 18, 1] } as const }])));
    expect(model({ skills }).suggestion).toMatchObject({ text: "Most to gain: your leads." });
  });
});
