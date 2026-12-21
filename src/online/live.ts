import type { RealtimeChannel } from "@supabase/supabase-js";
import { supabase } from "./client";
import { type Frame, soundFrame } from "./protocol";

/**
 * Watching a game live. The player who shares sends what they themselves see (a Frame: their own
 * cards and the public table, nothing else) over a Supabase Realtime broadcast channel named by a
 * long random token; whoever has the link listens on that channel. Nothing is stored.
 *
 * The delay is applied here, by the sender, so a watcher's browser doesn't hold the present
 * position at all: there is nothing to dig out early and whisper back to the player.
 *
 * A watcher sees the sharing player's hand. Sharing your link with someone who is in touch with
 * the other players at your table gives your cards away; that is the sharer's call.
 */

const SETTINGS_KEY = "euchre.live";
export const DELAYS = [0, 15, 30, 60] as const;
export type Delay = (typeof DELAYS)[number];

export interface LiveSettings {
  /** Whether this device's games are being shared. */
  on: boolean;
  token: string;
  /** Seconds watchers are behind. */
  delay: Delay;
}

function newToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(15));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_");
}

export function loadLiveSettings(): LiveSettings {
  try {
    const raw = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "null") as Partial<LiveSettings> | null;
    if (raw && typeof raw.token === "string" && /^[A-Za-z0-9_-]{16,64}$/.test(raw.token)) {
      return { on: raw.on === true, token: raw.token, delay: DELAYS.includes(raw.delay as Delay) ? (raw.delay as Delay) : 0 };
    }
  } catch {
    // Start afresh.
  }
  return { on: false, token: newToken(), delay: 0 };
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

interface Packet {
  readonly frame: Frame | null;
  readonly delay: number;
}

/** The sharing player's side. */
export class LiveShare {
  private readonly channel: RealtimeChannel;
  private joined = false;
  /** The newest frame that has waited out the delay: what watchers have, and what a new watcher gets. */
  private sent: Frame | null = null;
  private timers: number[] = [];
  private stopped = false;
  watchers = 0;
  onWatchers: ((count: number) => void) | null = null;

  constructor(
    token: string,
    private readonly delay: Delay,
  ) {
    this.channel = supabase.channel(`watch:${token}`, { config: { broadcast: { self: false }, presence: { key: "player" } } });
    this.channel
      // A watcher who has just arrived asks for where things stand.
      .on("broadcast", { event: "hello" }, () => this.send())
      .on("presence", { event: "sync" }, () => {
        this.watchers = Object.keys(this.channel.presenceState()).filter((key) => key !== "player").length;
        this.onWatchers?.(this.watchers);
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
    if (this.stopped) return;
    const release = () => {
      this.sent = frame;
      this.send();
    };
    if (this.delay === 0) release();
    else this.timers.push(window.setTimeout(release, this.delay * 1000));
  }

  private send(): void {
    if (!this.joined || this.stopped) return;
    const packet: Packet = { frame: this.sent, delay: this.delay };
    void this.channel.send({ type: "broadcast", event: "frame", payload: packet });
  }

  stop(): void {
    if (this.stopped) return;
    if (this.joined) void this.channel.send({ type: "broadcast", event: "bye", payload: {} });
    this.stopped = true;
    for (const timer of this.timers) window.clearTimeout(timer);
    // Give the goodbye a moment to leave.
    window.setTimeout(() => void supabase.removeChannel(this.channel), 300);
  }
}

export interface WatchEvents {
  onFrame(frame: Frame, delay: number): void;
  /** The player is there but has nothing to show yet, or has stopped sharing. */
  onWaiting(reason: "connecting" | "no-player" | "stopped"): void;
}

/** A watcher's side. Returns the function that stops watching. */
export function watchLive(token: string, events: WatchEvents): () => void {
  const key = `viewer-${newToken().slice(0, 8)}`;
  const channel = supabase.channel(`watch:${token}`, { config: { broadcast: { self: false }, presence: { key } } });
  let got = false;
  events.onWaiting("connecting");
  channel
    .on("broadcast", { event: "frame" }, ({ payload }) => {
      const packet = payload as Partial<Packet> | null;
      // What arrives is from another browser: only a well-formed position is drawn.
      if (packet?.frame && soundFrame(packet.frame)) {
        got = true;
        events.onFrame(packet.frame, Number(packet.delay) || 0);
      }
    })
    .on("broadcast", { event: "bye" }, () => {
      got = false;
      events.onWaiting("stopped");
    })
    .on("presence", { event: "sync" }, () => {
      const here = Object.keys(channel.presenceState()).includes("player");
      if (!here && !got) events.onWaiting("no-player");
      // The player has (re)appeared: ask for the position.
      if (here && !got) void channel.send({ type: "broadcast", event: "hello", payload: {} });
    })
    .subscribe((status) => {
      if (status !== "SUBSCRIBED") return;
      void channel.track({ watching: true });
      void channel.send({ type: "broadcast", event: "hello", payload: {} });
    });
  return () => void supabase.removeChannel(channel);
}
