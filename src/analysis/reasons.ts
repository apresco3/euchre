import { type Card, type Suit, cardEquals, cardStrength, createDeck, effectiveSuit, isLeftBower, isRightBower } from "../engine/cards";
import { type Action, type Seat, SEATS, partnerOf, teamOf, trickWinner } from "../engine/hand";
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

/** Names a seat from the deciding player's side of the table. */
function namer(me: Seat) {
  return (seat: Seat) => (seat === me ? "you" : seat === partnerOf(me) ? "your partner" : SEAT_NAMES[seat]);
}

export function reasonsFor(view: PlayerView, chosen: Action, best: Action, values: readonly ActionValue[]): string[] {
  const out = view.phase === "play" ? playReasons(view, chosen, best) : view.phase === "discard" ? discardReasons(view) : bidReasons(view, chosen, best, values);
  return out.slice(0, 5);
}

function bidReasons(view: PlayerView, chosen: Action, best: Action, values: readonly ActionValue[]): string[] {
  const me = view.seat;
  const name = namer(me);
  const out: string[] = [];
  const up = cardName(view.upcard);
  const round = view.phase === "bid1" ? 1 : 2;
  const rounds = bidRounds(view.bids, view.dealer);

  if (round === 1) {
    const where = view.dealer === me ? "your hand" : view.dealer === partnerOf(me) ? "your partner's hand" : `${SEAT_NAMES[view.dealer]}'s hand, an opponent`;
    out.push(`If ordered up, the ${up} goes to ${where}`);
  } else {
    out.push(`Everyone passed on the ${up}, so ${view.upcard.suit} can't be named`);
    if (view.rules.stickTheDealer && view.dealer === me) out.push("As dealer you have to name a suit (stick the dealer)");
  }

  const passers = view.bids.filter((e, i) => rounds[i] === round && e.action.type === "pass" && e.seat !== me).map((e) => e.seat);
  if (passers.length > 0) {
    const names = passers.map(name);
    out.push(`${capital(list(names))} ${round === 2 ? "passed again" : "passed"}`);
  }

  // The hand in the suit that matters: the upcard's in round 1, the called or recommended suit in round 2.
  const call = [best, chosen].find((a) => a.type === "callTrump");
  const trump = round === 1 ? view.upcard.suit : call?.type === "callTrump" ? call.suit : null;
  if (trump) out.push(describeHand(view.hand, trump, round === 1 && view.dealer === me ? view.upcard : null));

  const bestCall = values.filter((v) => v.action.type !== "pass" && v.outcomes).sort((a, b) => b.value - a.value)[0];
  if (bestCall?.outcomes) {
    const o = bestCall.outcomes;
    const pct = (p: number) => `${Math.round(100 * p)}%`;
    out.push(`Estimate: calling ${callName(bestCall.action)} gets euchred ${pct(o.euchred)} of the time and takes all five ${pct(o.march + o.loner)}`);
  }
  return out;
}

function callName(a: Action): string {
  const alone = (a.type === "orderUp" || a.type === "callTrump") && a.alone ? " alone" : "";
  return a.type === "callTrump" ? `${a.suit}${alone}` : `it up${alone}`;
}

function describeHand(hand: readonly Card[], trump: Suit, pickup: Card | null): string {
  const trumps = hand.filter((c) => effectiveSuit(c, trump) === trump).sort((a, b) => cardStrength(b, trump, trump) - cardStrength(a, trump, trump));
  const aces = hand.filter((c) => c.rank === "A" && effectiveSuit(c, trump) !== trump).length;
  const suit = trumps.length === 1 ? trump.replace(/s$/, "") : trump;
  const held = trumps.length === 0 ? `no ${trump}` : `${trumps.length} ${suit}: ${list(trumps.map((c) => trumpName(c, trump)))}`;
  const outside = aces === 0 ? "no outside ace" : aces === 1 ? "one outside ace" : `${aces} outside aces`;
  const extra = pickup ? `, before picking up the ${cardName(pickup)}` : "";
  return `With ${trump} as trump you hold ${held}, and ${outside}${extra}`;
}

function discardReasons(view: PlayerView): string[] {
  const trump = view.trump!;
  const out: string[] = [];
  const caller = namer(view.seat)(view.maker!);
  out.push(`${capital(caller)} ordered up ${trump}${view.alone ? ", going alone" : ""}`);
  const offSuits = new Map<Suit, Card[]>();
  for (const c of view.hand) {
    const suit = effectiveSuit(c, trump);
    if (suit !== trump) offSuits.set(suit, [...(offSuits.get(suit) ?? []), c]);
  }
  const singles = [...offSuits.values()].filter((cards) => cards.length === 1 && cards[0]!.rank !== "A").map((cards) => cardName(cards[0]!));
  if (singles.length > 0) out.push(`Throwing ${list(singles)} would leave you out of that suit, able to trump it`);
  const trumps = view.hand.filter((c) => effectiveSuit(c, trump) === trump).length;
  out.push(`You hold ${trumps} trump among your six cards`);
  return out;
}

