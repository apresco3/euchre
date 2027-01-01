import "./practice.css";
import "../today/card.css";
import type { DecisionReview } from "../analysis/analyze";
import type { Action, Seat } from "../engine/hand";
import type { HistoryEntry } from "../game/history";
import { type Day, dailyPuzzle, dailyShareText, dayKey, dayLabel, dayOf, loadDaily, recordDaily } from "../puzzles/daily";
import { type MineScan, harvest, scanHistory } from "../puzzles/mine";
import { type Onward, onward } from "../puzzles/onward";
import { CATEGORIES, CATEGORY_LABELS, CATEGORY_NOTES, type Category, LEVEL_NAMES, type PuzzleData, leadUp, puzzleDecision } from "../puzzles/puzzle";
import { type Progress, loadPractice, nextPuzzle, overall, recordResult, resetProgress, solvedCount } from "../puzzles/store";
import packText from "../puzzles/pack.json?raw";
import { countUse } from "../launch/uses";
import { recordEvent, streak as dayStreak, streakName } from "../progress";
import type { Table3D } from "../table/scene";
import { RUSH_LABELS, RUSH_MODES, RUSH_SECONDS, type RushMode } from "../puzzles/rush";
import { loadBests } from "../puzzles/rushStore";
import { loadBestRun } from "../puzzles/countRun";
import { CountView } from "./count";
import { LessonView } from "./lesson";
import { NOTES, TABLE_LESSONS, TITLES, type TableLesson, loadLessons } from "./lessonModel";
import { type Exits, exitHeader } from "./exits";
import { type Hud, choosePanel, el, keysLine } from "./hud";
import { playSound } from "./sound";
import { RushView, shareText } from "./rush";
import { signed as points, verdict, versus } from "../today/deal";
import { todayStatus } from "../today/index";
import { GRADE_COLORS, actionLabel, againIcon, byScore, contextBox, factsOf, gradeBadge, hintFor, insightOf, optionsBox, scoreOf as scoreSentence, signed, situation, winGap, winLost, winOf, winShown } from "./review";
import { SpotTable, missOf, verdictOf } from "./spot";

/**
 * Practice: puzzles in the manner of chess puzzles. Each is one decision (a bid, a discard, a lead,
 * a card to follow with) put on the table as South saw it; the move is made with the game's own
 * buttons and cards and judged at once from the values worked out for every option beforehand.
 * The puzzles are a pack found in bot games (see puzzles/generate.ts) and the player's own mistakes.
 */

export { harvest };

const HUMAN: Seat = 0;

/** The pack that ships with the game, easiest first. */
export const PACK: readonly PuzzleData[] = JSON.parse(packText) as PuzzleData[];

/** The puzzle a link names (#puzzle=ID), also by the name of one it took the place of. */
export const linkedPuzzle = (id: string): PuzzleData | null => PACK.find((p) => p.id === id) ?? PACK.find((p) => p.was === id) ?? null;

/** What can be practised: everything in the pack, one kind of decision, or the player's own mistakes. */
export type PuzzleSet = "all" | Category | "mine" | "daily";

declare const __ONLINE__: boolean;
/** The online calls, fetched only where the build has the online features (with them off none of that code is in the build). */
const loadApi = () => (__ONLINE__ ? import("../online/api") : Promise.resolve(null));

/** Whether a signed-in player (not a guest) is there to post a result and see the board. Never true with online features off. */
async function signedIn(): Promise<boolean> {
  if (!__ONLINE__) return false;
  try {
    const auth = await import("../online/auth");
    await auth.startAuth();
    const account = auth.currentAccount();
    return account !== null && !account.guest;
  } catch {
    return false;
  }
}

/** Draws today's board into `box` when there is a signed-in player to show it to; says whether it did. */
async function showBoard(box: HTMLElement, key: string): Promise<boolean> {
  if (!(await signedIn())) return false;
  const api = await loadApi();
  return api !== null && (await api.mountDailyBoard(box, key)) !== null;
}

const SET_LABELS: Record<PuzzleSet, string> = { all: "All puzzles", mine: "Your mistakes", daily: "Daily puzzle", ...CATEGORY_LABELS };

/** A button that shares the day's result as text (see dailyShareText) and says what became of it. */
function shareButton(className: string, day: Day, label = "Share result"): HTMLButtonElement {
  const b = button(className, label, () => {
    const log = loadDaily();
    const result = log[dayKey(day)];
    if (!result) return;
    const link = `${location.origin}${location.pathname}`;
    void shareText(`${dailyShareText(day, result, dayStreak().current)}\n${link}`).then((said) => {
      b.textContent = said;
      setTimeout(() => (b.textContent = label), 2200);
    });
  });
  b.title = "Copy today's result as a line of text to send to a friend";
  return b;
}

function button(className: string, content: string | (string | Node)[], onClick: () => void): HTMLButtonElement {
  const b = el("button", className);
  b.type = "button";
  b.append(...(typeof content === "string" ? [content] : content));
  b.addEventListener("click", onClick);
  return b;
}

const plain = (parts: (string | Node)[]) => parts.map((p) => (typeof p === "string" ? p : (p.textContent ?? "").replace("\uFE0E", ""))).join("");

/** Whether every puzzle of a set has been solved at the first move. */
const allSolved = (puzzles: readonly PuzzleData[], progress: Progress) => puzzles.length > 0 && puzzles.every((p) => progress.done[p.id]?.solved);

const dateFormat = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });

interface Current {
  readonly puzzle: PuzzleData;
  readonly decision: DecisionReview;
  /** The earlier tricks being played out, waiting for a move, a move just judged, or the answer laid out. */
  state: "leading" | "asking" | "answered" | "shown";
  picked: Action | null;
  /** Whether this showing of the puzzle has been counted yet, and how. */
  result: boolean | null;
  /** Whether that result went into the rating (the day's puzzle opened a second time doesn't). */
  counted: boolean;
  /** The rating before and after it was counted. */
  ratingBefore: number;
  /** When the puzzle was put up, for the time on the daily board. */
  askedAt: number;
}

/**
 * A pointer after a wrong answer that doesn't give the best move away: what kind of thing to look at
 * again, from the kind of puzzle and how the answer differs from the best move.
 */
