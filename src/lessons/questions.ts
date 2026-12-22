import { knownVoids } from "../ai/sampler";
import { type Card, RANKS, SUITS, cardEquals, effectiveSuit, isLeftBower, sameColorSuit } from "../engine/cards";
import { SEATS } from "../engine/hand";
import { shuffle } from "../engine/rng";
import type { PlayerView } from "../engine/view";
import { TRUMP_IN_ALL } from "../puzzles/count";
import { couldHold, hiddenCards, others, playsOf } from "./known";
import { suitCards } from "./suitCards";
import type { Ask, Asked, Fact, Lesson, Level, Option, PlayRef } from "./types";

/**
 * The questions there are to ask about a hand, seen from one seat. Everything here starts from a
 * PlayerView, so neither an answer nor the choice of what to ask can depend on a hidden card.
 */

/** The answers a question can have, to see to it that none is right too often. Cards below the queen are taken together. */
export type Answer = "yes" | "no" | "you" | "left" | "partner" | "right" | "nobody" | "down" | "A" | "K" | "Q" | "low" | "any";

/** A question that has a certain answer. Its options are drawn only when it is the one asked. */
export interface Draft {
  readonly lesson: Lesson;
  readonly ask: Ask;
  readonly answer: Answer;
  readonly proof: Asked["proof"];
  readonly build: (rng: () => number) => Pick<Asked, "options" | "right">;
}

const SEAT_ANSWERS = ["you", "left", "partner", "right"] as const;
const YES_NO: readonly Option[] = [{ type: "yes" }, { type: "no" }];
const fixed = (options: readonly Option[], right: number) => () => ({ options, right });
const yesNo = (yes: boolean) => fixed(YES_NO, yes ? 0 : 1);
const holds = (cards: readonly Card[], card: Card) => cards.some((c) => cardEquals(c, card));

function cardOptions(right: Card, wrong: readonly Card[], rng: () => number): Pick<Asked, "options" | "right"> {
  const cards = shuffle([right, ...wrong], rng);
  return { options: cards.map((card) => ({ type: "card", card })), right: cards.indexOf(right) };
}

export function draftsOf(view: PlayerView, lesson: Lesson, level: Level): Draft[] {
  // A player whose partner went alone has no hand to play, and a hand nobody called has no tricks.
  if (view.trump === null || view.sittingOut === view.seat) return [];
  if (lesson === "count") return countDrafts(view);
  if (lesson === "suits") return suitDrafts(view, level);
  return lesson === "boss" ? bossDrafts(view, level) : turnedDrafts(view, level);
}

/** Trump left: what puzzles/count.ts asks, of any hand and not only of one the player called. */
function countDrafts(view: PlayerView): Draft[] {
  const trump = view.trump!;
  const isTrump = (c: Card) => effectiveSuit(c, trump) === trump;
  const plays = playsOf(view).filter((p) => isTrump(p.card));
  const mine = view.hand.filter(isTrump);
  const out = hiddenCards(view).filter(isTrump);
  // None thrown away by the player or left lying: then seven is the whole sum.
  if (plays.length + mine.length + out.length !== TRUMP_IN_ALL) return [];
  const left = others(view).some((s) => couldHold(view, s, trump));
  // Out of play for certain, or with a partner who sits out: true, but harder to put.
  if (!left && out.length > 0) return [];
  const facts: Fact[] = mine.length > 0 ? [{ type: "yourCards", cards: mine }] : [];
  return [{ lesson: "count", ask: { type: "trumpLeft" }, answer: left ? "yes" : "no", proof: { plays, facts }, build: yesNo(left) }];
}

