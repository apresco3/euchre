import type { RealtimeChannel } from "@supabase/supabase-js";
import { cleanName } from "../ui/share";
import { supabase } from "./client";
import { type OpenHand, type OpenPacket, unpackHand } from "./openHands";
import { type Frame, soundFrame } from "./protocol";

/**
 * Watching a game live. The player who shares sends what they themselves see (a Frame: their own
 * cards and the public table, nothing else) over a Supabase Realtime broadcast channel named by a
 * long random token; whoever has the link listens on that channel. Nothing is stored.
 *
 * The delay is applied here, by the sender, so a watcher's browser doesn't hold the present
 * position at all: there is nothing to dig out early and whisper back to the player.
 *
 * The other way to share, "Everyone's cards, one hand behind", sends no positions at all: only whole
 * hands that are over (openHands.ts says which may go and why), as an event of their own. A watcher
 * on an older version of the site doesn't know that event; it is told, in the words it has, that
 * there is nothing to show yet, and draws nothing.
 *
 * A watcher sees the sharing player's hand. Sharing your link with someone who is in touch with
 * the other players at your table gives your cards away; that is the sharer's call.
 */

const SETTINGS_KEY = "euchre.live";
export const DELAYS = [0, 15, 30, 60] as const;
export type Delay = (typeof DELAYS)[number];

/** What watchers see: the sharer's own hand as it is played, or every hand once it is over. */
export type LiveView = "mine" | "open";

export interface LiveSettings {
  /** Whether this device's games are being shared. */
  on: boolean;
  token: string;
  /** Seconds watchers are behind. */
  delay: Delay;
  view: LiveView;
}

function newToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(15));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_");
}

export function loadLiveSettings(): LiveSettings {
  try {
    const raw = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "null") as Partial<LiveSettings> | null;
    if (raw && typeof raw.token === "string" && /^[A-Za-z0-9_-]{16,64}$/.test(raw.token)) {
      return { on: raw.on === true, token: raw.token, delay: DELAYS.includes(raw.delay as Delay) ? (raw.delay as Delay) : 0, view: raw.view === "open" ? "open" : "mine" };
    }
  } catch {
    // Start afresh.
  }
  return { on: false, token: newToken(), delay: 0, view: "mine" };
}

export function saveLiveSettings(settings: LiveSettings): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // Lasts until the page closes.
  }
}

/** A new link: anyone holding the old one stops receiving. */
export function freshToken(settings: LiveSettings): LiveSettings {
  return { ...settings, token: newToken() };
}

export function watchUrl(token: string): string {
  return `${location.origin}${location.pathname}#w=${token}`;
}

/**
 * Who is watching, from what each watcher's browser says about itself: a name they chose, or null for
 * someone who has none. It comes from other people's browsers, so a name is cleaned like any other.
 */
export function watcherNames(state: Record<string, readonly unknown[]>): (string | null)[] {
  return Object.entries(state)
    .filter(([key]) => key !== "player")
    .map(([, metas]) => {
      const raw = (metas[0] as { name?: unknown } | undefined)?.name;
      const name = typeof raw === "string" ? cleanName(raw) : null;
      return name === "Player" || name === "Guest" ? null : name;
    })
    .sort((a, b) => (a === null ? 1 : b === null ? -1 : a.localeCompare(b)));
}

/** "Maya", "Maya and Ash", "Maya, Ash and 2 guests", "1 guest". Empty with nobody there. */
export function watcherList(names: readonly (string | null)[]): string {
  const said = names.filter((n): n is string => n !== null);
  const guests = names.length - said.length;
  if (guests > 0) said.push(`${guests} ${guests === 1 ? "guest" : "guests"}`);
  return said.length < 2 ? (said[0] ?? "") : `${said.slice(0, -1).join(", ")} and ${said.at(-1)!}`;
}

