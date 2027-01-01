import { type Card, type Suit, cardEquals, cardStrength, effectiveSuit, isLeftBower, isRightBower, sameColorSuit } from "../engine/cards";
import { type Action, actionEquals, partnerOf, teamOf, trickWinner } from "../engine/hand";
import type { PlayerView } from "../engine/view";
import { bestDiscard, handValue } from "../ai/heuristic";
import { knownVoids } from "../ai/sampler";
import type { ActionValue, Outcomes } from "../ai/search";
import { drawsPartner, marchShares, mayHold, opponentsOf, partnersCard, singletons, sweptShares, turnedDown, unseenCards } from "../analysis/reasons";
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
  if (better.type === "play") return worse.type === "play" ? playReason(view, worse.card, better.card, values) : null;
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

const times = (n: number): string => `${number(n)} ${n === 1 ? "time" : "times"}`;
const power = (c: Card, trump: Suit) => cardStrength(c, trump, effectiveSuit(c, trump));

/** "You need both of the last two tricks. ", when that is how it stands; said as an opening. */
function needText(view: PlayerView): string {
  const done = view.tricks.length;
  const mine = view.tricks.filter((t) => t.winner !== null && teamOf(t.winner) === teamOf(view.seat)).length;
  if (mine >= 3 || done - mine !== 2) return "";
  return done === 4 ? "You need this last trick. " : done === 3 ? "You need both of the last two tricks. " : "You need all three tricks left. ";
}

