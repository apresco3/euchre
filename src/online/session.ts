import type { BotLevel } from "../ai/search";
import type { Card } from "../engine/cards";
import type { Action, Seat } from "../engine/hand";
import type { MatchState } from "../engine/match";
import { type CoveredMove, coveredIn } from "../game/covered";
import { actionCode } from "../engine/record";
import type { Account } from "./auth";
import { TableHost } from "./host";
import { type Frame, OPEN_NO_CODE, OPEN_YES_CODE, type OpenNotice, type PrivateHand, type PublicState, READY_CODE, buildFrame, localMatch, stepsIn } from "./protocol";
import { type SeatRow, TableFeed, type TableRow, closeTable, leaveSeat, seatNames, sendIntent, takeSeat, updateTable } from "./tables";

/**
 * One player's place at a friend table: it follows the table's rows, turns what arrives into frames
 * for the screen, and sends this player's moves. On the host's browser it also runs the game (host.ts).
 */

export interface SessionEvents {
  /** The lobby changed: who sits where, the options, whether the game has started. */
  onLobby(): void;
  /** A new position to show. */
  onFrame(frame: Frame): void;
  /** A line about the connection or the host, or null when all is well. */
  onNotice(text: string | null): void;
  /** Showing everyone's cards: who has agreed (the host), what is asked or shown (everyone else, see `openNotice`). */
  onOpen(): void;
  /** The table is gone (the host closed it, or this player was removed). */
  onClosed(): void;
}

export class TableSession {
  table: TableRow;
  seats: SeatRow[] = [];
  present: ReadonlySet<string> = new Set();
  private readonly feed: TableFeed;
  private host: TableHost | null = null;
  private pub: PublicState | null = null;
  private mine: PrivateHand | null = null;
  /** A discard this player asked for that the host hasn't confirmed: their hand is drawn without it meanwhile. */
  private pendingDiscard: { handNumber: number; card: Card } | null = null;
  /** After a move of this player's: positions from before it are not shown (they would undo it on screen). */
  private pendingMove: { handNumber: number; steps: number; until: number } | null = null;
  private shown = "";
  private connected = true;
  private trouble: string | null = null;
  private closed = false;
  /** Set once the match is over: the whole match from this player's chair. */
  finished: MatchState | null = null;
  /** Its moves that a bot made in this player's chair. */
  covered: CoveredMove[] = [];
  /** Not the host: what this player has said to the host showing everyone's cards, and to which asking. */
  private openAnswer: boolean | null = null;
  private openAsk = "";
  private openShown = "";
  private finishedWaiters: (() => void)[] = [];

  constructor(
    table: TableRow,
    readonly account: Account,
    private readonly events: SessionEvents,
  ) {
    this.table = table;
    this.pub = table.state;
    this.feed = new TableFeed(
      table.id,
      account.id,
      {
        onTable: (row) => this.tableChanged(row),
        onSeats: (seats) => this.seatsChanged(seats),
        onHand: (hand) => {
          if (this.isHost || !hand) return;
          this.mine = hand;
          this.refresh();
        },
        onIntent: (row) => this.host?.intent(row),
        onPresence: (users) => {
          this.present = users;
          this.host?.setPresent(users);
          this.events.onLobby();
          this.note();
        },
        onConnection: (up) => {
          this.connected = up;
          this.note();
        },
      },
      this.isHost,
    );
  }

  get isHost(): boolean {
    return this.table.host_id === this.account.id;
  }

  /** This player's seat at the table (0 until the seats are known). */
  get seat(): Seat {
    return this.seats.find((s) => s.user_id === this.account.id)?.seat ?? 0;
  }

  get names(): string[] {
    return seatNames(this.seats);
  }

