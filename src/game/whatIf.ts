import type { BotOptions } from "../ai/botMove";
import type { BotLevel } from "../ai/search";
import { type Action, type HandState, type Seat, actionEquals, applyAction, legalActions, teamOf } from "../engine/hand";
import type { MatchState } from "../engine/match";
import { actionChar } from "../engine/record";
import { matchHands, replayHand } from "../engine/timeline";
import { type PlayerView, observe } from "../engine/view";
import { botSearch } from "./botSeed";

/**
 * "Play it out from here": a finished hand put back to one of its moments, with the same cards in
 * every hand, and played on from there. The player makes their own seat's moves; the other seats are
 * the bots of the level the game was played at.
 *
 * What makes it worth anything is that only the player's choice changes:
 * - a bot is shown its own seat's view and nothing else (`observe`), as at the table;
 * - its move is searched with the seed the game's loop gives that move (`botSeed`: the match's seed,
 *   the hand's number, the moves the hand has had) and at the score the hand was dealt at, if that
 *   game's bots played to it. Nothing else goes in, so the same moves so far
 *   always get the same answer, and a playout in which the player repeats the game's own moves is
 *   the game's hand again, card for card, whenever that game's bots were this engine's.
 *
 * Nothing here is kept anywhere but in memory: no rating, history, badge, streak or saved game
 * knows a playout happened (`whatIf.test.ts` holds this file and its screen to that).
 */

/** Asks a bot for a move: the worker in the app, the search itself in a test. */
export type Chooser = (view: PlayerView, options: BotOptions) => Action | Promise<Action>;

/** A moment of a finished hand to play on from. */
export interface WhatIfSpot {
  /** The match's seed and the hand's number: with the moves so far, all that a bot's search is seeded from. */
  readonly seed: number;
  readonly handNumber: number;
  /** Moves the hand had had at this moment. */
  readonly step: number;
  /** The bots the game was played against. */
  readonly level: BotLevel;
  /** The player's seat. */
  readonly seat: Seat;
  /** The hand as the game played it, from the deal to its end: states[i] is the hand before its move i. */
  readonly states: readonly HandState[];
  /** The match score when the hand was dealt. */
  readonly scores: readonly [number, number];
}

/**
 * The moment `step` moves into hand `handNumber` of a match, to play on from. Null when there is
 * nothing to play out: the hand isn't finished (never offered for one still in progress), there is no
 * such hand, or the moment is the hand's end.
 */
export function whatIfSpot(match: Pick<MatchState, "seed" | "rules" | "history" | "hand">, handNumber: number, step: number, level: BotLevel, seat: Seat = 0): WhatIfSpot | null {
  const hands = matchHands(match as MatchState);
  const finished = hands[handNumber - 1];
  if (!finished || finished.phase !== "done" || finished.result === null) return null;
  if (!Number.isInteger(step) || step < 0 || step >= finished.log.length) return null;
  const scores: [number, number] = [0, 0];
  for (const before of hands.slice(0, handNumber - 1)) {
    const r = before.result;
    if (r?.kind === "played") scores[r.scoringTeam] += r.points;
  }
  return { seed: match.seed, handNumber, step, level, seat, states: replayHand(match, handNumber, finished), scores };
}

/**
 * Whether a match's hands may be played out at all just now. Today's deal is one attempt at the same
 * cards for everybody: its hands are not to be tried over while the day's counted attempt is still
 * to be finished (`today.done` false), whoever's set of them is on the table.
 */
export function playOutAllowed(matchSeed: number, today: { readonly seed: number; readonly done: boolean }): boolean {
  return matchSeed !== today.seed || today.done;
}

/** The hand as the game played it out. */
export const playedOf = (spot: WhatIfSpot): HandState => spot.states.at(-1)!;

/** One of the player's moves in a playout, with the hand as it stood before it. */
export interface BranchMove {
  readonly before: HandState;
  readonly action: Action;
}

const line = (hand: HandState): string => hand.log.map((e) => actionChar(e.action)).join("");

