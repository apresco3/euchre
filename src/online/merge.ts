import { HISTORY_LIMIT, type HistoryEntry } from "../game/history";
import { MINE_LIMIT, type Progress, type PuzzleRecord, type Stored } from "../puzzles/store";
import { CATEGORIES } from "../puzzles/types";
import type { Settings } from "../ui/settings";

/**
 * Bringing what this device has together with what your account has. Pure functions (merge.test.ts);
 * sync.ts does the fetching and storing.
 *
 * The device is always right to keep working alone: everything is still read from and written to
 * localStorage, and a sync only ever folds the two sides together.
 *   - History: the union of both lists (a game is told apart by its record).
 *   - Practice and settings: a three-way merge against `base`, the copy both sides agreed on at the
 *     last sync, so that what each side did since then is added up rather than one side overwriting
 *     the other. With no base (the first sync on a device) the fuller side wins, count by count.
 */

const MIN_RATING = 400;

export interface HistoryMerge {
  /** What the device should now hold: newest first, at most the history limit. */
  readonly entries: HistoryEntry[];
  /** What the account is missing or has an older accuracy for. */
  readonly upload: HistoryEntry[];
}

/** `clearedAt`: games that ended at or before this were cleared from the history and stay gone. */
export function mergeHistory(local: readonly HistoryEntry[], remote: readonly HistoryEntry[], clearedAt = 0, limit = HISTORY_LIMIT): HistoryMerge {
  const byCode = new Map<string, HistoryEntry>();
  const theirs = new Map(remote.map((e) => [e.code, e]));
  for (const entry of [...local, ...remote]) {
    if (entry.at <= clearedAt) continue;
    const have = byCode.get(entry.code);
    if (!have) {
      byCode.set(entry.code, entry);
      continue;
    }
    // The same game on both sides: the earlier finish time (when it was first recorded) and the better review,
    // a review made with a later grading (HistoryEntry.grading) standing over one made with an earlier.
    const mark = (e: HistoryEntry) => (e.accuracy === undefined ? 0 : (e.grading ?? 1));
    const from = mark(entry) > mark(have) ? entry : mark(have) > mark(entry) ? have : (entry.accuracy ?? 0) > (have.accuracy ?? 0) ? entry : have;
    const { accuracy: _, grading: __, mistakes: ___, ...rest } = have;
    byCode.set(entry.code, { ...rest, at: Math.min(have.at, entry.at), ...(from.accuracy === undefined ? {} : { accuracy: from.accuracy }), ...(from.grading === undefined ? {} : { grading: from.grading }), ...(from.mistakes === undefined ? {} : { mistakes: from.mistakes }) });
  }
  const all = [...byCode.values()].sort((a, b) => b.at - a.at);
  const upload = all.filter((e) => {
    const r = theirs.get(e.code);
    return !r || r.accuracy !== e.accuracy || r.grading !== e.grading;
  });
  return { entries: all.slice(0, limit), upload };
}

/** A count on both sides that started from `base`: the changes of each are added. */
const sum = (local: number, remote: number, base: number): number => Math.max(0, base + (local - base) + (remote - base));

function mergeRecord(l: PuzzleRecord | undefined, r: PuzzleRecord | undefined, b: PuzzleRecord | undefined, threeWay: boolean): PuzzleRecord | null {
  if (!threeWay) {
    if (!l || !r) return l ?? r ?? null;
    return { n: Math.max(l.n, r.n), solved: l.solved || r.solved, last: r.n > l.n ? r.last : l.last };
  }
  const n = sum(l?.n ?? 0, r?.n ?? 0, b?.n ?? 0);
  if (n === 0) return null;
  const same = (x: PuzzleRecord | undefined, y: PuzzleRecord | undefined) => x?.n === y?.n && x?.solved === y?.solved && x?.last === y?.last;
  const localChanged = !same(l, b);
  const remoteChanged = !same(r, b);
  if (localChanged && !remoteChanged) return l ? { ...l, n } : null;
  if (remoteChanged && !localChanged) return r ? { ...r, n } : null;
  return { n, solved: (l?.solved ?? false) || (r?.solved ?? false), last: l?.last ?? r?.last ?? false };
}

export function mergeProgress(local: Progress, remote: Progress, base: Progress | null): Progress {
  const tried = (p: Progress) => CATEGORIES.reduce((n, c) => n + p.cats[c].tried, 0);
  const cats = {} as Progress["cats"];
  for (const c of CATEGORIES) {
    const [l, r] = [local.cats[c], remote.cats[c]];
    if (base) {
      const t = sum(l.tried, r.tried, base.cats[c].tried);
      cats[c] = { tried: t, solved: Math.min(t, sum(l.solved, r.solved, base.cats[c].solved)) };
    } else cats[c] = r.tried > l.tried ? { ...r } : { ...l };
  }
  const done: Progress["done"] = {};
  for (const id of new Set([...Object.keys(local.done), ...Object.keys(remote.done), ...Object.keys(base?.done ?? {})])) {
    const record = mergeRecord(local.done[id], remote.done[id], base?.done[id], base !== null);
    if (record) done[id] = record;
  }
  if (!base) {
    // Nothing in common yet: the rating and streak of whoever has practised more.
    const lead = tried(remote) > tried(local) ? remote : local;
    return { rating: lead.rating, streak: lead.streak, bestStreak: Math.max(local.bestStreak, remote.bestStreak, lead.streak), cats, done };
  }
  const rating = Math.max(MIN_RATING, base.rating + (local.rating - base.rating) + (remote.rating - base.rating));
  const streak = local.streak !== base.streak ? local.streak : remote.streak;
  const localBest = local.bestStreak !== base.bestStreak;
  const remoteBest = remote.bestStreak !== base.bestStreak;
  const best = localBest && remoteBest ? Math.max(local.bestStreak, remote.bestStreak) : localBest ? local.bestStreak : remote.bestStreak;
  return { rating, streak, bestStreak: Math.max(best, streak), cats, done };
}

export function mergePractice(local: Stored, remote: Stored | null, base: Stored | null): Stored {
  if (!remote) return local;
  const mine = new Map(local.mine.map((m) => [m.id, m]));
  for (const m of remote.mine) if (!mine.has(m.id)) mine.set(m.id, m);
  return {
    progress: mergeProgress(local.progress, remote.progress, base?.progress ?? null),
    mine: [...mine.values()].sort((a, b) => (b.at ?? 0) - (a.at ?? 0)).slice(0, MINE_LIMIT),
    scanned: [...new Set([...local.scanned, ...remote.scanned])].slice(0, 400),
  };
}

/** Each setting changed on this device since the last sync keeps its value here; the rest follow the account. */
export function mergeSettings(local: Settings, remote: Partial<Settings> | null, base: Partial<Settings> | null, usual: Partial<Settings> = {}): Settings {
  if (!remote) return { ...local };
  const out = { ...local };
  for (const key of Object.keys(local) as (keyof Settings)[]) {
    const theirs = remote[key];
    if (theirs === undefined || typeof theirs !== typeof local[key]) continue;
    // A setting added since the last sync isn't in the base: then a value that isn't the usual one was chosen here.
    const was = base === null ? local[key] : (base[key] ?? usual[key]);
    const changedHere = was !== local[key];
    if (!changedHere) (out as Record<string, unknown>)[key] = theirs;
  }
  return out;
}