interface Packet {
  readonly frame: Frame | null;
  readonly delay: number;
  /** Sharing with everyone's cards: hands come as "hand" events, and `frame` is always null. */
  readonly open?: true;
  /** With `open`: nothing from the present game will come (its cards can't be shown this way, or the table hasn't agreed). */
  readonly idle?: true;
}

/** The sharing player's side. */
export class LiveShare {
  private readonly channel: RealtimeChannel;
  private joined = false;
  /** The newest frame that has waited out the delay: what watchers have, and what a new watcher gets. */
  private sent: Frame | null = null;
  /** Frames still waiting out the delay, oldest first, with when each was pushed. */
  private waiting: { frame: Frame; at: number; timer: number }[] = [];
  private stopped = false;
  /** With everyone's cards: the newest finished hand, for whoever arrives next. */
  private hand: OpenPacket | null = null;
  private idle = false;
  watchers: readonly (string | null)[] = [];
  onWatchers: (() => void) | null = null;

  constructor(
    token: string,
    private delay: Delay,
    private view: LiveView = "mine",
  ) {
    this.channel = supabase.channel(`watch:${token}`, { config: { broadcast: { self: false }, presence: { key: "player" } } });
    this.channel
      // A watcher who has just arrived asks for where things stand.
      .on("broadcast", { event: "hello" }, () => this.send())
      .on("presence", { event: "sync" }, () => {
        this.watchers = watcherNames(this.channel.presenceState());
        this.onWatchers?.();
      })
      .subscribe((status) => {
        this.joined = status === "SUBSCRIBED";
        if (this.joined) {
          void this.channel.track({ player: true });
          this.send();
        }
      });
  }

  /** The position as the player now sees it; watchers get it once the delay has passed. */
  push(frame: Frame): void {
    if (this.stopped || this.view !== "mine") return;
    if (this.delay === 0 && this.waiting.length === 0) this.release(frame);
    else this.hold(frame, Date.now());
  }

  /** A hand that is over, for watchers of everyone's cards. The one last sent isn't sent again. */
  pushHand(packet: OpenPacket): void {
    if (this.stopped || this.view !== "open") return;
    this.idle = false;
    if (this.hand && this.hand.match === packet.match && this.hand.n === packet.n) return;
    this.hand = packet;
    this.send();
  }

  /** Says whether watchers of everyone's cards have anything to wait for in the present game. */
  setIdle(idle: boolean): void {
    if (this.stopped || this.view !== "open" || idle === this.idle) return;
    this.idle = idle;
    this.send();
  }

  /** Changes what watchers see, on the same link. Nothing of the one way is left to be sent in the other. */
  setView(view: LiveView): void {
    if (this.stopped || view === this.view) return;
    this.view = view;
    this.sent = null;
    this.hand = null;
    this.idle = false;
    for (const entry of this.waiting.splice(0)) window.clearTimeout(entry.timer);
    // To a watcher on an older version the live game has simply stopped; the others hear what comes instead.
    if (this.joined && view === "open") void this.channel.send({ type: "broadcast", event: "bye", payload: { open: true } });
    this.send();
  }

  private release(frame: Frame): void {
    this.sent = frame;
    this.send();
  }

  private hold(frame: Frame, at: number): void {
    const entry = { frame, at, timer: 0 };
    entry.timer = window.setTimeout(() => {
      // Everything up to this frame has waited long enough; only the newest of it is worth sending.
      const index = this.waiting.indexOf(entry);
      for (const older of this.waiting.splice(0, index + 1)) window.clearTimeout(older.timer);
      this.release(frame);
    }, Math.max(0, at + this.delay * 1000 - Date.now()));
    this.waiting.push(entry);
  }

  /**
   * A different delay, on the same link and without a break for the people watching. Frames still
   * waiting keep their order and go out when the new delay says.
   */
  setDelay(delay: Delay): void {
    if (this.stopped || delay === this.delay) return;
    this.delay = delay;
    const held = this.waiting.splice(0);
    for (const entry of held) window.clearTimeout(entry.timer);
    for (const entry of held) this.hold(entry.frame, entry.at);
    // Tell the watchers how far behind they now are.
    this.send();
  }

