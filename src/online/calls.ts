import type { BotLevel } from "../ai/search";
import type { Seat } from "../engine/hand";
import type { OpenPacket } from "./openHands";
import type { PrivateHand, PublicState } from "./protocol";

/** What a browser at a friends' table may ask of the server that runs it (api/table.ts), and what it answers. */

export type TableCall =
  /** The host deals the first hand. */
  | { readonly do: "begin" }
  | { readonly do: "options"; readonly level: BotLevel; readonly turnSeconds: number }
  /** A move of the caller's (`action` as engine/record.ts numbers them), `step` moves into hand `hand`. */
  | { readonly do: "move"; readonly hand: number; readonly step: number; readonly action: number }
  /** The caller has seen the result of a hand. */
  | { readonly do: "ready"; readonly hand: number }
  /** Whatever is due next without a player: a bot's move, a move for someone who is away, the next deal. `v`: the position the caller sees. */
  | { readonly do: "tick"; readonly v: number }
  /** The host sets a finished table up for another game. */
  | { readonly do: "again" }
  /** Before that game is dealt, by anyone at the table: whether it is to be on the cards of the last one. */
  | { readonly do: "cards"; readonly same: boolean }
  /** The host asks to show everyone's cards to people watching, or stops it; how many watch; a player's answer. */
  | { readonly do: "open"; readonly want: boolean; readonly again?: boolean; readonly watching?: number }
  | { readonly do: "answer"; readonly yes: boolean }
  /** The newest finished hand face up, for the host to pass on: only while everyone at the table has said yes. */
  | { readonly do: "shown" };

export interface TableAnswer {
  readonly ok: boolean;
  /** Why not, in words fit to show. */
  readonly why?: string;
  readonly status?: "lobby" | "playing" | "done";
  readonly state?: PublicState | null;
  /** The caller's own cards. */
  readonly hand?: PrivateHand | null;
  /** To a tick that came too soon: how long until it may be due (ms). */
  readonly wait?: number;
  readonly shown?: OpenPacket | null;
  /** Who of the players has said no to showing the cards, and who hasn't answered: for the host. */
  readonly refused?: readonly string[];
  readonly unanswered?: readonly string[];
}

/** A player whose browser hasn't been heard from for this long is away: a bot makes their moves until they are back. */
export const AWAY_MS = 25_000;
/** How often a browser at a table says it is there. */
export const HERE_MS = 8_000;
/** What a player gets beyond the time their screen counts down, for a last-second move to arrive. */
export const LATE_MS = 2_000;
/** How long the table waits for everyone to look at a hand's result, and the least it is up. */
export const RESULT_MS = 20_000;
export const RESULT_LEAST_MS = 1_200;

/** How long the screens need for what they are showing before a bot moves: a deal, or a trick being taken. */
export const DEAL_MS = 2_600;
export const TRICK_MS = 1_900;
/** A bot's own time to think, as it looks at the table. */
export const thinkMs = (playing: boolean): number => (playing ? 650 : 900);
/** The fastest the game may be set to show things: a tick this much sooner than the usual pace still counts. */
export const FASTEST = 0.45;

/** The bots that fill the empty chairs, by table seat. */
export const BOT_NAMES = ["Wren (bot)", "Finch (bot)", "Lark (bot)", "Jay (bot)"];

/** The name at each table seat: the player sitting there, or its bot. */
export function seatNames(seats: readonly { readonly seat: Seat; readonly name: string }[]): string[] {
  return BOT_NAMES.map((bot, seat) => seats.find((s) => s.seat === seat)?.name ?? bot);
}
