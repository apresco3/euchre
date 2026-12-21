import { MIN_RATING } from "./rating";
import { type GameRating, type ProgressState, RECENT_LIMIT, RUSH_MODES, type RatedGame, type RushRecord, pruneDays } from "./store";

/**
 * Bringing this device's progress together with the account's (see online/merge.ts for the rest of a
 * sync). Pure functions. `base` is the copy both sides agreed on at the last sync; with it, what each
 * side did since is added up, and nothing is counted twice:
 *   - badges: every badge either side holds, with the earlier date;
 *   - rating: this device's, plus what the other side's rated games did that this device has not seen
 *     (told apart by game key, against both this device's games and the base's). With no base (the
 *     first sync on a device) the side with more rated games stands as it is;
 *   - Puzzle Rush: the better best; runs and the puzzles-by-day counts add up.
 * `unrated` belongs to the device and is left alone.
 */

/** A count on both sides that started from `base`: the changes of each are added. */
const sum = (local: number, remote: number, base: number): number => Math.max(0, base + (local - base) + (remote - base));

function unionRecent(first: readonly RatedGame[], second: readonly RatedGame[]): RatedGame[] {
  const seen = new Set(first.map((g) => g.k));
  return [...first, ...second.filter((g) => !seen.has(g.k))].sort((a, b) => b.at - a.at).slice(0, RECENT_LIMIT);
}

/** Wins in a row at the newest end of a list that is newest first. */
function leadingWins(recent: readonly RatedGame[]): number {
  const firstLoss = recent.findIndex((g) => !g.w);
  return firstLoss < 0 ? recent.length : firstLoss;
}

export function mergeRating(local: GameRating, remote: GameRating, base: GameRating | null): GameRating {
  if (!base) {
    // Nothing in common yet: the side that has played more stands. The other's games are remembered so they are never added later.
    const lead = remote.games > local.games ? remote : local;
    const other = lead === local ? remote : local;
    return { ...lead, peak: Math.max(local.peak, remote.peak), bestStreak: Math.max(local.bestStreak, remote.bestStreak), recent: unionRecent(lead.recent, other.recent) };
  }
  const inBase = new Set(base.recent.map((g) => g.k));
  const known = new Set([...local.recent.map((g) => g.k), ...inBase]);
  const theirs = remote.recent.filter((g) => !known.has(g.k));
  const mine = local.recent.some((g) => !inBase.has(g.k));
  const rating = Math.max(MIN_RATING, local.rating + theirs.reduce((n, g) => n + g.d, 0));
  const recent = unionRecent(local.recent, theirs);
  // Nothing new from the other side: this device's streak stands. Only the other side has played since: its streak is the streak.
  // Both have: count it from the games put in order.
  const streak = theirs.length === 0 ? local.streak : mine ? leadingWins(recent) : remote.streak;
  return {
    rating,
    peak: Math.max(local.peak, remote.peak, rating),
    games: local.games + theirs.length,
    wins: local.wins + theirs.filter((g) => g.w).length,
    streak,
    bestStreak: Math.max(local.bestStreak, remote.bestStreak, streak),
    recent,
  };
}

function mergeRush(local: RushRecord, remote: RushRecord, base: RushRecord | null): RushRecord {
  const best = Math.max(local.best, remote.best);
  return { best, runs: Math.max(best > 0 ? 1 : 0, base ? sum(local.runs, remote.runs, base.runs) : Math.max(local.runs, remote.runs)) };
}

function mergeDays(local: Readonly<Record<string, number>>, remote: Readonly<Record<string, number>>, base: Readonly<Record<string, number>> | null): Record<string, number> {
  const out: Record<string, number> = {};
  for (const key of new Set([...Object.keys(local), ...Object.keys(remote)])) {
    const [l, r] = [local[key] ?? 0, remote[key] ?? 0];
    out[key] = base ? sum(l, r, base[key] ?? 0) : Math.max(l, r);
  }
  return pruneDays(out);
}

export function mergeBadges(local: Readonly<Record<string, number>>, remote: Readonly<Record<string, number>>): Record<string, number> {
  const out: Record<string, number> = { ...local };
  for (const [id, at] of Object.entries(remote)) out[id] = out[id] === undefined ? at : Math.min(out[id], at);
  return out;
}

export function mergeProgressStates(local: ProgressState, remote: ProgressState | null, base: ProgressState | null): ProgressState {
  if (!remote) return local;
  return {
    game: mergeRating(local.game, remote.game, base?.game ?? null),
    badges: mergeBadges(local.badges, remote.badges),
    rush: Object.fromEntries(RUSH_MODES.map((m) => [m, mergeRush(local.rush[m], remote.rush[m], base?.rush[m] ?? null)])) as ProgressState["rush"],
    days: mergeDays(local.days, remote.days, base?.days ?? null),
    unrated: local.unrated,
    seeded: local.seeded,
    puzzlesSeen: local.puzzlesSeen,
  };
}
