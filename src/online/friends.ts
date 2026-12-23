import { currentAccount, onAccount } from "./auth";
import { errorText, supabase } from "./client";

/**
 * The signed-in player's friends: who they are, whether they are here, and invitations to a table. What may
 * be asked is decided in the database (supabase/migrations/20261223050000_friends.sql): only friends see
 * anything of each other, and nobody can be looked up by name.
 */

export interface Friend {
  readonly id: string;
  readonly name: string;
  readonly here: boolean;
  readonly playing: boolean;
}
export interface Invite {
  /** Who asks. */
  readonly id: string;
  readonly name: string;
  readonly code: string;
  readonly at: number;
}
export interface FriendList {
  readonly friends: readonly Friend[];
  /** People this player has sat at a table with who would like to be friends. */
  readonly asks: readonly { readonly id: string; readonly name: string }[];
  readonly invites: readonly Invite[];
}

const NONE: FriendList = { friends: [], asks: [], invites: [] };
/** A friend's link that was opened before signing in: used once the sign-in has come back. */
const PENDING_KEY = "euchre.friendLink";
/** How often the list is read: while it is on screen, and otherwise (an invitation may come). */
const OPEN_MS = 5_000;
const QUIET_MS = 15_000;

const text = (x: unknown): string => String(x ?? "").slice(0, 40);
const list = (x: unknown): Record<string, unknown>[] => (Array.isArray(x) ? x.filter((r): r is Record<string, unknown> => typeof r === "object" && r !== null) : []);

export function readList(raw: unknown): FriendList {
  const r = (raw ?? {}) as Record<string, unknown>;
  return {
    friends: list(r.friends).map((f) => ({ id: String(f.id), name: text(f.name), here: f.here === true, playing: f.playing === true })),
    asks: list(r.asks).map((a) => ({ id: String(a.id), name: text(a.name) })),
    invites: list(r.invites)
      .filter((i) => /^[A-Z0-9]{4,12}$/.test(String(i.code)))
      .map((i) => ({ id: String(i.id), name: text(i.name), code: String(i.code), at: Number(i.at) || 0 })),
  };
}

/** Friends who are here first, then by name. */
export const inOrder = (friends: readonly Friend[]): Friend[] => [...friends].sort((a, b) => Number(b.here || b.playing) - Number(a.here || a.playing) || a.name.localeCompare(b.name));

const canHave = (): boolean => {
  const account = currentAccount();
  return account !== null && !account.guest;
};

async function call(name: string, args: Record<string, unknown> = {}): Promise<unknown> {
  const { data, error } = await supabase.rpc(name, args);
  if (error) throw new Error(errorText(error));
  return data;
}

/** Follows the list while somebody is signed in and the page is in front; tells when it changes. */
class Friends {
  now: FriendList = NONE;
  private readonly listeners = new Set<(list: FriendList) => void>();
  private timer = 0;
  private open = 0;
  private started = false;

  start(): void {
    if (this.started) return;
    this.started = true;
    onAccount(() => {
      if (!canHave()) this.set(NONE);
      void this.look();
    });
    document.addEventListener("visibilitychange", () => void this.look());
    void this.look();
  }

  onChange(listener: (list: FriendList) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** The list is on screen until the function returned is called: it is read more often. */
  watch(): () => void {
    this.open++;
    void this.look();
    let done = false;
    return () => {
      if (!done) this.open--;
      done = true;
    };
  }

  private set(next: FriendList): void {
    if (JSON.stringify(next) === JSON.stringify(this.now)) return;
    this.now = next;
    for (const listener of [...this.listeners]) listener(next);
  }

  async look(): Promise<void> {
    window.clearTimeout(this.timer);
    if (!canHave() || document.visibilityState !== "visible") return;
    try {
      const got = readList(await call("friends_look"));
      if (canHave()) this.set(got);
    } catch {
      // Read again below.
    }
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => void this.look(), this.open > 0 ? OPEN_MS : QUIET_MS);
  }

  /** Does one thing and reads the list again. Rejects with words fit to show. */
  private async act(name: string, args: Record<string, unknown>): Promise<unknown> {
    const got = await call(name, args);
    await this.look();
    return got;
  }

  link = async (fresh = false): Promise<string> => `${location.origin}/#f=${String(await call("friend_link", { p_new: fresh }))}`;
  add = async (code: string): Promise<string> => text(await this.act("friend_add", { p_code: code }));
  ask = (user: string) => this.act("friend_ask", { p_user: user });
  answer = (user: string, yes: boolean) => this.act("friend_answer", { p_user: user, p_yes: yes });
  remove = (user: string) => this.act("friend_remove", { p_user: user });
  invite = (user: string, table: string) => this.act("friend_invite", { p_user: user, p_table: table });
  seen = (user: string) => this.act("friend_invite_seen", { p_user: user });
}

export const friends = new Friends();

/** A friend's link opened by somebody not signed in: kept for when they are. */
export function keepLink(code: string | null): void {
  try {
    if (code) localStorage.setItem(PENDING_KEY, JSON.stringify({ code, at: Date.now() }));
    else localStorage.removeItem(PENDING_KEY);
  } catch {
    // They open the link again.
  }
}
export function keptLink(): string | null {
  try {
    const kept = JSON.parse(localStorage.getItem(PENDING_KEY) ?? "null") as { code?: unknown; at?: unknown } | null;
    return typeof kept?.code === "string" && Date.now() - Number(kept.at) < 3_600_000 ? kept.code : null;
  } catch {
    return null;
  }
}
