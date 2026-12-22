import type { DecisionReview, GameReview } from "../analysis/analyze";
import { accuracyFor } from "../analysis/grading";
import { teamOf } from "../engine/hand";
import type { HistoryEntry } from "../game/history";
import { type Day, addDays, dayKey, dayLabel, dayOf } from "../puzzles/daily";
import type { Category } from "../puzzles/types";
import { weekOf } from "./goals";

/**
 * The skill profile: how your reviewed games went, by kind of decision. When a review of one of your
 * own games finishes, a small tally of it is kept (per kind: decisions, points given up, how many
 * were Good or better, how many Great). Stats adds the tallies up; the week's recap reads the same.
 * A game has one tally, whatever it is reviewed how often: a later review takes the earlier one's place.
 */

/** The kinds of decision, in the order they are shown: the bidding, then the cards. */
export const SKILL_KINDS = ["order", "name", "alone", "pass", "discard", "lead", "follow", "defend"] as const;
export type SkillKind = (typeof SKILL_KINDS)[number];

export const SKILL_LABELS: Record<SkillKind, string> = {
  order: "Ordering up",
  name: "Naming trump",
  alone: "Going alone",
  pass: "Passing",
  discard: "Discards",
  lead: "Leads",
  follow: "Making it",
  defend: "Defence",
};

/** What each kind covers, in a few words. */
export const SKILL_NOTES: Record<SkillKind, string> = {
  order: "Ordering up or picking up in the first round",
  name: "Naming a suit in the second round",
  alone: "Going alone, and the times it was there to be done",
  pass: "The times you passed",
  discard: "The dealer's discard",
  lead: "What you led",
  follow: "Following to a trick when your side called",
  defend: "Following to a trick when they called",
};

/** The kind as it reads inside a sentence. */
const SKILL_WORDS: Record<SkillKind, string> = {
  order: "ordering up",
  name: "naming trump",
  alone: "going alone",
  pass: "passing",
  discard: "discards",
  lead: "leads",
  follow: "making your calls",
  defend: "defence",
};

/** A single Great move of each kind, named. */
const GREAT_ONE: Record<SkillKind, string> = {
  order: "A great call in the first round",
  name: "A great call in the second round",
  alone: "A great move on a loner",
  pass: "A great pass",
  discard: "A great discard",
  lead: "A great lead",
  follow: "A great play making your call",
  defend: "A great play on defence",
};

/** The Practice set that works on each kind. */
export const SKILL_PRACTICE: Record<SkillKind, Category> = {
  order: "bidding",
  name: "bidding",
  alone: "loners",
  pass: "bidding",
  discard: "discards",
  lead: "leads",
  follow: "makers",
  defend: "defence",
};

/** Which rows are the bidding (the rest are card play). */
export const BIDDING_KINDS: readonly SkillKind[] = ["order", "name", "alone", "pass"];

/** One kind in one game: decisions with a real choice, points given up in hundredths, those Good or better, those Great. */
export type KindTally = readonly [n: number, loss: number, sound: number, great: number];
export type SkillTally = Partial<Record<SkillKind, KindTally>>;

export interface SkillGame {
  /** When the game ended. */
  readonly at: number;
  /** When this review of it finished. */
  readonly r: number;
  readonly t: SkillTally;
  /**
   * The grading the review was made with (GRADING in analysis/grading.ts); none on a tally kept
   * before the match score counted. The profile adds old and new together (the two scales agree
   * except near the end of a game) until the game is reviewed again, which replaces its tally.
   */
  readonly g?: number;
}

/** Reviewed games kept: as many as the history holds. */
export const SKILL_GAMES_KEPT = 100;
/** A kind gets a figure once it has this many decisions behind it. */
export const MIN_DECISIONS = 12;
/** The profile names a strongest kind and one to work on from this many reviewed games. */
export const MIN_GAMES = 3;

/** Which kind a decision is. */
export function skillKind(d: Pick<DecisionReview, "before" | "chosen" | "best">): SkillKind | null {
  const s = d.before;
  if (s.phase === "bid1" || s.phase === "bid2") {
    const alone = (a: DecisionReview["chosen"]) => (a.type === "orderUp" || a.type === "callTrump") && a.alone;
    if (alone(d.chosen) || alone(d.best)) return "alone";
    if (d.chosen.type === "pass") return "pass";
    return d.chosen.type === "orderUp" ? "order" : d.chosen.type === "callTrump" ? "name" : null;
  }
  if (s.phase === "discard") return "discard";
  if (s.phase !== "play") return null;
  if (!s.trick || s.trick.plays.length === 0) return "lead";
  return s.maker !== null && teamOf(s.maker) === teamOf(s.turn) ? "follow" : "defend";
}