function nudge(cat: Category, d: DecisionReview, picked: Action): string {
  const best = d.best;
  const call = (a: Action) => a.type === "orderUp" || a.type === "callTrump";
  const alone = (a: Action) => (a.type === "orderUp" || a.type === "callTrump") && a.alone;
  if (call(best) && call(picked)) {
    if (alone(best) && !alone(picked)) return "This hand may be strong enough to play without your partner.";
    if (!alone(best) && alone(picked)) return "Think about what your partner's cards could add here.";
    return "Naming trump is right; look again at which suit this hand is best in.";
  }
  if (call(best) && picked.type === "pass") return "Count the tricks this hand should take with the right trump, and what happens if you let the bidding go on.";
  if (best.type === "pass") return "Count the tricks you can really expect: is this hand strong enough to name trump from this seat?";
  if (cat === "discards" || best.type === "discard") return "Think about which suit you would like to be out of.";
  if (cat === "loners") return "In a lone hand every trick matters: which card keeps the most tricks in reach?";
  if (cat === "leads") return "Think about what your lead does to the trump still out, and what it does for your partner.";
  if (cat === "defence") return "Look at who is winning the trick, and what it takes to stop them getting three.";
  return "Look at who is winning the trick, and whether your high cards and trump are better kept.";
}

/** The match score a puzzle was played at (South's team first). One from the pack is set at 0–0, where the move worth the most points is the best for the game too (puzzle.test.ts). */
function scoreOf(p: PuzzleData): readonly number[] {
  return p.score ?? [0, 0];
}

/** How somebody who opened a link to a hand goes on from it into a game. */
export interface LinkVisit {
  /** Nobody has played in this browser yet. */
  readonly first: boolean;
  /** Whether a game of theirs is under way: the way on is then back to it, and it is not dealt over. */
  readonly waiting: () => boolean;
  /** Asked for, just before this screen closes: a game that opens with this hand, or (null) a new one, or the one that waits. */
  readonly go: (on: Onward | null) => void;
}

/** What stands under the answer to a hand from a link: that it can be played, from here or from the deal. */
function inviteText(here: boolean, state: "right" | "wrong" | "shown", first: boolean): string {
  const play = !here ? "Play this hand yourself from the deal" : state === "right" ? "See how it goes: play it out against bots" : state === "wrong" ? "Not convinced? Play it out your way against bots" : "Now you: play it out against bots";
  return `${play}, then carry on to a full game.${first ? " It's free, with no sign-up." : ""}`;
}