function playReason(view: PlayerView, worse: Card, better: Card, values: readonly ActionValue[]): string | null {
  const me = view.seat;
  const trump = view.trump!;
  const trick = view.trick!;
  const partner = partnerOf(me);
  const isTrump = (c: Card) => effectiveSuit(c, trump) === trump;
  const pow = (c: Card) => power(c, trump);
  const name = (c: Card) => trumpName(c, trump);
  const voids = knownVoids(view);
  const opponents = opponentsOf(view);
  const unseen = unseenCards(view);
  /** Nothing of its suit that could still turn up beats it. */
  const boss = (c: Card) => ![...unseen, ...view.hand].some((x) => effectiveSuit(x, trump) === effectiveSuit(c, trump) && pow(x) > pow(c));
  const trumpOut = unseen.filter(isTrump).sort((a, b) => pow(b) - pow(a));
  /** Those an opponent could have: the only ones to fear, or to pull out. */
  const against = trumpOut.filter((c) => opponents.some((s) => mayHold(view, s, c)));
  /** The card Partner is known to have. Where it beats a card led, that isn't "nothing", nor the others the "only" ones. */
  const partners = partnersCard(view);
  const need = needText(view);
  const upcardPlayed = [...view.tricks, trick].some((t) => t.plays.some((p) => cardEquals(p.card, view.upcard)));

  if (trick.plays.length === 0) {
    const ruffers = (c: Card) => (isTrump(c) ? [] : opponents.filter((s) => voids[s]!.has(effectiveSuit(c, trump)) && against.some((x) => mayHold(view, s, x))));
    const [bad, good] = [ruffers(worse), ruffers(better)];
    if (bad.length > 0 && good.length === 0) {
      return `${list(bad.map(seatName))} ${bad.length > 1 ? "are" : "is"} out of ${effectiveSuit(worse, trump)} and could trump your ${cardName(worse)}.`;
    }
    const makers = view.maker !== null && teamOf(view.maker) === teamOf(me);
    const partnerToo = drawsPartner(view);
    /** What a trump led again may cost Partner, owned up to. (Not after what you need: three sentences are enough.) */
    const cost = partnerToo ? ` It ${partnerToo === "will" ? "takes" : "may take"} one from Partner too, but getting theirs out helps more here.` : "";
    if (isTrump(better) && boss(better) && against.length > 0) {
      const holder = view.pickedUp && against.some((c) => cardEquals(c, view.upcard)) ? view.dealer : null;
      if (!isTrump(worse)) {
        if (holder !== null && against.length === 1) return `${need}${seatName(holder)} still has the ${name(view.upcard)}. Lead your ${name(better)} to pull it out, and your ${cardName(worse)} can't be trumped.`;
        if (!boss(worse)) return `${need}Your ${name(better)} can't be beaten. Lead it now to pull out their trump.${need ? "" : cost}`;
        return `${need}Lead your ${name(better)} first to pull out their trump. Then they can't use it on your ${cardName(worse)}.${need ? "" : cost}`;
      }
      const over = against.filter((c) => pow(c) > pow(worse));
      if (over.length > 0) return `${need}Your ${name(better)} can't be beaten. The ${name(worse)} can lose to the ${name(over.at(-1)!)}.`;
    }
    if (isTrump(worse) && isTrump(better) && pow(better) > pow(worse)) {
      const [low, high] = [worse, better].map((c) => against.filter((x) => pow(x) > pow(c)));
      const partnerBeats = partners !== null && pow(partners) > pow(better);
      if (partnerBeats && high!.length === 0 && low!.length > 0) return `${need}They have nothing that beats your ${name(better)}. The ${name(worse)} can lose to the ${name(low!.at(-1)!)}.`;
      if (high!.length === 1 && low!.length > 1) {
        const only = partnerBeats ? `They can only beat your ${name(better)} with the ${name(high![0]!)}.` : `Only the ${name(high![0]!)} can beat your ${name(better)}.`;
        return `${need}${only} The ${name(worse)} can also lose to the ${name(low!.at(-1)!)}.`;
      }
    }
    const over = against.find((c) => pow(c) > pow(worse));
    // Beaten only by a trump Partner has, or one out of play: no danger to lead. What it can still cost is all five tricks.
    const onlyPartners = isTrump(worse) && !over && trumpOut.some((c) => pow(c) > pow(worse));
    if (onlyPartners && marchShares(values, { type: "play", card: worse }, { type: "play", card: better })) {
      return `Your side gets the point either way. Lead the ${name(better)} instead of the ${name(worse)}, and you take all five tricks more often.`;
    }
    if (isTrump(better) && !isTrump(worse) && makers && against.length > 0) return `Your side called trump. Lead trump first, before they can use theirs on your good cards.${cost}`;
    if (isTrump(worse) && !isTrump(better) && !makers) return "They called trump, so leading trump helps them. Save yours to trump their good cards.";
    // An opening trump to a partner who ordered up is a sound lead even where another comes out ahead (ai/partnerLead.ts): no warning against it.
    // (Unless a jack was turned up: the dealer, an opponent on this lead, has the right bower then, and the warning is true.)
    const toPartner = view.maker === partner && view.pickedUp && view.upcard.rank !== "J" && view.tricks.length === 0;
    if (isTrump(worse) && !isTrump(better) && over && !toPartner) return `The ${name(over)} is still out and beats your ${name(worse)}. Leading it could lose the trick and a trump too.`;
    if (isTrump(worse) && !isTrump(better) && view.hand.filter(isTrump).length === 1 && view.hand.length > 1 && !toPartner) {
      return `The ${name(worse)} is your last trump, and ${onlyPartners ? "they have nothing that beats it" : "it wins any time you play it"}. Save it to stop their good cards.`;
    }
    if (!isTrump(better) && boss(better) && !boss(worse)) {
      const top = better.rank === "A" ? `Your ${cardName(better)}` : `Your ${cardName(better)} is the highest ${oneOf(better.suit)} left. It`;
      if (against.length === 0) return `${top} can't lose. Take that trick first.`;
      // (The higher one may be your own.)
      const higher = unseen.some((c) => effectiveSuit(c, trump) === effectiveSuit(worse, trump) && pow(c) > pow(worse) && opponents.some((s) => mayHold(view, s, c)));
      if (higher && turnedDown(view) === better.suit && opponents.includes(view.dealer)) return `${top} wins unless someone trumps it. A higher ${oneOf(effectiveSuit(worse, trump))} could beat your ${cardName(worse)}.`;
      return `${top} wins unless someone trumps it.`;
    }
    const mine = view.hand.filter(isTrump).length;
    if (isTrump(worse) && !isTrump(better) && makers && mine === 2 && partner !== view.sittingOut && !toPartner) {
      return "You have only two trump left. Keep them to win tricks later, and give Partner a chance to win this one.";
    }
    // (Neither can be said of a suit one of them is out of and can trump.)
    if (!isTrump(worse) && !isTrump(better) && good.length === 0) {
      const [a, b] = [effectiveSuit(worse, trump), effectiveSuit(better, trump)];
      const out = (suit: Suit) => unseen.filter((c) => effectiveSuit(c, trump) === suit);
      if (a !== b && boss(worse) && boss(better) && against.length > 0 && out(b).length > out(a).length) {
        return `More ${b} than ${a} are still out, so your ${cardName(better)} is less likely to be trumped.`;
      }
      const above = (c: Card) => out(effectiveSuit(c, trump)).filter((x) => pow(x) > pow(c));
      const [low, high] = [worse, better].map((c) => above(c).filter((x) => opponents.some((s) => mayHold(view, s, x))).length);
      if (above(better).length > 0 && high! < low!) return `Fewer cards can beat your ${cardName(better)} than your ${cardName(worse)}.`;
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
  const beaters = (card: Card) => unseen.filter((c) => cardStrength(c, trump, led) > cardStrength(card, trump, led) && toCome.some((s) => mayHold(view, s, c)));

  /** The better card takes the trick and so, for now, does `standing`: what an opponent still to play can do about each. */
  const overtaken = (standing: Card, label: string): string | null => {
    const [risk, riskBest] = [beaters(standing), beaters(better)];
    const extra = risk.filter((c) => !riskBest.some((b) => cardEquals(b, c)));
    if (toCome.length === 0 || extra.length === 0) return null;
    const known = view.pickedUp && !upcardPlayed && toCome.includes(view.dealer) && extra.some((c) => cardEquals(c, view.upcard));
    const danger = known
      ? `${seatName(view.dealer)} has the ${name(view.upcard)} and can beat ${label}.`
      : `${list(toCome.map(seatName))} still ${toCome.length === 1 ? "has" : "have"} to play and could beat ${label}.`;
    // Another may beat it too, but be with Partner or with someone who has played to this trick: then these aren't the "only" ones, nor is it "nothing".
    const others = unseen.some((c) => cardStrength(c, trump, led) > cardStrength(better, trump, led) && !riskBest.some((b) => cardEquals(b, c)));
    const safe =
      riskBest.length === 0
        ? others
          ? `They can't beat the ${name(better)} now.`
          : `Nothing can beat the ${name(better)}.`
        : !isTrump(better) && riskBest.every(isTrump)
          ? `Only a trump can beat the ${name(better)}.`
          : riskBest.length === 1
            ? others
              ? `Now they can only beat the ${name(better)} with the ${name(riskBest[0]!)}.`
              : `Only the ${name(riskBest[0]!)} can beat the ${name(better)}.`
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
      return null;
    }
  } else {
    if (!worseWins && betterWins) return last ? `${need}The ${name(better)} wins this trick, and nobody plays after you.` : `${need}The ${name(better)} beats everything on the table. The ${name(worse)} can't win this trick.`;
    if (worseWins && !betterWins) {
      if (isTrump(worse) && boss(worse) && partnerToCome && !isTrump(trick.plays[0]!.card)) return `The ${name(worse)} wins any time you play it. Save it, and let Partner try to win this trick.`;
      const swept = sweptShares(values, { type: "play", card: worse }, { type: "play", card: better });
      if (swept) {
        const risk = beaters(worse).length > 0 ? `${list(toCome.map(seatName))} could still beat the ${name(worse)}. ` : "";
        const [often, still] = swept.map((share) => Math.round(10 * share)) as [number, number];
        return `${risk}Play ${risk ? "it" : `the ${cardName(worse)}`} now and they take all five tricks about ${times(often)} in ten. Save it and they ${still === 0 ? "almost never do" : `do about ${times(still)} in ten`}.`;
      }
      return `Winning this trick costs you the ${name(worse)}. It is worth more later in the hand.`;
    }
  }
  if (worseWins && betterWins && !last) {
    const risk = overtaken(worse, `the ${name(worse)}`);
    if (risk) return risk;
  }
  if (worseWins && betterWins && pow(worse) > pow(better)) {
    if (last) return `You play last, so the ${name(better)} is enough to win. Save the ${name(worse)}.`;
    const save = isTrump(worse) && boss(worse) ? `Save the ${name(worse)}. It wins any time you play it.` : `Save the ${name(worse)} for later.`;
    const risk = beaters(better);
    if (risk.length === 1 && toCome.length === 1 && !(view.pickedUp && cardEquals(risk[0]!, view.upcard))) {
      // A trump can only come from somebody who has none of the suit led.
      const only = isTrump(risk[0]!) && led !== trump && !voids[toCome[0]!]!.has(led) ? `, and only with no ${led}` : "";
      return `${seatName(toCome[0]!)} could only beat the ${name(better)} with the ${name(risk[0]!)}${only}. ${save}`;
    }
    return `The ${name(better)} beats everything on the table too. ${save}`;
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
