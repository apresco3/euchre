import { heuristicAction } from "../ai/heuristic";
import { type Card, type Suit, SUITS, cardEquals, cardStrength, effectiveSuit } from "../engine/cards";
import { type Action, partnerOf, teamOf, trickWinner } from "../engine/hand";
import type { PlayerView } from "../engine/view";

/**
 * Hands to learn from have to look sensible: the bot that plays them out is quick but passes and leads
 * things no good player would. So its plainly wrong moves are put right as they come (sensibleAction), and
 * a hand that has one all the same is not used (plainlyWrong). Each rule goes by what the player who made
 * the move could see, and is kept to cases where hardly anyone would argue. A hand that passes is not one
 * played well, only one with nothing silly in it.
 *
 * Measured, and never done by this bot, so with no rule here: taking a trick that is partner's already,
 * trumping partner's ace, leaving the other side a trick as last to play, throwing away an ace or a trump
 * with worse to throw, leading trump for the other side, and a stuck dealer naming the poorer suit.
 */

type Rule = (view: PlayerView, action: Action) => boolean;

const inSuit = (cards: readonly Card[], suit: Suit): Card[] => cards.filter((c) => effectiveSuit(c, suit) === suit);
/** Both bowers, or three of a suit or more with a bower among them, or an ace where `ace` will do. */
const strong = (cards: readonly Card[], suit: Suit, ace = true): boolean => {
  const held = inSuit(cards, suit);
  const bowers = held.filter((c) => c.rank === "J").length;
  return bowers === 2 || (held.length >= 3 && (bowers > 0 || (ace && held.some((c) => c.rank === "A"))));
};

/** The trump the caller will have, the turned-up card with them when it is theirs. */
function calledWith(view: PlayerView, action: Action): Card[] | null {
  if (action.type === "callTrump") return inSuit(view.hand, action.suit);
  if (action.type !== "orderUp") return null;
  return inSuit(view.seat === view.dealer ? [...view.hand, view.upcard] : view.hand, view.upcard.suit);
}

/** The suit of a lead and the side suits held, or null for anything but a lead. */
function leading(view: PlayerView, action: Action) {
  if (action.type !== "play" || view.trick!.plays.length > 0) return null;
  const trump = view.trump!;
  return { trump, suit: effectiveSuit(action.card, trump), side: view.hand.map((c) => effectiveSuit(c, trump)).filter((s) => s !== trump) };
}

/** The trump to lead to a partner who called: a bower, the right before the left, or else the lowest. */
function trumpForPartner(view: PlayerView): Card | null {
  const trump = view.trump!;
  const held = inSuit(view.hand, trump).sort((a, b) => cardStrength(b, trump, trump) - cardStrength(a, trump, trump));
  return held[0]?.rank === "J" ? held[0] : (held.at(-1) ?? null);
}

