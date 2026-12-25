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
 * trump with a card in every other suit. In 2,937 such spots that Expert
 * bots bid themselves to, played on by Expert bots, it was worth 0.22 ± 0.02
 * points a hand more than the best side card (all five tricks 25% of the
 * time for 11%, euchred 11% for 13%), and 0.16 ± 0.02 more with Casual bots
 * (scripts/lab/partnerLead.ts). Two kinds of neural network, each seeing
 * only its own cards, agree over 127,000 spots, whatever is turned up and,
 * to within the noise, at every match score. Even where the search had trump
 * furthest behind, it lost nothing. So the Strong and Expert bots lead it as
 * a rule, with nothing to weigh, and the review rates it by the two shares
 * below.
 *
 * Outside it (a lone trump with a suit missing, two lower ones, round 2,
 * defending) the same lead gained nothing or lost, and there is no rule.
 */

/** The trump to lead to a partner who ordered up, or null where the rule has nothing to say. It goes by what the player can see. */
export function partnerLead(view: PlayerView): Card | null {
  const { hand, trump } = view;
  if (view.phase !== "play" || !trump || view.tricks.length > 0 || view.trick?.plays.length !== 0) return null;
  if (view.maker !== partnerOf(view.seat) || view.alone || !view.pickedUp) return null;
  const trumps = hand.filter((c) => effectiveSuit(c, trump) === trump).sort((a, b) => cardStrength(b, trump, trump) - cardStrength(a, trump, trump));
  const best = trumps[0];
  if (!best) return null;
  const suits = new Set(hand.map((c) => effectiveSuit(c, trump))).size;
  return best.rank === "J" || (trumps.length === 1 && suits === 4) ? best : null;
}

/**
 * The review plays hands out with nobody seeing the others' cards, and still
 * has this lead only 0.09 ± 0.02 ahead, partly because it deals partner
 * weaker hands than third seat orders up on. So of the playouts that follow
 * it, the first share of those that end in a euchre are read as made, and
 * the second share of those that score one point as all five tricks.
 * Together that is 0.13 points: what the review was short of the bots' real
 * hands (0.13 ± 0.02) and about what it was short of the networks' (0.12 ± 0.02).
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