function playReasons(view: PlayerView, chosen: Action, best: Action): string[] {
  const me = view.seat;
  const name = namer(me);
  const trump = view.trump!;
  const trick = view.trick!;
  const out: string[] = [];

  const alone = view.alone ? (view.maker === me ? " and are going alone" : " and is going alone") : "";
  out.push(`${capital(name(view.maker!))} called ${trump}${alone}`);

  if (view.tricks.length > 0) {
    const mine = view.tricks.filter((t) => t.winner !== null && teamOf(t.winner) === teamOf(me)).length;
    out.push(`Your side has ${mine} trick${mine === 1 ? "" : "s"}, theirs ${view.tricks.length - mine}`);
  }

  if (trick.plays.length > 0) {
    const winner = trickWinner(trick.plays, trump);
    const card = trick.plays.find((p) => p.seat === winner)!.card;
    const active = view.sittingOut === null ? 4 : 3;
    const last = trick.plays.length === active - 1 ? "; you play last" : "";
    out.push(`${capital(name(winner))} ${winner === me ? "are" : "is"} winning the trick with the ${cardName(card)}${last}`);
  }

  // Cards whose whereabouts the player knows: their own, those played, the upcard, their own discard.
  const played = [...view.tricks, trick].flatMap((t) => t.plays.map((p) => p.card));
  const seen = [...view.hand, ...played, ...(view.discarded ? [view.discarded] : [])];
  const upcardPlayed = played.some((c) => cardEquals(c, view.upcard));
  const dealerHoldsUpcard = view.pickedUp && view.dealer !== me && !upcardPlayed;
  const unseen = createDeck().filter((c) => !seen.some((s) => cardEquals(s, c)) && (!cardEquals(c, view.upcard) || dealerHoldsUpcard));
  const isTrump = (c: Card) => effectiveSuit(c, trump) === trump;
  const power = (c: Card) => cardStrength(c, trump, effectiveSuit(c, trump));
  const trumpOut = unseen.filter(isTrump).sort((a, b) => power(b) - power(a));

  if (trumpOut.length === 0) out.push("Every trump you can't see has been played or turned down");
  else if (trumpOut.length <= 3) out.push(`Trump still out: ${list(trumpOut.map((c) => trumpName(c, trump)))}`);
  else {
    const top = trumpOut.filter((c) => isRightBower(c, trump) || isLeftBower(c, trump)).map((c) => trumpName(c, trump));
    out.push(`${trumpOut.length} trump still out${top.length ? `, including the ${list(top)}` : ""}`);
  }
  if (dealerHoldsUpcard && isTrump(view.upcard)) out.push(`${capital(name(view.dealer))} picked up the ${cardName(view.upcard)} and hasn't played it`);

  const voids = knownVoids(view);
  for (const seat of SEATS) {
    if (seat === me || seat === view.sittingOut) continue;
    const suits = [...voids[seat]!];
    if (suits.length === 0) continue;
    const shown = suits.map((s) => (s === trump ? "trump" : s));
    out.push(`${capital(name(seat))} showed out of ${list(shown)}`);
  }

  // On lead: a card that has become the best left in its suit.
  for (const action of new Set([best, chosen])) {
    if (action.type !== "play" || trick.plays.length > 0) continue;
    const card = action.card;
    const suit = effectiveSuit(card, trump);
    const obvious = suit === trump ? isRightBower(card, trump) : card.rank === "A";
    if (obvious) continue;
    const higher = [...unseen, ...view.hand].some((c) => effectiveSuit(c, trump) === suit && power(c) > power(card));
    const text = `Your ${cardName(card)} is the highest ${suit === trump ? "trump" : suit.replace(/s$/, "")} left`;
    if (!higher && !out.includes(text)) out.push(text);
  }
  return prioritize(out);
}

/** Keeps the facts most worth reading first when there are many. */
function prioritize(facts: string[]): string[] {
  const rank = (f: string) => (f.startsWith("Your ") && f.includes("highest") ? 0 : f.includes("showed out") ? 1 : f.includes("winning the trick") ? 2 : f.includes("still out") || f.includes("Every trump") ? 3 : f.includes("picked up") ? 4 : f.includes("called") ? 5 : 6);
  return facts.map((f, i) => ({ f, i })).sort((a, b) => rank(a.f) - rank(b.f) || a.i - b.i).map((x) => x.f);
}
