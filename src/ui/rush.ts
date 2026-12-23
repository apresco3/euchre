import type { DecisionReview } from "../analysis/analyze";
import type { Action, Seat } from "../engine/hand";
import { countUse } from "../launch/uses";
import { MAX_STRIKES, RUSH_LABELS, RUSH_SECONDS, type RushMode, type RushRun, answered, finish, rng, rushOrder, rushShareText, startRun } from "../puzzles/rush";
import { loadBests, recordRush } from "../puzzles/rushStore";
import { CATEGORY_LABELS, LEVEL_NAMES, type PuzzleData, nothingMissed, puzzleDecision } from "../puzzles/puzzle";
import { celebrate } from "../table/moments";
import type { Table3D } from "../table/scene";
import { type Exits, exitHeader } from "./exits";
import { type Hud, el } from "./hud";
import { GRADE_COLORS, againIcon, situation } from "./review";
import { SpotTable, verdictOf } from "./spot";

/**
 * Puzzle Rush: the practice pack against the clock (three minutes) or without it (Survival), easy
 * puzzles first, until three wrong answers. The answer to each is judged at once and the next is put
 * up; what was missed can be looked at again at the end. It has a score of its own and leaves the
 * practice rating alone.
 */

const HUMAN: Seat = 0;
/** How long a judged puzzle stays on the table before the next one: a right answer is a flick, a wrong one a moment. */
const RIGHT_MS = 450;
const WRONG_MS = 1000;

/**
 * Sends a line of text on its way: the system's share sheet on a phone, the clipboard elsewhere.
 * Resolves with what to say on the button afterwards (`idle` when the share sheet was dismissed).
 */
export async function shareText(text: string, idle = "Share result"): Promise<string> {
  const touch = window.matchMedia("(pointer: coarse)").matches;
  if (touch && navigator.share) {
    try {
      await navigator.share({ text });
      return "Shared";
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") return idle;
    }
  }
  try {
    await navigator.clipboard.writeText(text);
    return "Copied";
  } catch {
    // The clipboard is off limits (some embedded browsers): the old way, through a selection.
    const box = document.createElement("textarea");
    box.value = text;
    box.style.position = "fixed";
    box.style.opacity = "0";
    document.body.append(box);
    box.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch {
      ok = false;
    }
    box.remove();
    return ok ? "Copied" : "Couldn't copy";
  }
}

function button(className: string, content: string | (string | Node)[], onClick: () => void): HTMLButtonElement {
  const b = el("button", className);
  b.type = "button";
  b.append(...(typeof content === "string" ? [content] : content));
  b.addEventListener("click", onClick);
  return b;
}

const clock = (ms: number) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

interface Current {
  readonly puzzle: PuzzleData;
  readonly decision: DecisionReview;
  state: "asking" | "judged";
  /** How the answer went, once it has. */
  right: boolean | null;
}

export type ReviewMissed = (puzzle: PuzzleData, back: () => void) => void;

export class RushView {
  private readonly panel = el("aside", "review-panel practice-panel rush-panel");
  private readonly view = el("section", "review-retry");
  private readonly meta = el("div", "practice-meta rush-meta");
  private readonly live = el("div", "sr-only");
  private readonly timerNode = el("span", "rush-timer");
  private readonly scoreNode = el("span", "rush-score");
  private readonly strikesNode = el("span", "rush-strikes");
  private readonly spot: SpotTable;
  private run: RushRun;
  private queue: PuzzleData[] = [];
  private current: Current | null = null;
  private phase: "ready" | "running" | "over" = "ready";
  private deadline = 0;
  private startedAt = 0;
  private ticker: number | null = null;
  private beat: number | null = null;
  private closed = false;
  private paused = false;
  /** Puzzles that didn't read back as a position, passed over. */
  private readonly broken = new Set<string>();
  private readonly keyHandler = (e: KeyboardEvent) => {
    if (this.paused || e.altKey || e.ctrlKey || e.metaKey || e.repeat) return;
    const target = e.target;
    if (target instanceof HTMLInputElement || target instanceof HTMLSelectElement || target instanceof HTMLTextAreaElement) return;
    const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (key === "Escape") this.close();
    else if (this.phase === "ready" && (key === "Enter" || key === " ") && !(target instanceof HTMLButtonElement)) this.start();
    else if (this.phase === "over" && key === "r") this.start();
    else if (this.phase === "running" && this.current?.state === "asking" && key >= "1" && key <= "6" && key.length === 1) this.spot.pickIndex(Number(key) - 1);
    else return;
    e.preventDefault();
  };

