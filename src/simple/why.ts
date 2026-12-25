import { type Card, type Suit, cardEquals, cardStrength, effectiveSuit, isLeftBower, isRightBower, sameColorSuit } from "../engine/cards";
import { type Action, SEATS, actionEquals, partnerOf, teamOf, trickWinner } from "../engine/hand";
import type { PlayerView } from "../engine/view";
import { bestDiscard, handValue } from "../ai/heuristic";
import { knownVoids } from "../ai/sampler";
import type { ActionValue, Outcomes } from "../ai/search";
import { singletons, turnedDown, unseenCards } from "../analysis/reasons";
import { capital, cardName, list, number, oneOf, seatName, trumpName } from "./words";

/**
 * Why one move beats another, in one or two short sentences.
 *
 * The cases and their conditions are those of the main app's review (insightFor in
 * src/analysis/reasons.ts), told in plainer words; like it, everything said rests on what the player
 * could see: their cards, the bidding, the cards played. Every sentence names the cards it is
 * about, so that it reads the same whether the worse move was made or avoided.
 */
export function why(view: PlayerView, worse: Action, better: Action, values: readonly ActionValue[]): string {
  return reason(view, worse, better, values) ?? record(worse, better, values);
}

/** The reason, or null when nothing simple tells the two moves apart. */
export function reason(view: PlayerView, worse: Action, better: Action, values: readonly ActionValue[]): string | null {
  if (actionEquals(worse, better)) return null;
  if (better.type === "play") return worse.type === "play" ? playReason(view, worse.card, better.card) : null;
  if (better.type === "discard") return worse.type === "discard" ? discardReason(view, worse.card, better.card) : null;
  return bidReason(view, worse, better, values);
}

/** Where nothing on the table tells the two apart, what came of each when the hand was played out many times: that is how the analysis knows. */
function record(worse: Action, better: Action, values: readonly ActionValue[]): string {
  const named = (a: Action) => (a.type === "play" || a.type === "discard" ? `the ${cardName(a.card)}` : a.type === "pass" ? "passing" : `${a.type === "callTrump" ? a.suit : "calling"}${a.alone ? " alone" : ""}`);
  const [bad, good] = [worse, better].map((a) => values.find((v) => actionEquals(v.action, a))?.outcomes);
  const [from, to] = [named(worse), named(better)];
  if (!bad || !good) return `Played out many times from here, ${to} did better than ${from}.`;
  const scores = (o: Outcomes) => Math.round(10 * (o.makerOne + o.march + o.loner + o.oppEuchred));
  if (scores(good) > scores(bad)) return `Played out many times from here, your side scores about ${scores(good)} times in 10 with ${to}, and ${scores(bad)} in 10 with ${from}.`;
  if (good.march + good.loner > bad.march + bad.loner + 0.05) return `Both score about as often, but with ${to} your side takes all five tricks more often.`;
  if (good.oppMarch + good.oppLoner < bad.oppMarch + bad.oppLoner - 0.05) return `With ${to}, the other side takes all five tricks less often.`;
  return `Played out many times from here, ${to} did better than ${from}.`;
}

type Call = Extract<Action, { type: "orderUp" | "callTrump" }>;
const isCall = (a: Action): a is Call => a.type === "orderUp" || a.type === "callTrump";

/** A call euchred this often is not a strong hand, even when it is the best bid (as in reasons.ts). */
export const SHAKY_CALL = 0.3;

