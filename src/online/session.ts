import type { BotLevel } from "../ai/search";
import type { Card } from "../engine/cards";
import type { Action, Seat } from "../engine/hand";
import type { MatchState } from "../engine/match";
import { type CoveredMove, coveredIn } from "../game/covered";
import { actionCode } from "../engine/record";
import type { Account } from "./auth";
import type { TableAnswer, TableCall } from "./calls";
import type { OpenPacket } from "./openHands";
import { askAfter } from "./pace";
import { type Frame, type OpenNotice, type PrivateHand, type PublicState, buildFrame, localMatch, stepsIn } from "./protocol";
import { type SeatRow, TableFeed, type TableRow, askTable, closeTable, leaveSeat, removePlayer, seatNames, takeSeat } from "./tables";

/**
 * One player's place at a friend table: it follows the table's rows, turns what arrives into frames
 * for the screen, sends this player's moves to the server that runs the game (server/run.ts), and asks it for
 * whatever comes next without a player (pace.ts).
 */

export interface SessionEvents {
  /** The lobby changed: who sits where, the options, whether the game has started. */
  onLobby(): void;
  /** A new position to show. */
  onFrame(frame: Frame): void;
  /** A line about the connection or who is away, or null when all is well. */
  onNotice(text: string | null): void;
  /** Showing everyone's cards: who has agreed (the host), what is asked or shown (everyone else, see `openNotice`). */
  onOpen(): void;
  /** The host, while everyone has agreed: a hand that is over, to pass on to the people watching. */
  onShown(hand: OpenPacket): void;
  /** The table is gone (the host closed it, or this player was removed). */
  onClosed(): void;
}

