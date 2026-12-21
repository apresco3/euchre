import { type Card, type Suit, cardEquals, cardStrength, createDeck, effectiveSuit, isLeftBower, isRightBower } from "../engine/cards";
import { type Action, type Seat, SEATS, actionEquals, partnerOf, teamOf, trickWinner } from "../engine/hand";
import { type PlayerView, bidRounds } from "../engine/view";
import { knownVoids } from "../ai/sampler";
import type { ActionValue } from "../ai/search";

/**
 * Short facts behind a decision, for the review's "why". Everything here is
 * something the player knew at the time: their own cards, the bidding, the
 * cards played and the suits others showed out of. Nothing comes from the
 * hidden hands. The one estimate (how often a call is euchred) is labelled
 * as such and comes from the review's sampled deals.
 */

const SEAT_NAMES = ["South", "West", "North", "East"] as const;
const SYMBOL: Record<Suit, string> = { spades: "♠", hearts: "♥", clubs: "♣", diamonds: "♦" };

const cardName = (c: Card) => `${c.rank}${SYMBOL[c.suit]}`;

function trumpName(c: Card, trump: Suit): string {
  if (isRightBower(c, trump)) return `right bower (${cardName(c)})`;
  if (isLeftBower(c, trump)) return `left bower (${cardName(c)})`;
  return cardName(c);
}