/** The puzzle screen: the table beside (or above) a panel that asks, judges and explains. */
export class PracticeView {
  private readonly panel = el("aside", "review-panel practice-panel");
  private readonly view = el("section", "review-retry");
  private readonly meta = el("div", "practice-meta");
  private readonly live = el("div", "sr-only");
  private readonly spot: SpotTable;
  private progress: Progress;
  private current: Current | null = null;
  /** Every puzzle of the set has been solved: said once, when the next one comes up. */
  private wentRound: "no" | "say" | "said" = "no";
  /** Stored puzzles that didn't read back as a position, passed over from then on. */
  private readonly broken = new Set<string>();
  private closed = false;
  /** Goes up when the earlier tricks are started, started over or skipped: an older showing stops. */
  private leading = 0;
  /** Goes on from the trick lying finished on the table; null while there is none. */
  private goOn: (() => void) | null = null;
  /** Which trick is being shown, from 0. */
  private trick = 0;
  /** Whether the numbers behind an answer were last left open: they stay as you like them. */
  private numbersOpen = false;
  /** What has been up since the set was opened, oldest first (see nextPuzzle). */
  private shown: string[] = [];
  /** Today's board under the daily puzzle's result, drawn once the result is in. */
  private readonly board = el("div", "practice-board");
  private boardShown = false;
  /** Online is built in but there is no signed-in player to show the board to. */
  private boardHint = false;
  /** The day whose puzzle this is, when it is the daily one (it stays that day's if midnight passes meanwhile). */
  private readonly day: Day = dayOf(new Date());
  private readonly keyHandler = (e: KeyboardEvent) => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.repeat) return;
    const target = e.target;
    if (target instanceof HTMLInputElement || target instanceof HTMLSelectElement || target instanceof HTMLTextAreaElement) return;
    const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    // The bid prompt has the bid keys (P, O, the suits, A); these are the rest, as in the review's Retry.
    if (key === "Escape") this.close();
    else if (this.current?.state === "leading" && (key === "Enter" || key === " ") && !(target instanceof HTMLButtonElement)) this.goOn?.();
    else if (key === "r") this.again();
    else if (key === "b") this.showAnswer();
    else if (key === "n" || key === "ArrowRight") this.next();
    else if (key >= "1" && key <= "6" && key.length === 1) {
      if (this.current?.state === "asking") this.spot.pickIndex(Number(key) - 1);
    } else return;
    e.preventDefault();
  };

  /** Whether a game was waiting when the buttons were last drawn, and when to look again: one may have been begun in another tab. */
  private waited = false;
  private readonly back: readonly (readonly [EventTarget, string])[] = [[window, "pageshow"], [window, "storage"], [document, "visibilitychange"]];
  private readonly lookAgain = (): void => {
    const state = this.current?.state;
    if ((state === "answered" || state === "shown") && this.visit!.waiting() !== this.waited) this.render();
  };

  constructor(
    private readonly set: PuzzleSet,
    /** The puzzles of the set as they stand: the player's own mistakes can still be coming in. */
    private readonly puzzles: () => readonly PuzzleData[],
    private readonly table: Table3D,
    private readonly hud: Hud,
    private readonly onClose: () => void,
    /** A puzzle missed in a Rush, looked at again: nothing is counted, and there is only the way back. */
    private readonly review = false,
    /** The level above this screen, if it was opened from one (the Practice sheet, a Rush's results). */
    private readonly exits: Exits = {},
    /** The puzzle to begin with, answered before or not (a link to it); the set goes on from there. */
    private readonly first: PuzzleData | null = null,
    /** Set for whoever came by a link to `first`, who may not know there is a game here. */
    private readonly visit: LinkVisit | null = null,
  ) {
    this.spot = new SpotTable(table, hud, HUMAN);
    this.spot.dock(this.panel);
    this.progress = loadPractice().progress;
    this.panel.setAttribute("aria-label", "Practice");
    this.panel.dataset.mode = "retry";
    this.panel.classList.toggle("from-link", visit !== null);
    this.live.setAttribute("aria-live", "polite");
    const header = exitHeader(review ? "Missed puzzle" : set === "daily" ? "Daily puzzle" : visit ? "Euchre Room" : exits.up === "Practice" ? "Puzzle" : "Practice", this.meta, exits, () => this.close());
    this.view.setAttribute("aria-label", "Puzzle");
    this.view.tabIndex = -1;
    this.panel.append(header, this.view, this.live);
    // The game's own turned-down card has no place beside a puzzle (the game puts it back when it resumes).
    this.hud.setTurnedDown(null);
    document.body.classList.add("reviewing", "retrying", "practicing");
    document.body.append(this.panel);
    // The table makes room for the panel: measure again, then deal the first position.
    this.table.resize();
    window.addEventListener("keydown", this.keyHandler);
    if (visit) for (const [target, name] of this.back) target.addEventListener(name, this.lookAgain);
    this.next();
    this.view.focus({ preventScroll: true });
  }

  /** The next puzzle of the set. One being asked that hasn't been answered is skipped and not counted. */
  private next(): void {
    // The day has one puzzle: there is no next one to go to.
    if ((this.set === "daily" || this.review) && this.current) return;
    const puzzles = this.puzzles();
    if (this.wentRound === "say") this.wentRound = "said";
    else if (this.wentRound === "no" && this.current && allSolved(puzzles, this.progress)) this.wentRound = "say";
    let last = this.current?.puzzle.id ?? null;
    // A stored puzzle that doesn't read back (it shouldn't happen) is passed over.
    for (let tries = 0; tries < puzzles.length + 1; tries++) {
      const puzzle = (tries === 0 && !this.current && this.first) || nextPuzzle(puzzles.filter((p) => !this.broken.has(p.id)), this.progress, last, this.shown);
      if (!puzzle) break;
      try {
        this.current = { puzzle, decision: puzzleDecision(puzzle), state: "asking", picked: null, result: null, counted: false, ratingBefore: this.progress.rating, askedAt: 0 };
        this.shown = [...this.shown.filter((id) => id !== puzzle.id), puzzle.id];
        void this.lead();
        return;
      } catch {
        this.broken.add(puzzle.id);
        last = puzzle.id;
      }
    }
    this.current = null;
    this.spot.disarm();
    this.spot.rest();
    this.render();
  }

  /**
   * Plays out the tricks before the decision, a card at a time, each trick staying until Next: the best move
   * may rest on what has gone, and nobody can be asked to know what they were not shown.
   */
  private async lead(): Promise<void> {
    const c = this.current;
    if (!c) return;
    const steps = leadUp(c.puzzle);
    if (steps.length === 0) return this.ask();
    const run = ++this.leading;
    const gone = () => this.closed || this.current !== c || this.leading !== run;
    const pace = Math.max(0.6, this.table.speed);
    const beat = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms * pace));
    const d = c.decision;
    const scores = scoreOf(c.puzzle);
    c.state = "leading";
    c.picked = null;
    this.goOn = null;
    this.trick = 0;
    this.spot.showStep(d, steps[0]!, null, scores, 300);
    this.showTricks(d);
    this.render();
    this.live.textContent = `The hand so far. ${situation(d)}.`;
    await beat(700);
    for (let i = 1; i < steps.length; i++) {
      if (gone()) return;
      const [before, after] = [steps[i - 1]!, steps[i]!];
      playSound("card");
      if (after.tricks.length === before.tricks.length) {
        this.spot.showStep(d, after, null, scores, 300);
        await beat(560);
        continue;
      }
      const trick = after.tricks.at(-1)!;
      this.spot.showStep(d, after, trick, scores, 280);
      await beat(300);
      if (gone()) return;
      await new Promise<void>((resolve) => {
        this.goOn = resolve;
        this.render();
      });
      if (gone()) return;
      this.goOn = null;
      this.trick = after.tricks.length;
      playSound("collect");
      this.spot.showStep(d, after, null, scores, 420);
      this.render();
      await beat(450);
    }
    if (!gone()) this.ask();
  }

  private ask(): void {
    const c = this.current;
    if (!c) return;
    this.leading++;
    this.goOn = null;
    // The clock of the daily board runs from the first time the question is put, not from the tricks before it.
    c.askedAt ||= Date.now();
    c.state = "asking";
    c.picked = null;
    this.spot.ask(c.decision, scoreOf(c.puzzle), (action) => {
      if (this.current === c && c.state === "asking") this.answer(action);
    });
    this.showTricks(c.decision);
    this.render();
    this.live.textContent = `Puzzle: ${CATEGORY_LABELS[c.puzzle.cat]}, ${situation(c.decision)}. Find the best move.`;
  }

  /**
   * The score box beside a puzzle: the match score it was played at, or 0–0 for one from the pack. A
   * mistake of the player's kept from before the score counted has none to show, so the box is titled
   * Tricks and counts those alone (none yet while the bidding is on).
   */
  private showTricks(d: DecisionReview): void {
    const p = this.current?.puzzle;
    const scored = p !== undefined && (p.score !== undefined || p.at === undefined);
    this.hud.setScoreMode(scored ? "match" : "tricks");
    if (!scored && d.before.phase !== "play") this.hud.setTricks([0, 0]);
  }

  /** Counts this showing of the puzzle, once: solved means the first move made was the best one. */
  private count(solved: boolean): void {
    const c = this.current;
    if (!c || c.result !== null || this.review) return;
    c.result = solved;
    void countUse(this.set === "daily" ? "daily" : "puzzle");
    c.ratingBefore = this.progress.rating;
    // The day's puzzle: the first answer of the day is the day's result, and the only one that counts.
    // Opened again later it is there to look at, and moves neither the rating nor the streak.
    if (this.set === "daily") {
      const first = !loadDaily()[dayKey(this.day)];
      if (first) recordDaily(this.day, c.puzzle.id, solved);
      void this.postDaily(first, solved, Date.now() - c.askedAt);
      if (!first) return;
    }
    c.counted = true;
    this.progress = recordResult(c.puzzle, solved);
    // The answer is in and the feedback is up: now is when a badge it earned may be shown.
    recordEvent({ kind: "puzzle", solved, daily: this.set === "daily" });
  }

  /** Posts the day's first result to the leaderboard (when signed in) and draws the board under it. */
  private async postDaily(first: boolean, solved: boolean, ms: number): Promise<void> {
    if (!__ONLINE__ || this.boardShown) return;
    const key = dayKey(this.day);
    if (first) await (await loadApi())?.submitDaily(key, solved, ms);
    if (this.closed) return;
    this.boardShown = await showBoard(this.board, key);
    // Nobody signed in (or a guest): one quiet line says where the board is.
    if (!this.boardShown) this.boardHint = !(await signedIn());
    if (this.closed) return;
    if (this.boardShown || this.boardHint) this.render();
  }

  private answer(action: Action): void {
    const c = this.current;
    if (!c) return;
    const d = c.decision;
    const v = verdictOf(d, action);
    const right = v.grade === "best" || v.grade === "great";
    this.count(right);
    c.picked = action;
    c.state = "answered";
    const tint = v.grade === null ? null : right || v.grade === "good" ? 0x2f8f2f : parseInt(GRADE_COLORS[v.grade].slice(1), 16);
    this.spot.lay(d, scoreOf(c.puzzle), action, tint);
    this.showTricks(d);
    this.render();
    this.live.textContent = `${plain(actionLabel(action, d.before))}: ${right ? "correct" : "not the best move"}.`;
  }

  /** "Try again": the same position, asked afresh (the first answer is the one that counted). */
  private again(): void {
    if (!this.current || this.current.state === "asking" || this.current.state === "leading") return;
    this.ask();
  }

  /** "Show answer": the best move laid out on the table with every option's value. Counts as not solved. */
  private showAnswer(): void {
    const c = this.current;
    if (!c || c.state === "shown" || c.state === "leading") return;
    const d = c.decision;
    if (c.state === "answered" && c.picked && verdictOf(d, c.picked).grade === "best") return;
    this.count(false);
    c.state = "shown";
    this.spot.lay(d, scoreOf(c.puzzle), d.best, 0x2f8f2f);
    this.showTricks(d);
    this.render();
    this.live.textContent = `The answer: ${plain(actionLabel(d.best, d.before))}.`;
  }

  /** A click on a card that isn't a playable one, passed on by the page: a card that may not be played says why. */
  cardClicked(key: string): void {
    if (this.current?.state === "asking") this.spot.cardClicked(key);
  }

  private renderMeta(): void {
    if (this.review) {
      this.meta.replaceChildren(el("span", "practice-kind", "Review"));
      return;
    }
    if (this.visit && this.current?.puzzle === this.first) {
      this.meta.replaceChildren();
      return;
    }
    const streak = this.progress.streak;
    const rating = el("span", "practice-rating", `Puzzle rating ${Math.round(this.progress.rating)}`);
    rating.title = "Goes up when the first move is the best one, by more on harder puzzles";
    this.meta.replaceChildren(rating, el("span", "practice-streak", streak > 0 ? `${streak} in a row` : ""));
  }

  private render(): void {
    this.renderMeta();
    const c = this.current;
    const view = this.view;
    const hadFocus = view.contains(document.activeElement);
    const body = el("div", "retry-body");
    const actions = el("nav", "retry-actions");
    actions.setAttribute("aria-label", "Puzzle");
    if (!c) {
      const note = this.set === "mine" ? "No mistakes of yours to practise yet. Finished games are looked through for them when Practice opens." : "No puzzles here.";
      body.append(el("p", "practice-empty", note));
      actions.append(button("btn primary", "Back", () => this.close()));
      view.replaceChildren(body, actions);
      return;
    }
    const { puzzle: p, decision: d } = c;
    const s = d.before;
    const mine = p.at !== undefined;
    const strong = (action: Action) => {
      const node = el("strong");
      node.append(...actionLabel(action, s));
      return node;
    };

    const top = el("div", "retry-top practice-top");
    // (A hand somebody posted is there to be argued about: not called easy.)
    const kind = el("span", "practice-kind", p === this.first ? CATEGORY_LABELS[p.cat] : `${CATEGORY_LABELS[p.cat]} · ${LEVEL_NAMES[p.level]}`);
    const all = this.puzzles();
    const daily = this.set === "daily";
    const count = el("span", "detail-count", this.review ? "Missed in your rush" : daily ? `Daily · ${dayLabel(this.day)}` : `${all.filter((x) => this.progress.done[x.id]?.solved).length} / ${all.length} solved`);
    count.title = daily ? "Today's puzzle: the same one for everybody" : `${SET_LABELS[this.set]}: puzzles solved at the first move`;
    // Somebody who came to see one hand has not taken up a set of 154, or a rating.
    const posted = this.visit !== null && p === this.first;
    top.append(kind, ...(posted ? [] : [count]));
    const source = mine ? ` · from your game of ${dateFormat.format(p.at)}` : "";
    body.append(...(posted && c.state !== "asking" ? [] : [top]), el("div", "detail-where", `${situation(d)}${source}`));

    const v = c.picked ? verdictOf(d, c.picked) : null;
    const right = v !== null && (v.grade === "best" || v.grade === "great");
    const solved = c.state === "shown" || (c.state === "answered" && right);
    const other = mine ? "your move in the game" : "the usual move";
    // One of the player's own mistakes that the score decided: win chances, as its review gave them. Else expected points.
    const scored = byScore(d);
    // Where a game begun from this hand would start: after the move just made, or at the question if the answer was shown.
    const on = this.visit && c.state !== "asking" && c.state !== "leading" ? onward(p, c.state === "shown" ? null : c.picked) : null;
    const waiting = (this.waited = this.visit?.waiting() ?? false);
    const lead = `${scored ? winLost(d) : d.loss.toFixed(2)} more than ${other}, `;
    const worth = (action: Action, value: number) => {
      const win = scored ? winOf(d, action) : null;
      return win === null ? `worth about ${signed(value)} expected points` : `${winShown(win)} to win the game from here`;
    };

    if (c.state === "leading") {
      const ask = el("div", "retry-ask");
      ask.append(el("strong", "", "The hand so far. "), "Watch what goes.");
      const slot = el("div", "count-slot");
      slot.append(el("div", "count-now", ["First trick", "Second trick", "Third trick", "Fourth trick"][this.trick] ?? "Next trick"));
      body.append(ask, slot);
      const skip = button("btn secondary", "Skip to the question", () => this.ask());
      const on = button("btn primary retry-next forward", ["Next ", el("span", "", "▶")], () => this.goOn?.());
      on.title = "On from this trick (Enter)";
      on.disabled = this.goOn === null;
      actions.append(skip, on);
      view.replaceChildren(body, actions);
      if (hadFocus) view.focus({ preventScroll: true });
      return;
    }
    if (c.state === "asking") {
      if (this.wentRound === "say") body.append(el("p", "retry-tally", "Every puzzle here is solved at the first move. They come round again, the least practised first."));
      const ask = el("div", "retry-ask");
      const how = s.phase === "play" ? "Play a card from your hand." : s.phase === "discard" ? "Choose the card to discard." : "Make your bid on the table.";
      ask.append(el("strong", "", "Find the best move. "), how);
      const cards = s.phase === "play" || s.phase === "discard";
      const keys = keysLine(`Keys: ${cards ? "1–6 pick the card in that place" : "the bid keys as in the game"} · B shows the answer${this.set === "daily" || this.review ? "" : " · N skips"} · Esc leaves`);
      body.append(ask, keys);
    } else {
      const miss = v && !right && v.grade !== null ? missOf(d, v, c.picked!) : null;
      const tone = c.state === "shown" ? "shown" : v!.grade === null ? "none" : right ? "good" : miss!.near ? "near" : "bad";
      const box = el("div", `retry-feedback tone-${tone}`);
      box.setAttribute("role", "status");
      const head = el("div", "retry-head");
      const text = el("p", "retry-text");
      if (c.state === "shown") {
        const label = el("span", "", "The answer: ");
        label.append(strong(d.best));
        head.append(gradeBadge("best"), label);
        text.append(`${worth(d.best, d.bestValue).replace(/^w/, "W")}, ${lead}`, strong(d.chosen), ".");
      } else if (v!.grade === null || v!.gap === null) {
        head.append(el("span", "", "Not rated"));
        text.append(strong(c.picked!), " isn't among the options scored for this puzzle.");
      } else if (right) {
        head.append(gradeBadge("best"), el("span", "", c.result ? "Correct!" : v!.isBest ? "That's it." : "As good as the best."));
        text.append(strong(c.picked!), ` is ${worth(c.picked!, v!.value!)}, ${lead}`, strong(d.chosen), ".");
      } else {
        // No grade here: a puzzle answer is right or it is short of the best, and "Blunder" on a sound
        // bid that had a stronger version reads as "that bid was wrong".
        head.append(el("span", "", miss!.head));
        const bestWin = scored ? winOf(d, d.best) : null;
        const pickedWin = scored ? winOf(d, c.picked!) : null;
        if (bestWin !== null && pickedWin !== null) text.append(strong(c.picked!), ` is ${winShown(pickedWin)} to win the game from here; the best move wins ${winGap(bestWin, pickedWin)} more.`);
        else text.append(strong(c.picked!), ` is worth about ${signed(v!.value!)} expected points; the best move is worth ${v!.gap.toFixed(2)} more.`);
        if (v!.same) text.append(mine ? " It is the move you made in the game." : " That is the move this puzzle is built around: the usual one, but not the best here.");
      }
      box.append(head);
      // One sentence on why; the figures are behind "The numbers". Once solved, what the score did is said first; before that it would give the answer away.
      const why = solved ? (scoreSentence(d) ?? insightOf(d, d.chosen)) : c.picked ? ((scored ? null : hintFor(d, c.picked)) ?? nudge(p.cat, d, c.picked)) : null;
      if (why) box.append(el("p", "retry-why", why));
      else box.append(text);
      // The first answer is the one that counts: say what it did to the rating.
      if (c.result !== null && c.counted && !posted) {
        const change = Math.round(this.progress.rating) - Math.round(c.ratingBefore);
        const counted = el("p", `practice-counted ${c.result ? "up" : "down"}`);
        counted.append(c.result ? "Solved at the first move" : "Not solved at the first move", ` · puzzle rating ${change >= 0 ? "+" : "−"}${Math.abs(change)}`);
        box.append(counted);
      }
      if (daily) {
        // The day's result is the first answer of the day, whatever is tried afterwards.
        const log = loadDaily();
        const today = log[dayKey(this.day)];
        if (today) {
          // The one streak there is: days on which anything was played (progress/habits.ts).
          const run = streakName(dayStreak());
          const line = el("p", `practice-counted ${today.solved ? "up" : "down"}`);
          line.append(`Daily puzzle, ${dayLabel(this.day)}: ${today.solved ? "solved first try" : "missed"}`, run ? ` · ${run}` : "", ". A new one tomorrow.");
          box.append(line);
        }
      }
      body.append(box);
      if (posted && on && !waiting) body.append(el("p", "retry-invite", inviteText(on.here, c.state === "shown" ? "shown" : right ? "right" : "wrong", this.visit!.first)));
      const numbers = el("details", "practice-numbers");
      numbers.open = this.numbersOpen;
      numbers.addEventListener("toggle", () => (this.numbersOpen = numbers.open));
      numbers.append(el("summary", "", "The numbers"));
      if (why) numbers.append(text);
      if (daily && c.result !== null && this.boardShown) body.append(this.board);
      else if (daily && c.result !== null && this.boardHint) body.append(el("p", "practice-counted practice-board-hint", "Sign in under Online to see today's board."));
      if (solved) {
        const title = [scored ? "Your team's chance of winning the game, and its expected points this hand, judged on what you could see" : "Expected points for your team this hand, judged on what you could see"];
        const options = optionsBox(d, { title, chosenTag: mine ? "in the game" : "usual", tried: c.state === "answered" ? c.picked : null, triedTag: "you", bestOnly: true });
        // Which way the puzzle was judged: a spot from a game at the score it was played at, one of the pack's on the hand's points alone.
        options.append(el("p", "options-note", d.match ? `Judged at the score it was played at, ${d.match.score[0]}–${d.match.score[1]}, as the review of that game judged it.` : mine ? "Judged on the points of the hand alone." : "Judged at 0–0, where the best move is the one worth the most points in the hand. Near the end of a game the score can change the answer."));
        numbers.append(options);
        const facts = factsOf(d, HUMAN);
        if (facts.length > 0) {
          const ul = el("ul", "detail-reasons");
          for (const t of facts) ul.append(el("li", "", t));
          numbers.append(ul);
        }
      }
      numbers.append(contextBox(d));
      body.append(numbers);
    }
    if (c.state === "asking") body.append(contextBox(d));

    // The way forward is the one gold button, at the right; what looks back at this puzzle is beside it, plain.
    const again = button("btn secondary", [againIcon(), "Try again"], () => this.again());
    again.title = "The same puzzle again (R)";
    const answer = button("btn secondary", this.visit ? [el("span", "wide-word", "Show answer"), el("span", "narrow-word", "Answer")] : "Show answer", () => this.showAnswer());
    answer.title = "Show the best move (B)";
    // Under the hand of a link the way forward is to play it: another puzzle stands beside that, plain.
    const onFirst = posted && on !== null && !waiting;
    const next = button(`btn ${c.state !== "asking" && !onFirst ? "primary" : "secondary"} retry-next${onFirst ? "" : " forward"}`, [c.state === "asking" ? "Skip " : this.visit ? "Another hand " : "Next puzzle ", ...(onFirst ? [] : [el("span", "", "▶")])], () => this.next());
    next.title = c.state === "asking" ? "Another puzzle; this one isn't counted (N or →)" : "The next puzzle (N or →)";
    // (Solved by somebody who came by a link, the game takes the place of the same hand again.)
    if (c.state !== "asking" && !(this.visit && solved)) actions.append(again);
    if (c.state === "asking" && s.phase === "play" && s.tricks.length > 0) {
      const watch = button("btn secondary", [againIcon(), "Watch again"], () => void this.lead());
      watch.title = "The tricks before this, once more";
      actions.append(watch);
    }
    if (!solved) actions.append(answer);
    if (daily) {
      // One puzzle a day: once it is answered there is the result to share and the way back, no next one.
      if (c.result !== null) {
        // Short names: up to four buttons share this row, on a phone too.
        actions.append(shareButton("btn secondary", this.day, "Share"));
        const back = button("btn primary retry-next forward", this.exits.up ? "Back" : "Done", () => this.close());
        back.title = this.exits.up ? `Back to ${this.exits.up} (Esc)` : "Back to the table (Esc)";
        actions.append(back);
      }
    } else if (this.review) {
      if (c.state !== "asking") actions.append(button("btn primary retry-next forward", "Back to results", () => this.close()));
    } else if (this.visit && c.state !== "asking") {
      const go = (to: Onward | null) => {
        this.visit!.go(to);
        this.close();
      };
      const play = waiting
        ? button("btn secondary", "Back to your game", () => go(null))
        : button(`btn ${onFirst ? "primary forward" : "secondary"}`, [!on ? "Play a full game" : on.here ? "Play it out" : "Play this hand", ...(onFirst ? [" ", el("span", "", "▶")] : [])], () => go(on));
      if (!waiting) play.title = "Against bots, and on to a full game to 10, with every move of yours looked at";
      // The gold button is the last, at the right. Short of the answer there is no room for another hand as well.
      if (!onFirst) actions.append(play, next);
      else actions.append(...(solved ? [next] : []), play);
    } else if (this.puzzles().length > 1 || c.state !== "asking") actions.append(next);
    // On a short screen the invitation is below the fold: the least of it stands over the button.
    if (onFirst) actions.prepend(el("p", "retry-invite-short", `A game against bots${this.visit!.first ? ". Free, no sign-up" : ""}`));

    view.replaceChildren(body, actions);
    if (hadFocus) view.focus({ preventScroll: true });
  }

  /** Re-lays the position instantly, e.g. after a resize. */
  relayout(): void {
    this.spot.relayout();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.leading++;
    this.spot.release();
    window.removeEventListener("keydown", this.keyHandler);
    for (const [target, name] of this.back) target.removeEventListener(name, this.lookAgain);
    this.panel.remove();
    document.body.classList.remove("reviewing", "retrying", "practicing");
    this.hud.setScoreMode("match");
    this.table.setHighlights(new Map());
    this.hud.clearBids();
    this.table.resize();
    this.onClose();
  }
}

