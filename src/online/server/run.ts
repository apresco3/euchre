import { botMove } from "../../ai/botMove";
import type { BotLevel } from "../../ai/search";
import type { Action, Seat } from "../../engine/hand";
import type { DealKey } from "../../engine/match";
import { codeAction } from "../../engine/record";
import { observe } from "../../engine/view";
import { botSearch } from "../../game/botSeed";
import { AWAY_MS, DEAL_MS, FASTEST, LATE_MS, RESULT_LEAST_MS, RESULT_MS, TRICK_MS, type TableAnswer, type TableCall, seatNames, thinkMs } from "../calls";
import { newestToShow, packHand } from "../openHands";
import { type PrivateHand, type PublicState, TableGame } from "../protocol";

/**
 * A friends' table as the server runs it: one step at a time, from what is stored to what is to be stored
 * (`runCall`). Nothing here talks to a database or waits for anything, so all of it is unit tested
 * (run.test.ts); api/table.ts does the loading and storing.
 *
 * There is no clock ticking anywhere. The browsers at the table show each position and then ask for what
 * comes next ("tick"); whether that is due is decided here, by the time that has passed since the last
 * position. Any player's browser will do, so the game goes on whoever leaves, and nobody's browser knows
 * anyone else's cards.
 */

export interface StoredSeat {
  readonly seat: Seat;
  readonly user: string;
  readonly name: string;
  /** When their browser was last heard from (ms). */
  readonly seen: number;
}

/** What only the server knows of a match. */
export interface StoredMatch {
  readonly seed: number;
  readonly key?: DealKey | undefined;
  readonly firstDealer: Seat;
  readonly actions: string;
  /** The hand that has been dealt: one may lie there with no move in it yet. */
  readonly hand: number;
  readonly covered: readonly number[];
  /** When the position last changed (ms), and what the screens then had to show. */
  readonly at: number;
  readonly settle: number;
  /** Who has seen the result of the hand that is over. */
  readonly ready: readonly string[];
}

/** The host's asking to show everyone's cards, and the answers. */
export interface StoredOpen {
  readonly ask: string;
  readonly again: boolean;
  readonly answers: Readonly<Record<string, boolean>>;
  readonly watching: number;
  /** The first hand that may be shown: ones that were over before everyone had agreed never are. Null while it isn't on. */
  readonly since: number | null;
  /** What watchers are told the match apart by. */
  readonly id: string;
}

export interface StoredTable {
  readonly host: string;
  readonly status: "lobby" | "playing" | "done";
  readonly level: BotLevel;
  readonly turnSeconds: number;
  readonly seats: readonly StoredSeat[];
  readonly match: StoredMatch | null;
  readonly open: StoredOpen | null;
  /** In the lobby after a game: what that one was dealt from, and whether the next is to be dealt from it too. */
  readonly last?: LastDeal | null;
}

export interface LastDeal extends Pick<StoredMatch, "seed" | "key" | "firstDealer"> {
  readonly same: boolean;
}

export interface Ran {
  readonly answer: TableAnswer;
  /** What to store; null when nothing changed. */
  readonly next: StoredTable | null;
}

const short = (): string => [...crypto.getRandomValues(new Uint8Array(6))].map((b) => b.toString(16).padStart(2, "0")).join("");

export function load(match: StoredMatch): TableGame | null {
  const game = TableGame.restore(match.seed, match.firstDealer, match.actions, undefined, match.key, match.covered);
  if (game && match.hand > game.match.handNumber && game.match.hand.phase === "done" && !game.over) game.deal();
  return game && game.match.handNumber === match.hand ? game : null;
}

function keep(game: TableGame, was: Pick<StoredMatch, "ready"> | null, at: number, settle: number): StoredMatch {
  return {
    seed: game.seed,
    ...(game.match.key ? { key: game.match.key } : {}),
    firstDealer: game.firstDealer,
    actions: game.actions,
    hand: game.match.handNumber,
    covered: game.publicState().covered ?? [],
    at,
    settle,
    ready: was?.ready ?? [],
  };
}

