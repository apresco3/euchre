import { CLEARED_KEY, HISTORY_LIMIT, type HistoryEntry, loadHistory, parseHistory, storeHistory } from "../game/history";
import { type DailyLog, dailyStored, loadDaily, mergeDaily, parseDaily, storeDaily } from "../puzzles/daily";
import { type Stored, loadPractice, overall, parseStored, savePractice } from "../puzzles/store";
import { puzzlesCounted, readWorld, seeded } from "../progress/index";
import { HABITS_KEY, type HabitsState, emptyHabits, loadHabits, mergeHabits, parseHabits, saveHabits } from "../progress/habits";
import { mergeProgressStates } from "../progress/merge";
import { PROGRESS_KEY, type ProgressState, type SyncedProgress, loadProgressState, parseProgressState, saveProgressState, syncedPart } from "../progress/store";
import { type TodayLog, loadToday, mergeToday, parseToday, storeToday, todayStored } from "../today/store";
import { type Settings, defaultSettings, loadSettings, saveSettings } from "../ui/settings";
import type { Account } from "./auth";
import { supabase } from "./client";
import { mergeHistory, mergePractice, mergeSettings } from "./merge";

/**
 * Keeps a signed-in player's finished games, practice progress and settings the same on every
 * device. The device's own copy (localStorage) stays the one the game reads and writes, so nothing
 * here is needed to play, and nothing is lost offline: a sync folds the two sides together
 * (merge.ts) whenever there is a connection.
 */

const BASE_KEY = "euchre.sync.base";

/** What this device and the account agreed on at the last sync, for the three-way merges. */
interface Base {
  readonly user: string;
  readonly practice: Stored | null;
  readonly settings: Settings | null;
  /** The rating, badges and the rest of src/progress; missing in a base kept before those were synced. */
  readonly progress: SyncedProgress | null;
  /** The texts last seen in storage, so a sync can tell cheaply that nothing has changed. */
  readonly seen: string;
}

interface GameRow {
  code: string;
  at: number;
  level: string;
  score_us: number;
  score_them: number;
  won: boolean;
  accuracy: number | null;
  tally: unknown;
}

interface StateRow {
  practice: unknown;
  settings: unknown;
  /** Missing until the migration that adds it has been run (see `progressColumn`). */
  progress?: unknown;
  /** The daily puzzle's days (puzzles/daily.ts); missing until its migration has been run (see `dailyColumn`). */
  daily?: unknown;
  /** The days of Today's deal (today/store.ts); missing until its migration has been run (see `todayColumn`). */
  today?: unknown;
  /** The day streak and the skill tallies (progress/habits.ts); missing until its migration has been run (see `habitsColumn`). */
  habits?: unknown;
  history_cleared_at: number;
  rev: number;
}

function loadBase(user: string): Base | null {
  try {
    const raw = JSON.parse(localStorage.getItem(BASE_KEY) ?? "null") as Partial<Base> | null;
    if (!raw || raw.user !== user) return null;
    return {
      user,
      practice: raw.practice ? parseStored(JSON.stringify({ v: 1, ...raw.practice })) : null,
      settings: raw.settings && typeof raw.settings === "object" ? raw.settings : null,
      progress: raw.progress && typeof raw.progress === "object" ? syncedPart(parseProgressState(raw.progress)) : null,
      seen: typeof raw.seen === "string" ? raw.seen : "",
    };
  } catch {
    return null;
  }
}

function saveBase(base: Base): void {
  try {
    localStorage.setItem(BASE_KEY, JSON.stringify(base));
  } catch {
    // Without it the next sync merges as if for the first time, which loses nothing.
  }
}

function localClearedAt(): number {
  try {
    const at = Number(localStorage.getItem(CLEARED_KEY));
    return Number.isFinite(at) && at > 0 ? at : 0;
  } catch {
    return 0;
  }
}

/** Everything a sync looks at, as one text: when it hasn't changed, there is nothing to send. */
function fingerprint(): string {
  try {
    return ["euchre.history", "euchre.practice", "euchre.settings", PROGRESS_KEY, CLEARED_KEY, "euchre.daily", "euchre.today", HABITS_KEY].map((key) => localStorage.getItem(key) ?? "").join("\u0001");
  } catch {
    return "";
  }
}

const toRow = (e: HistoryEntry, user: string) => ({
  user_id: user,
  code: e.code,
  at: e.at,
  level: e.level,
  score_us: e.scores[0],
  score_them: e.scores[1],
  won: e.won,
  accuracy: e.accuracy ?? null,
  // Which grading the accuracy was made with, and the mistakes it counted, travel inside the tally: the table has no column for them.
  tally: e.accuracy !== undefined && e.grading ? { ...e.tally, g: e.grading, ...(e.mistakes === undefined ? {} : { m: e.mistakes }) } : e.tally,
});