function bidReason(view: PlayerView, worse: Action, better: Action, values: readonly ActionValue[]): string | null {
  const scored = (a: Action) => values.find((v) => actionEquals(v.action, a));
  const outcomes = (a: Action): Outcomes | undefined => scored(a)?.outcomes;
  const suitOf = (a: Call): Suit => (a.type === "callTrump" ? a.suit : view.upcard.suit);
  const [bad, good] = [outcomes(worse), outcomes(better)];
  const makes = (o: Outcomes) => o.makerOne + o.march + o.loner;
  const up = `the ${trumpName(view.upcard, view.upcard.suit)}`;
  const round1 = view.phase === "bid1";

  if (!isCall(worse) && isCall(better)) {
    const suit = suitOf(better);
    const holding = held(view, suit, false);
    const shaky = !good || (scored(better)?.value ?? 0) < 0 || good.euchred >= SHAKY_CALL;
    if (!shaky) {
      const help = round1 && view.dealer === partnerOf(view.seat) && !better.alone ? `, and Partner gets ${up}` : "";
      if (better.alone) return `${capital(suit)} gives you ${holding}. That is strong enough to go alone, for 4 points if you take all five tricks.`;
      return `${capital(suit)} gives you ${holding}${help}. That is ${help ? "" : "strong "}enough to call.`;
    }
    if (bad) {
      const theyCall = bad.oppEuchred + bad.oppOne + bad.oppMarch + bad.oppLoner;
      const theyMake = bad.oppOne + bad.oppMarch + bad.oppLoner;
      if (theyCall > 0.4 && theyMake > 0.3) return `Your hand is not strong, but if you pass, the other side ${theyCall > 0.5 ? "will probably" : "may well"} call and score. It is better to call it yourself.`;
    }
    return good && makes(good) > 0.5 ? `Your hand is not strong, but ${suit} will make it more often than not. That is better than passing.` : null;
  }

  if (isCall(worse) && !isCall(better)) {
    const suit = suitOf(worse);
    const give = round1 && teamOf(view.dealer) !== teamOf(view.seat) ? `, and ${seatName(view.dealer)} picks up ${up}` : "";
    if (!bad || bad.euchred < SHAKY_CALL) return null;
    return `${capital(suit)} gives you ${held(view, suit)}${give}. That ${bad.euchred > 0.5 ? "usually gets euchred" : "gets euchred too often"}.`;
  }

  if (!isCall(worse) || !isCall(better)) return null;
  const [from, to] = [suitOf(worse), suitOf(better)];
  if (from === to) {
    if (worse.alone && !better.alone) return "You need Partner's help with this hand. Alone, it doesn't take all five tricks often enough.";
    if (!worse.alone && better.alone && good && good.loner >= 0.2) return "This hand is strong enough to go alone. Take all five tricks alone and you get 4 points instead of 2.";
    return null;
  }
  const strength = (suit: Suit) => handValue(view.hand, suit);
  if (strength(to) > strength(from) + 0.4) return `${capital(to)} is your better suit. It gives you ${held(view, to, false)}. ${capital(from)} gives you ${held(view, from, false)}.`;
  // "Next" and "reverse next" without their names: what the dealer's side passing says about the jacks.
  const down = view.upcard.suit;
  const colour = (suit: Suit) => (suit === "hearts" || suit === "diamonds" ? "red" : "black");
  const across = teamOf(view.seat) === teamOf(view.dealer);
  if (to === sameColorSuit(down) && !across) return `${seatName(view.dealer)} turned down ${down}, so the other side probably has no ${colour(down)} jacks. That makes ${to} the safer call.`;
  if (across && view.seat !== view.dealer && from === sameColorSuit(down)) return `Partner turned down ${down}, so Partner probably has no ${colour(down)} jacks. Partner is more likely to help you in ${to}.`;
  return null;
}

/**
 * What the hand would be with `trump` as trump: "the right bower, two more trump and an ace". Having no
 * ace is said only where that counts against the hand (`missing`).
 */
export function held(view: Pick<PlayerView, "hand" | "phase" | "dealer" | "seat" | "upcard">, trump: Suit, missing = true): string {
  let hand = [...view.hand];
  // The dealer who picks it up has the card, and has thrown one away.
  if (view.phase === "bid1" && view.dealer === view.seat) {
    hand = [...hand, view.upcard];
    const out = bestDiscard(hand, trump);
    hand = hand.filter((c) => !cardEquals(c, out));
  }
  const trumps = hand.filter((c) => effectiveSuit(c, trump) === trump);
  const [right, left] = [trumps.some((c) => isRightBower(c, trump)), trumps.some((c) => isLeftBower(c, trump))];
  const rest = trumps.length - Number(right) - Number(left);
  const parts: string[] = [];
  if (right && left) parts.push("both bowers");
  else if (right) parts.push("the right bower");
  else if (left) parts.push("the left bower");
  if (rest > 0) parts.push(`${number(rest)} ${parts.length ? "more " : ""}trump`);
  if (trumps.length === 0) parts.push("no trump");
  const aces = hand.filter((c) => c.rank === "A" && effectiveSuit(c, trump) !== trump).length;
  if (aces > 0) parts.push(aces === 1 ? "an ace" : `${number(aces)} aces`);
  else if (missing || trumps.length === 0) parts.push(trumps.length === 0 ? "no aces" : "no other aces");
  return list(parts);
}

