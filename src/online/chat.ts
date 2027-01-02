import type { RealtimeChannel } from "@supabase/supabase-js";
import { type ChatLine, ChatLog, cleanLine } from "./chatLog";
import { errorText, supabase } from "./client";

/**
 * The chat of one friends' table: follows what is said, and says things. Who may read and speak is decided in
 * the database (supabase/migrations/20270102010000_table_chat.sql): the people sitting at the table, and nobody
 * else. It is apart from the game's own feed (tables.ts), since it starts in the lobby and goes on over the result.
 */

const MUTED_KEY = "euchre.muted";
/** How often the lines are read again: with the live connection up, in case one was missed, and without it. */
const QUIET_MS = 15_000;
const ALONE_MS = 4_000;

function keptMuted(): Set<string> {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(MUTED_KEY) ?? "[]");
    return new Set(Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string").slice(-100) : []);
  } catch {
    return new Set();
  }
}

const asLine = (raw: unknown): ChatLine => {
  const r = raw as Record<string, unknown>;
  return { id: Number(r.id) || 0, user: String(r.user_id), name: String(r.name ?? "").slice(0, 20), text: cleanLine(String(r.body ?? "")) };
};

export class TableChat {
  readonly log: ChatLog;
  private readonly muted = keptMuted();
  private readonly changed = new Set<() => void>();
  private readonly heard = new Set<(line: ChatLine) => void>();
  private channel: RealtimeChannel | null = null;
  private timer = 0;
  private live = false;
  private first = true;
  private reading = false;
  private stopped = false;
  /** The newest line a reading has brought. Not the newest there is here: one that came by the live connection, or this player's own, can have passed another by. (Read from a little before it: of two lines said at once the later number can be there first.) */
  private upTo = 0;
  /** What is being written, and whether the cursor is in the field: the box gives way to another as the lobby becomes the game, and the game its result. */
  draft = "";
  writing = false;

  constructor(
    readonly table: string,
    readonly me: string,
    private readonly name: string,
  ) {
    this.log = new ChatLog(me, this.muted);
  }

  /** Begins to follow the table, once (a table's next game goes on with the same chat). */
  start(): void {
    if (this.channel || this.stopped) return;
    this.channel = supabase
      .channel(`chat:${this.table}`)
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "table_chat", filter: `table_id=eq.${this.table}` }, (change) => this.take([asLine(change.new)]))
      .subscribe((status) => {
        if (this.stopped) return;
        this.live = status === "SUBSCRIBED";
        if (this.live) void this.read();
      });
    void this.read();
    this.again();
  }

  stop(): void {
    this.stopped = true;
    window.clearTimeout(this.timer);
    if (this.channel) void supabase.removeChannel(this.channel);
    this.channel = null;
    this.changed.clear();
    this.heard.clear();
  }

  private again(): void {
    window.clearTimeout(this.timer);
    if (!this.stopped) this.timer = window.setTimeout(() => void this.read().then(() => this.again()), this.live ? QUIET_MS : ALONE_MS);
  }

  private async read(): Promise<void> {
    if (this.reading || this.stopped) return;
    this.reading = true;
    try {
      // (The newest first, so that the last ones are had however many there are.)
      const { data, error } = await supabase.from("table_chat").select("id, user_id, name, body").eq("table_id", this.table).gt("id", this.upTo - 50).order("id", { ascending: false }).limit(100);
      if (!error) {
        const lines = (data ?? []).map(asLine);
        this.upTo = Math.max(this.upTo, ...lines.map((l) => l.id));
        this.take(lines.filter((l) => !this.log.has(l.id)), this.first);
        this.first = false;
      }
    } catch {
      // Offline for a moment: read again below.
    } finally {
      this.reading = false;
    }
  }

  private take(lines: readonly ChatLine[], first = false): void {
    if (this.stopped) return;
    const news = this.log.add(lines, first);
    if (lines.length > 0 || first) this.tell();
    for (const line of news) for (const hear of this.heard) hear(line);
  }

  private tell(): void {
    for (const change of this.changed) change();
  }

  /** Called when there is something else to show. Gives the function that stops it. */
  onChange(change: () => void): () => void {
    this.changed.add(change);
    return () => this.changed.delete(change);
  }

  /** Called with each new line of somebody else's. */
  onLine(hear: (line: ChatLine) => void): () => void {
    this.heard.add(hear);
    return () => this.heard.delete(hear);
  }

  /** Says something. Resolves with null, or why it didn't get there (the line then stays, marked). */
  async say(raw: string): Promise<string | null> {
    const text = cleanLine(raw);
    if (text === "") return null;
    const id = this.log.send(text, this.name);
    this.tell();
    let why: string | null = null;
    try {
      const { data, error } = await supabase.rpc("table_say", { p_table: this.table, p_body: text });
      const kept = data as { id?: number; body?: string } | null;
      if (error || !kept?.id) why = errorText(error ?? "It didn't get there");
      else this.log.arrived(id, { id: kept.id, user: this.me, name: this.name, text: kept.body ?? text });
    } catch (error) {
      why = errorText(error);
    }
    if (why) this.log.failed(id);
    if (!this.stopped) this.tell();
    return why;
  }

  /** Tries a line again that didn't get there. */
  async retry(id: number): Promise<string | null> {
    const text = this.log.drop(id);
    return text === null ? null : this.say(text);
  }

  /** What is here has been in front of the player. */
  look(): void {
    if (this.log.unread === 0) return;
    this.log.look();
    this.tell();
  }

  mute(user: string, on: boolean): void {
    this.log.mute(user, on);
    try {
      localStorage.setItem(MUTED_KEY, JSON.stringify([...this.muted].slice(-100)));
    } catch {
      // For this visit only.
    }
    this.tell();
  }
}