// The Practice sheet: where a set is picked

function tile(value: string, name: string, detail = ""): HTMLDivElement {
  const node = el("div", "stat-tile");
  node.append(el("div", "stat-value", value), el("div", "stat-name", name));
  if (detail) node.append(el("div", "stat-detail", detail));
  return node;
}

/** The puzzles of a set from the pack and the player's own. */
function puzzlesOf(set: PuzzleSet, mine: readonly PuzzleData[]): readonly PuzzleData[] {
  if (set === "daily") {
    const today = dailyPuzzle(PACK, dayOf(new Date()));
    return today ? [today] : [];
  }
  return set === "mine" ? mine : set === "all" ? PACK : PACK.filter((p) => p.cat === set);
}

/** The day's puzzle at the top of the sheet: how today went, the day streak, and the result to share. */
function dailyRow(): HTMLElement {
  const day = dayOf(new Date());
  const log = loadDaily();
  const today = log[dayKey(day)];
  // The day streak (any play counts a day: progress/habits.ts), not a run of dailies solved.
  const streak = dayStreak().current;
  const wrap = el("div", "practice-daily");
  const b = el("button", `practice-set practice-daily-go${today ? (today.solved ? " solved" : " missed") : ""}`);
  b.type = "button";
  const text = el("span", "practice-set-text");
  const note = today ? (today.solved ? "Solved first try. A new one tomorrow" : "Missed today. A new one tomorrow") : "One puzzle a day, the same for everyone. Not played yet";
  text.append(el("span", "practice-set-name", `Daily puzzle · ${dayLabel(day)}`), el("span", "practice-set-note", note));
  const count = el("span", "practice-set-count", !today ? "Play" : streak > 0 ? `🔥 ${streak}` : today.solved ? "✓" : "✗");
  count.title = today && streak > 0 ? `${streak}-day streak: days in a row you played something` : "";
  b.append(text, count);
  b.setAttribute("aria-label", `Daily puzzle, ${dayLabel(day)}: ${note}${streak > 0 ? `. ${streak}-day streak` : ""}`);
  b.addEventListener("click", () => choosePanel(b, "set:daily"));
  wrap.append(b);
  if (today) wrap.append(shareButton("chip chip-btn practice-daily-share", day));
  return wrap;
}

