import { BotClient } from "../ai/client";
import { BOT_LEVELS, type BotLevel } from "../ai/search";
import type { Action, Seat } from "../engine/hand";
import { codeAction } from "../engine/record";
import { mixSeed } from "../engine/rng";
import { observe } from "../engine/view";
import type { MatchState } from "../engine/match";
import { OpenTable } from "./openTable";
import { type Intent, OPEN_NO_CODE, OPEN_YES_CODE, type PrivateHand, type PublicState, READY_CODE, TableGame } from "./protocol";
import { type IntentRow, type SeatRow, clearIntents, readSecret, updateTable, writeHands, writeSecret } from "./tables";

/**
 * The host's side of a friend table: this browser holds the real match (protocol.ts's TableGame),
 * plays the bots, checks every move a player asks for, and publishes what each player may see.
 *
 * It keeps the seed and the moves in a row only the host can read, so a reload picks the game back
 * up. If the host goes away the table waits for them; nobody else can carry it on, because nobody
 * else is allowed to know the cards.
 */

/** How long a player may be gone before a bot makes their moves for them (until they are back). */
export const AWAY_MS = 20_000;
/** What a player gets beyond the time their screen counts down, for a last-second move to arrive. */
const LATE_MS = 2_000;
/** How long the table waits for everyone to look at a hand's result. */
const RESULT_MS = 20_000;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export interface HostEvents {
  /** What the host's own screen should show: the public state and the host's own cards. */
  onState(pub: PublicState, mine: PrivateHand): void;
  /** Something went wrong publishing (the connection, most likely); it is retried. */
  onTrouble(message: string | null): void;
  /** Something about showing everyone's cards changed: who has agreed, or whether it is on. */
  onOpen(): void;
}

export class TableHost {
  private game: TableGame | null = null;
  private readonly bot = new BotClient();
  private stopped = false;
  private seats: readonly SeatRow[] = [];
  private present: ReadonlySet<string> = new Set();
  /** When each player was last seen at the table. */
  private readonly seen = new Map<string, number>();
  /** Players who have seen the result of the hand numbered here. */
  private ready = { handNumber: 0, users: new Set<string>() };
  /** What was last written for each player, so cards are only sent when they change. */
  private readonly dealt = new Map<string, string>();
  private wake: (() => void) | null = null;
  private highestIntent = 0;
  private readonly startedAt = Date.now();
  /** The version of the match last sent out. */
  private published = -1;
  /** Showing everyone's cards to people watching: what the players have said to it. */
  readonly open = new OpenTable();
  /** The first hand that may be shown: hands that were over before everyone had agreed never are. */
  private openSince = 0;
  private wasOpen = false;
  /** Writes to the table's row, one after another so that none lands on top of a later one. */
  private writing: Promise<unknown> = Promise.resolve();
  private written: PublicState | null = null;
  private sending: Promise<void> = Promise.resolve();
  /** Set to speed the animations' waits (the host's own speed setting). */
  pace = 1;

  constructor(
    private readonly tableId: string,
    private readonly me: string,
    private readonly mySeat: () => Seat,
    private level: BotLevel,
    private turnSeconds: number,
    private readonly events: HostEvents,
  ) {}

  get started(): boolean {
    return this.game !== null;
  }

  /** The match, and the first of its hands that may be shown, while everyone at the table agrees to it. */
  get openMatch(): { readonly match: MatchState; readonly since: number } | null {
    return this.game && this.open.on ? { match: this.game.match, since: this.openSince } : null;
  }

  /** Asks the players whether everyone's cards may be shown (again, if one of them has said no), or stops showing them. */
  setOpen(wanted: boolean, again = false): void {
    this.open.want(wanted, again);
    this.openChanged();
  }

  setWatching(count: number): void {
    if (this.open.watch(count)) this.openChanged();
  }

  private openChanged(): void {
    const { game, open } = this;
    if (game && open.on && !this.wasOpen) {
      game.seal();
      this.openSince = game.match.handNumber + (game.match.hand.phase === "done" ? 1 : 0);
    }
    this.wasOpen = open.on;
    this.events.onOpen();
    // The players hear of it now, not with the next move. (Nothing has been sent out yet: it goes with that.)
    if (!this.written || JSON.stringify(this.written.open) === JSON.stringify(open.notice ?? undefined)) return;
    this.write(() => {
      this.written = this.noted(this.written!);
      return { state: this.written };
    }).catch(() => {
      // It goes out with the next position.
    });
  }

  private noted(pub: PublicState): PublicState {
    const { open: _old, ...rest } = pub;
    const notice = this.open.notice;
    return notice ? { ...rest, open: notice } : rest;
  }

