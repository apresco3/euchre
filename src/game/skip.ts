import type { GameReview, Grade, HandReview } from "../analysis/analyze";
import type { BotLevel } from "../ai/search";
import { type Action, type HandState, type Seat, actionEquals, dealHand, legalActions } from "../engine/hand";
import { type MatchState, applyMatchAction, createMatch, deckFor, nextHand } from "../engine/match";
import { decodeMatch, encodeMatch } from "../engine/record";
import { matchHands, scoresBefore } from "../engine/timeline";
import { playsToScore } from "./botSeed";
import { isBotLevel } from "./save";

/**
 * Skipping hands in a game on cards you have played before ("Play these cards").
 *
 * The cards of a hand come from the match's seed and the hand's number, and the deal passes to the
 * left whatever happens, so hand 4 of the same cards is the same hand whatever the score has become.
 * The table's bots choose from what their seat can see and a seed made of the match's seed, the
 * hand's number and the number of moves so far (see botSeed.ts), and, where they play to it, the match
 * score. So while your own moves in a hand are the ones you made last time, against bots of the same
 * level (and at the same score, for bots that play to it), the rest of the hand can only go the way it
 * went: it is taken from the earlier game's record ("same"). Anywhere else (you have played
 * differently, the bots are another level, the earlier game never got this far) an Expert bot plays
 * your seat to the end of the hand ("bot").
 *
 * Nothing here is offered in a rated game, in Today's deal, at a friends' table or while the game is
 * shared live. A game with a skipped hand is practice: see main.ts for what it is kept out of.
 */

/** How the rest of a hand was played for you: as in the earlier game, or by a bot in your seat. */
export type SkipKind = "same" | "bot";

/** A hand of the game on the table that is not simply one you played: played for you, or played on from a moment of the earlier game. */
export interface Skip {
  /** The hand's number (1-based). */
  readonly hand: number;
  /**
   * The moves of the hand before this one are yours; from it on they were made for you. For "retry"
   * (see playedOn) it is the other way round: up to it the earlier game's, from it on yours. A "redo"
   * (see redoFrom) is all yours, from the deal, on another go.
   */
  readonly from: number;
  readonly how: SkipKind | "retry" | "redo";
}

/** The game these cards were last played in. */
export interface Earlier {
  /** The bots it was played against. */
  readonly level: BotLevel;
  /** The whole game, finished. */
  readonly match: MatchState;
  /** Your worst grade in each hand, where a review of the game had one when these cards were dealt again. */
  readonly grades?: readonly (Grade | null)[];
}

/** What a game on the same cards knows about the one before it, and which of its own hands were skipped. */
export interface SameCards {
  readonly seed: number;
  readonly firstDealer: Seat;
  /** Null when the earlier game wasn't yours to repeat (a shared game, one played with friends). */
  readonly earlier: Earlier | null;
  readonly skipped: readonly Skip[];
}

/** The start of a game on `earlier`'s cards. */
export function sameCards(match: Pick<MatchState, "seed">, firstDealer: Seat, earlier: Earlier | null): SameCards {
  return { seed: match.seed, firstDealer, earlier, skipped: [] };
}

/** Whether `same` is about this match: the same shuffles and the same first dealer. */
export function sameMatch(same: SameCards | null, match: MatchState): same is SameCards {
  return same !== null && same.seed === match.seed && same.firstDealer === matchHands(match)[0]!.dealer;
}

/**
 * The rest of the hand on the table as the earlier game played it, when that is how it must go again:
 * the earlier game finished this hand, against bots of this level, every move so far is the one made
 * then, and the score is what it was if the bots play to it. Null otherwise.
 */
export function restAsBefore(same: SameCards | null, match: MatchState, level: BotLevel): Action[] | null {
  if (!sameMatch(same, match) || !same.earlier || same.earlier.level !== level) return null;
  const hand = match.hand;
  if (match.winner !== null || hand.phase === "done") return null;
  const before = matchHands(same.earlier.match)[match.handNumber - 1];
  if (!before || before.phase !== "done" || before.dealer !== hand.dealer || before.log.length <= hand.log.length) return null;
  if (!hand.log.every((e, i) => actionEquals(e.action, before.log[i]!.action))) return null;
  if (playsToScore(level, match.rules)) {
    const then = scoresBefore(same.earlier.match, match.handNumber);
    if (then[0] !== match.scores[0] || then[1] !== match.scores[1]) return null;
  }
  return before.log.slice(hand.log.length).map((e) => e.action);
}

/** Which way the hand on the table would be skipped; null when the match is none that can be. */
export function skipKind(same: SameCards | null, match: MatchState, level: BotLevel): SkipKind | null {
  if (!sameMatch(same, match) || match.winner !== null || match.hand.phase === "done") return null;
  return restAsBefore(same, match, level) ? "same" : "bot";
}