export const RULES = {
  /** A dealer turns down the right bower with another trump to go with it: the best card there is, for nothing. */
  rightTurnedDown: (v, a) => v.phase === "bid1" && a.type === "pass" && v.seat === v.dealer && v.upcard.rank === "J" && inSuit(v.hand, v.upcard.suit).length > 0,
  /** The dealer's side passes both bowers or three good trump: a call that seldom loses. The dealer's three count the turned-up card. */
  passedByDealersSide: (v, a) =>
    v.phase === "bid1" && a.type === "pass" && ((v.seat === v.dealer && strong([...v.hand, v.upcard], v.upcard.suit)) || (v.seat === partnerOf(v.dealer) && strong(v.hand, v.upcard.suit))),
  /** The other side passes three trump with a bower, or both bowers. (Not when it would give the dealer the right bower, nor for an ace alone.) */
  passedByOthers: (v, a) => v.phase === "bid1" && a.type === "pass" && teamOf(v.seat) !== teamOf(v.dealer) && v.upcard.rank !== "J" && strong(v.hand, v.upcard.suit, false),
  /** Both bowers or three good cards of a suit that can be named, and a pass all the same. */
  passedSecondTime: (v, a) => v.phase === "bid2" && a.type === "pass" && SUITS.some((s) => s !== v.upcard.suit && strong(v.hand, s)),
  /** A call on one trump, or two without a bower or the ace, by someone who could have passed. */
  calledOnNothing: (v, a) => {
    const held = calledWith(v, a);
    if (!held || (v.phase === "bid2" && v.seat === v.dealer && v.rules.stickTheDealer)) return false;
    return held.length < 2 || (held.length === 2 && !held.some((c) => c.rank === "J" || c.rank === "A"));
  },
  /**
   * A hand good enough to go alone on, called with partner: whoever watches would take it for one that isn't.
   * Wide on purpose, as another hand costs nothing: four trump or more with a bower, or three with the
   * right among them and an off-suit ace, the turned-up card counted for a dealer who takes it.
   */
  calledALoner: (v, a) => {
    if ((a.type !== "callTrump" && a.type !== "orderUp") || a.alone) return false;
    const trump = a.type === "callTrump" ? a.suit : v.upcard.suit;
    const held = calledWith(v, a)!;
    const bowers = held.filter((c) => c.rank === "J");
    const aces = v.hand.filter((c) => c.rank === "A" && c.suit !== trump).length;
    if (held.length >= 4) return bowers.length > 0;
    return held.length === 3 && aces >= 1 && bowers.some((c) => c.suit === trump);
  },
  /** The first lead is the suit the dealer turned down, with another side suit to lead: a dealer who lets it go is short of it and will trump. */
  ledTurnedDown: (v, a) => {
    const lead = v.tricks.length === 0 && !v.pickedUp ? leading(v, a) : null;
    return !!lead && lead.suit === v.upcard.suit && lead.suit !== lead.trump && lead.side.some((s) => s !== lead.suit);
  },
  /** Partner called, the side leads for the first time and no trick has started with trump: lead one, as partner wants them out. */
  keptTrumpFromPartner: (v, a) => {
    const lead = leading(v, a);
    if (!lead || v.maker !== partnerOf(v.seat) || lead.suit === lead.trump || lead.side.length === v.hand.length) return false;
    return v.tricks.every((t) => teamOf(t.leader) !== teamOf(v.seat) && effectiveSuit(t.plays[0]!.card, lead.trump) !== lead.trump);
  },
  /** Trump led to a partner who called should be a bower, which wins for sure or nearly, or else the lowest, to keep the better ones. */
  wrongTrumpToPartner: (v, a) => {
    const lead = leading(v, a);
    if (!lead || a.type !== "play" || v.maker !== partnerOf(v.seat) || lead.suit !== lead.trump) return false;
    const best = trumpForPartner(v)!;
    // With both bowers either will do.
    return best.rank === "J" ? a.card.rank !== "J" : !cardEquals(best, a.card);
  },
  /** A caller alone with two trump or more leads a small side card, giving the lead away. */
  aloneLedLow: (v, a) => {
    const lead = leading(v, a);
    return !!lead && v.alone && v.maker === v.seat && lead.suit !== lead.trump && a.type === "play" && a.card.rank !== "A" && v.hand.length - lead.side.length >= 2;
  },
  /** Holding the ace of the side suit led and playing a smaller one, with someone still to come and the trick not safe with partner. */
  heldBackTheAce: (v, a) => {
    const plays = v.trick?.plays ?? [];
    if (a.type !== "play" || a.card.rank === "A" || plays.length === 0 || plays.length === (v.sittingOut === null ? 3 : 2)) return false;
    const trump = v.trump!;
    const led = effectiveSuit(plays[0]!.card, trump);
    if (led === trump || !v.hand.some((c) => c.rank === "A" && c.suit === led)) return false;
    const winner = trickWinner(plays, trump);
    const best = plays.find((p) => p.seat === winner)!.card;
    return effectiveSuit(best, trump) === led && !(teamOf(winner) === teamOf(v.seat) && best.rank === "K");
  },
} as const satisfies Record<string, Rule>;
export type RuleName = keyof typeof RULES;

const ALL = Object.entries(RULES) as [RuleName, Rule][];

/** The rules a move breaks, made by the player whose view this is. */
export const broken = (view: PlayerView, action: Action): RuleName[] => ALL.filter(([, rule]) => rule(view, action)).map(([name]) => name);

/** Whether a move is plainly wrong: a hand with one is no hand to learn from. */
export const plainlyWrong = (view: PlayerView, action: Action): boolean => ALL.some(([, rule]) => rule(view, action));

/**
 * The rule bot's move, or a sensible one where that would be plainly wrong. It is for making lesson hands
 * and nothing else: the bots at the table have better ways to think.
 */
export function sensibleAction(view: PlayerView): Action {
  const action = heuristicAction(view);
  const wrong = broken(view, action);
  if (wrong.length === 0) return action;
  // Left as it is: the hand is dropped, not played as something else.
  if (wrong.includes("calledALoner")) return action;
  if (view.phase === "bid1") return action.type === "pass" ? { type: "orderUp", alone: false } : { type: "pass" };
  if (view.phase === "bid2") {
    const suit = SUITS.find((s) => s !== view.upcard.suit && strong(view.hand, s));
    return action.type === "pass" && suit ? { type: "callTrump", suit, alone: false } : { type: "pass" };
  }
  if (wrong.includes("keptTrumpFromPartner") || wrong.includes("wrongTrumpToPartner")) return { type: "play", card: trumpForPartner(view)! };
  // The same bot, choosing among the other suits.
  if (wrong.includes("ledTurnedDown")) return heuristicAction({ ...view, hand: view.hand.filter((c) => effectiveSuit(c, view.trump) !== view.upcard.suit) });
  if (wrong.includes("heldBackTheAce")) {
    const led = effectiveSuit(view.trick!.plays[0]!.card, view.trump);
    return { type: "play", card: view.hand.find((c) => c.rank === "A" && c.suit === led)! };
  }
  return action;
}
