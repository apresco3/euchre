import { CLEARED_KEY, HISTORY_LIMIT, type HistoryEntry, loadHistory, parseHistory, storeHistory } from "../game/history";
import { type Stored, loadPractice, parseStored, savePractice } from "../puzzles/store";
import { type Settings, loadSettings, saveSettings } from "../ui/settings";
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
    return ["euchre.history", "euchre.practice", "euchre.settings", CLEARED_KEY].map((key) => localStorage.getItem(key) ?? "").join("\u0001");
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
  tally: e.tally,
});

function fromRows(rows: readonly GameRow[]): HistoryEntry[] {
  const entries = rows.map((r) => ({ at: Number(r.at), code: r.code, level: r.level, scores: [r.score_us, r.score_them], won: r.won, ...(r.accuracy === null ? {} : { accuracy: Math.round(r.accuracy * 10) / 10 }), tally: r.tally }));
  // The same checks as for the stored history: a malformed row is dropped.
  return parseHistory(JSON.stringify({ v: 1, entries }));
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

export interface SyncOutcome {
  /** Whether the settings on this device changed (so they need putting into effect). */
  readonly settingsChanged: boolean;
  readonly games: number;
}

async function syncOnce(account: Account): Promise<SyncOutcome> {
  const user = account.id;
  const [games, state] = await Promise.all([
    supabase.from("games").select("code, at, level, score_us, score_them, won, accuracy, tally").eq("user_id", user).order("at", { ascending: false }).limit(HISTORY_LIMIT),
    supabase.from("user_state").select("practice, settings, history_cleared_at, rev").eq("user_id", user).maybeSingle(),
  ]);
  if (games.error) throw games.error;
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

  const localSettings = loadSettings();
  const merged = mergeSettings(localSettings, remoteSettings, base?.settings ?? null);
  const settingsChanged = !same(merged, localSettings);
  if (settingsChanged) saveSettings(merged);
  // Read back through the usual checks, so an odd value from the account can't stick.
  const settings = settingsChanged ? loadSettings() : localSettings;
  saveBase({ user, practice, settings, seen: fingerprint() });

  if (clearedAt > Number(row?.history_cleared_at ?? 0)) {
    const { error } = await supabase.from("games").delete().eq("user_id", user).lte("at", clearedAt);
    if (error) throw error;
  }
  if (history.upload.length > 0) {
    const { error } = await supabase.from("games").upsert(history.upload.map((e) => toRow(e, user)), { onConflict: "user_id,code_hash" });
    if (error) throw error;
  }
  const next = { practice, settings, history_cleared_at: clearedAt };
  if (!row) {
    const { error } = await supabase.from("user_state").insert({ user_id: user, ...next, rev: 1 });
    // Another device got there first: go round again and merge with what it wrote.
    if (error) throw new Retry();
  } else if (!same(practice, remotePractice) || !same(settings, remoteSettings) || clearedAt !== Number(row.history_cleared_at)) {
    const { data, error } = await supabase.from("user_state").update({ ...next, rev: row.rev + 1 }).eq("user_id", user).eq("rev", row.rev).select("rev");
    if (error) throw error;
    if (!data || data.length === 0) throw new Retry();
  }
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