  constructor(
    private readonly mode: RushMode,
    private readonly pack: readonly PuzzleData[],
    private readonly table: Table3D,
    private readonly hud: Hud,
    private readonly onClose: () => void,
    private readonly reviewMissed: ReviewMissed,
    /** `exits`: the level above, if there is one. `autoStart`: the run begins at once, with no stop at "Ready?". */
    options: { exits?: Exits; autoStart?: boolean } = {},
  ) {
    this.spot = new SpotTable(table, hud, HUMAN);
    // On an upright phone the table keeps one size for the whole run, bidding or card play, asked or judged.
    this.spot.dock(this.panel, true);
    this.hud.clearBids();
    this.run = startRun(mode);
    this.panel.setAttribute("aria-label", "Puzzle Rush");
    this.panel.dataset.mode = "retry";
    this.live.setAttribute("aria-live", "polite");
    // The mode is named beside it (see the meta line): the title is the same for both.
    const header = exitHeader("Puzzle Rush", this.meta, options.exits ?? {}, () => this.close());
    this.view.setAttribute("aria-label", "Puzzle Rush");
    this.view.tabIndex = -1;
    this.panel.append(header, this.view, this.live);
    this.enter();
    // Nothing of the game that was on the table (or of the last puzzle looked at) is left behind the Ready screen.
    this.spot.clear();
    this.hud.setScoreMode("tricks");
    this.hud.setTricks([0, 0]);
    window.addEventListener("keydown", this.keyHandler);
    if (options.autoStart) this.start();
    else this.render();
    this.view.focus({ preventScroll: true });
  }

  private enter(): void {
    document.body.classList.add("reviewing", "retrying", "practicing");
    if (!this.panel.isConnected) document.body.append(this.panel);
    this.table.resize();
  }

  /** Starts a run (or the next one): a fresh order, the clock, the first puzzle. One tap from anywhere that has the screen up. */
  start(): void {
    if (this.closed) return;
    void countUse("rush");
    this.stopTimers();
    this.run = startRun(this.mode);
    this.queue = rushOrder(this.pack.filter(nothingMissed), rng((Date.now() ^ (Math.random() * 0x7fffffff)) >>> 0));
    this.phase = "running";
    document.body.classList.add("rush-live");
    this.startedAt = performance.now();
    this.deadline = this.startedAt + RUSH_SECONDS * 1000;
    if (this.mode === "timed") this.ticker = window.setInterval(() => this.tick(), 200);
    this.meta.replaceChildren(this.timerNode, this.scoreNode, this.strikesNode);
    this.updateMeta();
    this.nextPuzzle();
  }

  private remaining(): number {
    return this.deadline - performance.now();
  }

  private tick(): void {
    if (this.phase !== "running") return;
    if (this.remaining() <= 0) this.end("time");
    else this.updateMeta();
  }

  private updateMeta(): void {
    const left = this.mode === "timed" ? this.remaining() : 0;
    this.timerNode.textContent = this.mode === "timed" ? clock(left) : "";
    this.timerNode.hidden = this.mode !== "timed";
    this.timerNode.classList.toggle("low", this.mode === "timed" && left <= 15_000);
    this.scoreNode.textContent = `Score ${this.run.score}`;
    this.strikesNode.replaceChildren(
      ...Array.from({ length: MAX_STRIKES }, (_, i) => {
        const x = el("span", `rush-strike${i < this.run.strikes ? " used" : ""}`, "✕");
        return x;
      }),
    );
    this.strikesNode.setAttribute("aria-label", `${this.run.strikes} of ${MAX_STRIKES} strikes`);
  }

  private stopTimers(): void {
    if (this.ticker !== null) window.clearInterval(this.ticker);
    if (this.beat !== null) window.clearTimeout(this.beat);
    this.ticker = this.beat = null;
  }

  private nextPuzzle(): void {
    this.beat = null;
    if (this.phase !== "running") return;
    for (;;) {
      const puzzle = this.queue.shift();
      if (!puzzle) return this.end("cleared");
      if (this.broken.has(puzzle.id)) continue;
      try {
        const decision = puzzleDecision(puzzle);
        this.current = { puzzle, decision, state: "asking", right: null };
        break;
      } catch {
        this.broken.add(puzzle.id);
      }
    }
    const c = this.current!;
    const d = c.decision;
    this.spot.ask(d, [0, 0], (action) => {
      if (this.current === c && c.state === "asking" && this.phase === "running") this.answer(action);
    });
    this.hud.setScoreMode("tricks");
    if (d.before.phase !== "play") this.hud.setTricks([0, 0]);
    this.render();
    this.live.textContent = `Puzzle ${this.run.score + this.run.strikes + 1}: ${situation(d)}.`;
  }