const SOUND = new Set(["great", "best", "good"]);

/**
 * A finished review as its tally. Null for a review that isn't settled yet (`pending`, or with a
 * grade still being checked): only final grades are kept.
 */
export function skillTally(review: Pick<GameReview, "hands" | "pending">): SkillTally | null {
  if (review.pending) return null;
  const sums: Partial<Record<SkillKind, [number, number, number, number]>> = {};
  for (const hand of review.hands) {
    for (const d of hand.decisions) {
      if (d.provisional) return null;
      if (d.grade === "forced") continue;
      const kind = skillKind(d);
      if (!kind) continue;
      const t = (sums[kind] ??= [0, 0, 0, 0]);
      t[0]++;
      t[1] += Math.max(0, d.loss);
      if (SOUND.has(d.grade)) t[2]++;
      if (d.grade === "great") t[3]++;
    }
  }
  const out: SkillTally = {};
  for (const kind of SKILL_KINDS) {
    const t = sums[kind];
    if (t) out[kind] = [t[0], Math.round(t[1] * 100), t[2], t[3]];
  }
  return out;
}

const count = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= 0;
const time = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n > 0;

function parseTally(raw: unknown): SkillTally | null {
  if (!raw || typeof raw !== "object") return null;
  const out: SkillTally = {};
  for (const kind of SKILL_KINDS) {
    const t = (raw as Record<string, unknown>)[kind];
    if (t === undefined) continue;
    if (!Array.isArray(t) || t.length !== 4 || !t.every(count)) return null;
    const [n, loss, sound, great] = t as unknown as KindTally;
    if (n === 0 || sound > n || great > sound) return null;
    out[kind] = [n, loss, sound, great];
  }
  return out;
}

/** The newest games of a record, as many as are kept, without those cleared from the history. */
export function pruneSkillGames(games: Readonly<Record<string, SkillGame>>, clearedAt = 0): Record<string, SkillGame> {
  return Object.fromEntries(
    Object.entries(games)
      .filter(([, g]) => g.at > clearedAt)
      .sort(([a, x], [b, y]) => y.at - x.at || (a < b ? -1 : 1))
      .slice(0, SKILL_GAMES_KEPT),
  );
}

/** Reads stored tallies, keeping the well-formed ones. */
export function parseSkillGames(raw: unknown): Record<string, SkillGame> {
  const out: Record<string, SkillGame> = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [key, g] of Object.entries(raw as Record<string, Partial<SkillGame> | null>)) {
    if (!g || key.length > 24 || !time(g.at) || !time(g.r)) continue;
    const t = parseTally(g.t);
    if (t) out[key] = { at: g.at, r: g.r, t, ...(count(g.g) && g.g > 0 ? { g: g.g } : {}) };
  }
  return pruneSkillGames(out);
}

/** The tallies with one game's put in: in place of an earlier review of the same game, never beside it. */
export function withSkillGame(games: Readonly<Record<string, SkillGame>>, key: string, game: SkillGame): Record<string, SkillGame> {
  return pruneSkillGames({ ...games, [key]: game });
}

/** Two devices' tallies as one: each game once; where both reviewed it, the later review (the same one on every device). */
export function mergeSkillGames(local: Readonly<Record<string, SkillGame>>, remote: Readonly<Record<string, SkillGame>>, clearedAt = 0): Record<string, SkillGame> {
  const out: Record<string, SkillGame> = { ...local };
  for (const [key, theirs] of Object.entries(remote)) {
    const mine = out[key];
    // A review made with a later grading stands over an earlier one; else the later review.
    const [g, h] = [theirs.g ?? 1, mine?.g ?? 1];
    if (!mine || g > h || (g === h && (theirs.r > mine.r || (theirs.r === mine.r && JSON.stringify(theirs.t) > JSON.stringify(mine.t))))) out[key] = theirs;
  }
  return pruneSkillGames(out, clearedAt);
}

/** The review's accuracy for a mean of points given up per decision: the review's own curve (analysis/grading.ts, which loads nothing else). */
export const accuracyOf = accuracyFor;