/**
 * Today's deal under the day's puzzle: four hands, the same for everyone, set beside what an Expert bot
 * made of them (src/today). The row says where the player stands with it and opens it.
 */
function todayRow(): HTMLElement {
  const status = todayStatus();
  const wrap = el("div", "practice-daily practice-today");
  const b = el("button", `practice-set practice-today-go ${status.state}`);
  b.type = "button";
  const text = el("span", "practice-set-text");
  const note =
    status.state === "new"
      ? "Four hands, the same for everyone, set beside an Expert bot's. Not played yet"
      : status.state === "playing"
        ? `Hand ${status.hand} of 4, as you left it`
        : status.bot === null
          ? "Played. New hands tomorrow"
          : `${verdict(status.score, status.bot)}. New hands tomorrow`;
  text.append(el("span", "practice-set-name", `Today's deal · ${dayLabel(status.day)}`), el("span", "practice-set-note", note));
  const count = el("span", "practice-set-count", status.state === "new" ? "Play" : status.state === "playing" ? "Resume" : "");
  if (status.state === "done") {
    // The four hands as the squares the shared result has; the score alone until the bot's is known.
    const botHands = status.botHands;
    if (botHands) count.append(...status.hands.map((mine, i) => el("span", `today-square ${versus(mine, botHands[i] ?? 0)}`)));
    else count.textContent = points(status.score);
    count.classList.add("today-squares");
    count.title = `Your points less the other side's over the four hands: ${points(status.score)}`;
  }
  b.append(text, count);
  b.setAttribute("aria-label", `Today's deal, ${dayLabel(status.day)}: ${note}${status.state === "done" ? `. Your score ${points(status.score)}` : ""}`);
  b.addEventListener("click", () => choosePanel(b, "today"));
  wrap.append(b);
  return wrap;
}

