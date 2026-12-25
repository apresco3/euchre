import { type Card, cardStrength, effectiveSuit } from "../engine/cards";
import { partnerOf } from "../engine/hand";
import type { PlayerView } from "../engine/view";
import type { Outcomes } from "./search";

/**
 * The opening lead to a partner who ordered the card up from third seat.
 *
 * Trump is right far more often than a search thinks. The solver plays each
 * imagined deal with every card face up, where partner's good cards are
 * found without any help, so drawing the other side's trump looks like a
 * waste of one. At a table it is what makes those cards good.
 *
 * The rule: with either bower lead the highest trump, and lead a lone lower
 * trump with a card in every other suit. In 2,817 such spots that Expert
 * bots bid themselves to, played on by Expert bots, it was worth 0.23 ± 0.02
 * points a hand more than the best side card (all five tricks 26% of the
 * time for 11%, euchred 11% for 14%). Strong bots gain as much where they
 * led a side card, and at a Casual table it is worth about half (0.12 ± 0.02).
 * Two kinds of neural network, each seeing only its own cards, agree over
 * 61,000 spots at every match score. So the Strong and Expert bots lead it
 * as a rule, with nothing to weigh, and the review rates it by the two
 * shares below. (scripts/lab/partnerLead.ts)
 *
 * The bowers hold up whoever plays the hand, simple rule-followers too. The
 * lone lower trump leans on partner playing it well: at a table of
 * rule-followers it gained little or lost, so it is not taught as an "always".
 *
 * Where it stops:
 * - A jack turned up. The dealer has the right bower then, and trump led
 *   into it gained nothing, or lost.
 * - A lone right with a suit missing and no side ace: no gain at 0–0
 *   (+0.03 ± 0.05), and at 9–9, where only a euchre matters, euchred 3.6 ± 1.1
 *   times more in 100. The left alone in the same hand gains at 0–0
 *   (+0.15 ± 0.06), but at 9 it is euchred 2.5 ± 0.9 times more.
 * - A lone lower trump with a suit missing, two lower ones, round 2 and
 *   defending: the same lead gained nothing or lost.
 */

/**
 * The trump to lead to a partner who ordered up, or null where the rule has nothing to say. It goes by what the player
 * can see, and by whether all five tricks would be worth more to their side than one point (not once it has 9).
 */
export function partnerLead(view: PlayerView, marchPays = true): Card | null {
  const { hand, trump } = view;
  if (view.phase !== "play" || !trump || view.tricks.length > 0 || view.trick?.plays.length !== 0) return null;
  if (view.maker !== partnerOf(view.seat) || view.alone || !view.pickedUp || view.upcard.rank === "J") return null;
  const trumps = hand.filter((c) => effectiveSuit(c, trump) === trump).sort((a, b) => cardStrength(b, trump, trump) - cardStrength(a, trump, trump));
  const best = trumps[0];
  if (!best) return null;
  const bower = best.rank === "J";
  if (trumps.length > 1) return bower ? best : null;
  if (new Set(hand.map((c) => effectiveSuit(c, trump))).size === 4) return best;
  // A lone trump with a suit missing: only a bower, and only with a side ace to make good or, for the left, a march to play for.
  return bower && (hand.some((c) => c.rank === "A") || (best.suit !== trump && marchPays)) ? best : null;
}

/**
 * The review plays hands out with nobody seeing the others' cards, and still
 * has this lead only 0.09 ± 0.02 ahead, partly because it deals partner
 * weaker hands than third seat orders up on. So of the playouts that follow
 * it, the first share of those that end in a euchre are read as made, and
 * the second share of those that score one point as all five tricks.
 * Together that is 0.13 points: what the review was short of the Expert bots'
 * real hands (0.14 ± 0.02), of the Strong bots' (0.12 ± 0.06) and of the
 * networks' (0.12 ± 0.02). At a Casual table it is short by only 0.05 ± 0.02,
 * and there nothing is read up (analyze.ts).
 */
const MADE = 0.07;
const SWEPT = 0.12;

/** What a playout that scored `points` after such a lead comes to, by what each score is worth. */
export function ledToPartner(points: number, worth: (points: number) => number): number {
  if (points === -2) return (1 - MADE) * worth(-2) + MADE * worth(1);
  if (points === 1) return (1 - SWEPT) * worth(1) + SWEPT * worth(2);
  return worth(points);
}

/** The same for how often the hand ends each way, so that what is shown adds up. */
export function leadOutcomes(o: Outcomes): Outcomes {
  const [made, swept] = [MADE * o.euchred, SWEPT * o.makerOne];
  return { ...o, euchred: o.euchred - made, makerOne: o.makerOne + made - swept, march: o.march + swept };
}