function list(items: readonly string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const singular = (suit: Suit) => suit.replace(/s$/, "");
const pct = (p: number) => `${Math.round(100 * p)}%`;

/**
 * How the deciding player is spoken of: "you", or by name when the review is
 * of someone else's game (a shared link).
 */
interface Voice {
  /** "you" / "Sam". */
  readonly subject: string;
  /** "your" / "Sam's". */
  readonly possessive: string;
  /** Picks the verb form: `verb("hold", "holds")`. */
  verb(plain: string, third: string): string;
  /** Names a seat from the deciding player's side of the table. */
  seat(seat: Seat): string;
  /** "are" for you, "is" for everyone else. */
  is(seat: Seat): string;
}

function voice(me: Seat, name: string | null): Voice {
  const subject = name ?? "you";
  const possessive = name === null ? "your" : `${name}'s`;
  return {
    subject,
    possessive,
    verb: (plain, third) => (name === null ? plain : third),
    seat: (seat) => (seat === me ? subject : seat === partnerOf(me) ? `${possessive} partner` : SEAT_NAMES[seat]),
    is: (seat) => (seat === me && name === null ? "are" : "is"),
  };
}

/**
 * The facts for one decision. `name` is the reviewed player's name when they
 * are not the person reading (a shared game); by default they are "you".
 */
export function reasonsFor(view: PlayerView, chosen: Action, best: Action, values: readonly ActionValue[], name: string | null = null): string[] {
  const who = voice(view.seat, name);
  const out = view.phase === "play" ? playReasons(view, chosen, best, who) : view.phase === "discard" ? discardReasons(view, who) : bidReasons(view, chosen, best, values, who);
  return out.slice(0, 5);
}

function bidReasons(view: PlayerView, chosen: Action, best: Action, values: readonly ActionValue[], who: Voice): string[] {
  const me = view.seat;
  const out: string[] = [];
  const up = cardName(view.upcard);
  const round = view.phase === "bid1" ? 1 : 2;
  const rounds = bidRounds(view.bids, view.dealer);

  if (round === 1) {
    const where = view.dealer === me ? `${who.possessive} hand` : view.dealer === partnerOf(me) ? `${who.possessive} partner's hand` : `${SEAT_NAMES[view.dealer]}'s hand, an opponent`;
    out.push(`If ordered up, the ${up} goes to ${where}`);
  } else {
    out.push(`Everyone passed on the ${up}, so ${view.upcard.suit} can't be named`);
    if (view.rules.stickTheDealer && view.dealer === me) out.push(`As dealer ${who.subject} ${who.verb("have", "has")} to name a suit (stick the dealer)`);
  }

  const passers = view.bids.filter((e, i) => rounds[i] === round && e.action.type === "pass" && e.seat !== me).map((e) => e.seat);
  if (passers.length > 0) {
    const names = passers.map(who.seat);
    out.push(`${capital(list(names))} ${round === 2 ? "passed again" : "passed"}`);
  }

  // The hand in the suit that matters: the upcard's in round 1, the called or recommended suit in round 2.
  const call = [best, chosen].find((a) => a.type === "callTrump");
  const trump = round === 1 ? view.upcard.suit : call?.type === "callTrump" ? call.suit : null;
  if (trump) out.push(describeHand(view.hand, trump, round === 1 && view.dealer === me ? view.upcard : null, who));

  const bestCall = values.filter((v) => v.action.type !== "pass" && v.outcomes).sort((a, b) => b.value - a.value)[0];
  if (bestCall?.outcomes) {
    const o = bestCall.outcomes;
    if (isCall(bestCall.action)) out.push(`Estimate: ${callText(bestCall.action, view)} gets euchred ${pct(o.euchred)} of the time and takes all five ${pct(o.march + o.loner)}`);
  }
  return out;
}

function describeHand(hand: readonly Card[], trump: Suit, pickup: Card | null, who: Voice): string {
  const trumps = hand.filter((c) => effectiveSuit(c, trump) === trump).sort((a, b) => cardStrength(b, trump, trump) - cardStrength(a, trump, trump));
  const aces = hand.filter((c) => c.rank === "A" && effectiveSuit(c, trump) !== trump).length;
  const suit = trumps.length === 1 ? singular(trump) : trump;
  // The left bower counts, so say "trump" rather than the suit's name when it is among them.
  const unit = trumps.some((c) => isLeftBower(c, trump)) ? "trump" : suit;
  const held = trumps.length === 0 ? `no ${trump}` : `${trumps.length} ${unit}: ${list(trumps.map((c) => trumpName(c, trump)))}`;
  const outside = aces === 0 ? "no outside ace" : aces === 1 ? "one outside ace" : `${aces} outside aces`;
  const extra = pickup ? `, before picking up the ${cardName(pickup)}` : "";
  return `With ${trump} as trump ${who.subject} ${who.verb("hold", "holds")} ${held}, and ${outside}${extra}`;
}

function discardReasons(view: PlayerView, who: Voice): string[] {
  const trump = view.trump!;
  const out: string[] = [];
  out.push(`${capital(who.seat(view.maker!))} ordered up ${trump}${view.alone ? ", going alone" : ""}`);
  const singles = singletons(view.hand, trump).filter((c) => c.rank !== "A").map(cardName);
  if (singles.length > 0) out.push(`Throwing ${list(singles)} would leave ${who.subject} out of that suit, able to trump it`);
  const trumps = view.hand.filter((c) => effectiveSuit(c, trump) === trump).length;
  out.push(`${capital(who.subject)} ${who.verb("hold", "holds")} ${trumps} trump among ${who.possessive} six cards`);
  return out;
}

/** Off-suit cards that are the only one of their suit in the hand. */
function singletons(hand: readonly Card[], trump: Suit): Card[] {
  const offSuits = new Map<Suit, Card[]>();
  for (const c of hand) {
    const suit = effectiveSuit(c, trump);
    if (suit !== trump) offSuits.set(suit, [...(offSuits.get(suit) ?? []), c]);
  }
  return [...offSuits.values()].filter((cards) => cards.length === 1).map((cards) => cards[0]!);
}

/** Cards the player cannot place: not their own, not played, not known to be out of the hand. */
function unseenCards(view: PlayerView): Card[] {
  const played = [...view.tricks, ...(view.trick ? [view.trick] : [])].flatMap((t) => t.plays.map((p) => p.card));
  const seen = [...view.hand, ...played, ...(view.discarded ? [view.discarded] : [])];
  const upcardPlayed = played.some((c) => cardEquals(c, view.upcard));
  const dealerHoldsUpcard = view.pickedUp && view.dealer !== view.seat && !upcardPlayed;
  return createDeck().filter((c) => !seen.some((s) => cardEquals(s, c)) && (!cardEquals(c, view.upcard) || dealerHoldsUpcard));
}

function playReasons(view: PlayerView, chosen: Action, best: Action, who: Voice): string[] {
  const me = view.seat;
  const trump = view.trump!;
  const trick = view.trick!;
  // Facts with how much each is worth reading: the lowest first when there are too many.
  const out: { text: string; rank: number }[] = [];
  const add = (rank: number, text: string) => out.push({ text, rank });

  const alone = view.alone ? (view.maker === me ? ` and ${who.verb("are", "is")} going alone` : " and is going alone") : "";
  add(5, `${capital(who.seat(view.maker!))} called ${trump}${alone}`);

  if (view.tricks.length > 0) {
    const mine = view.tricks.filter((t) => t.winner !== null && teamOf(t.winner) === teamOf(me)).length;
    add(6, `${capital(who.possessive)} side has ${mine} trick${mine === 1 ? "" : "s"}, the other side ${view.tricks.length - mine}`);
  }

  if (trick.plays.length > 0) {
    const winner = trickWinner(trick.plays, trump);
    const card = trick.plays.find((p) => p.seat === winner)!.card;
    const active = view.sittingOut === null ? 4 : 3;
    const last = trick.plays.length === active - 1 ? `; ${who.subject} ${who.verb("play", "plays")} last` : "";
    add(2, `${capital(who.seat(winner))} ${who.is(winner)} winning the trick with the ${cardName(card)}${last}`);
  }

  const unseen = unseenCards(view);
  const upcardPlayed = [...view.tricks, trick].some((t) => t.plays.some((p) => cardEquals(p.card, view.upcard)));
  const dealerHoldsUpcard = view.pickedUp && view.dealer !== me && !upcardPlayed;
  const isTrump = (c: Card) => effectiveSuit(c, trump) === trump;
  const power = (c: Card) => cardStrength(c, trump, effectiveSuit(c, trump));
  const trumpOut = unseen.filter(isTrump).sort((a, b) => power(b) - power(a));

  if (trumpOut.length === 0) add(3, `Every trump ${who.subject} can't see has been played or turned down`);
  else if (trumpOut.length <= 3) add(3, `Trump still out: ${list(trumpOut.map((c) => trumpName(c, trump)))}`);
  else {
    const top = trumpOut.filter((c) => isRightBower(c, trump) || isLeftBower(c, trump)).map((c) => trumpName(c, trump));
    add(3, `${trumpOut.length} trump still out${top.length ? `, including the ${list(top)}` : ""}`);
  }
  if (dealerHoldsUpcard && isTrump(view.upcard)) add(4, `${capital(who.seat(view.dealer))} picked up the ${cardName(view.upcard)} and hasn't played it`);

  const voids = knownVoids(view);
  for (const seat of SEATS) {
    if (seat === me || seat === view.sittingOut) continue;
    const suits = [...voids[seat]!];
    if (suits.length === 0) continue;
    const shown = suits.map((s) => (s === trump ? "trump" : s));
    add(1, `${capital(who.seat(seat))} showed out of ${list(shown)}`);
  }

  // On lead: a card that has become the best left in its suit.
  for (const action of new Set([best, chosen])) {
    if (action.type !== "play" || trick.plays.length > 0) continue;
    const card = action.card;
    const suit = effectiveSuit(card, trump);
    const obvious = suit === trump ? isRightBower(card, trump) : card.rank === "A";
    if (obvious) continue;
    const higher = [...unseen, ...view.hand].some((c) => effectiveSuit(c, trump) === suit && power(c) > power(card));
    const text = `${capital(who.possessive)} ${cardName(card)} is the highest ${suit === trump ? "trump" : singular(suit)} left`;
    if (!higher && !out.some((f) => f.text === text)) add(0, text);
  }
  return out
    .map((f, i) => ({ ...f, i }))
    .sort((a, b) => a.rank - b.rank || a.i - b.i)
    .map((f) => f.text);
}

/**
 * One sentence on what separates the move made from the better one, in the
 * terms a player would use ("your partner already had the trick"). Null when
 * the move was the recommended one or nothing simple tells them apart. Like
 * the facts above it rests only on what the player could see; the numbers
 * come from the review's sampled deals.
 */
export function insightFor(view: PlayerView, chosen: Action, best: Action, values: readonly ActionValue[], name: string | null = null): string | null {
  if (actionEquals(chosen, best)) return null;
  const who = voice(view.seat, name);
  if (view.phase === "play") return chosen.type === "play" && best.type === "play" ? playInsight(view, chosen.card, best.card, who) : null;
  if (view.phase === "discard") return chosen.type === "discard" && best.type === "discard" ? discardInsight(view, chosen.card, best.card, who) : null;
  return bidInsight(view, chosen, best, values, who);
}

const isCall = (a: Action): a is Extract<Action, { type: "orderUp" | "callTrump" }> => a.type === "orderUp" || a.type === "callTrump";

/** A call euchred this often is not one to describe as a strong hand, even when it is the best bid. */
const SHAKY_CALL = 0.3;

function bidInsight(view: PlayerView, chosen: Action, best: Action, values: readonly ActionValue[], who: Voice): string | null {
  const scored = (a: Action) => values.find((v) => actionEquals(v.action, a));
  const of = (a: Action) => scored(a)?.outcomes;
  const [mine, theirs] = [of(chosen), of(best)];
  const makes = (o: NonNullable<typeof mine>) => o.makerOne + o.march + o.loner;
  const said = (a: Extract<Action, { type: "orderUp" | "callTrump" }>) => callText(a, view);
  if (!isCall(chosen) && isCall(best)) {
    if (!theirs) return null;
    const alone = best.alone ? `, and takes all five alone ${pct(theirs.loner)} of the time` : "";
    // A call that loses points on average, or is euchred often, is best only because passing is worse: say what passing lets in.
    const shaky = (scored(best)?.value ?? 0) < 0 || theirs.euchred >= SHAKY_CALL;
    if (shaky && mine) {
      const theyCall = mine.oppEuchred + mine.oppOne + mine.oppMarch + mine.oppLoner;
      const theyMake = mine.oppOne + mine.oppMarch + mine.oppLoner;
      const opponents = SEATS.filter((seat) => teamOf(seat) !== teamOf(view.seat)).map((seat) => SEAT_NAMES[seat]);
      if (theyCall > 0.4 && theyMake > 0.3) {
        return (
          `Passing was worse: after a pass ${opponents.join(" or ")} names trump ${pct(theyCall)} of the time and makes it ${pct(theyMake)}. ` +
          `${capital(said(best))} is euchred ${pct(theirs.euchred)} of the time, and still loses less.`
        );
      }
      return `Not a strong hand, but passing was worse: ${said(best)} makes the point ${pct(makes(theirs))} of the time and is euchred ${pct(theirs.euchred)}${alone}, which still beats what a pass leads to.`;
    }
    return `This hand was strong enough to call: ${said(best)} makes the point ${pct(makes(theirs))} of the time and is euchred ${pct(theirs.euchred)}${alone}.`;
  }
  if (isCall(chosen) && !isCall(best)) {
    if (!mine) return null;
    return `This hand was too thin to call: ${said(chosen)} is euchred ${pct(mine.euchred)} of the time, which costs more than passing does.`;
  }
  if (!isCall(chosen) || !isCall(best) || !mine || !theirs) return null;
  const sameSuit = chosen.type === best.type && (chosen.type !== "callTrump" || (best.type === "callTrump" && chosen.suit === best.suit));
  if (sameSuit && chosen.alone && !best.alone) {
    if (pct(mine.euchred) === "0%" && pct(theirs.euchred) === "0%") return `Going alone takes all five only ${pct(mine.loner)} of the time; with ${who.possessive} partner in, the sure points are worth more.`;
    return `Going alone takes all five only ${pct(mine.loner)} of the time and is euchred ${pct(mine.euchred)}; with ${who.possessive} partner in it is euchred ${pct(theirs.euchred)}.`;
  }
  if (sameSuit && !chosen.alone && best.alone) {
    const sweeps = `Alone, this hand takes all five for 4 points ${pct(theirs.loner)} of the time`;
    // Nothing to compare when neither way is euchred (as the percentages round).
    if (pct(theirs.euchred) === "0%" && pct(mine.euchred) === "0%") return `${sweeps}, and is all but never euchred either way.`;
    return `${sweeps}, and is euchred ${pct(theirs.euchred)} against ${pct(mine.euchred)} with ${who.possessive} partner in.`;
  }
  if (chosen.type === "callTrump" && best.type === "callTrump") {
    return `${capital(best.suit)} is the stronger suit for this hand: it makes the point ${pct(makes(theirs))} of the time, ${chosen.suit} ${pct(makes(mine))}.`;
  }
  return null;
}

/** A call in words; the dealer picks the card up, everyone else orders it up. */
function callText(a: Extract<Action, { type: "orderUp" | "callTrump" }>, view: PlayerView): string {
  const alone = a.alone ? " alone" : "";
  if (a.type === "callTrump") return `calling ${a.suit}${alone}`;
  return `${view.seat === view.dealer ? "picking it up" : "ordering it up"}${alone}`;
}

function discardInsight(view: PlayerView, chosen: Card, best: Card, who: Voice): string | null {
  const trump = view.trump!;
  const isTrump = (c: Card) => effectiveSuit(c, trump) === trump;
  if (isTrump(chosen) && !isTrump(best)) return `That threw away a trump. The ${cardName(best)} was the card to let go.`;
  const single = (c: Card) => singletons(view.hand, trump).some((s) => cardEquals(s, c));
  if (single(best) && !single(chosen) && best.rank !== "A") {
    return `Throwing the ${cardName(best)} would have left ${who.subject} with no ${effectiveSuit(best, trump)}, so ${who.subject} could trump that suit when it was led.`;
  }
  if (chosen.rank === "A" && best.rank !== "A") return `An outside ace usually takes a trick; the ${cardName(best)} was the cheaper card to let go.`;
  return null;
}

function playInsight(view: PlayerView, chosen: Card, best: Card, who: Voice): string | null {
  const me = view.seat;
  const trump = view.trump!;
  const trick = view.trick!;
  const partner = partnerOf(me);
  const isTrump = (c: Card) => effectiveSuit(c, trump) === trump;
  const power = (c: Card) => cardStrength(c, trump, effectiveSuit(c, trump));
  const voids = knownVoids(view);
  const opponents = SEATS.filter((s) => teamOf(s) !== teamOf(me) && s !== view.sittingOut);

  if (trick.plays.length === 0) {
    // Leading a suit an opponent is known to be out of hands them a ruff.
    const ruffers = (c: Card) => (isTrump(c) ? [] : opponents.filter((s) => voids[s]!.has(effectiveSuit(c, trump)) && !voids[s]!.has(trump)));
    const [bad, better] = [ruffers(chosen), ruffers(best)];
    if (bad.length > 0 && better.length === 0) {
      return `${capital(list(bad.map(who.seat)))} had already shown out of ${effectiveSuit(chosen, trump)}, so this lead could be trumped.`;
    }
    const makers = view.maker !== null && teamOf(view.maker) === teamOf(me);
    if (isTrump(best) && !isTrump(chosen) && makers) {
      return `${capital(who.possessive)} side called trump: leading it draws the opponents' trump before they can use it on ${who.possessive} side's good cards.`;
    }
    if (isTrump(chosen) && !isTrump(best) && !makers) {
      return `Leading trump helps the side that called it. Defending, ${who.possessive} trump is worth more kept for their good cards.`;
    }
    const unseen = unseenCards(view);
    // A trump led into a bigger one that is still out.
    const over = unseen.filter((c) => isTrump(c) && power(c) > power(chosen)).sort((a, b) => power(b) - power(a))[0];
    if (isTrump(chosen) && !isTrump(best) && over) {
      return `The ${trumpName(over, trump)} was still out and beats the ${cardName(chosen)}, so this trump lead could lose the trick and a trump with it.`;
    }
    const boss = (c: Card) => ![...unseen, ...view.hand].some((x) => effectiveSuit(x, trump) === effectiveSuit(c, trump) && power(x) > power(c));
    if (!isTrump(best) && boss(best) && !boss(chosen)) return `The ${cardName(best)} was the highest ${singular(best.suit)} left, a trick ready to be cashed.`;
    return null;
  }

  const holder = trickWinner(trick.plays, trump);
  const holding = trick.plays.find((p) => p.seat === holder)!.card;
  const wins = (c: Card) => trickWinner([...trick.plays, { seat: me, card: c }], trump) === me;
  const active = view.sittingOut === null ? 4 : 3;
  const last = trick.plays.length === active - 1;
  const [chosenWins, bestWins] = [wins(chosen), wins(best)];

  if (holder === partner) {
    if (chosenWins && !bestWins) {
      const how = isTrump(chosen) && !isTrump(holding) ? `trumping it spent a trump` : `going over it spent the ${cardName(chosen)}`;
      return `${capital(who.possessive)} partner was already winning the trick with the ${cardName(holding)}, so ${how} on a trick ${who.possessive} side had.`;
    }
    if (!chosenWins && bestWins && !last) {
      return `${capital(who.possessive)} partner's ${cardName(holding)} could still be beaten by the player to come; the ${cardName(best)} would have made the trick safe.`;
    }
  } else {
    if (!chosenWins && bestWins) return `The ${cardName(best)} would have won this trick${last ? `, and nobody was left to beat it` : ""}.`;
    if (chosenWins && !bestWins) return `Winning this trick cost the ${cardName(chosen)}, which was worth more held back for a later one.`;
    if (chosenWins && bestWins && last && power(chosen) > power(best)) {
      return `Playing last, the ${cardName(best)} wins the trick just as surely and keeps the ${cardName(chosen)} for later.`;
    }
  }
  if (!chosenWins && !bestWins) {
    // Neither takes the trick: what matters is what is kept.
    if (isTrump(chosen) && !isTrump(best)) return `This trick could not be won, so the trump was wasted on it. The ${cardName(best)} was the card to let go.`;
    const single = (c: Card) => singletons(view.hand, trump).some((s) => cardEquals(s, c));
    const holdsTrump = view.hand.some((c) => isTrump(c) && !cardEquals(c, best));
    if (!isTrump(best) && single(best) && !single(chosen) && holdsTrump && effectiveSuit(best, trump) !== effectiveSuit(trick.plays[0]!.card, trump)) {
      return `Throwing the ${cardName(best)} would have left ${who.subject} out of ${effectiveSuit(best, trump)}, ready to trump that suit.`;
    }
    if (chosen.rank === "A" && !isTrump(chosen) && best.rank !== "A") return `The ace could not win this trick; the ${cardName(best)} was the cheaper card to give up.`;
  }
  return null;
}