function fromRows(rows: readonly GameRow[]): HistoryEntry[] {
  const entries = rows.map((r) => ({ at: Number(r.at), code: r.code, level: r.level, scores: [r.score_us, r.score_them], won: r.won, ...(r.accuracy === null ? {} : { accuracy: Math.round(r.accuracy * 10) / 10, grading: (r.tally as { g?: unknown } | null)?.g, mistakes: (r.tally as { m?: unknown } | null)?.m }), tally: r.tally }));
  // The same checks as for the stored history: a malformed row is dropped.
  return parseHistory(JSON.stringify({ v: 1, entries }));
}

/** A value as text with every object's keys in order: the database hands jsonb back with its keys rearranged. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : v));

/** Whether two values hold the same, whatever order their keys come in (else every sync would write the row again). */
const same = (a: unknown, b: unknown): boolean => canonical(a) === canonical(b);

export interface SyncOutcome {
  /** Whether the settings on this device changed (so they need putting into effect). */
  readonly settingsChanged: boolean;
  readonly games: number;
}

/**
 * Whether the account's row has the `progress` column (supabase/migrations/20261221020000_progress.sql).
 * A site deployed before that migration is run finds out at its first sync and goes on syncing the rest.
 */
let progressColumn = true;
/** The same for the `daily` column (supabase/migrations/20261221030000_daily.sql). */
let dailyColumn = true;
/** The same for the `today` column (supabase/migrations/20261221040000_today.sql). */
let todayColumn = true;
/** The same for the `habits` column (supabase/migrations/20261221050000_habits.sql). */
let habitsColumn = true;

async function syncOnce(account: Account): Promise<SyncOutcome> {
  const user = account.id;
  const readState = () => supabase.from("user_state").select(`practice, settings, ${progressColumn ? "progress, " : ""}${dailyColumn ? "daily, " : ""}${todayColumn ? "today, " : ""}${habitsColumn ? "habits, " : ""}history_cleared_at, rev`).eq("user_id", user).maybeSingle();
  let [games, state] = await Promise.all([
    supabase.from("games").select("code, at, level, score_us, score_them, won, accuracy, tally").eq("user_id", user).order("at", { ascending: false }).limit(HISTORY_LIMIT),
    readState(),
  ]);
  if (games.error) throw games.error;
  // A column the database doesn't have yet is named in the error: leave it out and read again.
  for (let round = 0; round < 4 && state.error; round++) {
    if (progressColumn && /progress/.test(state.error.message)) progressColumn = false;
    else if (dailyColumn && /daily/.test(state.error.message)) dailyColumn = false;
    else if (todayColumn && /today/.test(state.error.message)) todayColumn = false;
    else if (habitsColumn && /habits/.test(state.error.message)) habitsColumn = false;
    else break;
    state = await readState();
  }
  if (state.error) throw state.error;
  const row = state.data as StateRow | null;
  const remoteHistory = fromRows((games.data ?? []) as GameRow[]);
  const remotePractice = row?.practice ? parseStored(JSON.stringify({ v: 1, ...(row.practice as object) })) : null;
  const remoteSettings = row?.settings && typeof row.settings === "object" ? (row.settings as Partial<Settings>) : null;

  // From here to the end of the local writes nothing is awaited, so the game can't change the data in between.
  const base = loadBase(user);
  const clearedAt = Math.max(localClearedAt(), Number(row?.history_cleared_at ?? 0));
  const localHistory = loadHistory();
  const history = mergeHistory(localHistory, remoteHistory, clearedAt);
  if (!same(history.entries, localHistory)) storeHistory(history.entries);

  const localPractice = loadPractice();
  const practice = mergePractice(localPractice, remotePractice, base?.practice ?? null);
  if (!same(practice, localPractice)) savePractice(practice);

  // Progress (the rating, badges, Puzzle Rush bests): see progress/merge.ts.
  const remoteProgress = progressColumn && row?.progress && typeof row.progress === "object" ? parseProgressState(row.progress) : null;
  const storedProgress = loadProgressState();
  // A device new to the account takes the account's rating as it is, rather than starting one from the history.
  const startedProgress: ProgressState = !storedProgress.seeded && remoteProgress && !base?.progress ? { ...storedProgress, seeded: true } : seeded(storedProgress, history.entries);
  // Puzzles solved here since the last look are counted to today before the other side's are folded in.
  const localProgress = puzzlesCounted(startedProgress, { ...readWorld(), practice: localPractice.progress });
  const baseProgress = base?.progress ? { ...localProgress, ...base.progress } : null;
  const progress: ProgressState = { ...mergeProgressStates(localProgress, remoteProgress, baseProgress), puzzlesSeen: overall(practice.progress).solved };
  if (!same(progress, storedProgress)) saveProgressState(progress);

  // The daily puzzle's days: every day either side answered, the first answer of a day standing.
  const remoteDaily: DailyLog | null = dailyColumn && row?.daily && typeof row.daily === "object" ? dailyStored(parseDaily(JSON.stringify(row.daily))).days : null;
  const localDaily = loadDaily();
  const daily = remoteDaily ? mergeDaily(localDaily, remoteDaily) : localDaily;
  if (!same(daily, localDaily)) storeDaily(daily);

  // Today's deal: every day either side played, the first result of a day standing (the bot's score from either).
  const remoteToday: TodayLog | null = todayColumn && row?.today && typeof row.today === "object" ? todayStored(parseToday(JSON.stringify(row.today))).days : null;
  const localToday = loadToday();
  const today = remoteToday ? mergeToday(localToday, remoteToday) : localToday;
  if (!same(today, localToday)) storeToday(today);

  // The day streak and the skill tallies: a union of both sides, so nothing is counted twice (progress/habits.ts).
  // Tallies of games cleared from the history go with them.
  const remoteHabits: HabitsState | null = habitsColumn && row?.habits && typeof row.habits === "object" ? parseHabits(row.habits) : null;
  const localHabits = loadHabits();
  const habits = mergeHabits(localHabits, remoteHabits, clearedAt);
  if (!same(habits, localHabits)) saveHabits(habits);

  const localSettings = loadSettings();
  const merged = mergeSettings(localSettings, remoteSettings, base?.settings ?? null, defaultSettings());
  const settingsChanged = !same(merged, localSettings);
  if (settingsChanged) saveSettings(merged);
  // Read back through the usual checks, so an odd value from the account can't stick.
  const settings = settingsChanged ? loadSettings() : localSettings;
  // This device now holds everything the account had when it was read, so until the writes below go through
  // that copy is what the two sides agree on. (Were the merged copy noted now and a write then failed, the
  // next sync would take the account's older counts for changes and subtract them.)
  saveBase({
    user,
    practice: remotePractice ?? base?.practice ?? null,
    settings: (remoteSettings as Settings | null) ?? base?.settings ?? null,
    progress: remoteProgress ? syncedPart(remoteProgress) : (base?.progress ?? null),
    seen: fingerprint(),
  });

  if (clearedAt > Number(row?.history_cleared_at ?? 0)) {
    const { error } = await supabase.from("games").delete().eq("user_id", user).lte("at", clearedAt);
    if (error) throw error;
  }
  if (history.upload.length > 0) {
    const { error } = await supabase.from("games").upsert(history.upload.map((e) => toRow(e, user)), { onConflict: "user_id,code_hash" });
    if (error) throw error;
  }
  const sent = syncedPart(progress);
  const next = { practice, settings, history_cleared_at: clearedAt, ...(progressColumn ? { progress: sent } : {}), ...(dailyColumn ? { daily: dailyStored(daily) } : {}), ...(todayColumn ? { today: todayStored(today) } : {}), ...(habitsColumn ? { habits } : {}) };
  if (!row) {
    const { error } = await supabase.from("user_state").insert({ user_id: user, ...next, rev: 1 });
    // Another device got there first: go round again and merge with what it wrote.
    if (error) throw new Retry();
  } else if (!same(practice, remotePractice) || !same(settings, remoteSettings) || clearedAt !== Number(row.history_cleared_at) || (progressColumn && !same(sent, remoteProgress && syncedPart(remoteProgress))) || (dailyColumn && !same(daily, remoteDaily ?? {})) || (todayColumn && !same(today, remoteToday ?? {})) || (habitsColumn && !same(habits, remoteHabits ?? emptyHabits()))) {
    const { data, error } = await supabase.from("user_state").update({ ...next, rev: row.rev + 1 }).eq("user_id", user).eq("rev", row.rev).select("rev");
    if (error) throw error;
    if (!data || data.length === 0) throw new Retry();
  }
  // The account has it all: from here on the merged copy is the common ground.
  saveBase({ user, practice, settings, progress: progressColumn ? syncedPart(progress) : (base?.progress ?? null), seen: fingerprint() });
  return { settingsChanged, games: history.entries.length };
}