/** A playout under way: the hand from the spot on, as far as it has been played, and the way back. */
export class WhatIfBranch {
  /** Every position of the playout: path[0] is the spot, the last one is where it stands. */
  private path: HandState[];
  /** What a bot answered to a line of moves: the same line gets the same answer, so it is only asked once. */
  private readonly answers = new Map<string, Action>();

  constructor(
    readonly spot: WhatIfSpot,
    private readonly choose: Chooser,
  ) {
    this.path = [spot.states[spot.step]!];
  }

  /** The hand at the spot, before anything was tried. */
  get start(): HandState {
    return this.path[0]!;
  }

  /** The hand as it stands. */
  get state(): HandState {
    return this.path.at(-1)!;
  }

  get over(): boolean {
    return this.state.phase === "done";
  }

  /** Whether the player is to move. */
  get yours(): boolean {
    return !this.over && this.state.turn === this.spot.seat;
  }

  /** The player's moves so far, in order. */
  get yourMoves(): BranchMove[] {
    const moves: BranchMove[] = [];
    for (let i = 0; i + 1 < this.path.length; i++) {
      const before = this.path[i]!;
      if (before.turn === this.spot.seat) moves.push({ before, action: this.path[i + 1]!.log.at(-1)!.action });
    }
    return moves;
  }

  /** Whether there is a move of the player's to step back over (their last card, played for them, isn't one). */
  get canUndo(): boolean {
    return this.lastOwn() >= 0;
  }

  /** Whether anything has happened since the spot. */
  get moved(): boolean {
    return this.path.length > 1;
  }

  /** The latest position at which the player made a move that was a choice (see lastCard). */
  private lastOwn(): number {
    for (let i = this.path.length - 2; i >= 0; i--) {
      const before = this.path[i]!;
      if (before.turn === this.spot.seat && !lastCard(before, this.spot.seat)) return i;
    }
    return -1;
  }

  /**
   * The move of the bot whose turn it is: from what its seat can see, searched with the seed that
   * move has in the game's own loop. It is not made yet (see `apply`).
   */
  async botMove(): Promise<Action> {
    const hand = this.state;
    if (this.over || this.yours) throw new Error("No bot is to move");
    const key = line(hand);
    const known = this.answers.get(key);
    if (known) return known;
    const { seed, handNumber, level, scores } = this.spot;
    const action = await this.choose(observe(hand, hand.turn), botSearch(level, { seed, rules: hand.rules }, handNumber, hand.log.length, scores));
    this.answers.set(key, action);
    return action;
  }

  /** Makes a move for whoever's turn it is. Throws if it isn't legal there. */
  apply(action: Action): HandState {
    const legal = legalActions(this.state).find((a) => actionEquals(a, action));
    if (!legal) throw new Error("Not a legal move here");
    const next = applyAction(this.state, legal);
    this.path.push(next);
    return next;
  }

  /**
   * Steps back over the player's last move and everything that followed it: the hand is as it was
   * when that move was theirs to make. Their last card is no move to step back to (there is nothing
   * else to do with it), so the step goes to the choice before. Null when they have made none since the spot.
   */
  undo(): HandState | null {
    const at = this.lastOwn();
    if (at < 0) return null;
    this.path.length = at + 1;
    return this.state;
  }

  /** Back to the spot itself. */
  restart(): HandState {
    this.path.length = 1;
    return this.state;
  }
}

/**
 * Whether the move to make here is the player's last card. There is no choice in it: the screen plays
 * it for them, and a step back passes over it.
 */
export function lastCard(hand: HandState, seat: Seat): boolean {
  return hand.phase === "play" && hand.turn === seat && hand.hands[seat]!.length === 1;
}

/** Plays a playout on to the end of the hand, the player's moves coming from `you`. For tests and checks. */
export async function playOut(branch: WhatIfBranch, you: (hand: HandState) => Action | Promise<Action>): Promise<HandState> {
  while (!branch.over) branch.apply(branch.yours ? await you(branch.state) : await branch.botMove());
  return branch.state;
}

// What came of it, set beside the game