/** The two ways to run a Rush, with the best score of each. */
function rushRow(): HTMLElement {
  const bests = loadBests();
  const wrap = el("div", "practice-rush");
  const notes: Record<RushMode, string> = {
    timed: `${RUSH_SECONDS / 60} minutes, three strikes. Easy puzzles first`,
    survival: "No clock, three strikes. How far can you go?",
  };
  for (const mode of RUSH_MODES) {
    const b = el("button", "practice-set practice-rush-go");
    b.type = "button";
    const text = el("span", "practice-set-text");
    text.append(el("span", "practice-set-name", RUSH_LABELS[mode]), el("span", "practice-set-note", notes[mode]));
    const best = el("span", "practice-set-count", bests[mode] > 0 ? `Best ${bests[mode]}` : "Play");
    b.append(text, best);
    b.setAttribute("aria-label", `${RUSH_LABELS[mode]}: ${notes[mode]}${bests[mode] > 0 ? `. Best ${bests[mode]}` : ""}`);
    b.addEventListener("click", () => choosePanel(b, `rush:${mode}`));
    wrap.append(b);
  }
  return wrap;
}

/** The lessons in keeping track of the cards: Count trump, the three others, and the Memory game of all of them. */
function lessonRows(): HTMLElement {
  const wrap = el("div", "practice-sets practice-lessons");
  const run = loadBestRun();
  const memory = loadLessons().memory?.best ?? 0;
  for (const [id, name, best] of [
    ["count", "Count trump", run],
    ...TABLE_LESSONS.map((l) => [l, TITLES[l], l === "memory" ? memory : 0] as const),
  ] as const) {
    const note = NOTES[id];
    const b = el("button", "practice-set");
    b.type = "button";
    const text = el("span", "practice-set-text");
    text.append(el("span", "practice-set-name", name), el("span", "practice-set-note", note));
    const count = el("span", "practice-set-count", best > 0 ? `Best ${best}` : "");
    if (best > 0) count.title = `Best run: ${best} right in a row`;
    b.append(text, count);
    b.setAttribute("aria-label", `${name}: ${note}${best > 0 ? ` Best run: ${best} right in a row` : ""}`);
    b.addEventListener("click", () => choosePanel(b, `lesson:${id}`));
    wrap.append(b);
  }
  return wrap;
}