  async start(): Promise<void> {
    if (this.isHost) {
      this.host = new TableHost(this.table.id, this.account.id, () => this.seat, this.table.bot_level, this.table.turn_seconds, {
        onState: (pub, mine) => {
          this.pub = pub;
          this.mine = mine;
          this.refresh();
        },
        onTrouble: (message) => {
          this.trouble = message;
          this.note();
        },
        onOpen: () => this.events.onOpen(),
      });
    }
    this.feed.start();
    await this.feed.refresh();
    if (this.host && this.table.status !== "lobby") {
      this.host.setSeats(this.seats);
      await this.host.resume(this.table.state?.covered);
    }
  }

  private tableChanged(row: TableRow | null): void {
    if (this.closed) return;
    if (!row) {
      this.closed = true;
      this.events.onClosed();
      return;
    }
    this.table = row;
    // The host's own game is ahead of what it has written; everyone else follows the row.
    if (!this.isHost && row.state) {
      this.pub = row.state;
      this.readOpen(row.state.open);
    }
    this.events.onLobby();
    this.refresh();
  }

  private seatsChanged(seats: SeatRow[]): void {
    if (this.closed) return;
    const had = this.seats.some((s) => s.user_id === this.account.id);
    this.seats = seats;
    if (had && !seats.some((s) => s.user_id === this.account.id)) {
      this.closed = true;
      this.events.onClosed();
      return;
    }
    this.host?.setSeats(seats);
    this.events.onLobby();
    this.note();
    this.refresh();
  }

  private note(): void {
    const playing = this.table.status === "playing" && this.present.size > 0;
    const hostAway = !this.isHost && playing && !this.present.has(this.table.host_id);
    // Someone else whose chair a bot is keeping warm.
    const away = playing ? this.seats.filter((s) => s.user_id !== this.account.id && !this.present.has(s.user_id)).map((s) => s.name) : [];
    const gone = away.length === 0 ? null : away.length === 1 ? `${away[0]} is away` : `${away.slice(0, -1).join(", ")} and ${away.at(-1)} are away`;
    this.events.onNotice(!this.connected ? "Reconnecting…" : this.trouble ? "Trouble reaching the server; retrying…" : hostAway ? "Waiting for the host to come back…" : gone);
  }

  /** Works out the frame from what has arrived and passes it on if it is new. */
  private refresh(): void {
    const pub = this.pub;
    if (!pub || this.closed || this.table.status === "lobby") return;
    if (pub.final && !this.finished) {
      this.finished = localMatch(pub.final, this.seat);
      if (this.finished && pub.covered) this.covered = coveredIn(this.finished, pub.covered);
      for (const done of this.finishedWaiters.splice(0)) done();
    }
    const waiting = this.pendingMove;
    if (waiting && waiting.handNumber === pub.handNumber && stepsIn(pub.view) <= waiting.steps && Date.now() < waiting.until) return;
    this.pendingMove = null;
    const discard = this.pendingDiscard?.handNumber === pub.handNumber ? this.pendingDiscard.card : null;
    const frame = buildFrame(pub, this.mine, this.seat, this.names, discard);
    // This player's cards for the hand haven't arrived yet; they are on their way.
    if (!frame) return;
    const key = JSON.stringify(frame);
    if (key === this.shown) return;
    this.shown = key;
    this.events.onFrame(frame);
  }

  /** This player's move, from the position in `frame` (which the screen has already moved on from). */
  act(action: Action, frame: Frame): void {
    const handNumber = frame.handNumber;
    const step = stepsIn(frame.view);
    if (action.type === "discard") this.pendingDiscard = { handNumber, card: action.card };
    this.pendingMove = { handNumber, steps: step, until: Date.now() + 6000 };
    if (this.host) {
      this.host.move(this.seat, { handNumber, step, action });
      return;
    }
    const send = (triesLeft: number): void => {
      sendIntent(this.table.id, handNumber, step, actionCode(action)).catch(() => {
        if (triesLeft > 0 && !this.closed) window.setTimeout(() => send(triesLeft - 1), 1500);
        else {
          // It never got through: show the table as the host has it.
          this.pendingMove = null;
          this.shown = "";
          this.refresh();
        }
      });
    };
    send(3);
  }

