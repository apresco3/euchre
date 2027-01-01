import { type Card, type Suit, cardEquals, cardStrength, createDeck, effectiveSuit, isLeftBower, isRightBower, sameColorSuit } from "../engine/cards";
import { type Action, type Seat, SEATS, actionEquals, partnerOf, teamOf, trickWinner } from "../engine/hand";
import { type PlayerView, bidRounds } from "../engine/view";
import { knownVoids } from "../ai/sampler";
import type { ActionValue, Outcomes } from "../ai/search";
import { OUTCOME_KEYS, OUTCOME_POINTS } from "../ai/rollout";
import type { DecisionReview, OptionValue } from "./analyze";
import { scoreScale } from "./scoreScale";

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

function list(items: readonly string[], joiner = "and"): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} ${joiner} ${items.at(-1)}`;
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
  const named = round === 2 && trump ? nextNote(view, trump, who) : null;
  if (named) out.push(named);

  const bestCall = values.filter((v) => v.action.type !== "pass" && v.outcomes).sort((a, b) => b.value - a.value)[0];
  if (bestCall?.outcomes) {
    const o = bestCall.outcomes;
    if (isCall(bestCall.action)) out.push(`Estimate: ${callText(bestCall.action, view)} gets euchred ${pct(o.euchred)} of the time and takes all five ${pct(o.march + o.loner)}`);
  }
  return out;
}

/**
 * Aces outside trump, in the game's words: the ace "of next" is in the
 * suit of trump's colour (a short suit, its jack being the left bower), a
 * "green" ace is in one of the two suits of the other colour.
 */
function acesText(aces: readonly Card[], trump: Suit): string {
  if (aces.length === 0) return "no outside ace";
  const next = aces.filter((c) => c.suit === sameColorSuit(trump));
  const green = aces.filter((c) => c.suit !== sameColorSuit(trump));
  const parts: string[] = [];
  if (green.length === 1) parts.push(`a green ace (${cardName(green[0]!)})`);
  if (green.length > 1) parts.push(`two green aces (${list(green.map(cardName))})`);
  if (next.length > 0) parts.push(`the ace of next (${cardName(next[0]!)})`);
  return list(parts);
}

const COLOUR: Record<Suit, string> = { spades: "black", clubs: "black", hearts: "red", diamonds: "red" };

/**
 * What naming `suit` in round 2 is called, and why it matters from this
 * seat: "next" is the suit of the turned-down card's colour, "reverse next"
 * (or "green") one of the other colour. Null where neither name says much.
 */
function nextNote(view: PlayerView, suit: Suit, who: Voice): string | null {
  const down = view.upcard.suit;
  const dealerSide = teamOf(view.seat) === teamOf(view.dealer);
  const jacks = `${COLOUR[down]} jacks`;
  if (suit === sameColorSuit(down)) {
    if (dealerSide) return `${capital(suit)} is "next" (the ${COLOUR[down]} suit beside the turned-down ${singular(down)}), which is weaker from the dealer's side: it was the opponents who let the ${cardName(view.upcard)} go by`;
    return `${capital(suit)} is "next" (the ${COLOUR[down]} suit beside the turned-down ${singular(down)}): the dealer's side passed up the ${cardName(view.upcard)}, so the ${jacks}, the bowers in ${suit}, are less likely to be against ${who.subject}`;
  }
  if (dealerSide && view.seat !== view.dealer) return `${capital(suit)} is "reverse next" (the other colour from the turned-down ${singular(down)}), the usual call across from the dealer: a dealer who turned down the ${cardName(view.upcard)} probably lacks the ${jacks}, so help is likelier in a ${COLOUR[suit]} suit`;
  return null;
}