  private write(changes: () => Parameters<typeof updateTable>[1]): Promise<void> {
    const done = this.writing.then(() => updateTable(this.tableId, changes()));
    this.writing = done.catch(() => {});
    return done;
  }

  setSeats(seats: readonly SeatRow[]): void {
    const before = this.seats.map((s) => `${s.seat}:${s.user_id}`).join();
    this.seats = seats;
    // Someone sat down (or came back) in the middle of a hand: their cards go out now, not at the next move.
    if (this.game && seats.map((s) => `${s.seat}:${s.user_id}`).join() !== before) void this.dealToSeated();
    if (this.open.seat(seats.filter((s) => s.user_id !== this.me))) this.openChanged();
    this.nudge();
  }

  /** Writes the cards of anyone seated whose row isn't what they now hold. The next publish repeats it if this fails. */
  private async dealToSeated(): Promise<void> {
    const game = this.game;
    if (!game || this.stopped) return;
    const hands = this.seats.flatMap((s) => {
      const hand = game.privateHand(s.seat);
      const text = JSON.stringify(hand);
      return this.dealt.get(s.user_id) === text ? [] : [{ user: s.user_id, hand, text }];
    });
    try {
      await writeHands(this.tableId, hands);
      for (const h of hands) this.dealt.set(h.user, h.text);
    } catch {
      // Left for the next publish.
    }
  }

  setPresent(users: ReadonlySet<string>): void {
    const now = Date.now();
    // Whoever has just gone was here until now: their time away is counted from this moment, not from
    // the last time the table happened to be waiting for them.
    for (const user of this.present) this.seen.set(user, now);
    this.present = users;
    for (const user of users) this.seen.set(user, now);
    this.nudge();
  }

  setOptions(level: BotLevel, turnSeconds: number): void {
    this.level = level;
    this.turnSeconds = turnSeconds;
  }

  /** Starts a new match at this table. */
  async begin(): Promise<void> {
    if (this.game) return;
    this.game = TableGame.start();
    await this.publish("playing");
    void this.run(true);
  }

  /** Picks up the match this host was running before a reload. Resolves with whether there was one. */
  async resume(covered: readonly number[] = []): Promise<boolean> {
    const secret = await readSecret(this.tableId);
    const game = secret && TableGame.restore(secret.seed, secret.firstDealer, secret.actions, undefined, secret.key, covered);
    if (!game) return false;
    // A match begun before tables had a secret gets one for the hands still to come (kept by the publish below).
    game.seal();
    this.game = game;
    await this.publish(game.over ? "done" : "playing");
    if (!game.over) void this.run(false);
    return true;
  }

  /** A move asked for by a player other than the host. */
  intent(row: IntentRow): void {
    this.highestIntent = Math.max(this.highestIntent, row.id);
    const seat = this.seats.find((s) => s.user_id === row.user_id)?.seat;
    if (seat === undefined || !this.game) return;
    if (row.action === READY_CODE) {
      this.markReady(row.user_id, row.hand_number);
      return;
    }
    if (row.action === OPEN_YES_CODE || row.action === OPEN_NO_CODE) {
      if (this.open.answer(row.user_id, row.action === OPEN_YES_CODE)) this.openChanged();
      return;
    }
    let action: Action;
    try {
      action = codeAction(row.action);
    } catch {
      return;
    }
    this.move(seat, { handNumber: row.hand_number, step: row.step, action });
  }

  /** The host's own move. Returns whether it was accepted. */
  move(seat: Seat, intent: Intent): boolean {
    if (!this.game || this.game.submit(seat, intent) !== null) return false;
    this.nudge();
    return true;
  }

  /** The host has seen the hand's result. */
  hostReady(handNumber: number): void {
    this.markReady(this.me, handNumber);
  }

  private markReady(user: string, handNumber: number): void {
    if (this.ready.handNumber !== handNumber) this.ready = { handNumber, users: new Set() };
    this.ready.users.add(user);
    this.nudge();
  }

  stop(): void {
    this.stopped = true;
    this.bot.dispose();
    this.nudge();
  }

  private nudge(): void {
    this.wake?.();
  }

