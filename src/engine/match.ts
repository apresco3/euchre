import { createDeck } from "./cards";
import {
  type Action,
  type HandState,
  type Rules,
  type Seat,
  type Team,
  DEFAULT_RULES,
  applyAction,
  dealHand,
  nextSeat,
} from "./hand";
import { createRng, mixSeed, shuffle } from "./rng";

export interface MatchState {
  readonly rules: Rules;
  /** Seeds every shuffle, so a match replays exactly from its seed and actions. */
  readonly seed: number;
  /** Points for team 0 (South/North) and team 1 (West/East). */
  readonly scores: readonly [number, number];
  /** Hands dealt so far, counting the one in progress (1-based). */
  readonly handNumber: number;
  readonly hand: HandState;
  /** Finished hands, oldest first. */
  readonly history: readonly HandState[];
  readonly winner: Team | null;
}

export interface NewMatchOptions {
  readonly seed: number;
  readonly rules?: Rules;
  /** Who deals the first hand. Left out, it is drawn from the seed. */
  readonly firstDealer?: Seat;
}

/** The first dealer of a match that doesn't name one: any seat, fixed by the seed. */
export function firstDealerFor(seed: number): Seat {
  return (mixSeed(seed >>> 0, 0xdea1e4) & 3) as Seat;
}

export function createMatch({ seed, rules = DEFAULT_RULES, firstDealer = firstDealerFor(seed) }: NewMatchOptions): MatchState {
  return {
    rules,
    seed: seed >>> 0,
    scores: [0, 0],
    handNumber: 1,
    hand: dealHand(deckFor(seed, 1), firstDealer, rules),
    history: [],
    winner: null,
  };
}

/** The shuffled deck for a given hand of a match. */
export function deckFor(seed: number, handNumber: number) {
  return shuffle(createDeck(), createRng(mixSeed(seed, handNumber)));
}

/** Applies an action to the current hand, adding the points when the hand ends. */
export function applyMatchAction(match: MatchState, action: Action): MatchState {
  if (match.winner !== null) throw new Error("The match is over");
  const hand = applyAction(match.hand, action);
  const result = hand.result;
  if (result === null || result.kind === "thrownIn") return { ...match, hand };

  const scores: [number, number] = [...match.scores];
  scores[result.scoringTeam] += result.points;
  const winner = scores[result.scoringTeam] >= match.rules.pointsToWin ? result.scoringTeam : null;
  return { ...match, hand, scores, winner };
}

/** Deals the next hand once the current one is done; the deal passes to the left. */
export function nextHand(match: MatchState): MatchState {
  if (match.hand.phase !== "done") throw new Error("The current hand is not finished");
  if (match.winner !== null) throw new Error("The match is over");
  const handNumber = match.handNumber + 1;
  const dealer = nextSeat(match.hand.dealer);
  return {
    ...match,
    handNumber,
    hand: dealHand(deckFor(match.seed, handNumber), dealer, match.rules),
    history: [...match.history, match.hand],
  };
}
