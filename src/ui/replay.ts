import { cardKey } from "../engine/cards";
import { type HandState, type Seat, teamOf } from "../engine/hand";
import type { MatchState } from "../engine/match";
import { type ReplayFrame, type Timeline, buildTimeline, handStart } from "../engine/timeline";
import { type Placement, dealOrder, deckPlacement, layoutTable } from "../table/layout";
import type { Table3D } from "../table/scene";
import { bidLabel } from "../game/controller";
import { type Hud, SEAT_NAMES, SUIT_NAMES, TEAM_NAMES, playerIsYou, playerPossessive, verb } from "./hud";
import { actionLabel, cardLabel } from "./review";

/** Watch a finished match again, move by move, on the table. */

const SPEEDS = [1, 2, 4, 0.5] as const;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function iconButton(glyph: string, title: string, onClick: () => void): HTMLButtonElement {
  const b = el("button", "btn secondary icon", glyph);
  b.title = title;
  b.setAttribute("aria-label", title);
  b.addEventListener("click", onClick);
  return b;
}

/** Whether the action just before this frame finished a trick. */
function justFinishedTrick(f: ReplayFrame): boolean {
  const last = f.state.log.at(-1);
  return last?.action.type === "play" && (f.state.trick === null || f.state.trick.plays.length === 0);
}

function resultLine(state: HandState): string {
  const r = state.result;
  if (!r) return "";
  if (r.kind === "thrownIn") return "Everyone passed. Thrown in.";
  const headline = r.scoringTeam !== r.makers ? "Euchred!" : r.points === 4 ? "Loner march!" : r.points === 2 ? "March!" : "Made it.";
  return `${headline} ${TEAM_NAMES[r.scoringTeam]} +${r.points}`;
}

export class ReplayView {
  private readonly timeline: Timeline;
  private readonly bar = el("div", "replay-bar");
  private readonly where = el("span", "replay-where");
  private readonly caption = el("span", "replay-caption");
  private readonly scrub = el("input", "replay-scrub");
  private readonly playButton: HTMLButtonElement;
  private readonly speedButton: HTMLButtonElement;
  private readonly revealButton: HTMLButtonElement;
  private index = 0;
  private playing = false;
  private speedIndex = 0;
  private reveal = true;
  /** Bumped on every jump, so a stale animation or timer does nothing. */
  private gen = 0;
  private readonly keyHandler = (e: KeyboardEvent) => {
    if (e.target instanceof HTMLInputElement && e.key !== "Escape" && e.key !== " ") return;
    if (e.key === "ArrowRight") this.step(1);
    else if (e.key === "ArrowLeft") this.step(-1);
    else if (e.key === "ArrowUp") this.jumpHand(-1);
    else if (e.key === "ArrowDown") this.jumpHand(1);
    else if (e.key === " ") this.togglePlay();
    else if (e.key === "Escape") this.close();
    else return;
    e.preventDefault();
  };

  constructor(
    match: MatchState,
    private readonly table: Table3D,
    private readonly hud: Hud,
    private readonly human: Seat,
    private readonly onClose: () => void,
  ) {
    this.timeline = buildTimeline(match);
    this.playButton = iconButton("▶", "Play", () => this.togglePlay());
    this.speedButton = el("button", "btn secondary replay-speed", "1×");
    this.speedButton.title = "Playback speed";
    this.speedButton.addEventListener("click", () => this.cycleSpeed());
    this.revealButton = el("button", "btn secondary replay-reveal");
    this.revealButton.addEventListener("click", () => this.toggleReveal());
    this.build();
    document.body.classList.add("replaying");
    document.body.append(this.bar);
    this.table.resize();
    window.addEventListener("keydown", this.keyHandler);
    void this.show(0, false);
    this.togglePlay();
  }