function suitDrafts(view: PlayerView, level: Level): Draft[] {
  const trump = view.trump!;
  const plays = playsOf(view);
  const leads = view.tricks.map((t, trick): PlayRef => ({ trick, ...t.plays[0]! }));
  const voids = knownVoids(view);
  const active = others(view);
  const drafts: Draft[] = [];
  for (const suit of SUITS) {
    if (suit === trump) continue;
    const started = leads.filter((p) => effectiveSuit(p.card, trump) === suit);

    const lead = started[0];
    // A trick that the left bower started looks like one of the suit printed on it: for those who know better.
    const looksLed = leads.some((p) => p.card.suit === suit && isLeftBower(p.card, trump));
    // Harder: "no" when cards of the suit have been seen all the same, "yes" when it was not just now.
    const hard = lead ? started.at(-1)!.trick < view.tricks.length - 1 : plays.some((p) => effectiveSuit(p.card, trump) === suit);
    if ((lead || !looksLed || level === 3) && (level < 3 || hard)) {
      drafts.push({ lesson: "suits", ask: { type: "ledYet", suit }, answer: lead ? "yes" : "no", proof: { plays: lead ? [lead] : leads, facts: [] }, build: yesNo(!!lead) });
    }

    const out = active.filter((s) => voids[s]!.has(suit));
    // Two are out, or one is known to be by counting alone: not a question with one plain answer.
    if (out.length > 1 || active.some((s) => !out.includes(s) && !couldHold(view, s, suit))) continue;
    const seat = out[0];
    // Who is out of a suit nobody has started a trick with is hardly a question.
    if (seat === undefined && !lead && (level > 1 || looksLed)) continue;
    const inTrick = (p: PlayRef) => started.some((s) => s.trick === p.trick);
    // Every time they did not follow, the plainest first in line for the explanation.
    const missed = plays.filter((p) => p.seat === seat && inTrick(p) && effectiveSuit(p.card, trump) !== suit);
    const shown = missed.filter((p) => !isLeftBower(p.card, trump) || p.card.suit !== suit);
    if (seat !== undefined && shown.length === 0 && level < 3) continue;
    const show = (shown[0] ?? missed[0])!;
    const proof: PlayRef[] =
      seat !== undefined ? [started.find((s) => s.trick === show.trick)!, show] : lead ? plays.filter((p) => inTrick(p) && p.seat !== view.seat) : leads;
    const options: Option[] = [...active.map((s): Option => ({ type: "seat", seat: s })), { type: "nobody" }];
    drafts.push({
      lesson: "suits",
      ask: { type: "whoIsOut", suit },
      answer: seat === undefined ? "nobody" : SEAT_ANSWERS[seat],
      proof: { plays: proof, facts: [] },
      build: fixed(options, seat === undefined ? options.length - 1 : active.indexOf(seat)),
    });
  }
  return drafts;
}

function bossDrafts(view: PlayerView, level: Level): Draft[] {
  const trump = view.trump!;
  const plays = playsOf(view);
  const hidden = hiddenCards(view);
  const drafts: Draft[] = [];
  for (const suit of SUITS) {
    // The suit that has lent its jack to trump comes later.
    if (suit === trump || (level === 1 && suit === sameColorSuit(trump))) continue;
    const all = suitCards(suit, trump);
    const played = plays.filter((p) => holds(all, p.card));
    if (played.length === 0) continue;
    const best = all.findIndex((c) => holds(view.hand, c) || holds(hidden, c));
    const card = all[best];
    if (!card) continue;
    const yours = holds(view.hand, card);
    // Nobody playing could have it: for certain out of play, but only by a harder kind of thinking.
    if (!yours && !others(view).some((s) => couldHold(view, s, suit))) continue;
    const higher = all.slice(0, best);
    const facts: Fact[] = [];
    if (view.discarded && holds(higher, view.discarded)) facts.push({ type: "yourDiscard", card: view.discarded });
    if (!view.pickedUp && holds(higher, view.upcard)) facts.push({ type: "turnedDown", card: view.upcard });
    if (yours) facts.push({ type: "yourCards", cards: [card] });
    drafts.push({
      lesson: "boss",
      ask: { type: "highest", suit },
      answer: card.rank === "A" || card.rank === "K" || card.rank === "Q" ? card.rank : "low",
      // With nothing higher, what shows it is every card of the suit so far: the ace is not among them.
      proof: { plays: best === 0 ? played : played.filter((p) => holds(higher, p.card)), facts },
      build: (rng) => {
        // One that has gone, when one has, so that remembering it is what decides, or more of them: the right
        // one should not always be the second best on offer. The rest are lower, while there are any.
        const room = Math.min(all.length - 1, level === 1 ? 2 : 3);
        const lower = all.slice(best + 1);
        const most = Math.min(room, higher.length);
        const least = Math.max(Math.min(1, most), room - lower.length);
        const gone = shuffle(higher, rng).slice(0, least + Math.floor(rng() * (most - least + 1)));
        return cardOptions(card, [...gone, ...shuffle(lower, rng).slice(0, room - gone.length)], rng);
      },
    });
  }
  return drafts;
}