/** The match with the hand on the table as it was dealt: where "Play it instead" goes back to. */
export function handRestart(match: MatchState, scores: readonly [number, number]): MatchState {
  return { ...match, scores, winner: null, hand: dealHand(deckFor(match.seed, match.handNumber, match.key), match.hand.dealer, match.rules) };
}

/** The hand "Redo" goes back to: the one on the table once `you` have moved in it, else the one before. Null when there is none. */
export function redoHand(match: MatchState, you: Seat = 0): number | null {
  if (match.winner !== null || match.hand.phase === "done") return null;
  const n = match.hand.log.some((e) => e.seat === you) ? match.handNumber : match.handNumber - 1;
  return n >= 1 ? n : null;
}

/** The game gone back to the deal of that hand, with the score it had then; what followed is forgotten. */
export function redoFrom(same: SameCards, match: MatchState): { match: MatchState; same: SameCards } | null {
  const n = redoHand(match);
  if (n === null) return null;
  const history = match.history.slice(0, n - 1);
  const scores: [number, number] = [0, 0];
  for (const { result } of history) if (result?.kind === "played") scores[result.scoringTeam] += result.points;
  const dealer = matchHands(match)[n - 1]!.dealer;
  return {
    match: { ...match, handNumber: n, history, scores, winner: null, hand: dealHand(deckFor(match.seed, n, match.key), dealer, match.rules) },
    same: withSkip({ ...same, skipped: same.skipped.filter((s) => s.hand < n) }, { hand: n, from: 0, how: "redo" }),
  };
}

/** `same` with a hand marked as skipped (once: a hand skipped again after "Play it instead" keeps the later mark). */
export function withSkip(same: SameCards, skip: Skip): SameCards {
  return { ...same, skipped: [...same.skipped.filter((s) => s.hand !== skip.hand), skip].sort((a, b) => a.hand - b.hand) };
}

/** The hands of the earlier game a new game on its cards can start from: every one it dealt. */
export function startableHands(earlier: Earlier): number {
  return matchHands(earlier.match).length;
}

/**
 * A game on the earlier game's cards that starts at hand `from`: the hands before it are taken as
 * they went then (and marked skipped). Null when `from` is no hand of the earlier game.
 */
export function startFrom(earlier: Earlier, from: number): { match: MatchState; same: SameCards } | null {
  const before = matchHands(earlier.match);
  const firstDealer = before[0]!.dealer;
  let match = createMatch({ seed: earlier.match.seed, rules: earlier.match.rules, firstDealer, key: earlier.match.key });
  let same = sameCards(match, firstDealer, earlier);
  if (!Number.isInteger(from) || from < 1 || from > before.length) return null;
  for (let n = 1; n < from; n++) {
    for (const { action } of before[n - 1]!.log) match = applyMatchAction(match, action);
    if (match.winner !== null || match.hand.phase !== "done") return null;
    same = withSkip(same, { hand: n, from: 0, how: "same" });
    match = nextHand(match);
  }
  return { match, same };
}

/**
 * The game carried on from a playout ("Play it out from here", then "Carry on the game"): the hands
 * before it as they went, hand `handNumber` as it was played out from move `step` to `end`, and the
 * next hand dealt. Null when there is no next hand, because the playout ended the match, and when
 * `end` isn't a finished hand of these cards.
 */
export function playedOn(earlier: Earlier, handNumber: number, step: number, end: HandState): { match: MatchState; same: SameCards } | null {
  const start = startFrom(earlier, handNumber);
  if (!start) return null;
  let match = start.match;
  for (const { action } of end.log) {
    const legal = match.hand.phase === "done" ? null : legalMatch(match.hand, action);
    if (!legal) return null;
    match = applyMatchAction(match, legal);
  }
  if (match.hand.phase !== "done" || match.winner !== null) return null;
  return { match: nextHand(match), same: withSkip(start.same, { hand: handNumber, from: step, how: "retry" }) };
}

/** One hand of the earlier game, for the list a later start is picked from. */
export interface EarlierHand {
  readonly hand: number;
  /** The score when it was dealt: your side, then theirs. */
  readonly scores: readonly [number, number];
  readonly end: HandState;
  /** Your worst grade in it, when a review had one. */
  readonly grade: Grade | null;
}

export function earlierHands(earlier: Earlier): EarlierHand[] {
  let scores: [number, number] = [0, 0];
  return matchHands(earlier.match).map((end, i) => {
    const row = { hand: i + 1, scores, end, grade: earlier.grades?.[i] ?? null };
    const r = end.result;
    if (r?.kind === "played") {
      scores = [...scores];
      scores[r.scoringTeam] += r.points;
    }
    return row;
  });
}

const WORST: readonly Grade[] = ["blunder", "mistake", "inaccuracy"];