  private build(): void {
    this.scrub.type = "range";
    this.scrub.min = "0";
    this.scrub.max = String(this.timeline.frames.length - 1);
    this.scrub.setAttribute("aria-label", "Position in the game");
    this.scrub.addEventListener("input", () => {
      this.pause();
      void this.show(Number(this.scrub.value), true);
    });

    const info = el("div", "replay-info");
    info.append(this.where, this.caption);

    const controls = el("div", "replay-controls");
    controls.append(
      iconButton("⏮", "Previous hand", () => this.jumpHand(-1)),
      iconButton("◀", "Back one move", () => this.step(-1)),
      this.playButton,
      iconButton("▶|", "Forward one move", () => this.step(1)),
      iconButton("⏭", "Next hand", () => this.jumpHand(1)),
      this.speedButton,
      this.revealButton,
    );
    const close = el("button", "btn secondary replay-close", "Done");
    close.addEventListener("click", () => this.close());
    controls.append(close);

    this.updateReveal();
    this.bar.append(info, this.scrub, controls);
  }

  private get speed(): number {
    return SPEEDS[this.speedIndex]!;
  }

  private step(delta: number): void {
    this.pause();
    void this.show(this.index + delta, Math.abs(delta) === 1);
  }

  private jumpHand(delta: number): void {
    this.pause();
    const start = handStart(this.timeline, this.index);
    // "Previous" from partway through a hand goes back to its deal first.
    let target = start;
    if (delta < 0 && this.index === start) target = start === 0 ? 0 : handStart(this.timeline, start - 1);
    if (delta > 0) {
      const frames = this.timeline.frames;
      target = start;
      while (target < frames.length && frames[target]!.hand === frames[start]!.hand) target++;
      if (target >= frames.length) target = frames.length - 1;
    }
    void this.show(target, true);
  }

  private togglePlay(): void {
    if (this.playing) return this.pause();
    this.playing = true;
    this.playButton.textContent = "❚❚";
    this.playButton.title = "Pause";
    const atEnd = this.index >= this.timeline.frames.length - 1;
    void this.show(atEnd ? 0 : this.index, atEnd);
  }

  private pause(): void {
    this.playing = false;
    this.playButton.textContent = "▶";
    this.playButton.title = "Play";
  }

  private cycleSpeed(): void {
    this.speedIndex = (this.speedIndex + 1) % SPEEDS.length;
    this.speedButton.textContent = `${this.speed}×`;
  }

  private toggleReveal(): void {
    this.reveal = !this.reveal;
    this.updateReveal();
    void this.show(this.index, true);
  }

  private updateReveal(): void {
    const whose = playerPossessive();
    this.revealButton.textContent = this.reveal ? "All cards" : playerIsYou() ? "Your view" : `${SEAT_NAMES[0]}'s view`;
    this.revealButton.title = this.reveal ? `Showing every hand. Click to see only ${whose} cards.` : `Showing only ${whose} cards. Click to see every hand.`;
  }

  /** Lays the table out for frame i; when playing, schedules the next frame. */
  private async show(i: number, animate: boolean): Promise<void> {
    const frames = this.timeline.frames;
    const prev = this.index;
    this.index = Math.max(0, Math.min(frames.length - 1, i));
    const gen = ++this.gen;
    const frame = frames[this.index]!;
    this.scrub.value = String(this.index);
    this.renderHud(frame);

    const s = this.speed;
    const dealing = animate && frame.step === 0 && this.index === prev + 1;
    if (dealing) await this.deal(frame.state, gen);
    else {
      const finishedTrick = justFinishedTrick(frame);
      const layout = this.layout(frame.state, finishedTrick ? frame.state.tricks.at(-1)! : null);
      await this.table.sync(layout, animate ? { duration: (finishedTrick ? 320 : 400) / s } : { instant: true });
    }
    if (gen !== this.gen || !this.playing) return;

    if (this.index >= frames.length - 1) return this.pause();
    await sleep(this.pauseAfter(frame) / s);
    if (gen !== this.gen || !this.playing) return;
    void this.show(this.index + 1, true);
  }