  private answer(action: Action): void {
    const c = this.current;
    if (!c) return;
    const d = c.decision;
    const v = verdictOf(d, action);
    const right = v.grade === "best" || v.grade === "great";
    c.right = right;
    c.state = "judged";
    this.run = answered(this.run, c.puzzle.id, right);
    const tint = right ? 0x2f8f2f : v.grade === null ? 0xb04030 : parseInt(GRADE_COLORS[v.grade].slice(1), 16);
    this.spot.lay(d, [0, 0], action, tint);
    this.hud.setScoreMode("tricks");
    if (d.before.phase !== "play") this.hud.setTricks([0, 0]);
    this.updateMeta();
    this.render();
    this.flash(right);
    this.live.textContent = right ? "Correct." : `Not the best move. Strike ${this.run.strikes} of ${MAX_STRIKES}.`;
    this.beat = window.setTimeout(() => (this.run.over ? this.end("strikes") : this.nextPuzzle()), right ? RIGHT_MS : WRONG_MS);
  }

  private flash(right: boolean): void {
    const cls = right ? "rush-good" : "rush-bad";
    this.panel.classList.remove("rush-good", "rush-bad");
    void this.panel.offsetWidth;
    this.panel.classList.add(cls);
  }

  private end(reason: "strikes" | "time" | "cleared"): void {
    if (this.phase !== "running") return;
    this.stopTimers();
    this.phase = "over";
    document.body.classList.remove("rush-live");
    if (reason !== "strikes") this.run = finish(this.run, reason === "time" ? "time" : "cleared");
    this.spot.disarm();
    this.spot.rest();
    // Nobody is to move any more (the clock can run out on a puzzle still being asked).
    this.hud.setTurn(null);
    this.current = null;
    this.panel.classList.remove("rush-good", "rush-bad");
    this.endInfo = recordRush(this.mode, this.run.score);
    if (this.endInfo.record) celebrate("best", { table: this.table });
    this.live.textContent = `Finished with ${this.run.score}.`;
    this.render();
    this.view.focus({ preventScroll: true });
  }

  private endInfo: { best: number; record: boolean } = { best: 0, record: false };

  private render(): void {
    const body = el("div", "retry-body rush-body");
    const actions = el("nav", "retry-actions");
    actions.setAttribute("aria-label", "Puzzle Rush");
    if (this.phase === "ready") this.renderReady(body, actions);
    else if (this.phase === "over") this.renderOver(body, actions);
    else this.renderRunning(body);
    this.view.replaceChildren(body, actions);
  }

  private renderReady(body: HTMLElement, actions: HTMLElement): void {
    const bests = loadBests();
    this.meta.replaceChildren(el("span", "practice-kind", RUSH_LABELS[this.mode]));
    const lines =
      this.mode === "timed"
        ? [`${RUSH_SECONDS / 60} minutes on the clock.`, "Puzzles start easy and get harder.", `A wrong answer is a strike: ${MAX_STRIKES} and the run is over.`, "Your puzzle rating isn't touched."]
        : ["No clock: just keep going.", "Puzzles start easy and get harder.", `A wrong answer is a strike: ${MAX_STRIKES} and the run is over.`, "Your puzzle rating isn't touched."];
    const list = el("ul", "detail-reasons rush-rules");
    for (const t of lines) list.append(el("li", "", t));
    body.append(el("div", "rush-ready-title", this.mode === "timed" ? "Ready?" : "Ready when you are"), list);
    if (bests[this.mode] > 0) body.append(el("p", "practice-counted", `Your best: ${bests[this.mode]}`));
    const go = button("btn primary retry-next forward", "Start", () => this.start());
    go.title = "Start (Enter)";
    actions.append(go);
  }