const others = (table: StoredTable) => table.seats.filter((s) => s.user !== table.host);
const allYes = (table: StoredTable, open: StoredOpen) => others(table).every((s) => open.answers[s.user] === true);

/** Whether everyone's cards are being shown changes with the answers and with who sits here. */
function settleOpen(table: StoredTable, game: TableGame | null): StoredTable {
  const { open } = table;
  if (!open) return table;
  const on = allYes(table, open);
  if (on === (open.since !== null)) return table;
  const since = !on ? null : game ? game.match.handNumber + (game.match.hand.phase === "done" ? 1 : 0) : 1;
  return { ...table, open: { ...open, since } };
}

/** What everyone at the table may see: the position, with what they are told about showing the cards. */
export function publicOf(table: StoredTable, game: TableGame | null = table.match && load(table.match)): PublicState | null {
  if (!game) return null;
  const { open } = table;
  const said = open && !others(table).some((s) => open.answers[s.user] === false) ? { ask: open.ask, ...(open.again ? { again: true as const } : {}), on: open.since !== null, watching: open.since !== null ? open.watching : 0 } : null;
  return { ...game.publicState(), ...(said ? { open: said } : {}) };
}

/** Everyone's own cards, each to be stored where only that player can read it. */
export function handsOf(table: StoredTable, game: TableGame | null = table.match && load(table.match)): { readonly user: string; readonly hand: PrivateHand }[] {
  return game ? table.seats.map((s) => ({ user: s.user, hand: game.privateHand(s.seat) })) : [];
}

