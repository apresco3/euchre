/**
 * What has been said at a friends' table, as one browser keeps it: the lines in order, the ones of this
 * player's that are still on their way, whose lines they don't want to see, and how many are new to them.
 * Nothing here talks to the server (chat.ts does), so all of it is tested (chatLog.test.ts).
 */

/** The longest line, as the database has it (supabase/migrations/20270102010000_table_chat.sql). */
export const MAX_LINE = 200;
/** As many lines as are kept on screen. */
const KEPT = 200;

export interface ChatLine {
  /** The database's number for it; below nought for one that hasn't got there yet. */
  readonly id: number;
  readonly user: string;
  readonly name: string;
  readonly text: string;
  readonly state?: "sending" | "failed";
}

/** The text as the database keeps it: one line, no control characters, none of the marks that turn other text around. */
export function cleanLine(raw: string): string {
  // eslint-disable-next-line no-control-regex
  const text = raw.replace(/[\u202A-\u202E\u2066-\u2069\uFEFF]/g, "").replace(/[\u0000-\u001F\u007F-\u009F\s]+/g, " ").trim();
  return [...text].slice(0, MAX_LINE).join("");
}

export class ChatLog {
  private sent: ChatLine[] = [];
  private mine: ChatLine[] = [];
  private next = -1;
  /** The newest line this player has had in front of them. */
  private seen = 0;
  private begun = false;

  constructor(
    readonly me: string,
    private readonly muted: Set<string> = new Set(),
  ) {}

  private get last(): number {
    return this.sent.at(-1)?.id ?? 0;
  }

  has(id: number): boolean {
    return this.sent.some((l) => l.id === id);
  }

  /** What to show, oldest first. */
  get lines(): readonly ChatLine[] {
    return [...this.sent.filter((l) => !this.muted.has(l.user)), ...this.mine];
  }

  get unread(): number {
    return this.sent.filter((l) => l.id > this.seen && l.user !== this.me && !this.muted.has(l.user)).length;
  }

  /** Takes in lines that have arrived (in any order, perhaps again). Gives the ones from others that are news: none of the first lot, which was said before this player looked. */
  add(lines: readonly ChatLine[], first = false): ChatLine[] {
    const known = new Set(this.sent.map((l) => l.id));
    const fresh = lines.filter((l) => l.id > 0 && !known.has(l.id) && known.add(l.id));
    for (const line of fresh) {
      // This player's own line has come back before the answer to its sending has.
      if (line.user !== this.me) continue;
      // (Or the answer was lost on the way, and the line is marked as one that didn't get there.)
      const at = this.mine.findIndex((m) => m.text === line.text);
      if (at >= 0) this.mine.splice(at, 1);
    }
    this.sent = [...this.sent, ...fresh].sort((a, b) => a.id - b.id).slice(-KEPT);
    if (first && !this.begun) {
      this.begun = true;
      this.seen = Math.max(this.seen, this.last);
      return [];
    }
    return fresh.filter((l) => l.user !== this.me && !this.muted.has(l.user)).sort((a, b) => a.id - b.id);
  }

  /** A line of this player's sets off. Gives the number it goes by until it has arrived. */
  send(text: string, name: string): number {
    const id = this.next--;
    this.mine.push({ id, user: this.me, name, text, state: "sending" });
    return id;
  }

  /** It has arrived, as `line`. */
  arrived(id: number, line: ChatLine): void {
    this.mine = this.mine.filter((m) => m.id !== id);
    if (!this.sent.some((l) => l.id === line.id)) this.add([line]);
  }

  /** It hasn't: it stays, marked, until it is tried again or dropped. */
  failed(id: number): void {
    this.mine = this.mine.map((m) => (m.id === id ? { ...m, state: "failed" } : m));
  }

  /** Takes a line that didn't get there off the list, and gives its text. */
  drop(id: number): string | null {
    const line = this.mine.find((m) => m.id === id);
    this.mine = this.mine.filter((m) => m.id !== id);
    return line?.text ?? null;
  }

  /** Everything here has been in front of the player. */
  look(): void {
    this.seen = Math.max(this.seen, this.last);
  }

  mute(user: string, on: boolean): void {
    if (on) this.muted.add(user);
    else this.muted.delete(user);
  }

  isMuted(user: string): boolean {
    return this.muted.has(user);
  }
}
