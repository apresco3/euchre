import type { BotLevel } from "../ai/search";
import type { GameReview } from "../analysis/analyze";
import type { HistoryEntry } from "../game/history";
import type { MatchState } from "../engine/match";
import type { Progress } from "../puzzles/store";
import type { GameRating, RushMode, RushRecord } from "./store";

/**
 * Badges: things done at the table, in the review and in Practice, each unlocked once and kept with
 * its date. What earns each one is a pure function of what the game already keeps (the history, the
 * rating, practice progress) plus, for a few, the match or review that just ended. They are only ever
 * looked for when a game, a review or a puzzle is over: nothing here runs during a hand.
 */

export type BadgeGroup = "table" | "review" | "practice";

export const GROUP_LABELS: Record<BadgeGroup, string> = { table: "At the table", review: "In the review", practice: "In practice" };

export interface Badge {
  readonly id: string;
  readonly group: BadgeGroup;
  readonly name: string;
  /** What earns it. */
  readonly how: string;
  /** One or two characters drawn on the chip. */
  readonly glyph: string;
}

const badge = (id: string, group: BadgeGroup, glyph: string, name: string, how: string): Badge => ({ id, group, name, how, glyph });

/** Every badge, in the order they are shown. */
export const BADGES: readonly Badge[] = [
  badge("first-win", "table", "W", "First win", "Win a game."),
  badge("beat-casual", "table", "♣", "Warm-up", "Beat the Casual bots."),
  badge("beat-strong", "table", "♦", "Club player", "Beat the Strong bots."),
  badge("beat-expert", "table", "♠", "Top table", "Beat the Expert bots."),
  badge("all-levels", "table", "♥", "Full house", "Beat the Casual, Strong and Expert bots."),
  badge("march", "table", "5", "March", "Take all five tricks with your partner."),
  badge("loner", "table", "4", "Lone wolf", "Go alone and take all five tricks."),
  badge("stop-loner", "table", "✕", "Not so fast", "Euchre an opponent who went alone."),
  badge("euchres-3", "table", "E", "Sharp defence", "Euchre the opponents three times in one game."),
  badge("stuck", "table", "D", "Stuck, and made it", "Make your point after being stuck as dealer."),
  badge("comeback", "table", "↑", "Comeback", "Win a game after trailing by six or more."),
  badge("shutout", "table", "0", "Shutout", "Win a game 10–0."),
  badge("streak-3", "table", "×3", "On a roll", "Win three rated games in a row."),
  badge("streak-5", "table", "×5", "Heater", "Win five rated games in a row."),
  badge("games-10", "table", "10", "Regular", "Finish ten rated games."),
  badge("games-50", "table", "50", "Fixture", "Finish fifty rated games."),
  badge("rating-1400", "table", "14", "Rated 1400", "Reach a game rating of 1400."),
  badge("rating-1600", "table", "16", "Rated 1600", "Reach a game rating of 1600: level with the Experts."),

  badge("reviewed-1", "review", "✓", "Homework", "Review one of your games."),
  badge("reviewed-10", "review", "10", "Student of the game", "Review ten of your games."),
  badge("great", "review", "!", "Great move", "Make a move the review grades Great."),
  badge("clean", "review", "★", "Clean game", "A whole game with no Mistake or Blunder."),
  badge("acc-95", "review", "95", "Sharp", "Reach 95% accuracy in a game."),
  badge("acc-90x5", "review", "90", "Consistent", "Five games at 90% accuracy or better."),

  badge("fix", "practice", "↻", "Lesson learned", "Solve a puzzle made from one of your own mistakes."),
  badge("pz-streak-5", "practice", "5", "Five straight", "Solve five puzzles in a row at the first move."),
  badge("pz-streak-10", "practice", "10", "Ten straight", "Solve ten puzzles in a row at the first move."),
  badge("pz-1400", "practice", "14", "Puzzle 1400", "Reach a puzzle rating of 1400."),
  badge("pz-1600", "practice", "16", "Puzzle 1600", "Reach a puzzle rating of 1600."),
  badge("pack-50", "practice", "50", "Fifty solved", "Solve fifty of the pack's puzzles at the first move."),
  badge("pack-100", "practice", "C", "Century", "Solve a hundred of the pack's puzzles at the first move."),
  badge("daily-3", "practice", "3", "Three days", "Solve the daily puzzle three days in a row."),
  badge("daily-7", "practice", "7", "A week of dailies", "Solve the daily puzzle seven days in a row."),
  badge("daily-30", "practice", "30", "A month of dailies", "Solve the daily puzzle thirty days in a row."),
  badge("rush-10", "practice", "R", "Quick hands", "Solve ten puzzles in one Puzzle Rush."),
  badge("rush-20", "practice", "R", "Lightning", "Solve twenty puzzles in one Puzzle Rush."),
  badge("week", "practice", "✓", "Good week", "Meet all three of a week's goals."),
];