interface Home {
  readonly body: HTMLDivElement;
  /** Brings the "Your mistakes" row up to date while games are still being looked through. */
  update(scan: MineScan): void;
}

function homeSheet(progress: Progress, scan: MineScan, today: boolean): Home {
  const body = el("div", "sheet practice-sheet");
  const scroll = el("div", "sheet-scroll");
  const tiles = el("div", "stat-tiles practice-tiles");
  const solvedInPack = PACK.filter((p) => progress.done[p.id]?.solved).length;
  tiles.append(
    tile(String(Math.round(progress.rating)), "Puzzle rating", "Up for a first-move solve"),
    tile(`${solvedInPack} of ${PACK.length}`, "Pack solved", solvedCount(progress) > solvedInPack ? `${solvedCount(progress) - solvedInPack} more of your own` : "At the first move"),
    tile(String(progress.streak), "In a row", `Best ${progress.bestStreak}`),
  );
  if (PACK.length > 0) {
    scroll.append(el("div", "sheet-heading", "Today"), dailyRow());
    if (today) scroll.append(todayRow());
    // Once today's puzzle is answered, and with a signed-in player, the day's board sits under it.
    if (__ONLINE__ && loadDaily()[dayKey(dayOf(new Date()))]) {
      const box = el("div", "practice-board");
      void showBoard(box, dayKey(dayOf(new Date()))).then((shown) => {
        if (shown) scroll.querySelector(".practice-daily")?.after(box);
      });
    }
    scroll.append(el("div", "sheet-heading", "Lessons"), lessonRows());
    scroll.append(el("div", "sheet-heading", "Puzzle Rush"), rushRow());
  }
  scroll.append(tiles, el("p", "practice-intro", "Each puzzle is one decision where the best move is not the usual one: it is worth at least 0.3 expected points more, checked on hundreds of deals of the unseen cards."));

  const list = el("div", "practice-sets");
  const row = (set: PuzzleSet, note: string) => {
    const puzzles = puzzlesOf(set, scan.mine);
    const solved = puzzles.filter((p) => progress.done[p.id]?.solved).length;
    const b = el("button", "practice-set");
    b.type = "button";
    const text = el("span", "practice-set-text");
    const noteNode = el("span", "practice-set-note", note);
    text.append(el("span", "practice-set-name", SET_LABELS[set]), noteNode);
    const countNode = el("span", "practice-set-count", `${solved} / ${puzzles.length}`);
    const bar = el("span", "practice-set-bar");
    const fill = el("span", "practice-set-fill");
    fill.style.width = puzzles.length ? `${(100 * solved) / puzzles.length}%` : "0";
    bar.append(fill);
    bar.setAttribute("aria-hidden", "true");
    b.append(text, countNode, bar);
    b.disabled = puzzles.length === 0;
    b.setAttribute("aria-label", `${SET_LABELS[set]}: ${solved} of ${puzzles.length} solved`);
    b.addEventListener("click", () => choosePanel(b, `set:${set}`));
    list.append(b);
    return { button: b, note: noteNode, count: countNode, fill };
  };
  row("all", "The whole pack, easiest first");
  // A kind the pack has nothing of is left out (the player's own mistakes can still be of that kind).
  for (const c of CATEGORIES) if (PACK.some((p) => p.cat === c)) row(c, CATEGORY_NOTES[c]);
  scroll.append(el("div", "sheet-heading", "Puzzle pack"), list);

  const own = el("div", "practice-sets");
  list.after(el("div", "sheet-heading", "From your games"), own);
  const mineRow = (() => {
    // Built into its own list, under its own heading.
    const made = row("mine", "");
    own.append(made.button);
    return made;
  })();
  const update = (now: MineScan) => {
    const solved = now.mine.filter((p) => progress.done[p.id]?.solved).length;
    mineRow.count.textContent = `${solved} / ${now.mine.length}`;
    mineRow.fill.style.width = now.mine.length ? `${(100 * solved) / now.mine.length}%` : "0";
    mineRow.button.disabled = now.mine.length === 0;
    mineRow.button.setAttribute("aria-label", `Your mistakes: ${solved} of ${now.mine.length} solved`);
    const checking = now.left > 0 ? `Looking through your games: ${now.total - now.left} of ${now.total} done` : "";
    mineRow.note.textContent = checking || (now.mine.length ? "Mistakes and blunders from your finished games" : "None yet: mistakes and blunders from your finished games turn up here");
  };
  update(scan);
  body.append(scroll);
  return { body, update };
}