function describeHand(hand: readonly Card[], trump: Suit, pickup: Card | null, who: Voice): string {
  const trumps = hand.filter((c) => effectiveSuit(c, trump) === trump).sort((a, b) => cardStrength(b, trump, trump) - cardStrength(a, trump, trump));
  const aces = hand.filter((c) => c.rank === "A" && effectiveSuit(c, trump) !== trump);
  const suit = trumps.length === 1 ? singular(trump) : trump;
  // The left bower counts, so say "trump" rather than the suit's name when it is among them.
  const unit = trumps.some((c) => isLeftBower(c, trump)) ? "trump" : suit;
  const held = trumps.length === 0 ? `no ${trump}` : `${trumps.length} ${unit}: ${list(trumps.map((c) => trumpName(c, trump)))}`;
  const outside = acesText(aces, trump);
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
export function singletons(hand: readonly Card[], trump: Suit): Card[] {
  const offSuits = new Map<Suit, Card[]>();
  for (const c of hand) {
    const suit = effectiveSuit(c, trump);
    if (suit !== trump) offSuits.set(suit, [...(offSuits.get(suit) ?? []), c]);
  }
  return [...offSuits.values()].filter((cards) => cards.length === 1).map((cards) => cards[0]!);
}

/** Cards the player cannot place: not their own, not played, not known to be out of the hand. */
export function unseenCards(view: PlayerView): Card[] {
  const played = [...view.tricks, ...(view.trick ? [view.trick] : [])].flatMap((t) => t.plays.map((p) => p.card));
  const seen = [...view.hand, ...played, ...(view.discarded ? [view.discarded] : [])];
  const upcardPlayed = played.some((c) => cardEquals(c, view.upcard));
  const dealerHoldsUpcard = view.pickedUp && view.dealer !== view.seat && !upcardPlayed;
  return createDeck().filter((c) => !seen.some((s) => cardEquals(s, c)) && (!cardEquals(c, view.upcard) || dealerHoldsUpcard));
}

/**
 * Whether `seat` could have a card this player hasn't seen: not one of a suit it has shown out of, and the
 * card the dealer picked up is with the dealer and nobody else. An unseen card that neither opponent could
 * have (partner picked it up, say) is no danger from the other side, and leading trump doesn't draw it from them.
 */
export function mayHold(view: PlayerView, seat: Seat, card: Card): boolean {
  if (view.pickedUp && cardEquals(card, view.upcard) && seat !== view.dealer) return false;
  return !knownVoids(view)[seat]!.has(effectiveSuit(card, view.trump));
}

/** The card the dealer picked up, while the player knows it to be in their partner's hand; null otherwise. */
export function partnersCard(view: PlayerView): Card | null {
  const partner = partnerOf(view.seat);
  if (view.dealer !== partner || !mayHold(view, partner, view.upcard)) return null;
  return unseenCards(view).find((c) => cardEquals(c, view.upcard)) ?? null;
}

/**
 * Whether leading trump now is leading it again, to a partner who followed the last time: what a player may well
 * hold against it (both bowers led one after the other, say), and so to be answered. "will" where partner is known to
 * have one, "may" where they could, and null where they can't or where it could cost them only what the other side then
 * doesn't have (a single trump is with one or the other).
 */
export function drawsPartner(view: PlayerView): "may" | "will" | null {
  const [partner, trump] = [partnerOf(view.seat), view.trump];
  if (trump === null || partner === view.sittingOut || view.maker === null || teamOf(view.maker) !== teamOf(view.seat)) return null;
  if (!view.tricks.some((t) => effectiveSuit(t.plays[0]!.card, trump) === trump && teamOf(t.plays[0]!.seat) === teamOf(view.seat))) return null;
  const out = unseenCards(view).filter((c) => effectiveSuit(c, trump) === trump);
  const theirs = out.filter((c) => opponentsOf(view).some((s) => mayHold(view, s, c)));
  if (!out.some((c) => mayHold(view, partner, c) && theirs.some((t) => !cardEquals(t, c)))) return null;
  const known = partnersCard(view);
  return known && effectiveSuit(known, trump) === trump ? "will" : "may";
}

/** The opponents playing this hand. */
export const opponentsOf = (view: PlayerView): Seat[] => SEATS.filter((s) => teamOf(s) !== teamOf(view.seat) && s !== view.sittingOut);

/**
 * What the tricks so far leave the player's side needing, when it is all or
 * nothing: every trick still to play (the other side has two), or just one
 * more (their own side has two). Null while there is still room either way.
 * Three tricks make the point for the side that called and euchre it for the
 * side that didn't.
 */
function trickNeed(view: PlayerView, who: Voice): string | null {
  if (view.maker === null) return null;
  const done = view.tricks.length;
  const mine = view.tricks.filter((t) => t.winner !== null && teamOf(t.winner) === teamOf(view.seat)).length;
  const theirs = done - mine;
  const remaining = 5 - done;
  const makers = teamOf(view.maker) === teamOf(view.seat);
  const goal = makers ? "to make the point" : "for the euchre";
  const has = `${capital(who.possessive)} side has ${mine === 0 ? "no tricks" : mine === 1 ? "1 trick" : `${mine} tricks`}`;
  if (mine >= 3 || theirs >= 3) return null;
  if (theirs === 2) {
    const all = remaining === 1 ? (mine === 2 ? "the last one" : "the last trick") : remaining === 2 ? "both of the last two" : "all of the last three";
    return `${has} and needs ${all} ${goal}`;
  }
  if (mine === 2) return `${has} and needs just one more ${goal}`;
  return null;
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

  // The trick count is the first thing to know when it leaves no room, and background otherwise.
  const need = trickNeed(view, who);
  if (need) add(0, need);
  else if (view.tricks.length > 0) {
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

  // The one partner is known to have is told apart from those that may be against the player.
  const partners = partnersCard(view);
  const others = trumpOut.filter((c) => !partners || !cardEquals(c, partners));
  const besides = partners ? `, besides ${who.seat(view.dealer)}'s ${trumpName(partners, trump)}` : "";

  if (trumpOut.length === 0) add(3, `Every trump ${who.subject} can't see has been played or turned down`);
  else if (partners && others.length === 0) add(3, `The only trump still out is ${who.seat(view.dealer)}'s ${trumpName(partners, trump)}`);
  else if (others.length <= 3) add(3, `Trump still out: ${list(others.map((c) => trumpName(c, trump)))}${besides}`);
  else {
    const top = others.filter((c) => isRightBower(c, trump) || isLeftBower(c, trump)).map((c) => trumpName(c, trump));
    add(3, `${others.length} trump still out${top.length ? `, including the ${list(top)}` : ""}${besides}`);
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

  // On lead with a card of the suit the dealer turned down: a dealer who let it go probably holds few of it or none, and may trump it.
  const down = turnedDown(view);
  if (down && trick.plays.length === 0 && [best, chosen].some((a) => a.type === "play" && effectiveSuit(a.card, trump) === down)) {
    add(1, `${capital(who.seat(view.dealer))} turned ${down} down, so probably holds few or none`);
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

/** The suit the dealer turned down (not the trump suit's own cards), when someone other than this player dealt; null otherwise. */
export function turnedDown(view: PlayerView): Suit | null {
  if (view.pickedUp || view.trump === null || view.dealer === view.seat || view.upcard.suit === view.trump) return null;
  if (view.bids.some((e) => e.action.type === "orderUp")) return null;
  // The jack of trump's colour is a trump, and says nothing about its own suit.
  return effectiveSuit(view.upcard, view.trump) === view.upcard.suit ? view.upcard.suit : null;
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
  if (view.phase === "play") return chosen.type === "play" && best.type === "play" ? playInsight(view, chosen.card, best.card, values, who) : null;
  if (view.phase === "discard") return chosen.type === "discard" && best.type === "discard" ? discardInsight(view, chosen.card, best.card, who) : null;
  return bidInsight(view, chosen, best, values, who);
}

const isCall = (a: Action): a is Extract<Action, { type: "orderUp" | "callTrump" }> => a.type === "orderUp" || a.type === "callTrump";

/** A call euchred this often is not one to describe as a strong hand, even when it is the best bid. */
const SHAKY_CALL = 0.3;
/** A call euchred less often than this wasn't made on too thin a hand, even where passing was better. */
const THIN_CALL = 0.25;
/** An order-up euchred this often is one a player makes knowing it: a donation. */
const DONATED = 0.7;
/** Lone hands a pass lets through this often are worth a word, even where stopping them costs too much. */
const LONERS_LET_IN = 0.05;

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
    const worth = (v: OptionValue | undefined) => v?.points ?? v?.value ?? 0;
    const shaky = worth(scored(best)) < 0 || theirs.euchred >= SHAKY_CALL;
    if (shaky && mine) {
      const theyCall = mine.oppEuchred + mine.oppOne + mine.oppMarch + mine.oppLoner;
      const theyMake = mine.oppOne + mine.oppMarch + mine.oppLoner;
      const opponents = SEATS.filter((seat) => teamOf(seat) !== teamOf(view.seat)).map((seat) => SEAT_NAMES[seat]);
      if (theyCall > 0.4 && theyMake > 0.3) {
        return (
          `Passing was worse: after a pass ${opponents.join(" or ")} names trump ${pct(theyCall)} of the time and makes it ${pct(theyMake)}. ` +
          `${capital(said(best))} is euchred ${pct(theirs.euchred)} of the time, and still ${worth(scored(best)) < 0 ? "loses less" : "comes out ahead"}.`
        );
      }
      return `Not a strong hand, but passing was worse: ${said(best)} makes the point ${pct(makes(theirs))} of the time and is euchred ${pct(theirs.euchred)}${alone}, which still beats what a pass leads to.`;
    }
    return `This hand was strong enough to call: ${said(best)} makes the point ${pct(makes(theirs))} of the time and is euchred ${pct(theirs.euchred)}${alone}.`;
  }
  if (isCall(chosen) && !isCall(best)) {
    if (!mine) return null;
    if (mine.euchred < THIN_CALL && theirs) {
      // The hand is good enough to call; what a pass leads to is better still.
      const calls = `${capital(said(chosen))} makes the point ${pct(makes(mine))} of the time, but passing is worth more`;
      if (theirs.loner > mine.loner + 0.15) return `${calls}: ${who.possessive} side goes on to take all five alone ${pct(theirs.loner)} of the time.`;
      if (theirs.oppEuchred > 0.3) return `${calls}: the other side then calls and is euchred ${pct(theirs.oppEuchred)} of the time.`;
      return `${calls}.`;
    }
    // Ordering up an opponent's card on a hand like this may be meant to stop a lone hand, so weigh it as that too.
    if (chosen.type === "orderUp" && !chosen.alone && teamOf(view.dealer) !== teamOf(view.seat) && mine.euchred >= DONATED && theirs && theirs.oppLoner >= LONERS_LET_IN) {
      return (
        `This hand was too thin to call, and as a donation it gives away more than it saves: ${said(chosen)} is euchred ${pct(mine.euchred)} of the time, ` +
        `while after a pass the other side takes all five alone ${pct(theirs.oppLoner)} of the time.`
      );
    }
    return `This hand was too thin to call: ${said(chosen)} is euchred ${pct(mine.euchred)} of the time, which costs more than passing does.`;
  }
  if (!isCall(chosen) || !isCall(best) || !mine || !theirs) return null;
  const sameSuit = chosen.type === best.type && (chosen.type !== "callTrump" || (best.type === "callTrump" && chosen.suit === best.suit));
  if (sameSuit && chosen.alone && !best.alone) {
    const needs = `This hand needs ${who.possessive} partner's tricks: alone it takes all five only ${pct(mine.loner)} of the time`;
    if (pct(mine.euchred) === "0%" && pct(theirs.euchred) === "0%") return `${needs}; with ${who.possessive} partner in, the sure points are worth more.`;
    return `${needs} and is euchred ${pct(mine.euchred)}; with ${who.possessive} partner in it is euchred ${pct(theirs.euchred)}.`;
  }
  if (sameSuit && !chosen.alone && best.alone) {
    // Going alone is right when partner's cards would not turn a hand that takes four tricks into one that takes five.
    // Where they would, the 4 points are what makes up for the times it is only four alone.
    const swept = mine.march + mine.loner;
    const sweeps =
      swept > theirs.loner + 0.05
        ? `Alone: 4 points ${pct(theirs.loner)} of the time. With ${who.possessive} partner all five tricks come more often, ${pct(swept)} of the time, but make only 2 points`
        : `Alone: 4 points ${pct(theirs.loner)} of the time. With ${who.possessive} partner the same hands make 2 points: ${who.possessive} partner can't add a trick here`;
    // Nothing to compare when neither way is euchred (as the percentages round).
    if (pct(theirs.euchred) === "0%" && pct(mine.euchred) === "0%") return `${sweeps}, and the hand is all but never euchred either way.`;
    return `${sweeps}. Alone it is euchred ${pct(theirs.euchred)} of the time, against ${pct(mine.euchred)} with ${who.possessive} partner in.`;
  }
  if (chosen.type === "callTrump" && best.type === "callTrump") {
    const name = best.suit === sameColorSuit(view.upcard.suit) ? ` (it is "next", the turned-down card's colour)` : chosen.suit === sameColorSuit(view.upcard.suit) ? ` ("reverse next", the other colour from the turned-down card)` : "";
    return `${capital(best.suit)}${name} is the stronger suit for this hand: it makes the point ${pct(makes(theirs))} of the time, ${chosen.suit} ${pct(makes(mine))}.`;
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

/**
 * How often each of two moves takes all five tricks, the worse one's first, where that is what tells them
 * apart: the point is made either way (as the percentages round). Null otherwise.
 */
export function marchShares(values: readonly ActionValue[], worse: Action, better: Action): readonly [number, number] | null {
  const [a, b] = [worse, better].map((action) => values.find((v) => actionEquals(v.action, action))?.outcomes);
  if (!a || !b || [a, b].some((o) => pct(o.makerOne + o.march + o.loner) !== "100%")) return null;
  const [from, to] = [a.march + a.loner, b.march + b.loner];
  return to > from + 0.05 ? [from, to] : null;
}

/** A move this much likelier to let the other side take all five tricks is told so. */
const SWEPT_MORE = 0.1;

/**
 * How often the other side takes all five tricks after each of two moves, the worse one's first, where
 * that is much of what tells them apart. Null otherwise.
 */
export function sweptShares(values: readonly ActionValue[], worse: Action, better: Action): readonly [number, number] | null {
  const [from, to] = [worse, better].map((action) => {
    const o = values.find((v) => actionEquals(v.action, action))?.outcomes;
    return o ? o.oppMarch + o.oppLoner : null;
  });
  return from != null && to != null && from - to >= SWEPT_MORE ? [from, to] : null;
}

function playInsight(view: PlayerView, chosen: Card, best: Card, values: readonly ActionValue[], who: Voice): string | null {
  const me = view.seat;
  const trump = view.trump!;
  const trick = view.trick!;
  const partner = partnerOf(me);
  const isTrump = (c: Card) => effectiveSuit(c, trump) === trump;
  const power = (c: Card) => cardStrength(c, trump, effectiveSuit(c, trump));
  const voids = knownVoids(view);
  const opponents = opponentsOf(view);
  const unseen = unseenCards(view);

  if (trick.plays.length === 0) {
    const trumpOut = unseen.filter(isTrump).sort((a, b) => power(b) - power(a));
    /** Those an opponent could have: the only ones to fear, or to draw. */
    const against = trumpOut.filter((c) => opponents.some((s) => mayHold(view, s, c)));
    // Leading a suit an opponent is known to be out of hands them a ruff.
    const ruffers = (c: Card) => (isTrump(c) ? [] : opponents.filter((s) => voids[s]!.has(effectiveSuit(c, trump)) && against.some((x) => mayHold(view, s, x))));
    const [bad, better] = [ruffers(chosen), ruffers(best)];
    if (bad.length > 0 && better.length === 0) {
      return `${capital(list(bad.map(who.seat)))} had already shown out of ${effectiveSuit(chosen, trump)}, so this lead could be trumped.`;
    }
    const makers = view.maker !== null && teamOf(view.maker) === teamOf(me);
    const partners = drawsPartner(view);
    /** What a trump led again may cost partner, owned up to: added to a reason that isn't long already. */
    const cost = partners ? ` It ${partners === "will" ? "takes" : "can take"} a trump from ${who.possessive} partner too, but drawing the other side's is worth more here.` : "";
    const boss = (c: Card) => ![...unseen, ...view.hand].some((x) => effectiveSuit(x, trump) === effectiveSuit(c, trump) && power(x) > power(c));
    // The highest trump left, led while the other side may still hold some: it pulls their trump before it can be used.
    if (isTrump(best) && boss(best) && against.length > 0) {
      const holder = view.pickedUp && against.some((c) => cardEquals(c, view.upcard)) ? view.dealer : null;
      const need = trickNeed(view, who);
      const start = need ? `${need}. ` : "";
      const top = isRightBower(best, trump) ? "" : ", the highest trump left,";
      if (!isTrump(chosen)) {
        if (holder !== null && against.length === 1) {
          return (
            `${start}${capital(who.seat(holder))} still holds the ${cardName(view.upcard)}, the card picked up. Leading the ${trumpName(best, trump)}${top} draws it, ` +
            `so ${who.possessive} ${cardName(chosen)} can't be trumped; lead the ${cardName(chosen)} first and ${who.seat(holder)} could trump it.`
          );
        }
        const known = holder !== null ? ` (${who.seat(holder)} holds the ${cardName(view.upcard)}, the card picked up)` : "";
        // (With one of them partner's, these aren't all the trump still out.)
        const whose = partnersCard(view) ? "the trump the other side could still have" : "the trump still out";
        const out = against.length <= 3 ? `${whose}, the ${list(against.map((c) => trumpName(c, trump)))}${known},` : `trump${known}`;
        return `${start}Leading the ${trumpName(best, trump)}${top} draws ${out} before it can be used on ${who.possessive} ${cardName(chosen)}; led first, the ${cardName(chosen)} can be trumped.${need ? "" : cost}`;
      }
      const over = against.filter((c) => power(c) > power(chosen));
      if (over.length > 0) {
        const names = over.length <= 3 ? `the ${list(over.map((c) => trumpName(c, trump)), "or")}` : "a higher trump";
        return `${start}The ${trumpName(best, trump)} is the highest trump left and draws what is still out; the ${cardName(chosen)} led first can lose to ${names}.`;
      }
    }
    const over = against.find((c) => power(c) > power(chosen));
    // Beaten only by a trump partner has, or one out of play: no danger to lead. What it can still cost is the march.
    const onlyPartners = isTrump(chosen) && !over && trumpOut.some((c) => power(c) > power(chosen));
    const march = onlyPartners ? marchShares(values, { type: "play", card: chosen }, { type: "play", card: best }) : null;
    if (march) {
      return `${capital(who.possessive)} side makes the point either way. What this lead gives up is the march: all five tricks come ${pct(march[0])} of the time after it, against ${pct(march[1])} after the better lead.`;
    }
    // (With one trump out, or none, there is next to nothing to draw.)
    if (isTrump(best) && !isTrump(chosen) && makers && against.length > 1) {
      return `${capital(who.possessive)} side called trump: leading it draws the opponents' trump before they can use it on ${who.possessive} side's good cards.${cost}`;
    }
    if (isTrump(chosen) && !isTrump(best) && !makers) {
      return `Leading trump helps the side that called it. Defending, ${who.possessive} trump is worth more kept for their good cards.`;
    }
    // An opening trump to a partner who ordered up is a sound lead even where another comes out ahead (ai/partnerLead.ts): no warning against it.
    // (Unless a jack was turned up: the dealer, an opponent on this lead, has the right bower then, and the warning is true.)
    const toPartner = view.maker === partner && view.pickedUp && view.upcard.rank !== "J" && view.tricks.length === 0;
    // A trump led into a bigger one that the other side may have.
    if (isTrump(chosen) && !isTrump(best) && over && !toPartner) {
      return `The ${trumpName(over, trump)} was still out and beats the ${cardName(chosen)}, so this trump lead could lose the trick and a trump with it.`;
    }
    // The last trump, and a sure trick: better kept than led.
    if (isTrump(chosen) && !isTrump(best) && view.hand.filter(isTrump).length === 1 && view.hand.length > 1 && !toPartner) {
      return (
        `The ${trumpName(chosen, trump)} is ${who.possessive} last trump${onlyPartners ? ", and the other side has nothing that beats it" : " and takes a trick whenever it is played"}. ` +
        `Kept back, it stops the other side's good cards and wins the lead back; led now, it leaves ${who.subject} with nothing to trump with.`
      );
    }
    if (!isTrump(best) && boss(best) && !boss(chosen)) {
      const top = `The ${cardName(best)} was the highest ${singular(best.suit)} left`;
      // "A trick ready to be cashed" only when nobody on the other side can trump it. Otherwise it is the best card of its
      // suit and no more: least of all in the suit an opposing dealer turned down, who is probably out of it.
      if (against.length === 0) return `${top}, a trick ready to be cashed.`;
      if (turnedDown(view) === best.suit && opponents.includes(view.dealer)) {
        return `${top}. It takes the trick unless it is trumped, which is a real risk here: ${who.seat(view.dealer)} turned ${best.suit} down and probably holds few or none.`;
      }
      return `${top}: it takes the trick unless it is trumped.`;
    }
    if (isTrump(chosen) && !isTrump(best) && toPartner) return `Leading trump to a partner who called is a sound idea. Here the ${cardName(best)} came out ahead.`;
    return null;
  }

  const holder = trickWinner(trick.plays, trump);
  const holding = trick.plays.find((p) => p.seat === holder)!.card;
  const wins = (c: Card) => trickWinner([...trick.plays, { seat: me, card: c }], trump) === me;
  const active = view.sittingOut === null ? 4 : 3;
  const last = trick.plays.length === active - 1;
  const [chosenWins, bestWins] = [wins(chosen), wins(best)];

  const need = trickNeed(view, who);
  const start = need ? `${need}. ` : "";
  const playedSeats = trick.plays.map((p) => p.seat);
  /** Opponents still to play to this trick. */
  const toCome = opponents.filter((s) => !playedSeats.includes(s));
  const partnerToCome = partner !== view.sittingOut && !playedSeats.includes(partner);
  const led = effectiveSuit(trick.plays[0]!.card, trump);
  const boss = (c: Card) => ![...unseen, ...view.hand].some((x) => effectiveSuit(x, trump) === effectiveSuit(c, trump) && power(x) > power(c));
  /** Cards still out that an opponent yet to play could hold and that would beat `card` in this trick. */
  const beaters = (card: Card) => unseen.filter((c) => cardStrength(c, trump, led) > cardStrength(card, trump, led) && toCome.some((s) => mayHold(view, s, c)));

  /**
   * The better card takes the trick and so, for now, does the card played
   * (or partner's, left alone): what separates them is whether an opponent
   * still to play can take it back.
   */
  const overtaken = (standing: Card, label: string): string | null => {
    const [risk, riskBest] = [beaters(standing), beaters(best)];
    const extra = risk.filter((c) => !riskBest.some((b) => cardEquals(b, c))).sort((a, b) => power(a) - power(b));
    if (toCome.length === 0 || extra.length === 0) return null;
    const upcardPlayed = [...view.tricks, trick].some((t) => t.plays.some((p) => cardEquals(p.card, view.upcard)));
    const known = view.pickedUp && !upcardPlayed && toCome.includes(view.dealer) && extra.some((c) => cardEquals(c, view.upcard));
    const after = `${capital(list(toCome.map(who.seat)))} still ${toCome.length === 1 ? "plays" : "play"} after ${who.subject}`;
    const danger = known
      ? `${capital(who.seat(view.dealer))} still plays after ${who.subject} and holds the ${cardName(view.upcard)} (the card picked up), which beats ${label}`
      : `${after} and could beat ${label} with ${extra.length <= 3 ? `the ${list(extra.map((c) => trumpName(c, trump)), "or")}` : "any of several cards still out"}`;
    // Another may beat it too, but be with partner or with someone who has played to this trick: then it isn't "nothing" that beats it, and what does is said of this trick.
    const others = unseen.some((c) => cardStrength(c, trump, led) > cardStrength(best, trump, led) && !riskBest.some((b) => cardEquals(b, c)));
    const safe =
      riskBest.length === 0
        ? others
          ? `nobody left on the other side can beat the ${trumpName(best, trump)}`
          : `nothing left beats the ${trumpName(best, trump)}`
        : !isTrump(best) && riskBest.every(isTrump)
          ? `the ${cardName(best)} can only be trumped`
          : riskBest.length <= 2
            ? `${others ? "here " : ""}the ${trumpName(best, trump)} loses only to the ${list(riskBest.sort((a, b) => power(a) - power(b)).map((c) => trumpName(c, trump)), "or")}`
            : `the ${trumpName(best, trump)} is much harder to beat`;
    return `${start}${danger}; ${safe}.`;
  };

  if (holder === partner) {
    if (chosenWins && !bestWins) {
      const how = isTrump(chosen) && !isTrump(holding) ? `trumping it spent a trump` : `going over it spent the ${cardName(chosen)}`;
      return `${capital(who.possessive)} partner was already winning the trick with the ${cardName(holding)}, so ${how} on a trick ${who.possessive} side had.`;
    }
    if (!chosenWins && bestWins && !last) {
      const risk = overtaken(holding, `${who.possessive} partner's ${cardName(holding)}`);
      if (risk) return risk;
      // Nobody can beat partner's card, or going over it is no safer: the point is to be the one who leads next.
      const cash = view.hand.filter((c) => !cardEquals(c, best) && boss(c) && (isTrump(c) || c.rank === "A")).sort((a, b) => power(b) - power(a))[0];
      if (cash) {
        return `${start}Taking the trick with the ${trumpName(best, trump)} puts ${who.subject} on lead with the ${trumpName(cash, trump)}, a trick ready to cash; left to ${who.possessive} partner, the next lead comes from a hand that may have nothing good to lead.`;
      }
    }
  } else {
    if (!chosenWins && bestWins) {
      if (last) return `The ${cardName(best)} would have won this trick, and nobody was left to beat it.`;
      return beaters(best).length === 0 ? `The ${cardName(best)} would have won this trick.` : `The ${cardName(best)} would have been winning this trick, with ${list(toCome.map(who.seat))} still to play.`;
    }
    if (chosenWins && !bestWins) {
      // The top trump takes a trick whenever it is played: no need to spend it where partner may win anyway.
      if (isTrump(chosen) && boss(chosen) && partnerToCome && !isTrump(trick.plays[0]!.card)) {
        const when = toCome.length === 0 ? `, who plays last,` : "";
        return `The ${trumpName(chosen, trump)} is the highest trump left and takes a trick whenever it is played. Throwing the ${cardName(best)} keeps it and gives ${who.possessive} partner${when} the chance to win this trick as well.`;
      }
      const swept = sweptShares(values, { type: "play", card: chosen }, { type: "play", card: best });
      if (swept) {
        const risk = beaters(chosen).length > 0 ? `The ${cardName(chosen)} could still be beaten here. ` : "";
        return `${risk}After it the other side takes all five tricks ${pct(swept[0])} of the time; with the ${cardName(chosen)} held back for a later trick, ${pct(swept[1])}.`;
      }
      if (beaters(chosen).length > 0) return `The ${cardName(chosen)} could still be beaten here, and was worth more held back for a later trick.`;
      return `Winning this trick cost the ${cardName(chosen)}, which was worth more held back for a later one.`;
    }
    if (chosenWins && bestWins && last && power(chosen) > power(best)) {
      return `Playing last, the ${cardName(best)} wins the trick just as surely and keeps the ${cardName(chosen)} for later.`;
    }
  }
  if (chosenWins && bestWins && !last) {
    const risk = overtaken(chosen, `the ${cardName(chosen)}`);
    if (risk) return risk;
    // The dearer card was no surer to hold than it had to be.
    if (isTrump(chosen) && isTrump(best) && power(chosen) > power(best)) {
      const over = beaters(best);
      if (over.length === 1 && boss(chosen)) return `The ${trumpName(best, trump)} is enough here: only the ${trumpName(over[0]!, trump)} could beat it. The ${trumpName(chosen, trump)} takes a trick whenever it is played.`;
      return over.length === 0
        ? `The ${trumpName(best, trump)} wins the trick just as surely and keeps the ${trumpName(chosen, trump)} for later.`
        : `The ${trumpName(best, trump)} takes the lead in this trick too, and keeps the ${trumpName(chosen, trump)}, worth more, for later.`;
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

/** A share of games, as the review writes win chances: "9.4%", and "12%" from ten up. */
export function winPercent(share: number): string {
  const p = Math.abs(100 * share);
  return `${p >= 9.95 ? Math.round(p) : p.toFixed(1)}%`;
}

/** The score as the deciding player has it, at the head of a clause: "ahead 9–6", "behind 6–9", "at 9–9". */
function scoreText(us: number, them: number): string {
  return us > them ? `ahead ${us}–${them}` : us < them ? `behind ${us}–${them}` : `at ${us}–${them}`;
}

/** A move as something done: "passing", "ordering it up", "calling hearts alone", "playing the K♠". */
function doing(a: Action, view: PlayerView): string {
  if (a.type === "pass") return "passing";
  if (isCall(a)) return callText(a, view);
  return `${a.type === "discard" ? "throwing" : "playing"} the ${cardName(a.card)}`;
}

/** Two moves told apart in as few words as it takes: going alone against taking partner along when that is all that differs. */
function pairText(a: Action, b: Action, view: PlayerView, who: Voice): [string, string] {
  if (isCall(a) && isCall(b) && a.type === b.type && (a.type === "orderUp" || (b.type === "callTrump" && a.suit === b.suit)) && a.alone !== b.alone) {
    const alone = "going alone";
    const along = `taking ${who.possessive} partner along`;
    return a.alone ? [alone, along] : [along, alone];
  }
  return [doing(a, view), doing(b, view)];
}

type ScoredDecision = Pick<DecisionReview, "chosen" | "best" | "values" | "match" | "loss">;

/**
 * Why one option wins more games than another at this score though the
 * points say otherwise: the way the hand ends that makes the most of the
 * difference, in a few words. Null when nothing short and true can be said.
 */
function scoreReason(view: PlayerView, d: ScoredDecision, better: OptionValue, other: OptionValue): string | null {
  const m = d.match!;
  const [us, them] = m.score;
  const target = view.rules.pointsToWin;
  const [a, b] = [better.outcomes, other.outcomes];
  // The score by team, to read each ending's worth off the same table the grade used.
  const scores: [number, number] = teamOf(view.seat) === 0 ? [us, them] : [them, us];
  const scale = scoreScale(view.rules, scores, view.dealer, view.seat);
  if (!a || !b || !scale) return null;
  const terms = OUTCOME_KEYS.map((key, code) => (a[key] - b[key]) * scale.worth(OUTCOME_POINTS[code]!));
  const top = terms.indexOf(Math.max(...terms));
  if (!(terms[top]! > 0)) return null;
  const key: keyof Outcomes = OUTCOME_KEYS[top]!;
  const scores1 = (o: Outcomes) => o.makerOne + o.march + o.loner + o.oppEuchred;
  const theyScore = (o: Outcomes) => o.euchred + o.oppOne + o.oppMarch + o.oppLoner;
  if (key === "oppLoner") {
    const game = them + 4 >= target ? ", which would be the game" : "";
    return pct(a.oppLoner) === "0%" ? `it stops a lone hand${game}` : `it lets a lone hand through ${pct(a.oppLoner)} of the time instead of ${pct(b.oppLoner)}${game}`;
  }
  if (key === "oppOne" || key === "oppMarch") {
    if (them + 1 >= target) return `any point is the game for the other side, and this way they score ${pct(theyScore(a))} of the time instead of ${pct(theyScore(b))}`;
    if (key === "oppMarch" && them + 2 >= target) return "a march would be the game for the other side";
    return null;
  }
  if (key === "euchred") return them + 2 >= target ? "being euchred would hand the other side the game" : null;
  if (us + 1 >= target) return `one point is the game, and this scores ${pct(scores1(a))} of the time against ${pct(scores1(b))}`;
  if (key === "loner" && us + 4 >= target) return "a lone hand's four points would be the game";
  if ((key === "march" || key === "oppEuchred") && us + 2 >= target) return key === "march" ? "a march would be the game" : "a euchre would be the game";
  return null;
}

/**
 * The one sentence that says what the match score did to a verdict, with
 * the figures: "Passing is worth 0.10 points more on average, but ahead 9–6
 * ordering it up wins 9.4% more games: it stops a lone hand." Null unless
 * the score changed the verdict (ScoreReading.matters). `name` as in reasonsFor.
 */
export function scoreInsight(view: PlayerView, d: ScoredDecision, name: string | null = null): string | null {
  const m = d.match;
  if (!m?.matters) return null;
  const who = voice(view.seat, name);
  const [us, them] = m.score;
  const at = scoreText(us, them);
  const of = (a: Action) => d.values.find((v) => actionEquals(v.action, a));
  const best = of(d.best);
  const chosen = of(d.chosen);
  if (!best || !chosen || best.win === undefined || best.points === undefined) return null;
  const tail = (reason: string | null) => (reason ? `: ${reason}.` : ".");

  if (m.matters === "answer") {
    // The move the points alone would pick against the one that wins more games here.
    const routine = of(m.pointsBest);
    if (!routine || routine.win === undefined || routine.points === undefined) return null;
    const [doingBest, doingRoutine] = pairText(d.best, m.pointsBest, view, who);
    const more = routine.points - best.points;
    const games = `${at} ${doingBest} wins ${winPercent(best.win - routine.win)} more games`;
    const lead = more >= 0.03 ? `${capital(doingRoutine)} is worth ${more.toFixed(2)} points more on average, but ${games}` : `${capital(doingRoutine)} is worth about as many points, but ${games}`;
    return lead + tail(scoreReason(view, d, best, routine));
  }

  // The same best move as the points give, but not the same size of loss.
  if (actionEquals(d.best, d.chosen) || chosen.win === undefined) return null;
  const cost = winPercent(m.winLoss);
  const gave = m.pointsLoss.toFixed(2);
  const reason = scoreReason(view, d, best, chosen);
  if (d.loss < m.pointsLoss) {
    if (m.point < m.rate) {
      const decided = us > them ? "the game is all but won" : "the game is all but lost";
      return `${capital(at)} ${decided}: the ${gave} points given up cost only ${cost} of win chance.`;
    }
    // No reason here: what makes the best move win more games would argue against the "only".
    return `${capital(at)} the ${gave} points given up cost only ${cost} of win chance.`;
  }
  const [doingBest, doingChosen] = pairText(d.best, d.chosen, view, who);
  const hand = us + 1 >= target(view) && them + 1 >= target(view) ? "this hand decides the game: " : "";
  if (m.pointsLoss < 0.03) return `${capital(at)} ${hand}${doingBest} wins ${cost} more games than ${doingChosen}, though the two are worth about as many points` + tail(reason);
  return `${capital(at)} ${hand}the ${gave} points given up cost ${cost} of win chance` + tail(reason);
}

const target = (view: PlayerView) => view.rules.pointsToWin;