export class TableSession {
  table: TableRow;
  seats: SeatRow[] = [];
  present: ReadonlySet<string> = new Set();
  private readonly feed: TableFeed;
  private pub: PublicState | null = null;
  private mine: PrivateHand | null = null;
  /** A discard this player asked for that the host hasn't confirmed: their hand is drawn without it meanwhile. */
  private pendingDiscard: { handNumber: number; card: Card } | null = null;
  /** After a move of this player's: positions from before it are not shown (they would undo it on screen). */
  private pendingMove: { handNumber: number; steps: number; until: number } | null = null;
  private shown = "";
  private connected = true;
  private trouble = false;
  /** The next asking for what comes without a player, and the position it is for. */
  private asking = 0;
  private askingFor = "";
  private pace = 1;
  /** The host: what has been said to showing everyone's cards. */
  private openWanted = false;
  private said: { readonly refused: readonly string[]; readonly unanswered: readonly string[] } = { refused: [], unanswered: [] };
  private watching = 0;
  private shownHand = "";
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
          if (!hand) return;
          this.mine = hand;
          this.refresh();
        },
        onPresence: (users) => {
          this.present = users;
          this.events.onLobby();
          this.note();
          this.plan();
        },
        onConnection: (up) => {
          this.connected = up;
          this.note();
        },
      },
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
    this.feed.start();
    await this.feed.refresh();
    // Sat down (or back) in the middle of a game: the answer brings this player's own cards.
    if (this.table.status === "playing") await this.ask({ do: "tick", v: 0 }).catch(() => {});
  }

  /** Asks the server for something, and shows what it answers. */
  private async ask(call: TableCall): Promise<TableAnswer> {
    const answer = await askTable(this.table.id, call);
    if (!this.closed) {
      if (answer.status && answer.status !== this.table.status) this.table = { ...this.table, status: answer.status };
      if (answer.hand) this.mine = answer.hand;
      if (answer.state) this.newer(answer.state);
      if (this.trouble) {
        this.trouble = false;
        this.note();
      }
      this.refresh();
    }
    return answer;
  }

  /** Takes in a position, unless it is from before the one that is here. */
  private newer(pub: PublicState): void {
    if (this.pub && pub.v < this.pub.v) return;
    this.pub = pub;
    this.readOpen(pub.open);
  }

  /** Sees to it that the server is asked for the next step when this position has been up long enough. */
  private plan(wait?: number): void {
    const { pub } = this;
    if (!pub || this.closed || this.table.status !== "playing" || this.finished) return this.unplan();
    const seated = this.seats.map((s) => ({ seat: s.seat, here: this.present.has(s.user_id) }));
    const after = wait ?? askAfter(pub, { me: this.seat, seated, turnSeconds: this.table.turn_seconds, pace: this.pace });
    if (after === null) return this.unplan();
    const key = JSON.stringify([pub.v, seated, this.table.turn_seconds]);
    if (wait === undefined && key === this.askingFor) return;
    this.unplan();
    this.askingFor = key;
    this.asking = window.setTimeout(() => {
      this.ask({ do: "tick", v: pub.v })
        // (Too soon: asked again when it may be due, or sooner, since somebody may be ready before that.)
        .then((answer) => this.pub?.v === pub.v && this.plan(Math.min(answer.wait ?? 2000, 2500)))
        .catch(() => {
          this.trouble = true;
          this.note();
          this.plan(2000);
        });
    }, after);
  }

  private unplan(): void {
    window.clearTimeout(this.asking);
    this.askingFor = "";
  }

  private tableChanged(row: TableRow | null): void {
    if (this.closed) return;
    if (!row) {
      this.closed = true;
      this.events.onClosed();
      return;
    }
    const hosted = this.isHost;
    this.table = row;
    if (row.state) this.newer(row.state);
    // The host has got up, and this player is the host now.
    if (this.isHost !== hosted) this.events.onOpen();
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
    this.events.onLobby();
    this.note();
    this.refresh();
  }

  private note(): void {
    const playing = this.table.status === "playing" && this.present.size > 0;
    // Someone else whose chair a bot is keeping warm.
    const away = playing ? this.seats.filter((s) => s.user_id !== this.account.id && !this.present.has(s.user_id)).map((s) => s.name) : [];
    const gone = away.length === 0 ? null : away.length === 1 ? `${away[0]} is away` : `${away.slice(0, -1).join(", ")} and ${away.at(-1)} are away`;
    this.events.onNotice(!this.connected ? "Reconnecting…" : this.trouble ? "Trouble reaching the server; retrying…" : gone);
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
    this.plan();
    this.fetchShown();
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
    const send = (triesLeft: number): void => {
      this.ask({ do: "move", hand: handNumber, step, action: actionCode(action) })
        .then(({ ok }) => {
          if (!ok) this.giveUp();
        })
        .catch(() => {
          if (triesLeft > 0 && !this.closed) window.setTimeout(() => send(triesLeft - 1), 1500);
          else this.giveUp();
        });
    };
    send(3);
  }

  /** A move that wasn't taken: the table is shown as the server has it. */
  private giveUp(): void {
    this.pendingMove = null;
    this.pendingDiscard = null;
    this.shown = "";
    this.refresh();
  }

  /**
   * Waits for the finished match to arrive. A player whose own card ended the match sees the result at
   * once, a moment before the record that the review needs has arrived.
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
    void this.ask({ do: "ready", hand: handNumber }).catch(() => {});
  }

  // --- Showing everyone's cards to people watching ----------------------------------------------

  /** The host's side of it: whether it is asked for, whether it is on, and what the players have said. */
  get openAsked(): { readonly wanted: boolean; readonly on: boolean; readonly refused: readonly string[]; readonly unanswered: readonly string[] } {
    return { wanted: this.openWanted, on: this.openWanted && this.pub?.open?.on === true, ...this.said };
  }

  /** The host asks the players whether everyone's cards may be shown (again, if one of them has said no), or stops showing them. */
  setOpen(want: boolean, again = false): void {
    if (!this.isHost || (want === this.openWanted && !again)) return;
    this.openWanted = want;
    this.shownHand = "";
    this.said = { refused: [], unanswered: [] };
    this.sendOpen(again);
  }

  setWatching(count: number): void {
    if (count === this.watching) return;
    this.watching = count;
    if (this.openWanted) this.sendOpen(false);
  }

  private sendOpen(again: boolean): void {
    this.ask({ do: "open", want: this.openWanted, again, watching: this.watching })
      .then(() => {
        this.shownHand = "";
        this.fetchShown();
      })
      .catch(() => {});
    this.events.onOpen();
  }

  /** The host: fetches the newest hand that may be shown, and what the players have said, when either can have changed. */
  private fetchShown(): void {
    if (!this.isHost || !this.openWanted || !this.pub) return;
    const { open, handNumber, view } = this.pub;
    const key = JSON.stringify([open?.on ?? null, open?.ask, handNumber, view.phase === "done", this.seats.length]);
    if (key === this.shownHand) return;
    this.shownHand = key;
    this.ask({ do: "shown" })
      .then((answer) => {
        this.said = { refused: answer.refused ?? [], unanswered: answer.unanswered ?? [] };
        this.events.onOpen();
        if (answer.shown && !this.closed) this.events.onShown(answer.shown);
      })
      .catch(() => (this.shownHand = ""));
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
    this.ask({ do: "answer", yes: this.openAnswer === true }).catch(() => {
      // It didn't get through: said again when the table is next read.
      if (this.openAsk === ask) this.openAsk = "";
    });
  }

  private readOpen(open: OpenNotice | undefined): void {
    if (open && open.ask !== this.openAsk) {
      // Asked anew: by a host who has come back (the answer stands), or on purpose after a no.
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
    this.events.onLobby();
    await this.ask({ do: "options", level, turnSeconds });
  }

  /** The next game on the cards of the last one, or on new ones: anyone at the table may choose, before it is dealt. */
  async setSameCards(same: boolean): Promise<void> {
    if (this.table.status !== "lobby" || this.table.same_cards === null || this.table.same_cards === same) return;
    this.table = { ...this.table, same_cards: same };
    this.events.onLobby();
    await this.ask({ do: "cards", same });
  }

  /** The host deals the first hand. */
  async begin(): Promise<void> {
    const { ok, why } = await this.ask({ do: "begin" });
    if (!ok) throw new Error(why);
  }

  /** The host takes somebody off the table; for good, unless they were only away (`back`). */
  async remove(user: string, back: boolean): Promise<void> {
    await removePlayer(this.table.id, user, back);
    await this.feed.refresh();
  }

  setPace(pace: number): void {
    this.pace = pace;
  }

  /** Stops following the table without leaving the seat (the page is going away, or the match is over). */
  stop(): void {
    this.closed = true;
    this.unplan();
    this.feed.stop();
  }

  /** Gets up from the table. The host closes one that hasn't begun; a game goes on without whoever leaves it. */
  async leave(): Promise<void> {
    this.stop();
    try {
      if (this.isHost && this.table.status === "lobby") await closeTable(this.table.id);
      else await leaveSeat(this.table.id);
    } catch {
      // Already gone.
    }
  }
}