export interface PracticeHost {
  readonly hud: Hud;
  readonly table: Table3D;
  /** The finished games, newest first. */
  readonly history: () => readonly HistoryEntry[];
  /** Shows a screen that owns the table and resolves when it closes. */
  readonly open: (make: (done: () => void) => { relayout(): void; cardClicked?(key: string): void }) => Promise<void>;
  /** Called before the first puzzle goes on the table, which the game had until then. */
  readonly takeTable: () => void;
  /**
   * Today's deal was picked: the sheet closes and the loop ends at once, and the page opens it.
   * Left out, the sheet has no row for it.
   */
  readonly today?: () => void;
  /** A kind of puzzle to go straight to (from the skill profile in Stats); the sheet is there on the way back. */
  readonly start?: Category;
}

type LessonHost = Pick<PracticeHost, "hud" | "table" | "open" | "takeTable">;

/** Puts a lesson on the table; resolves when it is left. */
const openLesson = ({ table, hud, open }: LessonHost, lesson: "count" | TableLesson, exits: Exits): Promise<void> =>
  open((done) => (lesson === "count" ? new CountView(table, hud, done, exits) : new LessonView(lesson, table, hud, done, exits)));

/** The lessons on a sheet of their own (the Menu's row and the home page). Resolves as practiceLoop does, and with whether the sheet's way back was taken. */
export async function lessonsLoop(host: LessonHost, backLabel?: string): Promise<{ borrowed: boolean; back: boolean }> {
  let borrowed = false;
  let left = false;
  for (;;) {
    const body = el("div", "sheet practice-sheet");
    const scroll = el("div", "sheet-scroll");
    scroll.append(el("p", "practice-intro", "Short lessons in keeping track of the cards. Watch a hand, then answer from memory."), lessonRows());
    body.append(scroll);
    const choice = await host.hud.showPanel("Lessons", [body], [{ id: "back", label: backLabel ?? "Done" }], { escapeId: "back", closeId: "close", className: "sheet-panel" });
    if (!choice.startsWith("lesson:")) return { borrowed, back: choice === "back" && backLabel !== undefined };
    if (!borrowed) host.takeTable();
    borrowed = true;
    await openLesson(host, choice.slice(7) as "count" | TableLesson, { up: "Lessons", leave: () => (left = true) });
    if (left) return { borrowed, back: false };
  }
}

/**
 * Practice from start to finish: the sheet where a set is picked, the puzzles, and back to the sheet.
 * Resolves with whether a puzzle was put on the table, so the caller can put back what was there.
 */
export async function practiceLoop(host: PracticeHost): Promise<boolean> {
  let borrowed = false;
  /** Close was pressed on a puzzle or a Rush: all the way back to the table, not to the sheet. */
  let left = false;
  const exits: Exits = { up: "Practice", leave: () => (left = true) };
  let scan: MineScan = { left: 0, total: 0, mine: loadPractice().mine };
  let home: Home | null = null;
  let first = true;
  // Finished games not yet looked through are reviewed in the background while Practice is open.
  const stop = scanHistory(host.history(), (now) => {
    scan = now;
    home?.update(now);
  });
  // Where a badge unlocked by a puzzle or a Rush is shown (the toast listens once this is in).
  void import("../progress/ui").catch(() => {});
  try {
    for (;;) {
      const progress = loadPractice().progress;
      home = homeSheet(progress, scan, host.today !== undefined);
      const started = overall(progress).tried > 0;
      const straight = first && host.start && puzzlesOf(host.start, scan.mine).length > 0 ? `set:${host.start}` : null;
      first = false;
      const choice = straight ?? await host.hud.showPanel(
        "Practice",
        [home.body],
        [
          // Done at the left, the way forward at the right in gold; Close is in the corner, as on every sheet.
          { id: "close", label: "Done" },
          { id: "set:all", label: started ? "Continue the pack" : "Start the pack", primary: true },
          ...(started ? [{ id: "reset", label: "Reset practice progress", minor: true }] : []),
        ],
        { escapeId: "close", closeId: "close", className: "sheet-panel" },
      );
      home = null;
      if (choice === "today") {
        host.today?.();
        break;
      }
      if (choice === "reset") {
        const sure = await host.hud.showPanel(
          "Reset practice progress?",
          ["Your puzzle rating goes back to 1200 and your run of solves and every puzzle's result are forgotten, so the pack starts over. Puzzles from your own mistakes are kept, and so are your bests in Puzzle Rush and Count trump. This can't be undone."],
          [
            { id: "keep", label: "Keep it", primary: true },
            { id: "reset", label: "Reset progress", danger: true },
          ],
          { escapeId: "keep" },
        );
        if (sure === "reset") resetProgress();
        continue;
      }
      if (choice.startsWith("rush:")) {
        const mode = choice.slice(5) as RushMode;
        if (!borrowed) host.takeTable();
        borrowed = true;
        await host.open((done) => {
          let inner: { relayout(): void; cardClicked?(key: string): void } | null = null;
          const view: RushView = new RushView(
            mode,
            PACK,
            host.table,
            host.hud,
            done,
            (puzzle, back) => {
              const out = () => {
                inner = null;
                back();
              };
              // Close on the missed puzzle leaves the Rush under it too.
              inner = new PracticeView("all", () => [puzzle], host.table, host.hud, out, true, { up: "Results", leave: () => (view.close(), exits.leave?.()) });
            },
            { exits },
          );
          return { relayout: () => (inner ?? view).relayout(), cardClicked: (key) => (inner ?? view).cardClicked?.(key) };
        });
        if (left) break;
        continue;
      }
      if (choice.startsWith("lesson:")) {
        if (!borrowed) host.takeTable();
        borrowed = true;
        await openLesson(host, choice.slice(7) as "count" | TableLesson, exits);
        if (left) break;
        continue;
      }
      if (!choice.startsWith("set:")) break;
      const set = choice.slice(4) as PuzzleSet;
      if (puzzlesOf(set, scan.mine).length === 0) continue;
      if (!borrowed) host.takeTable();
      borrowed = true;
      await host.open((done) => new PracticeView(set, () => puzzlesOf(set, scan.mine), host.table, host.hud, done, false, exits));
      if (left) break;
    }
  } finally {
    stop();
  }
  return borrowed;
}