const BY_ID = new Map(BADGES.map((b) => [b.id, b]));
export const badgeOf = (id: string): Badge | undefined => BY_ID.get(id);

/** What a finished match showed, from South's chair, that the history's counts don't keep. */
export interface MatchFacts {
  readonly won: boolean;
  readonly scores: readonly [number, number];
  readonly hands: number;
  /** Lone hands of yours that took all five tricks. */
  readonly lonersMade: number;
  /** Marches by your side with both of you playing. */
  readonly marches: number;
  /** Opponents' calls your side euchred, and those of them that were lone hands. */
  readonly euchresFor: number;
  readonly lonersStopped: number;
  /** Your side's calls that were euchred. */
  readonly euchresAgainst: number;
  /** Hands where you were stuck as dealer and made the point. */
  readonly stuckMade: number;
  /** The most your side was ever behind. */
  readonly worstDeficit: number;
  /** The score before the last hand was played. */
  readonly before: readonly [number, number];
  /** The last hand was a lone hand of yours that took all five. */
  readonly closedAlone: boolean;
}

export function matchFacts(match: MatchState): MatchFacts {
  const facts = { lonersMade: 0, marches: 0, euchresFor: 0, lonersStopped: 0, euchresAgainst: 0, stuckMade: 0, worstDeficit: 0, hands: 0, closedAlone: false };
  const scores: [number, number] = [0, 0];
  let before: [number, number] = [0, 0];
  for (const hand of [...match.history, match.hand]) {
    const r = hand.result;
    if (!r || r.kind !== "played") continue;
    facts.hands++;
    before = [scores[0], scores[1]];
    const made = r.scoringTeam === r.makers;
    const ownLoner = r.makers === 0 && r.alone && hand.maker === 0 && r.points === 4;
    facts.closedAlone = ownLoner;
    if (r.makers === 0) {
      if (!made) facts.euchresAgainst++;
      else if (ownLoner) facts.lonersMade++;
      else if (r.makerTricks === 5 && !r.alone) facts.marches++;
      // The dealer speaks last in the second round: a suit named by the dealer there means everyone else passed twice.
      if (made && hand.maker === 0 && hand.dealer === 0 && hand.log.some((e) => e.seat === 0 && e.action.type === "callTrump")) facts.stuckMade++;
    } else if (!made) {
      facts.euchresFor++;
      if (r.alone) facts.lonersStopped++;
    }
    scores[r.scoringTeam] += r.points;
    facts.worstDeficit = Math.max(facts.worstDeficit, scores[1] - scores[0]);
  }
  return { ...facts, won: match.winner === 0, scores: [match.scores[0], match.scores[1]], before };
}

/** What a finished review showed. */
export interface ReviewFacts {
  readonly accuracy: number;
  readonly greats: number;
  /** Mistakes and blunders together. */
  readonly serious: number;
  /** Decisions that had a real choice. */
  readonly decisions: number;
}

export function reviewFacts(review: GameReview): ReviewFacts {
  const c = review.counts;
  return { accuracy: review.accuracy, greats: c.great, serious: c.mistake + c.blunder, decisions: c.great + c.best + c.good + c.inaccuracy + c.mistake + c.blunder };
}

