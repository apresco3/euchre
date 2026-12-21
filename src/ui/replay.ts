import { cardKey } from "../engine/cards";
import { type HandState, type Seat, teamOf } from "../engine/hand";
import type { MatchState } from "../engine/match";
import { type ReplayFrame, type Timeline, buildTimeline, handStart } from "../engine/timeline";
import * as THREE from "three";
import { CARD_H, type Placement, dealOrder, deckPlacement, layoutTable } from "../table/layout";
import type { Table3D } from "../table/scene";
import { bidLabel } from "../game/controller";
import { type Hud, SEAT_NAMES, SUIT_NAMES, TEAM_NAMES, getUiScale, playerIsYou, playerPossessive, verb } from "./hud";
import { describeTable } from "./tableText";
import { forkIcon, stepAside } from "./whatIf";
import { type DecisionReview, GRADE_LABELS, type GameReview, latestReview, nextReview } from "../analysis/analyze";
import { GRADE_COLORS, type ReviewSpot, actionLabel, cardLabel, clearKitty, gradeBadge } from "./review";

/** Watch a finished match again, move by move, on the table. */

const SPEEDS = [1, 2, 4, 0.5] as const;
/** Grades worth a tick on the scrubber and a longer look. */
const MARKED = new Set<string>(["great", "inaccuracy", "mistake", "blunder"]);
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
  private playOutButtons: HTMLButtonElement[] = [];
  private readonly marks = el("div", "replay-marks");
  /** The grade shown on the table beside the player's latest move. */
  private readonly floating = el("div", "replay-grade");
  /** The player's reviewed decisions by "hand number:step". */
  private readonly grades = new Map<string, DecisionReview>();
  /** The review whose grades are shown, if any. */
  private review: GameReview | null = null;
  private closed = false;
  /** Stepped aside for a playout (see playOut). */
  private aside = false;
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
    else if (e.key.toLowerCase() === "p" && !e.altKey && !e.ctrlKey && !e.metaKey) this.playOut();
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
    /** The finished review, if there is one: the player's moves then show their grades. */
    review: GameReview | null = null,
    /** Start here (the moment before that move) instead of at the first deal. */
    startAt: ReviewSpot | null = null,
    /**
     * Adds "Why?" beside the grade of the player's move. Called with that move
     * just before the replay closes itself, so the caller can open the review on it.
     */
    private readonly onExplain?: (spot: ReviewSpot) => void,
    /**
     * Adds "Play it out": the hand is played on from the moment on screen (ui/whatIf.ts) while the
     * replay steps aside; it comes back at the same step. The promise says whether it is to close instead.
     */
    private readonly onPlayOut?: (spot: ReviewSpot) => Promise<boolean>,
  ) {
    this.timeline = buildTimeline(match);
    this.playButton = iconButton("▶", "Play", () => this.togglePlay());
    this.speedButton = el("button", "btn secondary replay-speed", "1×");
    this.speedButton.title = "Playback speed";
    this.speedButton.setAttribute("aria-label", "Playback speed: 1×");
    this.speedButton.addEventListener("click", () => this.cycleSpeed());
    this.revealButton = el("button", "btn secondary replay-reveal");
    this.revealButton.addEventListener("click", () => this.toggleReveal());
    this.build();
    document.body.classList.add("replaying");
    document.body.append(this.bar, this.floating);
    this.table.resize();
    window.addEventListener("keydown", this.keyHandler);
    if (review) this.setReview(review);
    let start = 0;
    if (startAt) {
      const at = this.timeline.frames.findIndex((f) => this.timeline.hands[f.hand]!.handNumber === startAt.handNumber && f.step === startAt.step);
      if (at >= 0) start = at;
    }
    void this.show(start, false);
    this.togglePlay();
  }

  /** Adds grades for the player's moves; can be called once the review is ready, while the replay is open. */
  setReview(given: GameReview): void {
    // A review handed over early is followed by fuller versions: show the latest, and take the next when it comes.
    const review = latestReview(given);
    this.review = review;
    void nextReview(review)?.then(
      (next) => {
        if (!this.closed && this.review === review) this.setReview(next);
      },
      () => {},
    );
    this.grades.clear();
    for (const hand of review.hands) for (const d of hand.decisions) this.grades.set(`${hand.handNumber}:${d.step}`, d);
    // Ticks over the scrubber where a move gave points away, or was a great one.
    this.marks.replaceChildren();
    const frames = this.timeline.frames;
    frames.forEach((f, i) => {
      const d = f.step > 0 ? this.grades.get(`${this.timeline.hands[f.hand]!.handNumber}:${f.step - 1}`) : undefined;
      if (!d || !MARKED.has(d.grade)) return;
      const mark = el("span", "replay-mark");
      mark.style.setProperty("--at", String(frames.length > 1 ? i / (frames.length - 1) : 0));
      mark.style.background = GRADE_COLORS[d.grade];
      this.marks.append(mark);
    });
    this.bar.classList.toggle("graded", this.grades.size > 0);
    const f = frames[this.index];
    if (f && !this.aside) this.renderGrade(f);
  }

  /** The player's decision that led to this frame, if it was reviewed. */
  private decisionAt(f: ReplayFrame): DecisionReview | null {
    if (f.step === 0) return null;
    return this.grades.get(`${this.timeline.hands[f.hand]!.handNumber}:${f.step - 1}`) ?? null;
  }

  /**
   * Shows the grade of the player's latest move on the table: on the card
   * while it lies in the middle, or by their name after a bid or discard
   * until the first card is led.
   */
  private renderGrade(f: ReplayFrame): void {
    const state = f.state;
    const hand = this.timeline.hands[f.hand]!;
    let shown: DecisionReview | null = null;
    let point: { x: number; y: number } | null = null;
    for (let k = state.log.length - 1; k >= 0 && this.grades.size > 0; k--) {
      const e = state.log[k]!;
      if (e.seat !== this.human) continue;
      const d = this.grades.get(`${hand.handNumber}:${k}`);
      if (!d || d.grade === "forced") break;
      if (e.action.type === "play") {
        const card = e.action.card;
        const center = justFinishedTrick(f) ? state.tricks.at(-1)! : state.trick;
        if (!center?.plays.some((p) => p.seat === this.human && cardKey(p.card) === cardKey(card))) break;
        const at = this.layout(state, justFinishedTrick(f) ? center : null).get(cardKey(card));
        if (!at) break;
        // Just under the card's near edge: the player's card is the nearest of the trick, so the felt there is
        // clear, and the badge covers none of the cards being looked at.
        const edge = at.position.clone().add(new THREE.Vector3(0, 0.02, CARD_H * 0.5).multiplyScalar(at.scale ?? 1));
        const under = this.table.project(edge);
        point = { x: under.x, y: under.y + 16 };
      } else {
        if (state.log.some((x) => x.action.type === "play") || state.phase === "done") break;
        const at = this.table.project(this.table.seatAnchor(this.human));
        // Above the player's bid bubble, which sits over their name.
        point = { x: at.x, y: at.y - 76 * getUiScale() };
      }
      shown = d;
      break;
    }
    const key = shown ? `${hand.handNumber}:${shown.step}` : "";
    if (!shown || !point) {
      this.floating.classList.remove("show");
      this.floating.dataset.key = "";
      return;
    }
    const canvas = this.table.renderer.domElement.getBoundingClientRect();
    // The badge is zoomed with the rest of the interface, so its place is given in its own pixels.
    const z = getUiScale();
    if (this.floating.dataset.key !== key) {
      this.floating.dataset.key = key;
      this.floating.replaceChildren(gradeBadge(shown.grade, true));
      this.floating.style.setProperty("--grade", GRADE_COLORS[shown.grade]);
      // Restart the pop-in for a new move.
      this.floating.classList.remove("show");
      void this.floating.offsetWidth;
    }
    // Kept whole on the screen: on a phone the player's name, which a bid's grade sits over, is at the very edge.
    const half = this.floating.offsetWidth / 2 + 6;
    const x = (canvas.left + point.x) / z;
    this.floating.style.left = `${Math.round(Math.max(half, Math.min(window.innerWidth / z - half, x)))}px`;
    this.floating.style.top = `${Math.round((canvas.top + point.y) / z)}px`;
    this.floating.classList.add("show");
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
    if (this.onPlayOut) {
      // Two of them, one shown: with the transport on a wide bar, and beside the caption on a phone,
      // where the transport's row has no room for another button.
      const make = (place: string, label: string) => {
        const out = el("button", `btn secondary replay-playout ${place}`);
        out.type = "button";
        out.append(forkIcon(), label);
        out.setAttribute("aria-label", "Play it out from here");
        out.addEventListener("click", () => this.playOut());
        return out;
      };
      this.playOutButtons = [make("wide", "Play it out"), make("narrow", "Play it out")];
      controls.append(this.playOutButtons[0]!);
      info.append(this.playOutButtons[1]!);
    }
    // Close, as on every screen: at the far end of the bar, apart from the transport.
    const close = el("button", "btn secondary replay-close");
    close.innerHTML = '<svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.600" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>';
    close.append("Close");
    close.title = "Close the replay (Esc)";
    close.addEventListener("click", () => this.close());
    controls.append(close);

    this.updateReveal();
    this.bar.setAttribute("role", "region");
    this.bar.setAttribute("aria-label", "Replay");
    this.caption.setAttribute("aria-live", "off");
    this.marks.setAttribute("aria-hidden", "true");
    this.floating.setAttribute("aria-hidden", "true");
    const track = el("div", "replay-track");
    track.append(this.marks, this.scrub);
    this.bar.append(info, track, controls);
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
    this.playButton.setAttribute("aria-label", "Pause");
    const atEnd = this.index >= this.timeline.frames.length - 1;
    void this.show(atEnd ? 0 : this.index, atEnd);
  }

  private pause(): void {
    this.playing = false;
    this.playButton.textContent = "▶";
    this.playButton.title = "Play";
    this.playButton.setAttribute("aria-label", "Play");
  }

  private cycleSpeed(): void {
    this.speedIndex = (this.speedIndex + 1) % SPEEDS.length;
    this.speedButton.textContent = `${this.speed}×`;
    this.speedButton.setAttribute("aria-label", `Playback speed: ${this.speed}×`);
  }

  private toggleReveal(): void {
    this.reveal = !this.reveal;
    this.updateReveal();
    void this.show(this.index, true);
  }

  private updateReveal(): void {
    const whose = playerPossessive();
    this.revealButton.textContent = this.reveal ? "All cards" : playerIsYou() ? "Your view" : `${SEAT_NAMES[0]}'s view`;
    this.revealButton.setAttribute("aria-pressed", String(this.reveal));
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
    // Leave time to take in the grade of one of the player's own moves.
    const d = this.decisionAt(f);
    const extra = d && d.grade !== "forced" ? (MARKED.has(d.grade) ? 900 : 350) : 0;
    if (justFinishedTrick(f)) return 1100 + extra;
    return (f.state.phase === "play" ? 450 : 750) + extra;
  }

  private layout(state: HandState, centerTrick: HandState["tricks"][number] | null = null): Map<string, Placement> {
    // The replay is watched from the player's own chair (a review may have turned the table to another's).
    this.table.setBottom(this.human);
    this.table.setRevealed(this.reveal);
    const layout = layoutTable(state, this.human, { hand: this.table.handFrame(), centerTrick, revealAll: this.reveal });
    // Face up, the fans and piles crowd the kitty's usual place.
    return this.reveal ? clearKitty(layout, state, true) : layout;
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
    describeTable(state, this.human, { scores: f.scores, readOnly: true });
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
    for (const out of this.playOutButtons) {
      const can = this.canPlayOut(f);
      out.disabled = !can;
      out.title = can
        ? "The hand put back to this moment with the same cards: play on in your seat against the bots. Counts for nothing. (P)"
        : hand.states.at(-1)!.phase === "done"
          ? "The hand is over here: step back to the moment to play on from"
          : "This hand was not finished";
    }
    // The words give way (with an ellipsis) before the grade and "Why?" do: on a phone those are what the line is for.
    const text = el("span", "replay-caption-text");
    this.caption.replaceChildren(text);
    if (f.step === 0) text.append(`${SEAT_NAMES[state.dealer]} ${verb(state.dealer, "deal", "deals")}. Turned up: `, ...cardLabel(state.upcard));
    else if (state.phase === "done") text.append(resultLine(state));
    else {
      const last = state.log.at(-1)!;
      const before = hand.states[f.step - 1]!;
      text.append(`${SEAT_NAMES[last.seat]}: `, ...actionLabel(last.action, before));
      if (justFinishedTrick(f)) {
        const winner = state.tricks.at(-1)!.winner!;
        text.append(` · ${SEAT_NAMES[winner]} ${verb(winner, "take", "takes")} the trick`);
      }
      if (last.action.type === "callTrump" || last.action.type === "orderUp") {
        const trump = state.trump ?? before.upcard.suit;
        text.append(` · ${SUIT_NAMES[trump]} are trump`);
      }
      const d = this.decisionAt(f);
      if (d && d.grade !== "forced") {
        const badge = gradeBadge(d.grade, true);
        badge.classList.add("replay-caption-grade");
        if (d.loss >= 0.03) badge.title = `${GRADE_LABELS[d.grade]}: gave up about ${d.loss.toFixed(2)} expected points`;
        this.caption.append(badge);
        if (this.onExplain) {
          const spot = { handNumber: hand.handNumber, step: d.step };
          const why = el("button", "replay-why", "Why?");
          why.type = "button";
          why.title = "Open this move in the review";
          why.setAttribute("aria-label", `Why ${GRADE_LABELS[d.grade]}? Open this move in the review`);
          why.addEventListener("click", () => {
            this.onExplain?.(spot);
            this.close();
          });
          this.caption.append(why);
        }
      }
    }
    this.renderGrade(f);
  }

  /** Whether the hand can be played on from this frame: a finished hand, at a moment before its end. */
  private canPlayOut(f: ReplayFrame): boolean {
    return f.state.phase !== "done" && this.timeline.hands[f.hand]!.states.at(-1)!.phase === "done";
  }

  /** "Play it out": steps aside while the hand is played on from the moment on screen, then comes back to it. */
  private playOut(): void {
    const f = this.timeline.frames[this.index]!;
    if (!this.onPlayOut || this.aside || !this.canPlayOut(f)) return;
    this.pause();
    this.gen++;
    this.aside = true;
    window.removeEventListener("keydown", this.keyHandler);
    const back = stepAside([this.bar, this.floating], ["replaying"]);
    void this.onPlayOut({ handNumber: this.timeline.hands[f.hand]!.handNumber, step: f.step }).then((leave) => {
      this.aside = false;
      back();
      if (this.closed) return;
      window.addEventListener("keydown", this.keyHandler);
      this.table.resize();
      if (leave) return this.close();
      void this.show(this.index, false);
    });
  }

  /** Re-lays the current frame instantly, e.g. after a resize. */
  relayout(): void {
    if (this.aside) return;
    const f = this.timeline.frames[this.index]!;
    void this.table.sync(this.layout(f.state, justFinishedTrick(f) ? f.state.tricks.at(-1)! : null), { instant: true });
    this.renderGrade(f);
  }

  close(): void {
    this.closed = true;
    this.playing = false;
    this.gen++;
    window.removeEventListener("keydown", this.keyHandler);
    this.bar.remove();
    this.floating.remove();
    document.body.classList.remove("replaying");
    this.hud.clearBids();
    this.table.setRevealed(false);
    this.table.resize();
    this.onClose();
  }
}