/** The first move at which a playout left the hand as the game played it. */
export interface Difference {
  /** The move's place in the hand's log. */
  readonly step: number;
  readonly seat: Seat;
  /** The hand just before it (the same in both). */
  readonly before: HandState;
  /** The move in the game, and the move this time. */
  readonly was: Action;
  readonly now: Action;
}

/** Where `tried` first differs from `played` (both the same deal, played to the end): null when they are the same hand. */
export function difference(played: HandState, tried: HandState, states: readonly HandState[]): Difference | null {
  const n = Math.min(played.log.length, tried.log.length);
  for (let i = 0; i < n; i++) {
    const was = played.log[i]!;
    const now = tried.log[i]!;
    if (was.seat !== now.seat || !actionEquals(was.action, now.action)) return { step: i, seat: now.seat, before: states[i]!, was: was.action, now: now.action };
  }
  return null;
}

/**
 * How a playout stands to the game:
 * - `same`: move for move the game's hand (the player repeated their moves and so did the bots);
 * - `yours`: it left the game at a move of the player's, so what differs comes from that choice;
 * - `bots`: it left the game at another seat's move while nothing before it had changed. That seat
 *   was not played by these bots in the game (an earlier version of them, a person at a friends'
 *   table, another browser's last digit), so the two results can't be laid to the player's choice.
 */
export type Faith = "same" | "yours" | "bots";

export function faithOf(diff: Difference | null, seat: Seat): Faith {
  return diff === null ? "same" : diff.seat === seat ? "yours" : "bots";
}

/** A finished hand's points from one seat's side: what its team scored, less what the other side did. */
export function pointsFor(end: HandState, seat: Seat): number {
  const r = end.result;
  if (!r || r.kind !== "played") return 0;
  return r.scoringTeam === teamOf(seat) ? r.points : -r.points;
}

/** Tricks a seat's side took in a finished hand. */
export function tricksFor(end: HandState, seat: Seat): number {
  return end.tricks.filter((t) => t.winner !== null && teamOf(t.winner) === teamOf(seat)).length;
}

// Earlier tries of the same spot: this session only, in memory

/** One playout of a spot, played to the end. */
export interface Try {
  /** Its place among the tries of its spot, from 1. */
  readonly n: number;
  readonly end: HandState;
  /** The player's moves in it, from the spot on. */
  readonly moves: readonly BranchMove[];
  /** Points for the player's side. */
  readonly points: number;
}

const TRIES_KEPT = 6;
const SPOTS_KEPT = 40;
const tries = new Map<string, Try[]>();
const counts = new Map<string, number>();

/** What tells one spot from another: the deal, the hand and the moves that led to it. */
export function spotKey(spot: WhatIfSpot): string {
  const start = spot.states[spot.step]!;
  return `${spot.seed}:${spot.handNumber}:${start.dealer}:${spot.level}:${spot.seat}:${line(start)}`;
}

/** The tries of a spot so far in this session, oldest first. */
export function triesOf(spot: WhatIfSpot): readonly Try[] {
  return tries.get(spotKey(spot)) ?? [];
}

/**
 * Keeps a finished playout among its spot's tries and returns it. The same line played again is the
 * same try (it could not have come out otherwise) and is not listed twice.
 */
export function rememberTry(spot: WhatIfSpot, end: HandState, moves: readonly BranchMove[]): Try {
  const key = spotKey(spot);
  const list = tries.get(key) ?? [];
  const again = list.find((t) => line(t.end) === line(end));
  if (again) return again;
  const n = (counts.get(key) ?? 0) + 1;
  counts.set(key, n);
  const made: Try = { n, end, moves, points: pointsFor(end, spot.seat) };
  list.push(made);
  if (list.length > TRIES_KEPT) list.shift();
  // The spot just played is the newest; the least recent ones go when there are many.
  tries.delete(key);
  tries.set(key, list);
  while (tries.size > SPOTS_KEPT) {
    const oldest = tries.keys().next().value as string;
    tries.delete(oldest);
    counts.delete(oldest);
  }
  return made;
}

/** Forgets every try (a test's clean slate). */
export function forgetTries(): void {
  tries.clear();
  counts.clear();
}