function discardReason(view: PlayerView, worse: Card, better: Card): string | null {
  const trump = view.trump!;
  const isTrump = (c: Card) => effectiveSuit(c, trump) === trump;
  if (isTrump(worse) && !isTrump(better)) return `Keep all your trump. The ${cardName(better)} is the card to throw away.`;
  if (worse.rank === "A" && better.rank !== "A") return `Keep the ace. It often takes a trick, and the ${cardName(better)} hardly ever will.`;
  const single = (c: Card) => singletons(view.hand, trump).some((s) => cardEquals(s, c));
  if (single(better) && !single(worse) && better.rank !== "A") {
    const suit = effectiveSuit(better, trump);
    return `The ${cardName(better)} is your only ${oneOf(suit)}. Throw it away and you can trump ${suit}.`;
  }
  if (effectiveSuit(worse, trump) === effectiveSuit(better, trump) && power(better, trump) < power(worse, trump)) return `Keep the higher card of the two.`;
  return null;
}

const power = (c: Card, trump: Suit) => cardStrength(c, trump, effectiveSuit(c, trump));

/** "You need both of the last two tricks. ", when that is how it stands; said as an opening. */
function needText(view: PlayerView): string {
  const done = view.tricks.length;
  const mine = view.tricks.filter((t) => t.winner !== null && teamOf(t.winner) === teamOf(view.seat)).length;
  if (mine >= 3 || done - mine !== 2) return "";
  return done === 4 ? "You need this last trick. " : done === 3 ? "You need both of the last two tricks. " : "You need all three tricks left. ";
}