  private send(): void {
    if (!this.joined || this.stopped) return;
    const open = this.view === "open";
    const packet: Packet = open ? { frame: null, delay: 0, open: true, ...(this.idle ? { idle: true } : {}) } : { frame: this.sent, delay: this.delay };
    void this.channel.send({ type: "broadcast", event: "frame", payload: packet });
    if (open && this.hand) void this.channel.send({ type: "broadcast", event: "hand", payload: this.hand });
  }

  stop(): void {
    if (this.stopped) return;
    if (this.joined) void this.channel.send({ type: "broadcast", event: "bye", payload: {} });
    this.stopped = true;
    for (const entry of this.waiting.splice(0)) window.clearTimeout(entry.timer);
    // Give the goodbye a moment to leave.
    window.setTimeout(() => void supabase.removeChannel(this.channel), 300);
  }
}

export interface WatchEvents {
  onFrame(frame: Frame, delay: number): void;
  /** The game is shared with everyone's cards: a finished hand (which may have been had before). */
  onHand(hand: OpenHand): void;
  /**
   * Nothing to show yet: still connecting, the player isn't there, they have stopped sharing, or
   * ("delayed") they are there and their first position is waiting out its delay of `delay` seconds.
   * With everyone's cards: "open", the next hand comes when it is over; "idle", none of this game will.
   */
  onWaiting(reason: "connecting" | "no-player" | "stopped" | "delayed" | "open" | "idle", delay?: number): void;
}

/** A watcher's side; `name` is what the player sees them as (null: a guest). Returns the function that stops watching. */
export function watchLive(token: string, events: WatchEvents, name: string | null = null): () => void {
  const key = `viewer-${newToken().slice(0, 8)}`;
  const channel = supabase.channel(`watch:${token}`, { config: { broadcast: { self: false }, presence: { key } } });
  let got = false;
  /** The last word was that everyone's cards are shown: there may be nothing yet of the player's own. */
  let open = false;
  /** The player said they were stopping, which says more than their not being there. */
  let said = false;
  events.onWaiting("connecting");
  channel
    .on("broadcast", { event: "frame" }, ({ payload }) => {
      const packet = payload as Partial<Packet> | null;
      // What arrives is from another browser: only a well-formed position is drawn.
      if (packet?.frame && soundFrame(packet.frame)) {
        got = true;
        open = false;
        events.onFrame(packet.frame, Number(packet.delay) || 0);
      } else if (packet && packet.frame === null && packet.open === true) {
        got = open = true;
        events.onWaiting(packet.idle === true ? "idle" : "open");
      } else if (packet && packet.frame === null && (!got || open)) {
        got = open = false;
        events.onWaiting("delayed", Number(packet.delay) || 0);
      }
    })
    .on("broadcast", { event: "hand" }, ({ payload }) => {
      const hand = unpackHand(payload);
      if (!hand) return;
      got = true;
      events.onHand(hand);
    })
    .on("broadcast", { event: "bye" }, ({ payload }) => {
      // Not a goodbye: they go on, with everyone's cards.
      if ((payload as { open?: unknown } | null)?.open === true) return;
      got = false;
      said = true;
      events.onWaiting("stopped");
    })
    .on("presence", { event: "sync" }, () => {
      const here = Object.keys(channel.presenceState()).includes("player");
      // They said goodbye (sharing switched off, or a new link made): that stands until they are back.
      if (here) said = false;
      if (!here && !got && !said) events.onWaiting("no-player");
      // The player has (re)appeared: ask for the position.
      if (here && !got) void channel.send({ type: "broadcast", event: "hello", payload: {} });
    })
    .subscribe((status) => {
      if (status !== "SUBSCRIBED") return;
      void channel.track({ watching: true, ...(name ? { name } : {}) });
      void channel.send({ type: "broadcast", event: "hello", payload: {} });
    });
  return () => void supabase.removeChannel(channel);
}
