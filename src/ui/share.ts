import type { BotLevel } from "../ai/search";
import type { MatchState } from "../engine/match";
import { decodeMatch, encodeMatch } from "../engine/record";

/**
 * Game links. The whole match travels in the URL's #fragment, which browsers
 * never send to the server, so no game data is stored or logged anywhere.
 * Format: #g=<record>&l=<bot level>&n=<player name>&m=<a move to open the review on>
 *
 * The level (c, s or e: the Casual, Strong or Expert bots the game was played against) came later:
 * a link without it reads as before, and its bots are taken for Experts.
 */

const LEVEL_CODES: Record<BotLevel, string> = { casual: "c", strong: "s", expert: "e" };

/** The level a link names, or null when it names none (an older link) or one this version doesn't know. */
export function linkLevel(code: string | null): BotLevel | null {
  const found = (Object.keys(LEVEL_CODES) as BotLevel[]).find((level) => LEVEL_CODES[level] === code);
  return found ?? null;
}

export const NAME_KEY = "euchre.playerName";
export const MAX_NAME = 20;

export function cleanName(raw: string | null | undefined): string | null {
  const name = (raw ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_NAME);
  return name === "" ? null : name;
}

export function shareUrl(match: MatchState, name: string | null, level?: BotLevel): string {
  const params = new URLSearchParams({ g: encodeMatch(match) });
  if (level) params.set("l", LEVEL_CODES[level]);
  if (name) params.set("n", name);
  return `${location.origin}${location.pathname}#${params.toString()}`;
}

/**
 * The same record to send with feedback (src/launch): the level and the game, "s.<record>", and no name. Null
 * for what isn't sent: a set of hands that is no whole game (Today's deal), and any game with a deal key, as
 * every friends' table has (so has a game against the bots once it was shown live with everyone's cards;
 * nothing in a finished game tells the two apart).
 */
export function gameNote(match: MatchState, level: BotLevel): string | null {
  if (match.winner === null || match.key) return null;
  try {
    return `${LEVEL_CODES[level]}.${encodeMatch(match)}`;
  } catch {
    return null;
  }
}

/** `at`: the move to open its review on (#…&m=h8-t2-s0, see launch/reviewRef.ts), as it stands in the link. */
export type SharedLink = { ok: true; match: MatchState; name: string | null; level: BotLevel | null; at: string | null } | { ok: false };

/** The shared game in this page's URL, if there is one. */
export function readSharedLink(): SharedLink | null {
  const params = new URLSearchParams(location.hash.slice(1));
  const code = params.get("g");
  if (code === null) return null;
  try {
    return { ok: true, match: decodeMatch(code), name: cleanName(params.get("n")), level: linkLevel(params.get("l")), at: params.get("m") };
  } catch {
    return { ok: false };
  }
}

/** Drops the shared game from the address bar once you move on to your own game. */
export function clearSharedLink(): void {
  if (location.hash) history.replaceState(null, "", location.pathname + location.search);
}