/** The account changed under this sync; it should run again. */
class Retry extends Error {}

let running: Promise<SyncOutcome | null> | null = null;
let lastError: string | null = null;
let lastSynced = 0;

/** Syncs now (one at a time). Resolves with null when it couldn't (offline, say); the next try will catch up. */
export function syncNow(account: Account): Promise<SyncOutcome | null> {
  if (account.guest) return Promise.resolve(null);
  return (running ??= (async () => {
    try {
      let settingsChanged = false;
      for (let attempt = 0; ; attempt++) {
        try {
          const outcome = await syncOnce(account);
          lastError = null;
          lastSynced = Date.now();
          return { ...outcome, settingsChanged: settingsChanged || outcome.settingsChanged };
        } catch (error) {
          if (!(error instanceof Retry) || attempt >= 3) throw error;
          // What the failed round wrote locally stands; remember if that included the settings.
          settingsChanged = true;
        }
      }
    } catch (error) {
      lastError = error instanceof Error ? error.message : String((error as { message?: unknown })?.message ?? error);
      return null;
    } finally {
      running = null;
    }
  })());
}

/** Whether anything a sync covers has changed on this device since the last one. */
export function localChanged(account: Account): boolean {
  return loadBase(account.id)?.seen !== fingerprint();
}

export function syncStatus(): { at: number; error: string | null } {
  return { at: lastSynced, error: lastError };
}