  /** How long to hold on a frame while playing, at 1× speed. */
  private pauseAfter(f: ReplayFrame): number {
    if (f.state.phase === "done") return 2200;
    if (f.step === 0) return 700;
    if (justFinishedTrick(f)) return 1100;
    return f.state.phase === "play" ? 450 : 750;
  }

  private layout(state: HandState, centerTrick: HandState["tricks"][number] | null = null): Map<string, Placement> {
    return layoutTable(state, this.human, { hand: this.table.handFrame(), centerTrick, revealAll: this.reveal });
  }

  private async deal(state: HandState, gen: number): Promise<void> {
    const gather = new Map<string, Placement>();
    const all = [...state.hands.flat(), state.upcard, ...state.kitty];
    all.forEach((card, i) => gather.set(cardKey(card), deckPlacement(state.dealer, 23 - i)));
    await this.table.sync(gather, { duration: 300 / this.speed });
    if (gen !== this.gen) return;
    const delays = new Map([...dealOrder(state)].map(([k, n]) => [k, (n * 45) / this.speed]));
    await this.table.sync(this.layout(state), { delays, duration: 320 / this.speed });
  }

  private renderHud(f: ReplayFrame): void {
    const state = f.state;
    const hand = this.timeline.hands[f.hand]!;
    this.hud.setScores(f.scores);
    this.hud.setDealer(state.dealer);
    this.hud.setTurn(state.phase === "done" ? null : state.turn);
    this.hud.setTrump(state.trump, state.maker, state.alone);
    this.hud.setSittingOut(state.phase === "play" || state.phase === "done" ? state.sittingOut : null);
    if (state.phase === "play" || state.phase === "done") {
      const tricks = [0, 0];
      for (const t of state.tricks) tricks[teamOf(t.winner!)]!++;
      this.hud.setTricks(tricks);
    } else this.hud.setTricks(null);

    // Bids stay up until the first card is played, as in the game.
    this.hud.clearBids();
    const cardsPlayed = state.log.some((e) => e.action.type === "play");
    if (!cardsPlayed) {
      const states = hand.states;
      state.log.forEach((e, k) => {
        if (e.action.type === "pass" || e.action.type === "orderUp" || e.action.type === "callTrump") {
          this.hud.showBid(e.seat, bidLabel(e.action, e.seat === states[k]!.dealer));
        }
      });
    }

    this.where.textContent = `Hand ${hand.handNumber} of ${this.timeline.hands.length}`;
    this.caption.replaceChildren();
    if (f.step === 0) this.caption.append(`${SEAT_NAMES[state.dealer]} ${verb(state.dealer, "deal", "deals")}. Turned up: `, ...cardLabel(state.upcard));
    else if (state.phase === "done") this.caption.append(resultLine(state));
    else {
      const last = state.log.at(-1)!;
      const before = hand.states[f.step - 1]!;
      this.caption.append(`${SEAT_NAMES[last.seat]}: `, ...actionLabel(last.action, before));
      if (justFinishedTrick(f)) {
        const winner = state.tricks.at(-1)!.winner!;
        this.caption.append(` · ${SEAT_NAMES[winner]} ${verb(winner, "take", "takes")} the trick`);
      }
      if (last.action.type === "callTrump" || last.action.type === "orderUp") {
        const trump = state.trump ?? before.upcard.suit;
        this.caption.append(` · ${SUIT_NAMES[trump]} are trump`);
      }
    }
  }

  /** Re-lays the current frame instantly, e.g. after a resize. */
  relayout(): void {
    const f = this.timeline.frames[this.index]!;
    void this.table.sync(this.layout(f.state, justFinishedTrick(f) ? f.state.tricks.at(-1)! : null), { instant: true });
  }

  close(): void {
    this.playing = false;
    this.gen++;
    window.removeEventListener("keydown", this.keyHandler);
    this.bar.remove();
    document.body.classList.remove("replaying");
    this.hud.clearBids();
    this.table.resize();
    this.onClose();
  }
}
