import type { Action, HandState, Seat } from "../engine/hand";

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