/** Your worst grade in each hand of a review (an Inaccuracy or worse; null for a hand with none, or one not yet reviewed). */
export function worstGrades(review: GameReview | null, hands: number): (Grade | null)[] {
  return Array.from({ length: hands }, (_, i) => {
    const hand = review?.hands.find((h) => h.handNumber === i + 1);
    return WORST.find((g) => hand?.decisions.some((d) => d.grade === g)) ?? null;
  });
}

/**
 * A review with the moves that were made for you taken out of your decisions: they are not graded as
 * yours, and nothing counted from the review (accuracy, the grade counts, points given up) includes
 * them. Each such hand is marked `skipped`. `summarize` is the analysis's own (analysis/analyze.ts),
 * passed in so this file doesn't pull the analysis into the first download.
 */
export function withoutSkipped(review: GameReview, skipped: readonly Skip[], summarize: (seat: Seat, hands: HandReview[]) => GameReview): GameReview {
  if (skipped.length === 0) return review;
  const hands = review.hands.map((hand): HandReview => {
    const skip = skipped.find((s) => s.hand === hand.handNumber);
    if (!skip) return hand;
    const decisions = hand.decisions.filter((d) => (skip.how === "retry" || skip.how === "redo" ? d.step >= skip.from : d.step < skip.from));
    return { ...hand, decisions, pointsLost: decisions.reduce((n, d) => n + d.loss, 0), skipped: { from: skip.from, how: skip.how } };
  });
  return { ...summarize(review.seat, hands), ...(review.pending ? { pending: true } : {}) };
}

// What follows reads and writes the device's storage.

const KEY = "euchre.sameCards";
const VERSION = 1;
const GRADES: readonly string[] = ["great", "best", "good", "inaccuracy", "mistake", "blunder", "forced"];

interface Stored {
  readonly v: number;
  readonly seed: number;
  readonly firstDealer: Seat;
  readonly earlier: { readonly level: BotLevel; readonly code: string; readonly grades?: readonly (Grade | null)[] } | null;
  readonly skipped: readonly Skip[];
}

export function serializeSameCards(same: SameCards): string {
  const e = same.earlier;
  const stored: Stored = {
    v: VERSION,
    seed: same.seed,
    firstDealer: same.firstDealer,
    earlier: e && { level: e.level, code: encodeMatch(e.match), ...(e.grades ? { grades: e.grades } : {}) },
    skipped: same.skipped,
  };
  return JSON.stringify(stored);
}

/** Reads serializeSameCards's text back; null unless every part of it checks out. */
export function deserializeSameCards(text: string | null): SameCards | null {
  try {
    const raw = JSON.parse(text ?? "null") as Partial<Stored> | null;
    if (!raw || raw.v !== VERSION || !Number.isInteger(raw.seed) || ![0, 1, 2, 3].includes(raw.firstDealer as number) || !Array.isArray(raw.skipped)) return null;
    const skipped: Skip[] = [];
    for (const s of raw.skipped as Partial<Skip>[]) {
      if (!s || !Number.isInteger(s.hand) || s.hand! < 1 || !Number.isInteger(s.from) || s.from! < 0 || (s.how !== "same" && s.how !== "bot" && s.how !== "retry" && s.how !== "redo")) return null;
      skipped.push({ hand: s.hand!, from: s.from!, how: s.how });
    }
    let earlier: Earlier | null = null;
    const e = raw.earlier;
    if (e) {
      if (typeof e.code !== "string" || !isBotLevel(e.level)) return null;
      const match = decodeMatch(e.code);
      if (match.seed !== raw.seed! >>> 0 || matchHands(match)[0]!.dealer !== raw.firstDealer) return null;
      const grades = Array.isArray(e.grades) ? e.grades.map((g) => (typeof g === "string" && GRADES.includes(g) ? (g as Grade) : null)) : undefined;
      earlier = { level: e.level, match, ...(grades ? { grades } : {}) };
    }
    return { seed: raw.seed! >>> 0, firstDealer: raw.firstDealer!, earlier, skipped };
  } catch {
    return null;
  }
}

/** Kept beside the match in progress (see save.ts), so a reload part-way still knows the earlier game and what was skipped. */
export function saveSameCards(same: SameCards | null): void {
  try {
    if (same) localStorage.setItem(KEY, serializeSameCards(same));
    else localStorage.removeItem(KEY);
  } catch {
    // Storage unavailable, or a game that can't be packed: the match goes on without the earlier one.
  }
}

/** What is kept about `match`, if it is the game on the same cards that was last started here. */
export function loadSameCards(match: MatchState): SameCards | null {
  try {
    const same = deserializeSameCards(localStorage.getItem(KEY));
    return sameMatch(same, match) ? same : null;
  } catch {
    return null;
  }
}

/** A move the rest of a hand may be played with: the one given, as the hand's own rules spell it. */
export function legalMatch(hand: HandState, action: Action): Action | null {
  return legalActions(hand).find((a) => actionEquals(a, action)) ?? null;
}