  /**
   * Waits for the finished match to arrive from the host. A player whose own card ended the match sees
   * the result at once, a moment before the host has published the record that the review needs.
   */
  whenFinished(ms: number): Promise<void> {
    if (this.finished || this.closed) return Promise.resolve();
    return new Promise((resolve) => {
      this.finishedWaiters.push(resolve);
      window.setTimeout(resolve, ms);
    });
  }

  /** This player has seen the result of a hand. */
  ready(handNumber: number): void {
    if (this.host) this.host.hostReady(handNumber);
    else void sendIntent(this.table.id, handNumber, 0, READY_CODE).catch(() => {});
  }

  // --- Showing everyone's cards to people watching ----------------------------------------------

  /** The host's side of it (openTable.ts); null at anyone else's browser. */
  get hosting(): TableHost | null {
    return this.host;
  }

  /** What the host asks of this player, or tells them: `unanswered` until they have said yes or no. Null when there is nothing. */
  get openNotice(): (OpenNotice & { readonly unanswered: boolean }) | null {
    const open = this.isHost ? undefined : this.pub?.open;
    if (!open || (!open.on && this.openAnswer !== null)) return null;
    return { ...open, unanswered: !open.on };
  }

  /** This player's word on it: a yes, or a no (which also stops it once it is on). */
  answerOpen(yes: boolean): void {
    const open = this.pub?.open;
    if (!open || this.isHost) return;
    this.openAnswer = yes;
    this.openAsk = open.ask;
    this.events.onOpen();
    this.sendOpenAnswer();
  }

  private sendOpenAnswer(): void {
    const ask = this.openAsk;
    sendIntent(this.table.id, this.pub?.handNumber ?? 0, 0, this.openAnswer ? OPEN_YES_CODE : OPEN_NO_CODE).catch(() => {
      // It didn't get through: said again when the table is next read.
      if (this.openAsk === ask) this.openAsk = "";
    });
  }

  private readOpen(open: OpenNotice | undefined): void {
    if (open && open.ask !== this.openAsk) {
      // Asked anew: by a host whose page was reloaded (the answer stands), or on purpose after a no.
      if (this.openAnswer === false && open.again) this.openAnswer = null;
      if (this.openAnswer !== null) {
        this.openAsk = open.ask;
        this.sendOpenAnswer();
      }
    }
    const now = JSON.stringify(open ?? null);
    if (now === this.openShown) return;
    this.openShown = now;
    this.events.onOpen();
  }

  // --- The lobby -------------------------------------------------------------------------------

  async sit(seat: Seat): Promise<void> {
    await takeSeat(this.table.id, seat);
    await this.feed.refresh();
  }

  async setOptions(level: BotLevel, turnSeconds: number): Promise<void> {
    this.table = { ...this.table, bot_level: level, turn_seconds: turnSeconds };
    this.host?.setOptions(level, turnSeconds);
    this.events.onLobby();
    await updateTable(this.table.id, { bot_level: level, turn_seconds: turnSeconds });
  }

  /** The host deals the first hand. */
  async begin(): Promise<void> {
    if (!this.host) return;
    this.host.setSeats(this.seats);
    this.table = { ...this.table, status: "playing" };
    await this.host.begin();
  }

  setPace(pace: number): void {
    if (this.host) this.host.pace = pace;
  }

  /** Stops following the table without leaving the seat (the page is going away, or the match is over). */
  stop(): void {
    this.closed = true;
    this.feed.stop();
    this.host?.stop();
  }

  /** Gets up from the table; the host getting up closes it for everyone. */
  async leave(): Promise<void> {
    this.stop();
    try {
      if (this.isHost) await closeTable(this.table.id);
      else await leaveSeat(this.table.id, this.account.id);
    } catch {
      // Already gone.
    }
  }
}