/** Does what one player at the table asks for. `now` in ms, by the server's clock. */
export function runCall(stored: StoredTable, user: string, call: TableCall, now: number): Ran {
  // Whoever asks is here.
  const table: StoredTable = { ...stored, seats: stored.seats.map((s) => (s.user === user ? { ...s, seen: now } : s)) };
  const mine = table.seats.find((s) => s.user === user);
  const no = (why: string): Ran => ({ answer: { ok: false, why }, next: null });
  if (!mine) return no("You aren't at this table");
  const isHost = user === table.host;
  const game = table.match ? load(table.match) : null;
  if (table.match && !game) return no("This game can't be read any more");

  const say = (next: StoredTable, g: TableGame | null, extra: Partial<TableAnswer> = {}): TableAnswer => ({ ok: true, status: next.status, state: publicOf(next, g), hand: g ? g.privateHand(mine.seat) : null, ...extra });
  const still = (extra: Partial<TableAnswer> = {}): Ran => ({ answer: say(table, game, extra), next: null });
  /** The position after a change to the game, and how long the screens need for it. */
  const played = (g: TableGame, settle: number, ready: readonly string[] = []): Ran => {
    const next = settleOpen({ ...table, last: null, status: g.over ? "done" : "playing", match: { ...keep(g, null, now, settle), ready } }, g);
    return { answer: say(next, g), next };
  };
  const changed = (next: StoredTable): Ran => {
    const settled = settleOpen(next, game);
    return { answer: say(settled, game), next: settled };
  };

  switch (call.do) {
    case "begin": {
      if (!isHost) return no("Only the host can deal");
      if (table.status !== "lobby") return still();
      const { last } = table;
      return played((last?.same && TableGame.restore(last.seed, last.firstDealer, "", undefined, last.key)) || TableGame.start(), DEAL_MS);
    }
    case "options": {
      if (!isHost) return no("Only the host can change that");
      return changed({ ...table, level: call.level, turnSeconds: call.turnSeconds });
    }
    case "again": {
      if (!isHost) return no("Only the host can set up another game");
      if (table.status !== "done") return still();
      const { seed, key, firstDealer } = table.match!;
      const next: StoredTable = { ...table, status: "lobby", match: null, last: { seed, key, firstDealer, same: false } };
      return { answer: say(next, null), next };
    }
    case "cards": {
      if (table.status !== "lobby" || !table.last) return no("There is no game here to take the cards from");
      return table.last.same === call.same ? still() : changed({ ...table, last: { ...table.last, same: call.same } });
    }
    case "move": {
      if (!game) return no("The game hasn't started");
      let action: Action;
      try {
        action = codeAction(call.action);
      } catch {
        return no("That isn't a move");
      }
      const tricks = game.match.hand.tricks.length;
      const refused = game.submit(mine.seat, { handNumber: call.hand, step: call.step, action });
      // (Asked for twice, or after a bot had moved: they are shown where the game stands.)
      if (refused) return still({ ok: false, why: refused === "illegal" ? "That card can't be played now" : "The game had moved on" });
      return played(game, game.match.hand.tricks.length > tricks ? TRICK_MS : 0);
    }
    case "ready": {
      if (!game || !table.match || game.match.hand.phase !== "done" || call.hand !== game.match.handNumber || table.match.ready.includes(user)) return still();
      return { answer: say(table, game), next: { ...table, match: { ...table.match, ready: [...table.match.ready, user] } } };
    }
    case "tick":
      return tick();
    case "open": {
      if (!isHost) return no("Only the host can ask that");
      const was = table.open;
      if (!call.want) return was ? changed({ ...table, open: null }) : still();
      const watching = Math.max(0, Math.min(99, Math.floor(call.watching ?? was?.watching ?? 0)));
      if (was && !call.again) return watching === was.watching ? still() : changed({ ...table, open: { ...was, watching } });
      const answers = Object.fromEntries(Object.entries(was?.answers ?? {}).filter(([, yes]) => yes));
      return changed({ ...table, open: { ask: short(), again: call.again === true, answers, watching, since: was?.since ?? null, id: was?.id ?? short() } });
    }
    case "answer": {
      if (!table.open || isHost || table.open.answers[user] === call.yes) return still();
      return changed({ ...table, open: { ...table.open, answers: { ...table.open.answers, [user]: call.yes } } });
    }
    case "shown": {
      if (!isHost) return no("Only the host can share the table");
      const { open } = table;
      const refused = open ? others(table).filter((s) => open.answers[s.user] === false).map((s) => s.name) : [];
      const unanswered = open ? others(table).filter((s) => open.answers[s.user] === undefined).map((s) => s.name) : [];
      const n = game && open && open.since !== null && allYes(table, open) ? newestToShow(game.match, open.since) : null;
      const names = seatNames(table.seats);
      return still({ shown: n === null ? null : packHand(game!.match, n, open!.id, names, mine.seat), refused, unanswered });
    }
  }

  /** What is due without a player, if it is due. */
  function tick(): Ran {
    if (!game || !table.match || game.over || (call.do === "tick" && call.v !== game.v)) return still();
    const passed = now - table.match.at;
    const wait = (ms: number): Ran => still({ wait: Math.max(50, Math.ceil(ms)) });
    const here = (s: StoredSeat) => now - s.seen < AWAY_MS;
    if (game.turn === null) {
      const { ready } = table.match;
      const waiting = table.seats.filter((s) => here(s) && !ready.includes(s.user));
      const due = waiting.length === 0 ? RESULT_LEAST_MS : RESULT_MS;
      if (passed < due) return wait(due - passed);
      game.deal();
      return played(game, DEAL_MS);
    }
    const hand = game.match.hand;
    const sitting = table.seats.find((s) => s.seat === hand.turn);
    let due = (thinkMs(hand.phase === "play") + table.match.settle) * FASTEST;
    if (sitting && here(sitting)) {
      // Someone who is here is waited for as long as the table's limit allows; with none, for as long as they like.
      if (table.turnSeconds === 0) return still({ wait: AWAY_MS });
      due = table.turnSeconds * 1000 + LATE_MS;
    }
    if (passed < due) return wait(due - passed);
    const tricks = hand.tricks.length;
    const { action } = botMove(observe(hand, hand.turn), botSearch(table.level, game.match, game.match.handNumber, hand.log.length, game.match.scores));
    game.play(action, sitting !== undefined);
    return played(game, game.match.hand.tricks.length > tricks ? TRICK_MS : 0);
  }
}