export interface BadgeContext {
  readonly game: GameRating;
  /** The finished games kept on this device, newest first. */
  readonly history: readonly HistoryEntry[];
  readonly practice: Progress;
  /** Days in a row the daily puzzle has been solved, as of today. */
  readonly dailyStreak: number;
  readonly rush: Readonly<Record<RushMode, RushRecord>>;
  /** Whether this week's three goals are all met. */
  readonly weekDone: boolean;
  /** Badges already held (some badges are made of others). */
  readonly held: Readonly<Record<string, number>>;
  /** The match that just ended, with the level it was played at. */
  readonly match?: { readonly facts: MatchFacts; readonly level: BotLevel };
  /** The review that just finished, of one of your own games. */
  readonly review?: ReviewFacts;
}

/** A whole game's worth of decisions: a review of a few hands doesn't make a "clean game". */
const CLEAN_MIN_DECISIONS = 12;

/** Every badge the context earns, held already or not. */
export function earned(ctx: BadgeContext): string[] {
  const out = new Set<string>();
  const add = (id: string, yes: boolean) => {
    if (yes) out.add(id);
  };
  const { game, history, practice, match, review } = ctx;
  const won = (level?: BotLevel) => history.some((e) => e.won && (!level || e.level === level)) || (match !== undefined && match.facts.won && (!level || match.level === level));

  add("first-win", won());
  add("beat-casual", won("casual"));
  add("beat-strong", won("strong"));
  add("beat-expert", won("expert"));
  add("all-levels", (["beat-casual", "beat-strong", "beat-expert"] as const).every((id) => out.has(id) || ctx.held[id] !== undefined));
  add("loner", history.some((e) => e.tally.lonersMade > 0) || (match?.facts.lonersMade ?? 0) > 0);
  add("euchres-3", history.some((e) => e.tally.euchresFor >= 3) || (match?.facts.euchresFor ?? 0) >= 3);
  add("shutout", history.some((e) => e.won && e.scores[1] === 0) || (match !== undefined && match.facts.won && match.facts.scores[1] === 0));
  if (match) {
    const f = match.facts;
    add("march", f.marches > 0);
    add("stop-loner", f.lonersStopped > 0);
    add("stuck", f.stuckMade > 0);
    add("comeback", f.won && f.worstDeficit >= 6);
  }
  add("streak-3", game.bestStreak >= 3);
  add("streak-5", game.bestStreak >= 5);
  add("games-10", game.games >= 10);
  add("games-50", game.games >= 50);
  add("rating-1400", game.peak >= 1400);
  add("rating-1600", game.peak >= 1600);

  const reviewed = history.filter((e) => e.accuracy !== undefined);
  add("reviewed-1", reviewed.length >= 1 || review !== undefined);
  add("reviewed-10", reviewed.length >= 10);
  add("acc-95", reviewed.some((e) => e.accuracy! >= 95) || (review !== undefined && review.accuracy >= 95));
  add("acc-90x5", reviewed.filter((e) => e.accuracy! >= 90).length >= 5);
  if (review) {
    add("great", review.greats > 0);
    add("clean", review.serious === 0 && review.decisions >= CLEAN_MIN_DECISIONS);
  }

  const solved = Object.entries(practice.done).filter(([, r]) => r.solved).map(([id]) => id);
  // Pack puzzles are named g…, the player's own mistakes m… (see puzzles/generate.ts and mine.ts).
  const pack = solved.filter((id) => id.startsWith("g")).length;
  add("fix", solved.some((id) => id.startsWith("m")));
  add("pz-streak-5", practice.bestStreak >= 5);
  add("pz-streak-10", practice.bestStreak >= 10);
  add("pz-1400", practice.rating >= 1400);
  add("pz-1600", practice.rating >= 1600);
  add("pack-50", pack >= 50);
  add("pack-100", pack >= 100);
  add("daily-3", ctx.dailyStreak >= 3);
  add("daily-7", ctx.dailyStreak >= 7);
  add("daily-30", ctx.dailyStreak >= 30);
  const rush = Math.max(ctx.rush.timed.best, ctx.rush.survival.best);
  add("rush-10", rush >= 10);
  add("rush-20", rush >= 20);
  add("week", ctx.weekDone);
  return BADGES.filter((b) => out.has(b.id)).map((b) => b.id);
}