export interface SkillRow {
  readonly kind: SkillKind;
  readonly label: string;
  readonly note: string;
  /** The Practice set that works on it. */
  readonly practice: Category;
  /** Decisions with a real choice. */
  readonly n: number;
  /** Expected points given up per decision. */
  readonly loss: number;
  /** 0 to 100, on the review's scale. */
  readonly accuracy: number;
  /** Decisions that were Good or better, and those that were Great. */
  readonly sound: number;
  readonly great: number;
  /** Whether there are enough decisions for the figure to be shown. */
  readonly enough: boolean;
}

export interface SkillProfile {
  /** Reviewed games behind it. */
  readonly games: number;
  /** One row per kind, in `SKILL_KINDS` order. */
  readonly rows: readonly SkillRow[];
  /** The kind that goes best, and the one that gives up most; null until there is enough to say (see `MIN_GAMES`, `MIN_DECISIONS`). */
  readonly strongest: SkillRow | null;
  readonly work: SkillRow | null;
  /** Whether `strongest` and `work` could be judged at all (enough games, and two kinds with a figure). */
  readonly judged: boolean;
}

function rowsOf(games: readonly SkillGame[], enoughAt: number): SkillRow[] {
  return SKILL_KINDS.map((kind) => {
    let [n, loss, sound, great] = [0, 0, 0, 0];
    for (const g of games) {
      const t = g.t[kind];
      if (!t) continue;
      n += t[0];
      loss += t[1];
      sound += t[2];
      great += t[3];
    }
    const mean = n ? loss / 100 / n : 0;
    return { kind, label: SKILL_LABELS[kind], note: SKILL_NOTES[kind], practice: SKILL_PRACTICE[kind], n, loss: mean, accuracy: accuracyOf(mean), sound, great, enough: n >= enoughAt };
  });
}

/** Points given up per decision below which a kind is as good as it gets: nothing to point at. */
const FINE_LOSS = 0.03;

/** The profile from the tallies kept. */
export function skillProfile(games: Readonly<Record<string, SkillGame>>): SkillProfile {
  const list = Object.values(games);
  const rows = rowsOf(list, MIN_DECISIONS);
  const shown = rows.filter((r) => r.enough);
  const judged = list.length >= MIN_GAMES && shown.length >= 2;
  if (!judged) return { games: list.length, rows, strongest: null, work: null, judged };
  const byLoss = [...shown].sort((a, b) => a.loss - b.loss || b.n - a.n);
  const strongest = byLoss[0]!;
  const weakest = byLoss.at(-1)!;
  return { games: list.length, rows, strongest, work: weakest.loss >= FINE_LOSS && weakest !== strongest ? weakest : null, judged };
}

const points = (n: number) => (n < 0.995 ? n.toFixed(2) : n.toFixed(1));

/** A row's figure in plain words: "3 of 41 short of Good · 0.04 points a decision". */
export function rowDetail(row: SkillRow): string {
  const short = row.n - row.sound;
  return `${row.n} ${row.n === 1 ? "decision" : "decisions"} · ${short === 0 ? "all Good or better" : `${short} short of Good`} · about ${points(row.loss)} points given up each`;
}

// The week in one card

export interface WeekRecap {
  /** The week's Monday and Sunday. */
  readonly from: Day;
  readonly to: Day;
  readonly games: number;
  readonly wins: number;
  /** Games of the week that were reviewed, and their mean accuracy (null with none). */
  readonly reviewed: number;
  readonly accuracy: number | null;
  /** Against the week before, when both have reviewed games. */
  readonly change: number | null;
  /** How many of the seven days were played. */
  readonly days: number;
  /** The best thing that happened, in a few words; null when nothing stands out. */
  readonly best: string | null;
  /** One thing to try this week, and the Practice set for it if there is one. */
  readonly next: string;
  readonly practice: Category | null;
}

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const weekdayOf = (at: number) => WEEKDAYS[new Date(at).getDay()]!;
const mean = (values: readonly number[]) => values.reduce((a, b) => a + b, 0) / values.length;
const accuracies = (entries: readonly HistoryEntry[]) => entries.flatMap((e) => (e.accuracy === undefined ? [] : [e.accuracy]));

/**
 * The last finished week (Monday to Sunday, your own days) as a few figures, from what is already
 * kept: the history, the skill tallies and the days played. Null when no game was finished in it.
 */