  private renderRunning(body: HTMLElement): void {
    const c = this.current;
    if (!c) return;
    const { puzzle: p, decision: d } = c;
    const top = el("div", "retry-top practice-top");
    top.append(el("span", "practice-kind", `${CATEGORY_LABELS[p.cat]} · ${LEVEL_NAMES[p.level]}`), el("span", "detail-count", `Puzzle ${this.run.score + this.run.strikes + (c.state === "asking" ? 1 : 0)}`));
    body.append(top, el("div", "detail-where", situation(d)));
    if (c.state === "asking") {
      const s = d.before;
      const how = s.phase === "play" ? "Play a card from your hand." : s.phase === "discard" ? "Choose the card to discard." : "Make your bid on the table.";
      const ask = el("div", "retry-ask");
      ask.append(el("strong", "", "Find the best move. "), how);
      const cards = s.phase === "play" || s.phase === "discard";
      body.append(ask, el("p", "retry-keys", `Keys: ${cards ? "1–6 pick the card in that place" : "the bid keys as in the game"} · Esc leaves`));
      return;
    }
    const right = c.right === true;
    const box = el("div", `retry-feedback rush-feedback tone-${right ? "good" : "bad"}`);
    box.setAttribute("role", "status");
    const head = el("div", "retry-head");
    if (right) head.append(el("span", "rush-verdict", "✓ Correct"), el("span", "rush-plus", "+1"));
    else {
      head.append(el("span", "rush-verdict", `✕ Strike ${this.run.strikes} of ${MAX_STRIKES}`));
      box.append(head, el("p", "retry-text", this.run.over ? "That was the third strike." : "Not the best move; it will be there to look at afterwards."));
      body.append(box);
      return;
    }
    box.append(head);
    body.append(box);
  }

  private renderOver(body: HTMLElement, actions: HTMLElement): void {
    const run = this.run;
    const { best, record } = this.endInfo;
    const title = run.reason === "time" ? "Time's up" : run.reason === "cleared" ? "Pack cleared!" : "Three strikes";
    this.meta.replaceChildren(el("span", "practice-kind", RUSH_LABELS[this.mode]));
    body.append(el("div", "rush-over-title", title));
    const score = el("div", "rush-final");
    score.append(el("div", "rush-final-score", String(run.score)), el("div", "rush-final-note", record ? "New personal best!" : `Personal best ${best}`));
    if (record) score.classList.add("record");
    body.append(score);
    const secs = Math.round((performance.now() - this.startedAt) / 1000);
    body.append(el("p", "practice-counted", `${run.score} solved · ${run.strikes} ${run.strikes === 1 ? "strike" : "strikes"}${this.mode === "timed" || run.reason !== "strikes" ? "" : ` · ${clock(secs * 1000)}`}`));
    if (run.missed.length > 0) {
      body.append(el("div", "sheet-heading rush-missed-heading", "Missed"));
      const list = el("ul", "rush-missed");
      for (const [n, id] of run.missed.entries()) {
        const puzzle = this.pack.find((x) => x.id === id);
        if (!puzzle) continue;
        let text = "";
        try {
          text = situation(puzzleDecision(puzzle));
        } catch {
          continue;
        }
        const row = el("li", "rush-missed-row");
        const label = el("span", "rush-missed-text");
        label.append(el("span", "practice-kind", `${n + 1}. ${CATEGORY_LABELS[puzzle.cat]} · ${LEVEL_NAMES[puzzle.level]}`), el("span", "rush-missed-where", text));
        const look = button("btn secondary rush-review", "Review", () => this.review(puzzle));
        look.title = "See the answer and why";
        look.setAttribute("aria-label", `Review: ${CATEGORY_LABELS[puzzle.cat]}, ${text}`);
        row.append(label, look);
        list.append(row);
      }
      body.append(list);
    }
    const again = button("btn primary forward", [againIcon(), "Play again"], () => this.start());
    again.title = "Another run (R)";
    const share = button("btn secondary", "Share", () => {
      void shareText(rushShareText(run), "Share").then((said) => {
        share.textContent = said;
        setTimeout(() => (share.textContent = "Share"), 2200);
      });
    });
    share.title = "Copy your score as a line of text to send to a friend";
    // Share at the left; the way forward at the right, in gold.
    actions.append(share, again);
  }

  /** A missed puzzle looked at again with the Practice feedback view; the way back is this screen. */
  private review(puzzle: PuzzleData): void {
    this.paused = true;
    this.panel.style.display = "none";
    this.reviewMissed(puzzle, () => {
      this.paused = false;
      this.panel.style.display = "";
      this.enter();
      this.view.focus({ preventScroll: true });
    });
  }

  relayout(): void {
    this.spot.relayout();
  }

  cardClicked(key: string): void {
    if (this.phase === "running" && this.current?.state === "asking") this.spot.cardClicked(key);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.stopTimers();
    this.phase = "over";
    document.body.classList.remove("rush-live");
    this.spot.release();
    window.removeEventListener("keydown", this.keyHandler);
    this.panel.remove();
    document.body.classList.remove("reviewing", "retrying", "practicing");
    this.hud.setScoreMode("match");
    this.table.setHighlights(new Map());
    this.hud.clearBids();
    this.table.resize();
    this.onClose();
  }
}