/** What became of the turned-up card: which seat has it, or "down". Null when it was ordered up and left lying. */
export function fateOf(view: PlayerView): Answer | null {
  if (view.pickedUp) return SEAT_ANSWERS[view.dealer];
  // Ordered up by a partner going alone: the dealer sits out, and nobody takes the card.
  return view.bids.some((b) => b.action.type === "orderUp") ? null : "down";
}

function turnedDrafts(view: PlayerView, level: Level): Draft[] {
  if (view.tricks.length < 2) return [];
  const { upcard, dealer } = view;
  const fate = fateOf(view);
  const facts: Fact[] = [{ type: "turnedUp", card: upcard }];
  if (view.pickedUp) facts.push({ type: "pickedUp", card: upcard, seat: dealer });
  else if (fate) facts.push({ type: "turnedDown", card: upcard });
  if (view.discarded && cardEquals(view.discarded, upcard)) facts.push({ type: "yourDiscard", card: upcard });
  const plays = playsOf(view).filter((p) => cardEquals(p.card, upcard));
  const drafts: Draft[] = [];

  if (fate) {
    const right: Option = view.pickedUp ? { type: "pickedUp", seat: dealer } : { type: "turnedDown" };
    drafts.push({
      lesson: "turned",
      ask: { type: "whatHappened" },
      answer: fate,
      proof: { plays, facts },
      build: (rng) => {
        // The dealer is always there to be picked, right or wrong; one of the others is not.
        const without = shuffle(SEATS.filter((s) => s !== dealer), rng)[0];
        const options: Option[] = [...SEATS.filter((s) => s !== without).map((s): Option => ({ type: "pickedUp", seat: s })), { type: "turnedDown" }];
        return { options, right: options.findIndex((o) => o.type === right.type && (o.type !== "pickedUp" || o.seat === dealer)) };
      },
    });
  }

  // Not while it lies in the player's hand to be read off. For the same reason no wrong option does.
  const free = (c: Card) => !holds(view.hand, c);
  const card = (suit: Card["suit"], rank: Card["rank"]): Card => ({ suit, rank });
  /**
   * Sets of wrong cards. In each the four options are alike, so that the right one does not stand out:
   * one of every suit and no rank twice, two suits by two ranks, or all of one suit.
   */
  const wrongSets = (): Card[][] => {
    const suits = SUITS.filter((s) => s !== upcard.suit);
    const ranks = RANKS.filter((r) => r !== upcard.rank);
    if (level === 1) return ranks.flatMap((a) => ranks.flatMap((b) => ranks.filter((c) => a !== b && a !== c && b !== c).map((c) => [card(suits[0]!, a), card(suits[1]!, b), card(suits[2]!, c)])));
    if (level === 2) return suits.flatMap((s) => ranks.map((r) => [card(upcard.suit, r), card(s, upcard.rank), card(s, r)]));
    const same = ranks.map((r) => card(upcard.suit, r));
    return same.flatMap((a, i) => same.slice(i + 1).flatMap((b, j) => same.slice(i + j + 2).map((c) => [a, b, c])));
  };
  const sets = free(upcard) ? wrongSets().filter((set) => set.every(free)) : [];
  if (sets.length > 0) {
    drafts.push({
      lesson: "turned",
      ask: { type: "whichTurned" },
      answer: "any",
      proof: { plays, facts },
      build: (rng) => cardOptions(upcard, sets[Math.floor(rng() * sets.length)]!, rng),
    });
  }
  return drafts;
}

