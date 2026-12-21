import { type Card, parseCard } from "./cards";
import { type Rules, type Seat, DEFAULT_RULES, dealHand, nextSeat } from "./hand";

const keys = (s: string): Card[] => s.trim().split(/\s+/).map(parseCard);

/**
 * Builds a dealt hand with chosen cards. `hands` is indexed by seat,
 * each a space-separated list of five card keys.
 */
export function handWith(
  opts: { dealer: Seat; hands: [string, string, string, string]; upcard: string; kitty: string },
  rules: Rules = DEFAULT_RULES,
) {
  const deck: Card[] = [];
  let seat = nextSeat(opts.dealer);
  for (let i = 0; i < 4; i++) {
    deck.push(...keys(opts.hands[seat]!));
    seat = nextSeat(seat);
  }
  deck.push(parseCard(opts.upcard), ...keys(opts.kitty));
  return dealHand(deck, opts.dealer, rules);
}
