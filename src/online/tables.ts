import type { RealtimeChannel } from "@supabase/supabase-js";
import type { BotLevel } from "../ai/search";
import type { Card } from "../engine/cards";
import type { Seat } from "../engine/hand";
import { isBotLevel } from "../game/save";
import { HERE_MS, type TableAnswer, type TableCall } from "./calls";

export { BOT_NAMES, seatNames } from "./calls";
import { errorText, supabase } from "./client";
import type { PrivateHand, PublicState } from "./protocol";

/**
 * A friend table's rows in Supabase, the live feed of changes to them, and what is asked of the server that
 * runs the game (api/table.ts). A browser here can only read, and only what the policies in
 * supabase/migrations let it:
 *   tables.state   the public state, read by the players;
 *   table_hands    each player's own cards, read only by that player.
 */

export interface TableRow {
  readonly id: string;
  readonly code: string;
  readonly host_id: string;
  readonly status: "lobby" | "playing" | "done";
  readonly bot_level: BotLevel;
  readonly turn_seconds: number;
  readonly state: PublicState | null;
  /** In the lobby after a game: whether the next one is on the same cards. Null when there are none to play again. */
  readonly same_cards: boolean | null;
}

export interface SeatRow {
  readonly seat: Seat;
  readonly user_id: string;
  readonly name: string;
}

function asTable(raw: unknown): TableRow {
  const r = raw as Record<string, unknown>;
  return {
    id: String(r.id),
    code: String(r.code),
    host_id: String(r.host_id),
    status: r.status === "playing" || r.status === "done" ? r.status : "lobby",
    bot_level: isBotLevel(r.bot_level) ? r.bot_level : "strong",
    turn_seconds: Number(r.turn_seconds) || 0,
    state: (r.state as PublicState | null) ?? null,
    same_cards: typeof r.same_cards === "boolean" ? r.same_cards : null,
  };
}

function fail(error: unknown): never {
  throw new Error(errorText(error));
}

export async function createTable(name: string, level: BotLevel): Promise<TableRow> {
  const { data, error } = await supabase.rpc("create_table", { p_name: name, p_bot_level: level });
  if (error || !data) fail(error ?? "The table couldn't be made");
  return asTable(data);
}

export async function joinTable(code: string, name: string): Promise<TableRow> {
  const { data, error } = await supabase.rpc("join_table", { p_code: code, p_name: name });
  if (error || !data) fail(error ?? "Couldn't join that table");
  return asTable(data);
}

/** Whether the signed-in player already belongs to the table with this code (its row is theirs to read only then). */
export async function belongsTo(code: string): Promise<boolean> {
  const { data } = await supabase.from("tables").select("id").eq("code", code.trim().toUpperCase()).maybeSingle();
  return data !== null;
}

export async function takeSeat(table: string, seat: Seat): Promise<void> {
  const { error } = await supabase.rpc("take_seat", { p_table: table, p_seat: seat });
  if (error) fail(error);
}

export async function fetchTable(id: string): Promise<TableRow | null> {
  const { data, error } = await supabase.from("tables").select("*").eq("id", id).maybeSingle();
  if (error) fail(error);
  return data ? asTable(data) : null;
}

export async function fetchSeats(id: string): Promise<SeatRow[]> {
  const { data, error } = await supabase.from("table_seats").select("seat, user_id, name").eq("table_id", id).order("seat");
  if (error) fail(error);
  return ((data ?? []) as { seat: number; user_id: string; name: string }[]).map((s) => ({ seat: s.seat as Seat, user_id: s.user_id, name: s.name }));
}

export async function fetchHand(id: string, user: string): Promise<PrivateHand | null> {
  const { data, error } = await supabase.from("table_hands").select("hand_number, cards, discarded").eq("table_id", id).eq("user_id", user).maybeSingle();
  if (error) fail(error);
  const row = data as { hand_number: number; cards: Card[]; discarded: Card | null } | null;
  return row ? { handNumber: row.hand_number, cards: row.cards, discarded: row.discarded } : null;
}

/** Gets up from a table. The game goes on: a bot takes the chair, and if this was the host the next player is. */
export async function leaveSeat(id: string): Promise<void> {
  await supabase.rpc("leave_table", { p_table: id });
}

/** The host takes somebody off the table. The game goes on, with a bot in their chair; `back`: they may sit down again. */
export async function removePlayer(id: string, user: string, back: boolean): Promise<void> {
  const { error } = await supabase.rpc("remove_player", { p_table: id, p_user: user, p_back: back });
  if (error) fail(error);
}