/** How far along a badge is: `done` of `target`, in the badge's own unit (games, days, rating points…). */
export interface BadgeProgress {
  readonly badge: Badge;
  readonly done: number;
  readonly target: number;
}

/** Badges that say the same thing at different sizes: only the nearest of a family is put forward. */
const familyOf = (id: string): string => id.replace(/-?\d+(x\d+)?$/, "").replace(/^beat-.*/, "beat");
/** With nothing to tell them apart, the badges a newcomer meets first. */
const STARTERS = ["first-win", "reviewed-1", "daily-3", "games-10", "fix", "rush-10"];

/**
 * The badges to go for next: of those not yet held, the ones closest to done, one of a kind, with
 * how far along each is. `goalsMet` is how many of the week's three goals are met.
 */
export function nextBadges(ctx: BadgeContext, goalsMet = 0, limit = 3): BadgeProgress[] {
  const { game, history, practice } = ctx;
  const won = (level?: BotLevel) => (history.some((e) => e.won && (!level || e.level === level)) ? 1 : 0);
  const reviewed = history.filter((e) => e.accuracy !== undefined);
  const pack = Object.entries(practice.done).filter(([id, r]) => r.solved && id.startsWith("g")).length;
  const rush = Math.max(ctx.rush.timed.best, ctx.rush.survival.best);
  const counts: Record<string, readonly [number, number]> = {
    "first-win": [won(), 1],
    "beat-casual": [won("casual"), 1],
    "beat-strong": [won("strong"), 1],
    "beat-expert": [won("expert"), 1],
    "all-levels": [won("casual") + won("strong") + won("expert"), 3],
    "streak-3": [game.streak, 3],
    "streak-5": [game.streak, 5],
    "games-10": [game.games, 10],
    "games-50": [game.games, 50],
    "rating-1400": [game.peak, 1400],
    "rating-1600": [game.peak, 1600],
    "reviewed-1": [reviewed.length, 1],
    "reviewed-10": [reviewed.length, 10],
    "acc-90x5": [reviewed.filter((e) => e.accuracy! >= 90).length, 5],
    "pz-streak-5": [practice.streak, 5],
    "pz-streak-10": [practice.streak, 10],
    "pz-1400": [Math.round(practice.rating), 1400],
    "pz-1600": [Math.round(practice.rating), 1600],
    "pack-50": [pack, 50],
    "pack-100": [pack, 100],
    "daily-3": [ctx.dailyStreak, 3],
    "daily-7": [ctx.dailyStreak, 7],
    "daily-30": [ctx.dailyStreak, 30],
    "rush-10": [rush, 10],
    "rush-20": [rush, 20],
    week: [goalsMet, 3],
  };
  // A rating is measured from where it starts, not from zero.
  const START: Record<string, number> = { "rating-1400": 1000, "rating-1600": 1000, "pz-1400": 1200, "pz-1600": 1200 };
  const near = (p: BadgeProgress) => {
    const from = START[p.badge.id] ?? 0;
    return Math.max(0, Math.min(0.99, (p.done - from) / (p.target - from)));
  };
  const starter = (id: string) => (STARTERS.indexOf(id) + 1 || STARTERS.length + 1);
  const open = BADGES.filter((b) => ctx.held[b.id] === undefined).map((badge): BadgeProgress => {
    const [done, target] = counts[badge.id] ?? [0, 1];
    return { badge, done: Math.min(done, target), target };
  });
  const order = [...open].sort((a, b) => near(b) - near(a) || starter(a.badge.id) - starter(b.badge.id));
  const out: BadgeProgress[] = [];
  const families = new Set<string>();
  for (const p of order) {
    const family = familyOf(p.badge.id);
    if (families.has(family)) continue;
    families.add(family);
    out.push(p);
    if (out.length === limit) break;
  }
  return out;
}