function playReason(view: PlayerView, worse: Card, better: Card): string | null {
  const me = view.seat;
  const trump = view.trump!;
  const trick = view.trick!;
  const partner = partnerOf(me);
  const isTrump = (c: Card) => effectiveSuit(c, trump) === trump;
  const pow = (c: Card) => power(c, trump);
  const name = (c: Card) => trumpName(c, trump);
  const voids = knownVoids(view);
  const opponents = SEATS.filter((s) => teamOf(s) !== teamOf(me) && s !== view.sittingOut);
  const unseen = unseenCards(view);
  /** Nothing of its suit that could still turn up beats it. */
  const boss = (c: Card) => ![...unseen, ...view.hand].some((x) => effectiveSuit(x, trump) === effectiveSuit(c, trump) && pow(x) > pow(c));
  const trumpOut = unseen.filter(isTrump).sort((a, b) => pow(b) - pow(a));
  const need = needText(view);
  const upcardPlayed = [...view.tricks, trick].some((t) => t.plays.some((p) => cardEquals(p.card, view.upcard)));

  if (trick.plays.length === 0) {
    const ruffers = (c: Card) => (isTrump(c) ? [] : opponents.filter((s) => voids[s]!.has(effectiveSuit(c, trump)) && !voids[s]!.has(trump)));
    const [bad, good] = [ruffers(worse), ruffers(better)];
    if (bad.length > 0 && good.length === 0 && trumpOut.length > 0) {
      return `${list(bad.map(seatName))} ${bad.length > 1 ? "are" : "is"} out of ${effectiveSuit(worse, trump)} and could trump your ${cardName(worse)}.`;
    }
    const makers = view.maker !== null && teamOf(view.maker) === teamOf(me);
    if (isTrump(better) && boss(better) && trumpOut.length > 0 && !opponents.every((s) => voids[s]!.has(trump))) {
      const holder = view.pickedUp && isTrump(view.upcard) && !upcardPlayed && opponents.includes(view.dealer) ? view.dealer : null;
      if (!isTrump(worse)) {
        if (holder !== null && trumpOut.length === 1) return `${need}${seatName(holder)} still has the ${name(view.upcard)}. Lead your ${name(better)} to pull it out, and your ${cardName(worse)} can't be trumped.`;
        if (!boss(worse)) return `${need}Your ${name(better)} can't be beaten. Lead it now to pull out their trump.`;
        return `${need}Lead your ${name(better)} first to pull out their trump. Then they can't use it on your ${cardName(worse)}.`;
      }
      const over = trumpOut.filter((c) => pow(c) > pow(worse));
      if (over.length > 0) return `${need}Your ${name(better)} can't be beaten. The ${name(worse)} can lose to the ${name(over.at(-1)!)}.`;
    }
    if (isTrump(worse) && isTrump(better) && pow(better) > pow(worse)) {
      const [low, high] = [worse, better].map((c) => trumpOut.filter((x) => pow(x) > pow(c)));
      if (high!.length === 1 && low!.length > 1) return `${need}Only the ${name(high![0]!)} can beat your ${name(better)}. The ${name(worse)} can also lose to the ${name(low!.at(-1)!)}.`;
    }
    if (isTrump(better) && !isTrump(worse) && makers) return "Your side called trump. Lead trump first, before they can use theirs on your good cards.";
    if (isTrump(worse) && !isTrump(better) && !makers) return "They called trump, so leading trump helps them. Save yours to trump their good cards.";
    // An opening trump to a partner who ordered up is a sound lead even where another comes out ahead (ai/partnerLead.ts): no warning against it.
    // (Unless a jack was turned up: the dealer has the right bower then, and the warning is true.)
    const toPartner = view.maker === partner && view.pickedUp && view.upcard.rank !== "J" && view.tricks.length === 0;
    const over = trumpOut.filter((c) => pow(c) > pow(worse)).at(0);
    if (isTrump(worse) && !isTrump(better) && over && !toPartner) return `The ${name(over)} is still out and beats your ${name(worse)}. Leading it could lose the trick and a trump too.`;
    if (isTrump(worse) && !isTrump(better) && view.hand.filter(isTrump).length === 1 && view.hand.length > 1 && !toPartner) {
      return `The ${name(worse)} is your last trump, and it wins any time you play it. Save it to stop their good cards.`;
    }
    if (!isTrump(better) && boss(better) && !boss(worse)) {
      const top = better.rank === "A" ? `Your ${cardName(better)}` : `Your ${cardName(better)} is the highest ${oneOf(better.suit)} left. It`;
      const safe = trumpOut.length === 0 || opponents.every((s) => voids[s]!.has(trump));
      if (safe) return `${top} can't lose. Take that trick first.`;
      if (turnedDown(view) === better.suit && opponents.includes(view.dealer)) return `${top} wins unless someone trumps it. A higher ${oneOf(effectiveSuit(worse, trump))} could beat your ${cardName(worse)}.`;
      return `${top} wins unless someone trumps it.`;
    }
    const mine = view.hand.filter(isTrump).length;
    if (isTrump(worse) && !isTrump(better) && makers && mine === 2 && partner !== view.sittingOut && !toPartner) {
      return "You have only two trump left. Keep them to win tricks later, and give Partner a chance to win this one.";
    }
    if (!isTrump(worse) && !isTrump(better)) {
      const [a, b] = [effectiveSuit(worse, trump), effectiveSuit(better, trump)];
      const out = (suit: Suit) => unseen.filter((c) => effectiveSuit(c, trump) === suit);
      if (a !== b && boss(worse) && boss(better) && trumpOut.length > 0 && out(b).length > out(a).length) {
        return `More ${b} than ${a} are still out, so your ${cardName(better)} is less likely to be trumped.`;
      }
      const above = (c: Card) => out(effectiveSuit(c, trump)).filter((x) => pow(x) > pow(c)).length;
      if (above(better) > 0 && above(better) < above(worse)) return `Fewer cards can beat your ${cardName(better)} than your ${cardName(worse)}.`;
    }
    return null;
  }

  const holder = trickWinner(trick.plays, trump);
  const holding = trick.plays.find((p) => p.seat === holder)!.card;
  const wins = (c: Card) => trickWinner([...trick.plays, { seat: me, card: c }], trump) === me;
  const last = trick.plays.length === (view.sittingOut === null ? 4 : 3) - 1;
  const [worseWins, betterWins] = [wins(worse), wins(better)];
  const played = trick.plays.map((p) => p.seat);
  const toCome = opponents.filter((s) => !played.includes(s));
  const partnerToCome = partner !== view.sittingOut && !played.includes(partner);
  const led = effectiveSuit(trick.plays[0]!.card, trump);
  /** Cards still out that an opponent yet to play could hold and that would beat `card` here. */
  const beaters = (card: Card) => unseen.filter((c) => toCome.some((s) => !voids[s]!.has(effectiveSuit(c, trump))) && cardStrength(c, trump, led) > cardStrength(card, trump, led));

  /** The better card takes the trick and so, for now, does `standing`: what an opponent still to play can do about each. */
  const overtaken = (standing: Card, label: string): string | null => {
    const [risk, riskBest] = [beaters(standing), beaters(better)];
    const extra = risk.filter((c) => !riskBest.some((b) => cardEquals(b, c)));
    if (toCome.length === 0 || extra.length === 0) return null;
    const known = view.pickedUp && !upcardPlayed && toCome.includes(view.dealer) && extra.some((c) => cardEquals(c, view.upcard));
    const danger = known
      ? `${seatName(view.dealer)} has the ${name(view.upcard)} and can beat ${label}.`
      : `${list(toCome.map(seatName))} still ${toCome.length === 1 ? "has" : "have"} to play and could beat ${label}.`;
    const safe =
      riskBest.length === 0
        ? `Nothing can beat the ${name(better)}.`
        : !isTrump(better) && riskBest.every(isTrump)
          ? `Only a trump can beat the ${name(better)}.`
          : riskBest.length === 1
            ? `Only the ${name(riskBest[0]!)} can beat the ${name(better)}.`
            : isTrump(better)
              ? `Only a higher trump can beat the ${name(better)}.`
              : `The ${name(better)} is much harder to beat.`;
    return `${need}${danger} ${safe}`;
  };

  if (holder === partner) {
    if (worseWins && !betterWins) return `Partner is already winning this trick with the ${name(holding)}. Save your ${name(worse)}.`;
    if (!worseWins && betterWins) {
      const risk = overtaken(holding, `Partner's ${name(holding)}`);
      if (risk) return risk;
      const cash = view.hand.filter((c) => !cardEquals(c, better) && boss(c) && (isTrump(c) || c.rank === "A")).sort((a, b) => pow(b) - pow(a))[0];
      if (cash) return `${need}Take this trick yourself, so that you go first next and can lead your ${name(cash)}.`;
      if (beaters(holding).length > 0) return `Partner's ${name(holding)} could still be beaten. The ${name(better)} makes the trick safe.`;
      return null;
    }
  } else {
    if (!worseWins && betterWins) return last ? `${need}The ${name(better)} wins this trick, and nobody plays after you.` : `${need}The ${name(better)} beats everything on the table. The ${name(worse)} can't win this trick.`;
    if (worseWins && !betterWins) {
      if (isTrump(worse) && boss(worse) && partnerToCome && !isTrump(trick.plays[0]!.card)) return `The ${name(worse)} wins any time you play it. Save it, and let Partner try to win this trick.`;
      return `Winning this trick costs you the ${name(worse)}. It is worth more later in the hand.`;
    }
  }
  if (worseWins && betterWins && !last) {
    const risk = overtaken(worse, `the ${name(worse)}`);
    if (risk) return risk;
  }
  if (worseWins && betterWins && pow(worse) > pow(better)) {
    return last ? `You play last, so the ${name(better)} is enough to win. Save the ${name(worse)}.` : `The ${name(better)} beats everything on the table too. Save the ${name(worse)} for later.`;
  }
  if (!worseWins && !betterWins) {
    if (isTrump(worse) && !isTrump(better)) return `The ${name(worse)} can't win this trick, so don't waste a trump on it. Throw the ${cardName(better)}.`;
    if (effectiveSuit(worse, trump) === effectiveSuit(better, trump) && pow(better) < pow(worse)) return `Neither card wins this trick, so play the lower one and save the ${name(worse)}.`;
    const single = (c: Card) => singletons(view.hand, trump).some((s) => cardEquals(s, c));
    const holdsTrump = view.hand.some((c) => isTrump(c) && !cardEquals(c, better));
    const suit = effectiveSuit(better, trump);
    if (!isTrump(better) && single(better) && !single(worse) && holdsTrump && suit !== led) return `The ${cardName(better)} is your only ${oneOf(suit)}. Throw it now and you can trump ${suit} later.`;
    if (!isTrump(worse) && boss(worse) && !boss(better)) return `Save the ${cardName(worse)}. It can't win this trick, but it is the highest ${oneOf(worse.suit)} left and may win a later one.`;
  }
  return null;
}