/** The host closes a table that hasn't begun, for everyone. */
export async function closeTable(id: string): Promise<void> {
  await supabase.from("tables").delete().eq("id", id);
}

/** Says that this browser is still at the table. */
export async function sayHere(id: string): Promise<void> {
  await supabase.rpc("table_here", { p_table: id });
}

/** Asks the server for something. Rejects when it can't be reached; what it refuses comes back with `ok: false`. */
export async function askTable(id: string, call: TableCall): Promise<TableAnswer> {
  const { data } = await supabase.auth.getSession();
  const response = await fetch("/api/table", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${data.session?.access_token ?? ""}` },
    body: JSON.stringify({ table: id, ...call }),
    cache: "no-store",
    signal: AbortSignal.timeout(12_000),
  });
  const answer = (await response.json().catch(() => null)) as TableAnswer | null;
  if (!answer || typeof answer.ok !== "boolean" || response.status >= 500 || response.status === 409) throw new Error(answer?.why ?? "The table can't be reached just now");
  return answer;
}

/** Puts a finished table back in its lobby for another game: same code, same seats. */
export async function reopenTable(id: string): Promise<void> {
  const { ok, why } = await askTable(id, { do: "again" });
  if (!ok) throw new Error(why);
}

// --- The live feed ---------------------------------------------------------------------------

export interface FeedEvents {
  /** The table row changed (null: it was closed). */
  onTable(row: TableRow | null): void;
  onSeats(seats: SeatRow[]): void;
  /** This player's own cards changed. */
  onHand(hand: PrivateHand | null): void;
  /** Who has the table open right now. */
  onPresence(users: ReadonlySet<string>): void;
  /** Whether the live connection is up. */
  onConnection(up: boolean): void;
}

/**
 * Follows one table: changes are pushed over Supabase Realtime (which applies the same row policies),
 * and everything is also re-read every few seconds, so a dropped connection or a missed message only
 * ever costs a moment.
 */
export class TableFeed {
  private channel: RealtimeChannel | null = null;
  private timer = 0;
  private beat = 0;
  private stopped = false;
  private reading = false;

  constructor(
    private readonly id: string,
    private readonly user: string,
    private readonly events: FeedEvents,
  ) {}

  start(): void {
    const filter = `table_id=eq.${this.id}`;
    const channel = supabase.channel(`table:${this.id}`, { config: { presence: { key: this.user } } });
    channel
      .on("postgres_changes", { event: "*", schema: "public", table: "tables", filter: `id=eq.${this.id}` }, (change) => {
        if (change.eventType === "DELETE") this.events.onTable(null);
        else this.events.onTable(asTable(change.new));
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "table_seats", filter }, () => void this.readSeats())
      .on("postgres_changes", { event: "*", schema: "public", table: "table_hands", filter }, (change) => {
        const row = change.new as { user_id?: string; hand_number?: number; cards?: Card[]; discarded?: Card | null };
        if (row.user_id === this.user && row.cards) this.events.onHand({ handNumber: row.hand_number!, cards: row.cards, discarded: row.discarded ?? null });
      })
      .on("presence", { event: "sync" }, () => this.events.onPresence(new Set(Object.keys(channel.presenceState()))));
    channel.subscribe((status) => {
      if (this.stopped) return;
      this.events.onConnection(status === "SUBSCRIBED");
      if (status === "SUBSCRIBED") {
        void channel.track({ at: Date.now() });
        void this.refresh();
      }
    });
    this.channel = channel;
    this.timer = window.setInterval(() => void this.refresh(), 4000);
    this.beat = window.setInterval(() => void sayHere(this.id).catch(() => {}), HERE_MS);
    void sayHere(this.id).catch(() => {});
    void this.refresh();
  }

  private async readSeats(): Promise<void> {
    try {
      const seats = await fetchSeats(this.id);
      if (!this.stopped) this.events.onSeats(seats);
    } catch {
      // The next read will catch up.
    }
  }

  /** Reads everything again. */
  async refresh(): Promise<void> {
    if (this.reading || this.stopped) return;
    this.reading = true;
    try {
      const [table, seats, hand] = await Promise.all([fetchTable(this.id), fetchSeats(this.id), fetchHand(this.id, this.user)]);
      if (this.stopped) return;
      this.events.onSeats(seats);
      this.events.onHand(hand);
      this.events.onTable(table);
    } catch {
      // Offline or a hiccup: the next round will do.
    } finally {
      this.reading = false;
    }
  }

  stop(): void {
    this.stopped = true;
    window.clearInterval(this.timer);
    window.clearInterval(this.beat);
    if (this.channel) void supabase.removeChannel(this.channel);
    this.channel = null;
  }
}
