import type { Action, HandState, Seat } from "../engine/hand";
import type { MatchState } from "../engine/match";
import { matchHands } from "../engine/timeline";

/**
 * A move of a reviewed game, for a message about it: the hand, the trick (or the round of bidding, or the
 * discard) and the seat, and no more. "h8-t2-s0" is South's card to the second trick of hand 8, "h8-b1-s0"
 * South's bid in the first round, "h8-d-s0" what South put down as dealer.
 */
export function moveRef(handNumber: number, seat: Seat, before: Pick<HandState, "phase" | "tricks">): string {
  const at = before.phase === "bid1" ? "b1" : before.phase === "bid2" ? "b2" : before.phase === "discard" ? "d" : `t${before.tricks.length + 1}`;
  return `h${handNumber}-${at}-s${seat}`;
}

/** The same move in words, as the sheet says what the message is about: "hand 8, your order-up". `whose` is "your" or "West's". */
export function moveWords(handNumber: number, whose: string, chosen: Action, before: Pick<HandState, "phase" | "tricks">): string {
  const alone = "alone" in chosen && chosen.alone ? " alone" : "";
  const what =
    chosen.type === "pass"
      ? `pass in round ${before.phase === "bid2" ? 2 : 1}`
      : chosen.type === "orderUp"
        ? `order-up${alone}`
        : chosen.type === "callTrump"
          ? `call${alone}`
          : chosen.type === "discard"
            ? "discard"
            : `card in trick ${before.tricks.length + 1}`;
  return `hand ${handNumber}, ${whose} ${what}`;
}

/** Where in a game such a reference points: the hand and the step in its log, or null when there is no such move in it. */
export function refSpot(match: Pick<MatchState, "history" | "hand">, ref: string | null): { readonly handNumber: number; readonly step: number } | null {
  const parts = /^h(\d{1,2})-(?:b([12])|(d)|t([1-5]))-s([0-3])$/.exec(ref ?? "");
  if (!parts) return null;
  const handNumber = Number(parts[1]);
  const log = matchHands(match as MatchState)[handNumber - 1]?.log ?? [];
  const seat = Number(parts[5]);
  const kinds: readonly Action["type"][] = parts[3] ? ["discard"] : parts[4] ? ["play"] : ["pass", "orderUp", "callTrump"];
  // A seat speaks once in a round, and plays one card to a trick.
  let nth = Number(parts[2] ?? parts[4] ?? 1);
  const step = log.findIndex((entry) => entry.seat === seat && kinds.includes(entry.action.type) && --nth === 0);
  return step < 0 ? null : { handNumber, step };
}
