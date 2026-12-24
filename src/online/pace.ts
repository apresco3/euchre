import { DEAL_MS, LATE_MS, RESULT_LEAST_MS, TRICK_MS, thinkMs } from "./calls";
import type { PublicState } from "./protocol";

/**
 * When a browser at a friends' table asks the server for what comes next. The server has no clock of its
 * own running: every browser at the table shows the position, gives it the time it needs, and asks. One of
 * them does so first; the rest wait a little longer and ask only if it didn't, so that a browser that has
 * just gone holds nothing up. Whether it is due is the server's to say (server/run.ts).
 */

/** How much later each further player asks. */
export const NEXT_IN_LINE_MS = 1_300;

export interface Around {
  /** This player's seat, and who sits where. */
  readonly me: number;
  readonly seated: readonly { readonly seat: number; readonly here: boolean }[];
  readonly turnSeconds: number;
  /** The speed animations are set to (1: usual). */
  readonly pace: number;
}

/** How long after a position arrived to ask for the next (ms), or null when it is somebody's to make and there is no limit. */
export function askAfter(pub: PublicState, { me, seated, turnSeconds, pace }: Around): number | null {
  if (pub.winner !== null) return null;
  const line = seated.filter((s) => s.here || s.seat === me).map((s) => s.seat).sort((a, b) => a - b).indexOf(me);
  const later = Math.max(0, line) * NEXT_IN_LINE_MS;
  const { view } = pub;
  if (view.phase === "done") return RESULT_LEAST_MS + 200 + later;
  const sitting = seated.find((s) => s.seat === view.turn);
  if (sitting && (sitting.here || sitting.seat === me)) return turnSeconds > 0 ? turnSeconds * 1000 + LATE_MS + 100 + later : null;
  const fresh = view.bids.length === 0;
  const taken = view.phase === "play" && view.tricks.length > 0 && (view.trick === null || view.trick.plays.length === 0);
  return (thinkMs(view.phase === "play") + (fresh ? DEAL_MS : taken ? TRICK_MS : 0)) * Math.max(0.5, pace) + later;
}
