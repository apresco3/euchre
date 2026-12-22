import type { RealtimeChannel } from "@supabase/supabase-js";
import type { BotLevel } from "../ai/search";
import type { Card } from "../engine/cards";
import type { Seat } from "../engine/hand";
import type { DealKey } from "../engine/match";
import { packKey, unpackKey } from "../engine/record";
import { isBotLevel } from "../game/save";
import { errorText, supabase } from "./client";
import type { PrivateHand, PublicState } from "./protocol";

/**
 * A friend table's rows in Supabase, and the live feed of changes to them. What each of these may
 * read and write is decided by the policies in supabase/migrations, not here:
 *   tables.state   the public state, written by the host, read by the players;
 *   table_hands    each player's own cards, written by the host, read only by that player;
 *   table_intents  moves asked for by players, read by the host;
 *   table_secrets  the seed and the moves so far, the host's alone.
 */

export interface TableRow {
  readonly id: string;
  readonly code: string;
  readonly host_id: string;
  readonly status: "lobby" | "playing" | "done";
  readonly bot_level: BotLevel;
  readonly turn_seconds: number;
  readonly state: PublicState | null;
}

export interface SeatRow {
  readonly seat: Seat;
  readonly user_id: string;
  readonly name: string;
}

export interface IntentRow {
  readonly id: number;
  readonly user_id: string;
  readonly hand_number: number;
  readonly step: number;
  readonly action: number;
}

export interface Secret {
  readonly seed: number;
  /** Set once the table is shown with everyone's cards. It is stored in front of the moves, which have a column to themselves. */
  readonly key?: DealKey | undefined;
  readonly firstDealer: Seat;
  readonly actions: string;
}

/** The bots that fill the empty chairs, by table seat. */
export const BOT_NAMES = ["Wren (bot)", "Finch (bot)", "Lark (bot)", "Jay (bot)"];

/** The name at each table seat: the player sitting there, or its bot. */
export function seatNames(seats: readonly SeatRow[]): string[] {
  return BOT_NAMES.map((bot, seat) => seats.find((s) => s.seat === seat)?.name ?? bot);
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

/** Leaves a table (or, as host, removes someone from it). */
export async function leaveSeat(id: string, user: string): Promise<void> {
  await supabase.from("table_seats").delete().eq("table_id", id).eq("user_id", user);
}

/** The host closes the table for everyone. */
export async function closeTable(id: string): Promise<void> {
  await supabase.from("tables").delete().eq("id", id);
}

export async function sendIntent(id: string, handNumber: number, step: number, action: number): Promise<void> {
  const { error } = await supabase.from("table_intents").insert({ table_id: id, hand_number: handNumber, step, action });
  if (error) fail(error);
}

// --- The host's writes -----------------------------------------------------------------------

export async function updateTable(id: string, changes: Partial<Pick<TableRow, "status" | "bot_level" | "turn_seconds" | "state">>): Promise<void> {
  const { error } = await supabase.from("tables").update(changes).eq("id", id);
  if (error) fail(error);
}

/**
 * Puts a finished table back in its lobby for another game: same code, same seats. The last game's cards,
 * moves and secret go first, so that nothing of it is taken for part of the next.
 */
export async function reopenTable(id: string): Promise<void> {
  for (const table of ["table_intents", "table_hands", "table_secrets"] as const) {
    const { error } = await supabase.from(table).delete().eq("table_id", id);
    if (error) fail(error);
  }
  await updateTable(id, { status: "lobby", state: null });
}

export async function writeHands(id: string, hands: readonly { user: string; hand: PrivateHand }[]): Promise<void> {
  if (hands.length === 0) return;
  const rows = hands.map(({ user, hand }) => ({ table_id: id, user_id: user, hand_number: hand.handNumber, cards: hand.cards, discarded: hand.discarded }));
  const { error } = await supabase.from("table_hands").upsert(rows, { onConflict: "table_id,user_id" });
  if (error) fail(error);
}

export async function writeSecret(id: string, secret: Secret): Promise<void> {
  const { error } = await supabase.from("table_secrets").upsert({ table_id: id, seed: secret.seed, first_dealer: secret.firstDealer, actions: secret.key ? `${packKey(secret.key)}.${secret.actions}` : secret.actions }, { onConflict: "table_id" });
  if (error) fail(error);
}

export async function readSecret(id: string): Promise<Secret | null> {
  const { data, error } = await supabase.from("table_secrets").select("seed, first_dealer, actions").eq("table_id", id).maybeSingle();
  if (error) fail(error);
  const row = data as { seed: number; first_dealer: number; actions: string } | null;
  if (!row) return null;
  const [actions, key] = row.actions.split(".").reverse();
  return { seed: Number(row.seed), firstDealer: row.first_dealer as Seat, actions: actions ?? "", ...(key ? { key: unpackKey(key) } : {}) };
}

export async function fetchIntents(id: string, after: number): Promise<IntentRow[]> {
  const { data, error } = await supabase.from("table_intents").select("id, user_id, hand_number, step, action").eq("table_id", id).gt("id", after).order("id");
  if (error) fail(error);
  return (data ?? []) as IntentRow[];
}

export async function clearIntents(id: string, upTo: number): Promise<void> {
  await supabase.from("table_intents").delete().eq("table_id", id).lte("id", upTo);
}

// --- The live feed ---------------------------------------------------------------------------

export interface FeedEvents {
  /** The table row changed (null: it was closed). */
  onTable(row: TableRow | null): void;
  onSeats(seats: SeatRow[]): void;
  /** This player's own cards changed. */
  onHand(hand: PrivateHand | null): void;
  /** Host only: a player asked for a move. */
  onIntent?(row: IntentRow): void;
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
  private stopped = false;
  private lastIntent = 0;
  private reading = false;

  constructor(
    private readonly id: string,
    private readonly user: string,
    private readonly events: FeedEvents,
    private readonly host: boolean,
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
    if (this.host && this.events.onIntent) {
      channel.on("postgres_changes", { event: "INSERT", schema: "public", table: "table_intents", filter }, (change) => this.intent(change.new as IntentRow));
    }
    channel.subscribe((status) => {
      if (this.stopped) return;
      this.events.onConnection(status === "SUBSCRIBED");
      if (status === "SUBSCRIBED") {
        void channel.track({ at: Date.now() });
        void this.refresh();
      }
    });
    this.channel = channel;
    this.timer = window.setInterval(() => void this.refresh(), this.host ? 2500 : 4000);
    void this.refresh();
  }

  private intent(row: IntentRow): void {
    if (row.id <= this.lastIntent) return;
    this.lastIntent = row.id;
    this.events.onIntent?.(row);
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
      if (this.host && this.events.onIntent && table) {
        const asked = await fetchIntents(this.id, this.lastIntent);
        if (!this.stopped) for (const row of asked) this.intent(row);
      }
    } catch {
      // Offline or a hiccup: the next round will do.
    } finally {
      this.reading = false;
    }
  }

  stop(): void {
    this.stopped = true;
    window.clearInterval(this.timer);
    if (this.channel) void supabase.removeChannel(this.channel);
    this.channel = null;
  }
}