export function weekRecap(history: readonly HistoryEntry[], games: Readonly<Record<string, SkillGame>>, days: Readonly<Record<string, number>>, today: Day): WeekRecap | null {
  const week = weekOf(addDays(today, -7));
  const keys = new Set(week.map(dayKey));
  const before = new Set(weekOf(addDays(today, -14)).map(dayKey));
  const inWeek = (at: number, set: Set<string>) => set.has(dayKey(dayOf(new Date(at))));
  const played = history.filter((e) => inWeek(e.at, keys));
  if (played.length === 0) return null;
  const acc = accuracies(played);
  const accBefore = accuracies(history.filter((e) => inWeek(e.at, before)));
  const accuracy = acc.length ? mean(acc) : null;
  const change = accuracy !== null && accBefore.length ? accuracy - mean(accBefore) : null;
  const wins = played.filter((e) => e.won);

  // The week's decisions by kind (a game belongs to the week it ended in).
  const rows = rowsOf(Object.values(games).filter((g) => inWeek(g.at, keys)), 4);
  const greats = rows.reduce((n, r) => n + r.great, 0);
  let best: string | null = null;
  if (greats > 0) {
    best = greats === 1 ? GREAT_ONE[rows.find((r) => r.great > 0)!.kind] : `${greats} great moves`;
  } else if (acc.length > 0 && Math.max(...acc) >= 85) {
    const top = played.filter((e) => e.accuracy !== undefined).sort((a, b) => b.accuracy! - a.accuracy!)[0]!;
    best = `${Math.round(top.accuracy!)}% accuracy in ${weekdayOf(top.at)}'s ${top.won ? "win" : "game"}`;
  } else if (wins.length > 0) {
    const top = [...wins].sort((a, b) => b.scores[0] - b.scores[1] - (a.scores[0] - a.scores[1]) || b.at - a.at)[0]!;
    best = `Won ${top.scores[0]}–${top.scores[1]} on ${weekdayOf(top.at)}`;
  }

  // One thing to try: the kind that gave up most over the week, if any gave up much.
  const costly = rows.filter((r) => r.enough && r.loss >= 0.05).sort((a, b) => b.loss * b.n - a.loss * a.n)[0];
  let next: string;
  let practice: Category | null = null;
  if (costly) {
    next = `Most of the points went on ${SKILL_WORDS[costly.kind]} (about ${points(costly.loss * costly.n)} over ${costly.n} decisions). A few puzzles on it would help.`;
    practice = costly.practice;
  } else if (acc.length < played.length && acc.length < 3) {
    next = acc.length === 0 ? "Review a game: it takes a few seconds and shows where the points went." : "Review another game or two, and the picture of your play fills in.";
  } else if (wins.length >= 3 && wins.length * 3 >= played.length * 2 && played.every((e) => e.level !== "expert")) {
    next = `You won ${wins.length} of ${played.length}. A stronger table would be a fair match.`;
  } else next = "Nothing stood out to fix. More of the same.";

  return { from: week[0]!, to: week[6]!, games: played.length, wins: wins.length, reviewed: acc.length, accuracy, change, days: week.filter((d) => (days[dayKey(d)] ?? 0) > 0).length, best, next, practice };
}

/** "Dec 14–20", or "Dec 28 – Jan 3" over a month's end. */
export function weekLabel(recap: Pick<WeekRecap, "from" | "to">): string {
  return recap.from.m === recap.to.m ? `${dayLabel(recap.from)}–${recap.to.d}` : `${dayLabel(recap.from)} – ${dayLabel(recap.to)}`;
}

/** The change in accuracy as it is shown, in whole points like the accuracy itself: "+2", "−1", or "the same". */
export function changeText(change: number): string {
  const n = Math.round(change);
  return n === 0 ? "the same" : `${n > 0 ? "+" : "−"}${Math.abs(n)}`;
}

/** The week as a line of text to send to a friend. */
export function recapText(recap: WeekRecap): string {
  const parts = [`Euchre Room · week of ${weekLabel(recap)}`, `${recap.games} ${recap.games === 1 ? "game" : "games"}, ${recap.wins} won`];
  if (recap.accuracy !== null) parts.push(`accuracy ${Math.round(recap.accuracy)}%${recap.change === null ? "" : ` (${changeText(recap.change)})`}`);
  parts.push(`played ${recap.days} of 7 days`);
  if (recap.best) parts.push(recap.best.charAt(0).toLowerCase() + recap.best.slice(1));
  return parts.join(" · ");
}