  /** Waits until something happens (a move, a player arriving) or `ms` pass. */
  private idle(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(done, ms);
      const self = this;
      function done(): void {
        clearTimeout(timer);
        if (self.wake === done) self.wake = null;
        resolve();
      }
      this.wake = done;
    });
  }

  private userAt(seat: Seat): string | null {
    return this.seats.find((s) => s.seat === seat)?.user_id ?? null;
  }

  private isHere(user: string): boolean {
    return user === this.me || this.present.has(user);
  }

  /** Resolves once whatever is on its way out has been written (the end of the match, most of all). */
  async sent(): Promise<void> {
    await this.sending;
    await this.writing;
  }

  private publish(status?: "playing" | "done"): Promise<void> {
    return (this.sending = this.send(status));
  }

  /** Sends out the current position: first each player's own cards, then what everyone sees. */
  private async send(status?: "playing" | "done"): Promise<void> {
    const game = this.game!;
    for (let attempt = 0; !this.stopped; attempt++) {
      try {
        const pub = game.publicState();
        const hands = this.seats.flatMap((s) => {
          const hand = game.privateHand(s.seat);
          const text = JSON.stringify(hand);
          return this.dealt.get(s.user_id) === text ? [] : [{ user: s.user_id, hand, text }];
        });
        this.events.onState(pub, game.privateHand(this.mySeat()));
        await Promise.all([writeSecret(this.tableId, { seed: game.seed, key: game.match.key, firstDealer: game.firstDealer, actions: game.actions }), writeHands(this.tableId, hands)]);
        for (const h of hands) this.dealt.set(h.user, h.text);
        await this.write(() => {
          this.written = this.noted(pub);
          return { state: this.written, ...(status ? { status } : {}) };
        });
        this.published = pub.v;
        this.events.onTrouble(null);
        return;
      } catch (error) {
        this.events.onTrouble(error instanceof Error ? error.message : String(error));
        await sleep(Math.min(8000, 1000 * (attempt + 1)));
      }
    }
  }

  private async run(fresh: boolean): Promise<void> {
    const game = this.game!;
    // Before a bot moves, the screens need time to finish what they are showing: a deal, or a trick being taken.
    let settle = fresh ? 2600 : 600;
    while (!this.stopped) {
      if (game.over) {
        await this.publish("done");
        return;
      }
      if (game.turn === null) {
        await this.betweenHands();
        if (this.stopped) return;
        game.deal();
        void clearIntents(this.tableId, this.highestIntent);
        await this.publish();
        settle = 2600;
        continue;
      }
      // A player's move that came in while the last position was being sent out.
      if (game.v !== this.published) await this.publish();
      if (this.stopped) return;
      if (game.turn === null) continue;
      const seat = game.turn;
      const steps = game.match.hand.log.length;
      const tricks = game.match.hand.tricks.length;
      const handNumber = game.match.handNumber;
      const moved = () => game.match.handNumber !== handNumber || game.match.hand.log.length !== steps;
      if (!(await this.waitForPlayer(seat, moved))) {
        if (this.stopped) return;
        await this.botMove(seat, settle);
      }
      if (this.stopped) return;
      if (!moved()) continue;
      settle = game.match.hand.tricks.length > tricks ? 1900 : 0;
      await this.publish();
    }
  }

  /**
   * Waits for the player in `seat` to move. Resolves false when a bot should make the move instead:
   * nobody sits there, they have been away too long, or their time is up.
   */
  private async waitForPlayer(seat: Seat, moved: () => boolean): Promise<boolean> {
    const asked = Date.now();
    while (!this.stopped) {
      if (moved()) return true;
      const user = this.userAt(seat);
      if (user === null) return false;
      const now = Date.now();
      // Someone who has been gone a while isn't waited for again at every turn; they are back in as soon as they return.
      if (this.isHere(user)) this.seen.set(user, now);
      else if (now - (this.seen.get(user) ?? this.startedAt) > AWAY_MS) return false;
      if (this.turnSeconds > 0 && now - asked > this.turnSeconds * 1000 + LATE_MS) return false;
      await this.idle(500);
    }
    return true;
  }

  private async botMove(seat: Seat, settle: number): Promise<void> {
    const game = this.game!;
    const hand = game.match.hand;
    const started = performance.now();
    const seed = mixSeed(game.seed, game.match.handNumber * 1000 + hand.log.length);
    const { action } = await this.bot.choose(observe(hand, seat), { ...BOT_LEVELS[this.level], seed });
    const thinking = (hand.phase === "play" ? 650 : 900) + settle;
    await sleep(Math.max(0, thinking * Math.max(0.5, this.pace) - (performance.now() - started)));
    // A player may have come back and moved while the bot was thinking.
    if (this.stopped || game.match.hand !== hand) return;
    game.play(action, this.userAt(seat) !== null);
  }

  /** The hand's result is up: wait for everyone at the table to have seen it (or long enough). */
  private async betweenHands(): Promise<void> {
    const handNumber = this.game!.match.handNumber;
    const started = Date.now();
    while (!this.stopped && Date.now() - started < RESULT_MS) {
      const waiting = this.seats.filter((s) => this.isHere(s.user_id) && !(this.ready.handNumber === handNumber && this.ready.users.has(s.user_id)));
      if (waiting.length === 0 && Date.now() - started > 1200) return;
      await this.idle(400);
    }
  }
}
