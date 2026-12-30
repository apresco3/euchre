import "./style.css";
import { cardKey } from "./engine/cards";
import { SEATS } from "./engine/hand";
import type { MatchAnalysis } from "./analysis/client";
import type { MatchState } from "./engine/match";
import { GameController, type GameSettings, HUMAN, type MatchEndChoice, type SameStart } from "./game/controller";
import { unseenMoves, withoutUnseen } from "./egn/unseen";
import { type CoveredMove, coveredNote, keepCovered, loadCovered, withoutCovered } from "./game/covered";
import { type Earlier, type Skip, loadSameCards, playedOn, withoutSkipped, worstGrades } from "./game/skip";
import { handPicker, practiceNote } from "./ui/skipText";
import type { HandState } from "./engine/hand";
import type { DecisionReview, GameReview, HandReview } from "./analysis/analyze";
import type { ReplayView } from "./ui/replay";
import type { ReviewSpot, ReviewUi } from "./ui/review";
import { Table3D } from "./table/scene";
import { celebrate, handMoment } from "./table/moments";
import { Hud, type PanelButton, SEAT_NAMES, TEAM_NAMES, playerIsYou, playerPossessive, setPlayerName, typingOrShortcut, updateUiScale } from "./ui/hud";
import { refSpot } from "./launch/reviewRef";
import type { Onward } from "./puzzles/onward";
import { clearSharedLink, gameNote, readSharedLink } from "./ui/share";
import { DEFAULT_LEVEL, type StoredMatch, clearFinishedMatch, loadFinishedMatch, loadSavedMatch, saveFinishedMatch, wasAsked } from "./game/save";
import { type HistoryEntry, clearHistory, loadHistory, recordMatch, recordReviewAccuracy } from "./game/history";
import { decodeMatch } from "./engine/record";
import type { BotLevel } from "./ai/search";
import { BotClient } from "./ai/client";
import { botSearch, playsToScore } from "./game/botSeed";
import { SteadyBot } from "./game/steadyBot";
import { scoresBefore } from "./engine/timeline";
import { TODAY_LEVEL, todaySeed } from "./today/deal";
import { leaveToday, onTodayActive, setTodayActive, setTodayOpener, todayActive, todayOnTable, todayStatus } from "./today/index";
import { observe } from "./engine/view";
import type { Action } from "./engine/hand";
import { seatNumbersOn, setSeatNumbers } from "./ui/seatPlace";
import { LEVEL_LABELS, SPEED_FACTORS, type Settings, isFirstVisit, loadSettings, openSettings, saveSettings, settingsKept } from "./ui/settings";
import { countVisit } from "./launch/counts";
import { type UsedPart, countUse } from "./launch/uses";
import { askInstall, dismissTip, installWay, tipDismissed, tipFor, watchInstall } from "./launch/install";
import { openHelp, openWelcome } from "./ui/help";
import { HomePage, type HomePlace, readHome } from "./ui/home";
import { MENU_ORDER, type MenuOutcome, type MenuRow, menuChanged, menuIcon, menuRow, menuWaiting, onMenuChange, openMenu, registerMenuRow } from "./ui/menu";
import { setSoundEnabled } from "./ui/sound";
import { didWell, lastHandLine, matchStats } from "./ui/summary";
import { dailyPuzzle, dayKey, dayLabel, dayOf, loadDaily } from "./puzzles/daily";
import { setFourColor } from "./table/cardArt";
import { readOnlineLink, returningFromSignIn, sharingLive, wantsOnlineAtStart } from "./online/config";
import type { Online, OnlineOverlay } from "./online/ui/index";

/** Whether the online features (accounts, friend tables, watching) are built in: see vite.config.ts. */
declare const __ONLINE__: boolean;

// Before anything is measured: on a big monitor the interface is drawn larger.
updateUiScale();

const canvas = document.querySelector<HTMLCanvasElement>("#table")!;
const table = new Table3D(canvas);
const hud = new Hud(document.body);
// The table is drawn in the next frame; the "setting the table" notice in index.html goes with it.
requestAnimationFrame(() => document.getElementById("boot")?.remove());

/**
 * What the first deal doesn't need is fetched apart from the rest (each its own built file): the game
 * analysis, the review and replay screens, Stats and the share dialog. They are fetched in the background
 * a moment after the table is up (see the end of this file), so each is there by the time it is asked for.
 * A failed fetch is forgotten, so asking again tries again.
 */
function lazy<T>(load: () => Promise<T>): () => Promise<T> {
  let loading: Promise<T> | null = null;
  return () =>
    (loading ??= load().catch((error: unknown) => {
      loading = null;
      throw error;
    }));
}
type AnalysisKit = Pick<typeof import("./analysis/client"), "MatchAnalysis"> & Pick<typeof import("./analysis/analyze"), "latestReview" | "nextReview" | "setNextReview" | "summarize">;
/** The analysis kit once it has arrived, for the places that can't wait for it. */
let analysisKit: AnalysisKit | null = null;
const loadAnalysis = lazy(async (): Promise<AnalysisKit> => {
  const [client, analyze] = await Promise.all([import("./analysis/client"), import("./analysis/analyze")]);
  return (analysisKit = { MatchAnalysis: client.MatchAnalysis, latestReview: analyze.latestReview, nextReview: analyze.nextReview, setNextReview: analyze.setNextReview, summarize: analyze.summarize });
});
const loadReviewUi = lazy(async () => {
  const [review, replay, whatIf, whatIfRules, luck, split] = await Promise.all([import("./ui/review"), import("./ui/replay"), import("./ui/whatIf"), import("./game/whatIf"), import("./ui/reviewLuck"), import("./analysis/luck")]);
  return { luckResult: luck.luckResult, splitLuck: split.splitLuck, ReviewView: review.ReviewView, ReplayView: replay.ReplayView, WhatIfView: whatIf.WhatIfView, whatIfSpot: whatIfRules.whatIfSpot, playOutAllowed: whatIfRules.playOutAllowed };
});
const loadStats = lazy(() => import("./ui/stats"));
const loadShareSheet = lazy(() => import("./ui/shareSheet"));
/** Games from other apps (src/egn): the sheet that asks for the file, and what reads it. */
const loadEgn = lazy(() => import("./egn/sheet"));
/** Practice: the puzzle pack, the puzzle screen and the look through your own games for mistakes. */
const loadPractice = lazy(() => import("./ui/practice"));
/** Puzzle Rush's own screen (it comes with Practice's files), for starting a run straight from the Menu. */
const loadRush = lazy(() => import("./ui/rush"));
/** Today's deal: its introduction, the chip while its four hands are played, and its result (src/today). */
const loadToday = lazy(() => import("./today/ui"));
/** The Hand lab: its screen and the engine behind it (src/lab), fetched when it is first opened. */
const loadLab = lazy(() => import("./ui/lab"));
/** "Settle it": the hands players argue about and their answers (src/settle), fetched when it is first opened. */
const loadSettle = lazy(() => import("./ui/settle"));
/** The feedback sheet (src/launch), fetched when it is first opened. */
const loadFeedback = __ONLINE__ ? lazy(() => import("./launch/feedbackSheet")) : null;
/** Progress: the game rating, badges and the week's goals, with what shows them (the strip under a result, the toast). */
const loadProgress = lazy(() => import("./progress/ui"));

/**
 * Waits for one of those parts, asking to try again if it can't be fetched (the connection dropped before
 * the files were kept for offline play). Only for moments when no dialog is up: this one would replace it.
 */
async function need<T>(load: () => Promise<T>): Promise<T> {
  for (;;) {
    try {
      return await load();
    } catch (error) {
      console.error(error);
      const choice = await hud.showPanel(
        "Couldn't load that",
        ["Part of the game didn't download. Check your connection and try again."],
        [
          { id: "retry", label: "Try again", primary: true },
          { id: "reload", label: "Reload the page" },
        ],
      );
      if (choice === "reload") location.reload();
    }
  }
}

/**
 * How many workers review the hands while the game is being played. A desktop leaves it to the analysis
 * (the cores less one, up to six). A phone or tablet gets two at most: its fast cores are few, the table's
 * animations and the bots need them, and six busy workers through a whole game is heat and battery for a
 * review that two keep up with easily (a hand takes a minute to play and seconds to review).
 * Reviews started from scratch (a shared game, one from Stats) always get the full pool: you are waiting on those.
 */
function liveWorkers(): number | undefined {
  const cores = navigator.hardwareConcurrency || 4;
  const saveData = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData === true;
  const handheld = window.matchMedia("(pointer: coarse)").matches && !window.matchMedia("(any-pointer: fine)").matches;
  if (!handheld && !saveData && cores > 4) return undefined;
  return Math.max(1, Math.min(2, cores - 2));
}
/** The review reads the other seats as the bots that were actually at the table (Casual, Strong or Expert). */
const newLiveAnalysis = (kit: AnalysisKit, level: BotLevel = game.level): MatchAnalysis => {
  const analysis = new kit.MatchAnalysis(HUMAN, undefined, liveWorkers());
  analysis.setLevel(level);
  return analysis;
};

const params = new URLSearchParams(location.search);
const autoplay = params.has("autoplay");
/** `?speed=` (a development aid) wins over the speed setting. */
const speedOverride = params.has("speed") ? Number(params.get("speed")) : null;

// Asked before anything is stored: a browser with nothing of the game in it gets the welcome sheet.
const firstVisit = isFirstVisit();
const settings = loadSettings();
const gameSettings: GameSettings = { botLevel: settings.botLevel, autoplay };

/** Puts the settings into effect; `redraw` when the deck's colors may have changed. */
function applySettings(s: Settings, redraw: boolean): void {
  table.speed = speedOverride !== null && Number.isFinite(speedOverride) && speedOverride >= 0 ? speedOverride : SPEED_FACTORS[s.speed];
  gameSettings.pauseAfterTrick = s.pauseAfterTrick;
  gameSettings.autoPlayLast = s.autoPlayLast;
  // Only this table has it: puzzles, a Rush, a friend's table and anything else that plays cards never do.
  gameSettings.takeBack = s.takeBack !== false;
  gameSettings.botLevel = s.botLevel;
  setSoundEnabled(s.sound);
  if (seatNumbersOn() !== (s.seatNumbers !== false)) {
    setSeatNumbers(s.seatNumbers !== false);
    hud.refreshPlaces();
  }
  const fourColor = document.body.classList.contains("four-color");
  if (fourColor !== s.fourColor) {
    setFourColor(s.fourColor);
    document.body.classList.toggle("four-color", s.fourColor);
    if (redraw) table.redrawFaces();
  }
  // (Once the page's own script is through, the first time.)
  queueMicrotask(() => {
    if (s.feedback === false) feedback?.moves.stop();
    // (Not before the page is up: see warmUp.)
    else if (analysisKit) void startFeedback().catch(() => {});
    followFeedback();
  });
}
applySettings(settings, true);

/** Takes up the settings as they are kept: another tab, or an account, may have changed them since this page read them. */
function takeKeptSettings(): void {
  if (!settingsKept()) return;
  Object.assign(settings, loadSettings());
  applySettings(settings, true);
}

const placeSeats = () => {
  // With your name above your hand, the bid buttons and notes go above the name (see style.css). First: the names keep clear of them.
  hud.root.classList.toggle("name-above", table.nameAbove);
  hud.positionSeats(
    SEATS.map((s) => table.project(table.seatAnchor(s))),
    { width: canvas.clientWidth, height: canvas.clientHeight },
    SEATS.map((s) => {
      const at = table.bubbleAnchor(s);
      return at ? table.project(at) : table.bubbleAbove(s) ? "above" : null;
    }),
    table.bottom,
  );
  hud.setHandTop(table.handTop());
};
placeSeats();

/** The review or replay on screen, if any; it owns the table layout while open. */
let overlay: Overlay | null = null;

/** A review or replay: it re-lays the table on a resize, and may take clicks on cards (the review's Retry). */
interface Overlay extends Partial<OnlineOverlay> {
  relayout(): void;
  cardClicked?(key: string): void;
}

/** Reviews the match being played, hand by hand as each one ends, so little is left to analyze afterwards. */
let live: { match: MatchState; analysis: MatchAnalysis } | null = null;
/** Counts the matches started, so a hand that had to wait for the analysis to be fetched isn't queued for a match since left. */
let liveMatch = 0;

/** Runs `queue` with the analysis kit: at once when it is here (the usual case), else when it arrives, unless another match has started by then. */
function withAnalysis(queue: (kit: AnalysisKit) => void): void {
  if (analysisKit) return queue(analysisKit);
  const started = liveMatch;
  loadAnalysis().then(
    (kit) => {
      if (started === liveMatch) queue(kit);
    },
    // Not fetched: the hand is analyzed with the rest when the review is asked for.
    () => {},
  );
}

/** One more in the day's total for a part of the game (launch/uses.ts), unless that is off. */
const used = (part: UsedPart): void => {
  if (__ONLINE__ && !autoplay) void countUse(part);
};

/**
 * Feedback as you play: a grade for each of your moves once it stands, and the count of them under the score.
 * For your own games against the bots, and not Today's deal, which is a score set beside other people's.
 */
let feedback: { readonly moves: import("./game/feedback").Feedback; readonly view: import("./ui/feedbackView").FeedbackView; readonly sheet: typeof import("./ui/feedbackView").openFeedbackSheet } | null = null;
/** When the trick the last card went into leaves the middle of the table: a mark on a card there is gone by then. */
let trickLeaves = Infinity;
const wantsFeedback = (): boolean => settings.feedback !== false && !autoplay && !game.idle && !todayActive();

async function startFeedback(): Promise<void> {
  if (feedback || autoplay || settings.feedback === false) return;
  const [{ Feedback, lookOptions }, { FeedbackView, openFeedbackSheet }, { Reviewer }, { DEFAULT_ANALYSIS }] = await Promise.all([import("./game/feedback"), import("./ui/feedbackView"), import("./simple/review"), import("./analysis/analyze")]);
  if (feedback) return;
  const looker = new Reviewer(undefined, undefined, () => lookOptions(DEFAULT_ANALYSIS, game.level));
  const view = new FeedbackView(hud, table, () => void feedbackSheet());
  const moves = new Feedback(
    looker,
    (graded, quiet) => {
      if (!wantsFeedback()) return;
      followFeedback(false);
      if (quiet) return;
      // Behind a sheet, a review or the home page it is counted and no more. A card forced on you needs no comment.
      if (graded.grade === "forced" || overlay || homePage.shown || hud.modalOpen) return;
      const { hand } = game.current;
      const { action } = graded;
      const lying = action.type === "play" && [hand.trick, hand.tricks.at(-1)].some((t) => t?.plays.some((p) => p.seat === HUMAN && cardKey(p.card) === cardKey(action.card)));
      const left = lying ? Math.min(1800, trickLeaves - performance.now()) : 0;
      view.say(graded, left > 350 ? left : 0);
    },
    localStorageOrNull(),
  );
  feedback = { moves, view, sheet: openFeedbackSheet };
  followFeedback();
}

function localStorageOrNull(): Storage | null {
  try {
    return localStorage;
  } catch {
    return null;
  }
}

/** Brings the count (and, with `match`, what is being waited for) up to the game as it is. */
function followFeedback(moved = true): void {
  if (!feedback) return;
  if (!wantsFeedback()) {
    feedback.view.show(null);
    return;
  }
  if (moved) feedback.moves.follow(game.current);
  feedback.view.show(homePage.shown ? null : feedback.moves.count(game.current));
}

async function feedbackSheet(): Promise<void> {
  if (!feedback || hud.modalOpen || overlay) return;
  const resume = game.pause();
  const { moves, sheet } = feedback;
  try {
    if ((await sheet(hud, moves.count(game.current), moves.graded(game.current))) === "off") {
      settings.feedback = false;
      saveSettings(settings);
      applySettings(settings, false);
    }
  } finally {
    resume();
  }
}

/** A game about to begin with a move of yours made already: the match before it, and after (see linkedHand). */
let opening: { readonly before: MatchState; readonly match: MatchState } | null = null;

const game = new GameController(table, hud, gameSettings, afterMatch, {
  onMatchStart(match) {
    startFeedback().then(
      () => {
        // The answer to the hand it was begun from is a move of yours like any other.
        if (opening && opening.match.seed === match.seed && wantsFeedback()) feedback?.moves.opened(opening.before, opening.match);
        opening = null;
        followFeedback();
      },
      () => {},
    );
    atHome = false;
    cameFromGame = false;
    refreshDots();
    liveMatch++;
    live?.analysis.dispose();
    live = null;
    // A match picked back up: its finished hands get reviewed in the background like the rest.
    if (match.history.length > 0) {
      withAnalysis((kit) => {
        live = { match, analysis: newLiveAnalysis(kit) };
        match.history.forEach((_, i) => live!.analysis.addHand(match, i + 1));
      });
    }
  },
  onHandFinished(match) {
    if (!todayActive()) used("hand");
    withAnalysis((kit) => {
      // Each hand makes a new match object; the seed and the hands so far tell whether it is the same match.
      if (!live || live.match.seed !== match.seed) {
        live?.analysis.dispose();
        live = { match, analysis: newLiveAnalysis(kit) };
      }
      live.match = match;
      live.analysis.setLevel(game.level);
      const n = match.history.length + 1;
      live.analysis.addHand(match, n, feedback?.moves.graded(match).flatMap((g) => (g.hand === n && g.review ? [g.review] : [])));
    });
  },
  onChange(match) {
    // Today's deal is the same cards for everyone: it isn't sent to people watching this device's games.
    if (!todayActive()) online?.soloChanged(match);
    if (movedIn(match)) used(todayActive() ? "today" : "game");
    const { trick, tricks, phase } = match.hand;
    // A finished trick lies there for a moment (GameController.apply); any other card stays until its trick is finished.
    trickLeaves = tricks.length > 0 && (phase === "done" || trick?.plays.length === 0) ? performance.now() + 1250 * table.speed : Infinity;
    if (trickLeaves === Infinity && trick?.plays.length === 1) feedback?.view.unmark();
    followFeedback();
  },
  resultNote: soundOffer,
  sameCards(ended) {
    const start = sameStart;
    sameStart = null;
    // Asked for somewhere that didn't say whose game it was: the cards again, with nothing to repeat.
    return start && start.seed === ended.seed ? start.start : { earlier: null };
  },
  // A game shared live is watched as it is played: nothing of it is skipped.
  skipAllowed: () => !(__ONLINE__ && sharingLive()),
});

/**
 * How the next game on cards played before starts: set by the result it was picked from ("Play these
 * cards", or a hand of the list), read when those cards are dealt (see GameEvents.sameCards).
 */
let sameStart: { readonly seed: number; readonly start: SameStart } | null = null;

/**
 * The hands of an earlier game, to pick the one a new game on its cards starts from; the hands before
 * it are taken as they went then. Resolves with the hand's number, or null when none was picked.
 */
async function pickHand(earlier: Earlier): Promise<number | null> {
  const picker = handPicker(earlier, (hand) => void hud.answerPanel(`hand:${hand}`));
  const note = document.createElement("div");
  note.className = "hand-picker-note";
  note.textContent = "The hands before the one you pick are taken as they went last time. A game with skipped hands is practice: it isn't kept in Stats or counted.";
  const choice = await hud.showPanel(
    "Start from a hand",
    [note, picker],
    [{ id: "back", label: "Back" }],
    { escapeId: "back", className: "hand-picker" },
  );
  return choice.startsWith("hand:") ? Number(choice.slice(5)) : null;
}

hud.skipButton.addEventListener("click", () => void game.skipHand());
hud.redoButton.addEventListener("click", () => game.redo());
hud.jumpButton.addEventListener("click", async () => {
  const earlier = game.earlier;
  if (game.skipsHeld && !hud.modalOpen) return game.saySkipsHeld();
  if (!earlier || !game.jumpOffer || hud.modalOpen) return;
  const resume = game.pause();
  const from = await pickHand(earlier);
  resume();
  // Still the same game on the table, with nothing of it played: it starts again from that hand.
  if (from !== null && game.earlier === earlier && game.jumpOffer) void game.newMatch(earlier.match, { earlier, from });
});

const SOUND_OFFER_KEY = "euchre.soundOffer";
/** Unanswered, the offer is made this many times at most. */
const SOUND_OFFERS = 3;

/**
 * Sounds are off until asked for, so most players would never hear one. Once, under the result of the
 * first hand that had a moment go their way (a euchre, a march, a loner made), a quiet line offers them.
 * Either answer is the end of it; left unanswered it is offered at the next such hand, a few times at most.
 */
function soundOffer(hand: Parameters<typeof handMoment>[0]): HTMLElement | null {
  if (settings.sound || autoplay || !handMoment(hand)?.ours) return null;
  let shown = 0;
  try {
    const kept = localStorage.getItem(SOUND_OFFER_KEY);
    if (kept === "done") return null;
    shown = Number(kept ?? "0") || 0;
    if (shown >= SOUND_OFFERS) return null;
    localStorage.setItem(SOUND_OFFER_KEY, String(shown + 1));
  } catch {
    return null;
  }
  const answered = () => {
    try {
      localStorage.setItem(SOUND_OFFER_KEY, "done");
    } catch {
      // Storage unavailable: it may be offered once more.
    }
  };
  const line = document.createElement("div");
  line.className = "sound-offer";
  const link = (label: string, onClick: () => void) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "link-btn";
    b.textContent = label;
    b.addEventListener("click", onClick);
    return b;
  };
  const on = link("Turn sounds on", () => {
    answered();
    settings.sound = true;
    saveSettings(settings);
    applySettings(settings, false);
    line.textContent = "Sounds are on. Settings turns them off.";
  });
  const no = link("Not now", () => {
    answered();
    line.remove();
  });
  const dot = document.createElement("span");
  dot.textContent = "·";
  dot.setAttribute("aria-hidden", "true");
  // The two answers keep together: beside the sentence where there is room, under it on a phone.
  const answers = document.createElement("span");
  answers.className = "sound-offer-answers";
  answers.append(on, dot, no);
  line.append("Moments like that have a sound. ", answers);
  return line;
}

/**
 * The online features, once fetched: accounts and sync, friend tables, watching a game live. They are a
 * separate download (src/online), fetched only on a site built with them and only when first needed.
 */
let online: Online | null = null;
/** After a game with friends, "Play same cards" deals that match as the next solo game. */
let rematchNext: MatchState | null = null;
const loadOnline = __ONLINE__
  ? lazy(async (): Promise<Online> => {
      const { startOnline } = await import("./online/ui/index");
      return (online ??= startOnline({
        hud,
        table,
        settingsSynced() {
          takeKeptSettings();
          game.adoptLevel();
          homePage.refresh();
        },
        autoPlayLast: () => gameSettings.autoPlayLast === true,
        autoplay,
        takeTable: () => game.show(game.current),
        open,
        soloMatch: () => (overlay || todayActive() ? null : game.current),
        soloIdle: () => game.idle,
        openSolo: () => (todayActive() || game.idle ? null : (game.sealDeals() ?? "seen")),
        async finished(match, level, title, covered, again) {
          if (!autoplay) {
            recordMatch(match, level);
            keepCovered(match, covered);
          }
          game.show(match);
          const analysis = new (await need(loadAnalysis)).MatchAnalysis(HUMAN);
          analysis.setLevel(level);
          const reviewed = autoplay ? undefined : (review: GameReview) => reviewedOwn(match, review, Date.now());
          const strip = autoplay ? [] : await progressStrip(match, level, true);
          // The headline is the same plain one as after a game against the bots; `title` names the winners, which the stats below do too.
          void title;
          const choice = await matchMenu(match, resultTitle(match), resultLines(match, "played with friends", strip, [], covered), false, analysis, level, reviewed, { mine: false, covered, again });
          analysis.dispose();
          rematchNext = choice === "rematch" ? match : null;
          return choice === "again" || choice === "same" ? choice : null;
        },
      }));
    })
  : null;

/** The end-of-game panel. Review and replay come back here; the choice that leaves starts the next match. */
async function afterMatch(match: MatchState, level: BotLevel = game.level, fresh = true): Promise<MatchEndChoice> {
  // Hands of it that were played for you (game/skip.ts). Such a game is practice: it is not put in the
  // history (so Stats, the win count, the week's goals and the day streak never see it), it does nothing
  // for the rating or the badges, and its review counts only the moves you made yourself.
  const skipped = autoplay ? [] : (loadSameCards(match)?.skipped ?? []);
  if (fresh) used("finish");
  if (!autoplay) {
    // Kept until you move on, so a reload at the end of a game doesn't lose its review.
    saveFinishedMatch(match, level);
    if (skipped.length === 0) {
      recordMatch(match, level);
      online?.syncSoon();
    }
    // The match's moment has the table to itself for a beat before its result comes up over it (the
    // result of the last hand used to hold it; that tap is gone). Not on a reload: nothing is being celebrated.
    if (fresh) await new Promise((resolve) => setTimeout(resolve, 700 * Math.min(1.5, table.speed)));
  }
  const choice = await matchEnd(match, level, skipped);
  clearFinishedMatch();
  // Left for something else that wants the table (Today's deal): the game loop deals nothing, so the page does.
  if (choice === "leave") setTimeout(resumeOwn, 0);
  return choice;
}

/** "You won 10–7": the result said plainly, from your seat, the score in it. */
function resultTitle(match: MatchState): string {
  const [us, them] = match.scores;
  return `${playerIsYou() ? "You" : TEAM_NAMES[0]} ${match.winner === 0 ? "won" : "lost"} ${us}–${them}`;
}

/**
 * What stands under a match's result: how long it ran and against whom, the rating strip, one true line
 * about something you did well (when the record has one: see didWell), the table of calls and euchres,
 * and how the last hand went (it has no panel of its own).
 */
function resultLines(match: MatchState, against: string, strip: HTMLDivElement[], skipped: readonly Skip[] = [], covered: readonly CoveredMove[] = []): (string | Node)[] {
  const hands = match.history.length + 1;
  const sub = document.createElement("div");
  sub.className = "match-sub";
  sub.textContent = `${hands} ${hands === 1 ? "hand" : "hands"} · ${against}`;
  const lines: (string | Node)[] = [sub, ...strip];
  const coach = strip[0]?.querySelector(".coach-line") ?? null;
  // What is already being said beside it: the coach's line, and any badge the game has just won ("March:
  // take all five tricks with your partner"). The line never says the same thing a second time.
  const said = [coach, ...(strip[0]?.querySelectorAll(".badge-new-name, .badge-new-how") ?? [])].map((node) => node?.textContent ?? "").join(" · ");
  if (skipped.length > 0) {
    const note = document.createElement("div");
    note.className = "skipped-note";
    note.textContent = practiceNote(skipped);
    lines.push(note);
  }
  if (covered.length > 0) {
    const note = document.createElement("div");
    note.className = "skipped-note";
    note.textContent = coveredNote(covered);
    lines.push(note);
  }
  // What a skipped hand did is not something you did.
  const well = skipped.length + covered.length > 0 ? null : didWell(match, said);
  if (well) {
    const line = document.createElement("div");
    line.className = "did-well";
    line.textContent = well;
    // Beside the coach's line when there is one, so the two read together.
    if (coach) coach.after(line);
    else lines.splice(1, 0, line);
  }
  lines.push(matchStats(match));
  const last = lastHandLine(match.hand);
  if (last) {
    const line = document.createElement("div");
    line.className = "last-hand";
    line.textContent = last;
    lines.push(line);
  }
  return lines;
}

async function matchEnd(match: MatchState, level: BotLevel, skipped: readonly Skip[] = []): Promise<MatchEndChoice> {
  const kit = await need(loadAnalysis);
  if (live?.match !== match) {
    live?.analysis.dispose();
    live = { match, analysis: newLiveAnalysis(kit, level) };
  }
  // What the game did for your rating and badges; an autoplayed game does nothing for either.
  const practice = skipped.length > 0;
  const strip = autoplay || practice ? [] : await progressStrip(match, level, false);
  // The mistakes you made yourself still become Practice puzzles; nothing else is taken from a practice game's review.
  const reviewed = autoplay ? undefined : practice ? (review: GameReview) => keepMistakes(match, review, Date.now()) : (review: GameReview) => reviewedOwn(match, review, Date.now());
  return matchMenu(match, resultTitle(match), resultLines(match, `${LEVEL_LABELS[level]} bots`, strip, skipped), false, live.analysis, level, reviewed, { skipped });
}

/**
 * Rates a game of yours that just ended (once: see progress/index.ts) and returns the strip that goes under
 * its result: a headline, the rating's change and any badges it unlocked. Empty if that part didn't download.
 */
async function progressStrip(match: MatchState, level: BotLevel, friends: boolean): Promise<HTMLDivElement[]> {
  try {
    const progress = await loadProgress();
    const outcome = progress.matchFinished(match, level, { friends });
    if (outcome.peak && outcome.fresh && outcome.games > 1) celebrate("best", { table });
    return [progress.outcomeStrip(outcome)];
  } catch (error) {
    console.error(error);
    return [];
  }
}

/**
 * A review of one of your own games has arrived (never a shared game's): the history keeps its accuracy,
 * Practice its mistakes, and once it is complete it counts for badges.
 */
function reviewedOwn(match: MatchState, review: GameReview, at: number): void {
  recordReviewAccuracy(match, review.accuracy, review.counts.mistake + review.counts.blunder);
  keepMistakes(match, review, at);
  if (review.pending) return;
  loadProgress().then(
    (progress) => progress.recordReview(match, review, at),
    () => {},
  );
}

/** Once a game of yours has been reviewed in full, its mistakes and blunders become Practice puzzles. */
function keepMistakes(match: MatchState, review: GameReview, at: number): void {
  if (review.pending) return;
  loadPractice().then(
    (practice) => practice.harvest(match, review, at),
    () => {}, // Not fetched: Practice looks through the game itself when it is next opened.
  );
}

/** While someone else's shared game is being looked at: the name South goes by. */
let guestName: string | null = null;

/** A game someone shared: look through it, or play the same cards yourself. */
async function openShared(match: MatchState, name: string | null, linked: BotLevel | null, at: string | null): Promise<void> {
  // The bots the game was played against, when the link says (older links don't: Experts then).
  const level = linked ?? DEFAULT_LEVEL;
  guestName = name ?? "Player";
  setPlayerName(guestName);
  hud.refreshNames();
  game.show(match);
  const [a, b] = match.scores;
  const winner = TEAM_NAMES[match.winner ?? (a >= b ? 0 : 1)];
  const hands = match.history.length + 1;
  // Nothing was analyzed while a shared game was played, so its review starts from scratch.
  const analysis = new (await need(loadAnalysis)).MatchAnalysis(HUMAN);
  analysis.setLevel(level);
  const lines = [`${winner} ${match.winner === null ? "led" : "won"} ${Math.max(a, b)}–${Math.min(a, b)} in ${hands} ${hands === 1 ? "hand" : "hands"}${linked ? ` · ${LEVEL_LABELS[linked]} bots` : ""}`, ...(unseenMoves(match) > 0 ? ["Cards nobody saw are filled in with ones that fit, and moves that depend on them aren't graded."] : []), matchStats(match)];
  const choice = await matchMenu(match, name ? `${name}'s game` : "A shared game", lines, true, analysis, level, undefined, { startAt: refSpot(match, at) });
  analysis.dispose();
  guestName = null;
  setPlayerName(null);
  hud.refreshNames();
  clearSharedLink();
  // Today's deal had the table before the link was opened (or was picked from this game's menu): back to it.
  if (choice === "leave" || match.outside || (choice === "new" && todayActive())) return resumeOwn();
  // Playing the shared game's cards is a game of its own: Today's deal waits to be picked up from Practice.
  setTodayActive(false);
  // Looking at someone's game doesn't cost you your own: a match you had under way picks back up.
  const mine = choice === "new" && !autoplay ? loadSavedMatch() : null;
  if (mine) void game.resume(mine.match, mine.level, null, true);
  else {
    settleFinished();
    void game.newMatch(choice === "rematch" ? match : undefined);
  }
}

/**
 * A game from another app's file: whose it is, then its result with the replay and the review, as for a
 * shared game. What was on the table is put back afterwards by whoever ran it.
 */
async function openFromFile(): Promise<MenuOutcome> {
  const { askForGame, aboutGame } = await need(loadEgn);
  const opened = await askForGame(hud, backLabel());
  if (opened === "back") return { back: true };
  if (!opened) return {};
  used("open");
  const { match, players } = opened;
  const before = guestName;
  guestName = players[0];
  setPlayerName(guestName);
  hud.refreshNames();
  game.show(match);
  const analysis = new (await need(loadAnalysis)).MatchAnalysis(HUMAN);
  try {
    const lines = [...aboutGame(opened, unseenMoves(match)), matchStats(match)];
    await matchMenu(match, opened.title ?? `${players[0]}'s game`, lines, true, analysis, DEFAULT_LEVEL, undefined, { players });
    return { borrowed: true };
  } finally {
    analysis.dispose();
    guestName = before;
    setPlayerName(before);
    hud.refreshNames();
  }
}

/** A finished match being looked at: its analysis, and the review once that is done. */
interface Study {
  readonly match: MatchState;
  /** The bots the game was played against (the strongest when that isn't known, as for a shared game). */
  readonly level: BotLevel;
  readonly analysis: MatchAnalysis;
  review: GameReview | null;
  /** Told when the review is ready, and again for each fuller version that follows a `pending` one. */
  readonly onReview?: (review: GameReview) => void;
  /** Hands of the game that were played for the player: their moves there are not graded as the player's (see ownReview). */
  readonly skipped?: readonly Skip[];
  /** Single moves a bot made in the player's chair at a friends' table: left out the same way. */
  readonly covered?: readonly CoveredMove[];
  /** A game of the player's own, which a playout of one of its hands can be carried on from. */
  readonly own?: boolean;
}

/** Each version of a review with the skipped hands' moves taken out, made once. */
const ownReviews = new WeakMap<GameReview, GameReview>();

/**
 * The review as it is shown and counted for this game: the analysis's own, unless hands of the game were
 * skipped, when the moves made for the player are left out of it (and each later version likewise).
 */
function ownReview(study: Study, review: GameReview): GameReview {
  const kit = analysisKit;
  if (!(study.skipped?.length || study.covered?.length || study.match.outside) || !kit) return review;
  let own = ownReviews.get(review);
  if (!own) {
    own = withoutUnseen(withoutCovered(withoutSkipped(review, study.skipped ?? [], kit.summarize), study.covered ?? [], kit.summarize), study.match, kit.summarize);
    ownReviews.set(review, own);
    const next = kit.nextReview(review);
    if (next) kit.setNextReview(own, next.then((later) => ownReview(study, later)));
  }
  return own;
}

function gotReview(study: Study, review: GameReview): void {
  if (study.review) return;
  followReview(study, review);
}

/** Keeps the study on the fullest version of its review as the analysis settles the close decisions. */
function followReview(study: Study, review: GameReview): void {
  study.review = ownReview(study, review);
  try {
    study.onReview?.(study.review);
  } catch (error) {
    console.error(error);
  }
  // A review only exists once the analysis kit does.
  void analysisKit!.nextReview(review)?.then(
    (next) => followReview(study, next),
    () => {}, // The analysis was dropped; what arrived so far stands.
  );
}

/** The bot the review asks "what would you have done here?" and its playouts are played against; started the first time it is needed. */
const reviewBot = new SteadyBot(() => new BotClient());

/** What a bot of the game's level does in the player's seat at a decision: the search the table's bots ran, with the seed that move had. */
function botMoveFor(study: Study): (hand: HandReview, decision: DecisionReview) => Promise<Action> {
  return async (hand, d) => {
    const { action } = await reviewBot.choose(observe(d.before, d.seat), botSearch(study.level, study.match, hand.handNumber, d.step, scoresBefore(study.match, hand.handNumber)));
    return action;
  };
}

/**
 * "Play it out from here" for a game being looked at (ui/whatIf.ts): what its review and replay call
 * with the moment to play on from. The playout takes the table and the page's clicks and keys from
 * whichever of them is open and gives them back when it closes; it resolves with whether Close was
 * pressed, which leaves that screen too. Nothing of it is kept or counted anywhere, and the match in
 * progress, Today's deal and a game shared live are not told of it (an overlay is up throughout).
 * Undefined when this game's hands may not be played out: Today's, before the day's attempt is finished.
 */
function playOutFor(study: Study, ui: Awaited<ReturnType<typeof loadReviewUi>>, from: "review" | "replay"): ((spot: ReviewSpot, first?: Action | null) => Promise<boolean>) | undefined {
  const today = todayStatus();
  if (!ui.playOutAllowed(study.match.seed, { seed: todaySeed(today.day), done: today.state === "done" })) return undefined;
  return (at, first = null) => {
    const spot = ui.whatIfSpot(study.match, at.handNumber, at.step, study.level, HUMAN);
    const under = overlay;
    if (!spot || !under) return Promise.resolve(false);
    return new Promise((resolve) => {
      overlay = new ui.WhatIfView({
        spot,
        table,
        hud,
        from,
        first,
        review: () => (study.review && analysisKit ? analysisKit.latestReview(study.review) : null),
        levelName: LEVEL_LABELS[study.level],
        choose: async (view, options) => (await reviewBot.choose(view, options)).action,
        ...(study.own ? { carryOn: carryOnFor(study, at) } : {}),
        onClose: (all) => {
          overlay = under;
          resolve(all);
        },
      });
    });
  };
}

/**
 * "Carry on the game" at the end of a playout: the game as it stands with that hand played the new way,
 * waiting for the review and whatever it was opened from to close (see resumeOwn).
 */
let carryNext: { readonly match: MatchState; readonly start: SameStart } | null = null;

function carryOnFor(study: Study, at: ReviewSpot): { possible: (end: HandState) => boolean; go: (end: HandState) => Promise<boolean> } {
  const review = study.review && analysisKit ? analysisKit.latestReview(study.review) : null;
  const earlier: Earlier = { level: study.level, match: study.match, ...(review ? { grades: worstGrades(review, study.match.history.length + 1) } : {}) };
  return {
    possible: (end) => playedOn(earlier, at.handNumber, at.step, end) !== null,
    async go(end) {
      const on = playedOn(earlier, at.handNumber, at.step, end);
      if (!on) return false;
      // Opened from Stats with a game of yours still to finish: that one would be lost.
      const waiting = loadSavedMatch();
      if (waiting && waiting.match.winner === null && playerMoved(waiting.match)) {
        const choice = await hud.showPanel(
          "Carry on this game?",
          ["The game you have in progress will be abandoned."],
          [
            { id: "keep", label: "Keep my game", primary: true },
            { id: "carry", label: "Carry on this one", danger: true },
          ],
          { escapeId: "keep" },
        );
        if (choice !== "carry") return false;
      }
      void loadProgress().then((progress) => progress.markUnrated(study.match.seed), () => {});
      carryNext = { match: study.match, start: { earlier, on } };
      return true;
    },
  };
}

/**
 * Opens the review (analyzing first if need be), on the move at `start` if given. "Watch from here" goes to
 * the replay; the replay comes back to the same move, or to the one whose grade was asked about there.
 */
async function reviewFlow(study: Study, start: ReviewSpot | null = null): Promise<void> {
  // Fetched while the analysis runs, if it isn't here already.
  const fetching = loadReviewUi();
  fetching.catch(() => {});
  if (!study.review) {
    const review = await analyze(study.match, study.analysis);
    if (!review) return;
    gotReview(study, review);
  }
  const kit = await need(loadReviewUi);
  used("review");
  const { ReviewView, ReplayView } = kit;
  const { latestReview } = await need(loadAnalysis);
  let at = start;
  // What the reader had set (whose moves, every hand face up, the filter) comes back with them from the replay.
  const ui: ReviewUi = {};
  for (;;) {
    const review = latestReview(study.review!);
    let watch: ReviewSpot | null = null;
    const toLab: { lab: LabStart | null; at: ReviewSpot | null } = { lab: null, at: null };
    await open(
      (done) =>
        new ReviewView(review, table, hud, HUMAN, done, {
          startAt: at,
          ...(study.match.outside ? { startScores: study.match.outside.start } : {}),
          // Only a game of the player's own against the bots.
          game: study.own ? gameNote(study.match, study.level) : null,
          ui,
          onWatch: (spot) => (watch = spot),
          botMove: botMoveFor(study),
          botLevel: LEVEL_LABELS[study.level],
          botsToScore: playsToScore(study.level, study.match.rules),
          onLab: (hand, d) => {
            // The score when that hand was dealt, from the hands before it.
            const scores = scoresBefore(study.match, hand.handNumber);
            toLab.at = { handNumber: hand.handNumber, step: d.step };
            toLab.lab = { from: { before: d.before, seat: d.seat, scores, level: study.level } };
          },
          playOut: playOutFor(study, kit, "review"),
        }),
    );
    if (toLab.lab) {
      // The lab on that decision, then back to the same move of the review.
      await labLoop(toLab.lab, "the review", "review");
      at = toLab.at;
      continue;
    }
    if (!watch) break;
    at = watch;
    let asked: ReviewSpot | null = null;
    await open((done) => new ReplayView(study.match, table, hud, HUMAN, done, review, watch, (spot) => (asked = spot), playOutFor(study, kit, "replay")));
    if (carryNext) break;
    at = asked ?? at;
  }
}

/** Plays the match back. Grades show up in the replay as soon as the background analysis is ready; "Why?" on one opens the review there. */
async function replayFlow(study: Study): Promise<void> {
  let asked: ReviewSpot | null = null;
  const explain = (spot: ReviewSpot) => (asked = spot);
  const kit = await need(loadReviewUi);
  const { ReplayView } = kit;
  const playOut = playOutFor(study, kit, "replay");
  if (study.review || study.analysis.disposed) {
    await open((done) => new ReplayView(study.match, table, hud, HUMAN, done, study.review, null, study.analysis.disposed && !study.review ? undefined : explain, playOut));
  } else {
    let view: ReplayView | null = null;
    const job = study.analysis.finish(study.match, () => {});
    job.promise.then((r) => {
      gotReview(study, r);
      view?.setReview(ownReview(study, r));
    }, () => {});
    await open((done) => (view = new ReplayView(study.match, table, hud, HUMAN, done, study.review, null, explain, playOut)));
    job.cancel();
  }
  if (asked && study.review) await reviewFlow(study, asked);
}

/**
 * While a match's result is on screen the header stays in use above it: its buttons (and the Menu's rows)
 * answer that dialog with their own id, and matchMenu runs them and comes back to the result.
 */
let headerRoute: ((id: string) => void) | null = null;
/** Whether what is open now was opened from there. */
let resultUnder: { readonly game: string | null } | null = null;

/**
 * "Cards or play?" for the result of a game that has just been played. The review is worked out for it as soon as
 * the result is up, so it is ready sooner when it is opened too. It goes away if that can't be done.
 */
function luckBox(study: Study): HTMLElement {
  const box = document.createElement("button");
  box.type = "button";
  box.className = "result-luck";
  box.setAttribute("aria-label", "Cards or play? Opens the review");
  box.addEventListener("click", () => void hud.answerPanel("review"));
  void (async () => {
    const [kit, { nextReview }] = await Promise.all([need(loadReviewUi), need(loadAnalysis)]);
    const voice = { name: null, opponents: TEAM_NAMES[1]!, seats: [...SEAT_NAMES] as [string, string, string, string] };
    box.replaceChildren(...kit.luckResult(null, voice));
    let review: GameReview | null = await study.analysis.finish(study.match, () => {}).promise;
    while (review) {
      const split = kit.splitLuck(review);
      if (split) {
        box.replaceChildren(...kit.luckResult(split, voice));
        box.setAttribute("aria-label", `${box.querySelector(".luck-line")!.textContent} Opens the review`);
      }
      review = (await nextReview(review)) ?? null;
    }
  })().catch(() => {
    // (Left with its figures if some had come: the later ones only settle close calls.)
    if (!box.querySelector(".luck-seg")) box.remove();
  });
  return box;
}

async function matchMenu(
  match: MatchState,
  title: string,
  lines: (string | Node)[],
  shared: boolean,
  analysis: MatchAnalysis,
  level: BotLevel,
  onReview?: (review: GameReview) => void,
  /** `mine`: a game of the player's own against the bots, whose moves can be repeated; `skipped`: its hands that were played for them. */
  about: { readonly mine?: boolean; readonly skipped?: readonly Skip[]; readonly covered?: readonly CoveredMove[]; /** At a friends' table: a line about playing again there, kept up to date. */ readonly again?: Node; /** A move to open the review on at once (a link that names one). */ readonly startAt?: ReviewSpot | null; /** Who played, by seat, where the game came with names (a file from another app). */ readonly players?: readonly [string, string, string, string] } = {},
): Promise<MatchEndChoice> {
  const study: Study = { match, level, analysis, review: null, onReview, ...(about.skipped?.length ? { skipped: about.skipped } : {}), ...(about.covered?.length ? { covered: about.covered } : {}), own: (about.mine ?? !shared) && !autoplay };
  const mine = about.mine ?? !shared;
  /** This game as the one the next is played after, with your worst grade in each hand as far as its review has got. */
  const earlierNow = (): Earlier => {
    const review = study.review && analysisKit ? analysisKit.latestReview(study.review) : null;
    const grades = worstGrades(review, match.history.length + 1);
    // A hand taken whole from the game before this one keeps the grade it had there.
    const before = loadSameCards(match)?.earlier?.grades;
    for (const skip of about.skipped ?? []) if (skip.how === "same" && skip.from === 0) grades[skip.hand - 1] = before?.[skip.hand - 1] ?? null;
    return { level, match, ...(review || before ? { grades } : {}) };
  };
  /** Whether hands of the next game on these cards could be skipped at all: not while the game is shared live. */
  const canSkip = mine && !autoplay && !(__ONLINE__ && sharingLive()) && match.history.length > 0;
  /** Once the review has been opened, the gold button is the way on to the next game. */
  let reviewed = false;
  const STUDY = "Study this game";
  const PLAY = "Play";
  if (about.startAt) {
    await reviewFlow(study, about.startAt);
    if (study.review) reviewed = true;
    game.restore();
  }
  if (!shared && !match.outside && !analysis.disposed) {
    const at = lines.findIndex((l) => l instanceof HTMLElement && l.classList.contains("stats"));
    lines = [...lines];
    lines.splice(at < 0 ? lines.length : at, 0, luckBox(study));
  }
  for (;;) {
    // Two groups in fixed places; only the gold moves: to Review first (the replay, for a game someone
    // shared), and once that has been looked at, to the next game.
    // One brought from another app was brought for its review.
    const seen = shared && !match.outside;
    const first = seen ? "replay" : "review";
    const next = about.again ? "again" : seen ? "rematch" : "new";
    const gold = reviewed ? next : first;
    const buttons: PanelButton[] = [
      seen ? { id: "replay", label: "Watch replay", group: STUDY } : { id: "review", label: "Review game", group: STUDY },
      seen ? { id: "review", label: "Review game", group: STUDY } : { id: "replay", label: "Watch replay", group: STUDY },
      ...(seen ? [] : [{ id: "share", label: "Share", group: STUDY }]),
      ...(about.again ? [{ id: "again", label: "Play again", group: PLAY, className: "again" }, { id: "same", label: "Same cards", group: PLAY }] : []),
      // A game from elsewhere is only looked at: there are no more cards to deal it on with.
      ...(match.outside ? [{ id: "new", label: "Done", group: STUDY }] : [{ id: "new", label: about.again ? "Play the bots" : "New game", group: PLAY }, ...(about.again ? [] : [{ id: "rematch", label: "Play these cards", group: PLAY }])]),
    ].map((b): PanelButton => ({ ...b, primary: b.id === gold }));
    // The same cards from a later hand, the ones before it as they went: a quiet line under the buttons.
    if (canSkip) buttons.push({ id: "jump", label: "Play these cards from a later hand", minor: true });
    if (about.again) buttons.push({ id: "rematch", label: "Play these cards against bots", minor: true });
    if (homeFree()) buttons.push({ id: "header:home", label: "Home", minor: true });
    headerRoute = (id) => void hud.answerPanel(`header:${id}`);
    const choice = await hud.showPanel(title, about.again ? [...lines, about.again] : lines, buttons, { className: "match-over", menuLive: true });
    headerRoute = null;
    if (choice === "review") {
      await reviewFlow(study);
      if (study.review) reviewed = true;
    } else if (choice === "replay") await replayFlow(study);
    else if (choice === "share") await (await need(loadShareSheet)).shareMatch(hud, match, level, { review: study.review && analysisKit ? ownReview(study, analysisKit.latestReview(study.review)) : null, players: about.players });
    else if (choice.startsWith("header:")) {
      // Stats, Practice, Settings and the rest, from the header or the Menu: they come back here.
      const id = choice.slice(7);
      resultUnder = { game: study.own ? gameNote(match, level) : null };
      const outcome = await (id === "menu" ? menuLoop() : runRow(menuRow(id))).finally(() => (resultUnder = null));
      if (outcome.newGame) return "new";
      if (outcome.home) {
        // The page hands the table back as it does for Today's deal, and that is to the home page.
        atHome = true;
        return "leave";
      }
      // A past game opened from Stats (or a puzzle) borrows the table; this match goes back on it afterwards.
      // Today's deal was picked in one of them: this result gives up the table for it.
      if (todayWanted || carryNext) return "leave";
      if (outcome.borrowed) game.show(match);
    } else if (choice === "jump") {
      const earlier = earlierNow();
      const from = await pickHand(earlier);
      if (from !== null) {
        sameStart = { seed: match.seed, start: { earlier, from } };
        void loadProgress().then((progress) => progress.markUnrated(match.seed), () => {});
        return "rematch";
      }
    } else {
      // The same deals again: you have seen them, so that game is played unrated.
      if (choice === "rematch") {
        void loadProgress().then((progress) => progress.markUnrated(match.seed), () => {});
        // Your own game against the bots can be repeated hand by hand (game/skip.ts); anyone else's is only its cards.
        sameStart = { seed: match.seed, start: { earlier: mine ? earlierNow() : null } };
      }
      return choice as MatchEndChoice;
    }
    // A playout of it was carried on: that game takes the table (see resumeOwn).
    if (carryNext) return "leave";
    game.restore();
  }
}

/**
 * The Stats screen. Opening one of its past games takes over the table; resolves with whether one did,
 * so the caller can put back what was there (see resumeOwn).
 */
async function statsLoop(): Promise<boolean> {
  const studies = new Map<string, Study>();
  let borrowed = false;
  const { openStats } = await need(loadStats);
  used("stats");
  for (;;) {
    const choice = await openStats(hud, loadHistory());
    if (choice.type === "close") break;
    if (choice.type === "practice") {
      if (await practiceLoop(choice.set)) borrowed = true;
      if (todayWanted) break;
      continue;
    }
    if (choice.type === "clear") {
      const sure = await hud.showPanel(
        "Clear your history?",
        [
          "Every finished game and its stats will be forgotten; your game rating and badges stay. This can't be undone.",
          // Clearing travels with the sync (see online/merge.ts): said wherever there is an account to be signed in to.
          ...(__ONLINE__ ? ["If you're signed in, the games are cleared on your other devices too."] : []),
        ],
        [
          { id: "keep", label: "Keep it", primary: true },
          { id: "clear", label: "Clear history", danger: true },
        ],
        { escapeId: "keep" },
      );
      if (sure === "clear") {
        clearHistory();
        // The game whose result is still up went too: a reload mustn't bring it back and count it again.
        clearFinishedMatch();
      }
      continue;
    }
    const study = studies.get(choice.entry.code) ?? studyOf(choice.entry, await need(loadAnalysis));
    if (!study) {
      await hud.showPanel("That game can't be opened", ["Its record doesn't read back as a legal game."], [{ id: "ok", label: "Back", primary: true }]);
      continue;
    }
    studies.set(choice.entry.code, study);
    borrowed = true;
    game.show(study.match);
    if (choice.type === "review") await reviewFlow(study);
    else await replayFlow(study);
    game.restore();
    if (carryNext) break;
  }
  for (const study of studies.values()) study.analysis.dispose();
  return borrowed;
}

/**
 * Practice: the sheet where a set of puzzles is picked, and the puzzles. A puzzle takes over the table;
 * resolves with whether one did, so the caller can put back what was there (see resumeOwn).
 */
async function practiceLoop(start?: PracticeStart): Promise<boolean> {
  const practice = await need(loadPractice);
  // The puzzles are yours whoever's game is on the table: South is "You" while they are up.
  const borrowed = await asYou(() => runPractice(practice, start));
  // The day's puzzle may have been played in there.
  menuChanged();
  return borrowed;
}

/** A kind of puzzle to open Practice on (asked for from the skill profile in Stats). */
type PracticeStart = Parameters<Awaited<ReturnType<typeof loadPractice>>["practiceLoop"]>[0]["start"];

/** What Practice and the lessons need to have the table for a while. */
const tableHost = {
  hud,
  table,
  // The game on the table stops there (it is saved after every move) and gives the table up.
  takeTable: () => game.show(game.current),
  open: async (make: (done: () => void) => Overlay): Promise<void> => {
    await open(make);
    game.restore();
  },
};

function runPractice(practice: Awaited<ReturnType<typeof loadPractice>>, start?: PracticeStart): Promise<boolean> {
  return practice.practiceLoop({
    ...(start ? { start } : {}),
    ...tableHost,
    history: loadHistory,
    // Picked from the sheet's Today rows: it opens once the sheet is out of the way (see resumeOwn).
    today: () => (todayWanted = true),
  });
}

/** Runs something of Practice's with South as "You", whoever's game is on the table. */
async function asYou<T>(run: () => Promise<T>): Promise<T> {
  const guest = guestName;
  if (guest) {
    setPlayerName(null);
    hud.refreshNames();
  }
  try {
    return await run();
  } finally {
    if (guest) {
      setPlayerName(guest);
      hud.refreshNames();
    }
  }
}

/** A position to open the Hand lab on: one from a link, or one brought over from a review. */
type LabStart = import("./ui/lab").LabStart;

/**
 * The Hand lab, over the table. Resolves with how it was left: `borrowed` when sample deals were laid
 * on the table, so the caller puts back what was there. It opens on the hand last set up there, an
 * example or a link, never on the game in progress.
 */
async function labLoop(start: LabStart = {}, back = backLabel(), from: "place" | "review" | "answer" = "place"): Promise<import("./ui/lab").LabOutcome> {
  const lab = await need(loadLab);
  used("lab");
  const workers = Number(params.get("labWorkers")) || 0;
  let borrowed = false;
  for (;;) {
    let outcome: import("./ui/lab").LabOutcome = { borrowed: false, back: false };
    const host = {
      hud,
      table,
      takeTable: () => game.show(game.current),
      settle: from === "place",
      ...(from === "answer" ? { closesTo: "the answer" } : {}),
      ...(back ? { backLabel: back } : {}),
      ...(workers > 0 ? { workers } : {}),
    };
    await asYou(() =>
      open((done) =>
        lab.openLab(host, start, (left) => {
          outcome = left;
          done();
        }),
      ),
    );
    borrowed ||= outcome.borrowed;
    if (!outcome.settle) return { ...outcome, borrowed };
    // Its link to "Settle it", whose way back is to the lab as it was.
    const settled = await settleLoop({}, "the Hand lab");
    borrowed ||= settled.borrowed;
    if (!settled.back) return { borrowed, back: false };
    start = outcome.settle;
  }
}

/**
 * "Settle it", over the table: the list of questions, or one answer. A hand taken from there to the lab
 * comes back to its answer however the lab is left. It never touches the game; `borrowed` is for sample
 * deals the lab laid on the table meanwhile.
 */
async function settleLoop(start: import("./ui/settle").SettleStart = {}, back = backLabel()): Promise<{ borrowed: boolean; back: boolean }> {
  const settle = await need(loadSettle);
  used("settle");
  let borrowed = false;
  for (;;) {
    let outcome: import("./ui/settle").SettleOutcome = { back: false };
    await open((done) =>
      settle.openSettle(back ? { backLabel: back } : {}, start, (left) => {
        outcome = left;
        done();
      }),
    );
    if (!outcome.lab) return { borrowed, back: outcome.back };
    start = { at: outcome.lab.at };
    borrowed = (await labLoop(outcome.lab.start, "the answer", "answer")).borrowed || borrowed;
  }
}

/** Whether today's puzzle has been played (solved or not). */
function dailyPlayed(): boolean {
  return loadDaily()[dayKey(dayOf(new Date()))] !== undefined;
}

/** "Dec 21 · not played yet": where today's puzzle stands. */
function dailyStatus(): string {
  const day = dayOf(new Date());
  const result = loadDaily()[dayKey(day)];
  return `${dayLabel(day)} · ${result ? (result.solved ? "solved first try" : "missed · a new one tomorrow") : "not played yet"}`;
}

/** Today's puzzle, straight onto the table (the Menu's row and the home page): no stop at the Practice sheet. */
async function dailyDirect(): Promise<boolean> {
  const practice = await need(loadPractice);
  const today = dailyPuzzle(practice.PACK, dayOf(new Date()));
  if (!today) return practiceLoop();
  // Where a badge the puzzle unlocks is shown.
  loadProgress().catch(() => {});
  return asYou(async () => {
    game.show(game.current);
    await open((done) => new practice.PracticeView("daily", () => [today], table, hud, done));
    game.restore();
    menuChanged();
    return true;
  });
}

/**
 * The hand of a link to one (#puzzle=ID), as posted somewhere: straight onto the table, and the rest of the pack after it.
 * Resolves with the game asked for from there: one that opens with a hand (`on`), a new one (or the one that waits) if
 * that is null, or nothing.
 */
async function linkedHand(id: string): Promise<{ readonly on: Onward | null } | null> {
  const practice = await need(loadPractice);
  const puzzle = practice.linkedPuzzle(id);
  if (!puzzle) return null;
  let play: { readonly on: Onward | null } | null = null;
  used("linked");
  loadProgress().catch(() => {});
  await asYou(async () => {
    game.show(game.current);
    const go = (on: Onward | null) => {
      play = { on };
      if (!gameWaits()) used("onward");
    };
    await open((done) => new practice.PracticeView("all", () => practice.PACK, table, hud, done, false, {}, puzzle, { first: newHere(), waiting: gameWaits, go }));
  });
  return play;
}

/** The best three-minute Rush so far, once the part that keeps it has been fetched; 0 before a first run. */
async function rushBest(): Promise<number> {
  try {
    return (await loadProgress()).loadProgressState().rush.timed.best;
  } catch {
    return 0;
  }
}

/**
 * A three-minute Puzzle Rush, straight from the Menu or the home page. Someone who has played one
 * before is off at once; a first run stops at its "Ready?" screen, which says what a Rush is.
 */
async function rushDirect(): Promise<boolean> {
  const practice = await need(loadPractice);
  const { RushView } = await need(loadRush);
  // Anyone who has had a run, whatever it scored, has seen what a Rush is.
  const known = await loadProgress().then((progress) => progress.loadProgressState().rush.timed.runs > 0, () => false);
  loadProgress().catch(() => {});
  return asYou(async () => {
    game.show(game.current);
    await open((done) => {
      let inner: Overlay | null = null;
      const view: InstanceType<typeof RushView> = new RushView(
        "timed",
        practice.PACK,
        table,
        hud,
        done,
        (puzzle, back) => {
          const out = () => {
            inner = null;
            back();
          };
          inner = new practice.PracticeView("all", () => [puzzle], table, hud, out, true, { up: "Results", leave: () => view.close() });
        },
        { autoStart: known },
      );
      return { relayout: () => (inner ?? view).relayout(), cardClicked: (key) => (inner ?? view).cardClicked?.(key) };
    });
    game.restore();
    return true;
  });
}

/** Whether the table is empty under the home page: whatever is opened from there comes back to it. */
let atHome = false;
/** Whether the home page was opened from a game on the table: it is kept to go back to even if you hadn't moved in it yet. */
let cameFromGame = false;

/** Whether you have made a move in a match. */
const movedIn = (match: MatchState): boolean => [...match.history, match.hand].some((hand) => hand.log.some((entry) => entry.seat === HUMAN));

/** Whether a match is yours to come back to: one you haven't moved in is no game yet. */
function playerMoved(match: MatchState): boolean {
  // (Cards asked for are a choice made already: "Play these cards", or a hand from a link, is gone back to before a move in it.)
  return loadSameCards(match) !== null || wasAsked(match) || movedIn(match);
}

/** The game of yours that waits under the home page to be continued, if there is one. */
function waitingGame(): StoredMatch | null {
  if (!atHome) return null;
  const saved = loadSavedMatch();
  return saved && (cameFromGame || playerMoved(saved.match)) ? saved : null;
}

/**
 * The home page (ui/home.ts), over the table with the deck on it. It is up whenever there is no game to
 * go straight back to, and when it is asked for (goHome). Whatever is picked there that isn't a deal
 * comes back to it.
 */
const homePage = new HomePage(
  hud,
  () => {
    const waiting = waitingGame();
    return readHome({
      level: settings.botLevel,
      game: waiting && { scores: [waiting.match.scores[0], waiting.match.scores[1]], level: waiting.level, hand: waiting.match.history.length + (waiting.match.hand.phase === "done" ? 2 : 1) },
      online: __ONLINE__,
    });
  },
  {
    play() {
      const waiting = waitingGame();
      if (waiting) void game.resume(waiting.match, waiting.level, null, true);
      else void game.newMatch();
    },
    newGame: () => void askNewGame(),
    setLevel(level) {
      settings.botLevel = level;
      saveSettings(settings);
      applySettings(settings, false);
      homePage.refresh();
    },
    open: (place: HomePlace) => void showRow(place),
    review: (entry) => void sheet(async () => settle({ borrowed: await reviewPast(entry) })),
    practice: (set) => void sheet(async () => settle({ borrowed: await practiceLoop(set) })),
    installTip: (played) => tipFor({ way: installWay(), firstVisit, played, dismissed: tipDismissed() }),
    install: () => void askInstall().then(() => homePage.refresh()),
    dismissTip,
  },
  () => settings.speed !== "instant",
);
hud.onDismiss = () => homePage.hide();
// A browser that can install the page says so once it has looked at it: the tip on the home page follows.
watchInstall(() => homePage.refresh());

function home(): void {
  atHome = true;
  game.clearTable();
  homePage.show();
  refreshDots();
}

/** The result, review and replay of a match that is over, and then what is chosen there. */
function showFinished({ match, level }: StoredMatch): void {
  game.show(match);
  void afterMatch(match, level, false).then((choice) => (choice === "leave" ? undefined : game.newMatch(choice === "rematch" ? match : undefined)));
}

/** Leaving a match whose last trick is still on the table: its result comes up at once instead, so it isn't lost. */
function resultFirst(): boolean {
  if (atHome || !game.ending) return false;
  showFinished({ match: game.current, level: game.level });
  return true;
}

/** Home was asked for from the game on the table, which is saved after every move and waits there as it is. */
function goHome(): void {
  if (resultFirst()) return;
  if (!atHome) cameFromGame = game.current.winner === null;
  home();
}

/** The review of one of your finished games, opened from the home page. Resolves with whether it took the table. */
async function reviewPast(entry: HistoryEntry): Promise<boolean> {
  const study = studyOf(entry, await need(loadAnalysis));
  if (!study) {
    await hud.showPanel("That game can't be opened", ["Its record doesn't read back as a legal game."], [{ id: "ok", label: "Back", primary: true }]);
    return false;
  }
  game.show(study.match);
  await reviewFlow(study);
  study.analysis.dispose();
  return true;
}

/**
 * Today's deal was asked for from inside a menu sheet (Practice's Today rows): it opens when the sheet has
 * closed, in place of handing the table back to the ordinary game.
 */
let todayWanted = false;

/** Opens Today's deal (src/today): its hands take the table, and the ordinary game waits where it was saved. */
function startToday(): void {
  todayWanted = false;
  void need(loadToday).then((today) =>
    today.openToday({
      hud,
      autoplay,
      hold: () => game.pause(),
      idle: () => game.idle,
      gameWaiting: () => !todayActive() && (game.inProgress || waitingGame() !== null),
      show: (match) => game.show(match),
      play: (match, set) => {
        // A set taking the table doesn't change what is under it: the home page, if that is where it was opened from.
        const [home, from] = [atHome, cameFromGame];
        void game.playSet(match, TODAY_LEVEL, set);
        [atHome, cameFromGame] = [home, from];
      },
      study: todayStudy,
      back: resumeOwn,
      stored(first) {
        // The day's four hands, finished for the first time, make the day count for the day streak.
        if (first) void import("./progress/index").then((progress) => progress.recordActivity("today"), () => {});
        online?.syncSoon();
      },
    }),
  );
}
setTodayOpener(async () => startToday());

/** A finished set of Today's deal with the review and replay of any finished game; the table is the set's while they are up. */
function todayStudy(match: MatchState, options: { own: boolean; name?: string }): import("./today/ui").TodayStudy {
  let study: Study | null = null;
  const get = async (): Promise<Study> => {
    if (study) return study;
    const kit = await need(loadAnalysis);
    // The hands were reviewed as they were played (the same deals and moves, whichever copy of the match this is).
    const played = options.own && live && live.match.seed === match.seed && live.match.hand === match.hand ? live.analysis : null;
    const analysis = played ?? new kit.MatchAnalysis(HUMAN);
    analysis.setLevel(TODAY_LEVEL);
    // Your mistakes in it become Practice puzzles like any game's; it is no game for the history, the rating or the badges.
    const onReview = options.own ? (review: GameReview) => keepMistakes(match, review, Date.now()) : undefined;
    return (study = { match, level: TODAY_LEVEL, analysis, review: null, onReview });
  };
  const look = async (flow: (study: Study) => Promise<void>): Promise<void> => {
    const it = await get();
    if (options.name) {
      setPlayerName(options.name);
      hud.refreshNames();
    }
    game.show(match);
    try {
      await flow(it);
    } finally {
      if (options.name) {
        setPlayerName(null);
        hud.refreshNames();
      }
      game.restore();
    }
  };
  return {
    review: () => look((it) => reviewFlow(it)),
    replay: () => look(replayFlow),
    dispose: () => {
      if (study && study.analysis !== live?.analysis) study.analysis.dispose();
    },
  };
}

/**
 * Hands the table back after something borrowed it (Stats showed a past game, a puzzle, a friends' table):
 * to Today's deal if that was asked for or was what the table had, else to the match under way (it is
 * saved after every move), else to the home page.
 */
function resumeOwn(): void {
  const again = rematchNext;
  rematchNext = null;
  if (again) {
    setTodayActive(false);
    return void game.newMatch(again);
  }
  const carry = carryNext;
  carryNext = null;
  if (carry) {
    setTodayActive(false);
    return void game.newMatch(carry.match, carry.start);
  }
  if (todayWanted || todayActive()) return startToday();
  if (autoplay) return void game.newMatch();
  const mine = atHome ? null : loadSavedMatch();
  if (mine) void game.resume(mine.match, mine.level);
  else home();
}

function studyOf(entry: HistoryEntry, kit: AnalysisKit): Study | null {
  try {
    const match = decodeMatch(entry.code);
    const onReview = (review: GameReview) => reviewedOwn(match, review, entry.at);
    const analysis = new kit.MatchAnalysis(HUMAN);
    analysis.setLevel(entry.level);
    return { match, level: entry.level, analysis, review: null, onReview, own: true, covered: loadCovered(entry.code) };
  } catch {
    return null;
  }
}

/** Shows a review or replay and resolves when it closes. */
function open(make: (done: () => void) => Overlay): Promise<void> {
  return new Promise((resolve) => {
    homePage.hide();
    overlay = make(() => {
      overlay = null;
      refreshDots();
      resolve();
    });
    refreshDots();
  });
}

/**
 * Waits for the analysis of a finished match with a progress bar; null if cancelled or it failed.
 * Cancelling only stops waiting: hands already analyzed are kept for the next try.
 */
async function analyze(match: MatchState, analysis: MatchAnalysis): Promise<GameReview | null> {
  let cancelled = false;
  let cancel = () => {};
  const progress = hud.showProgress(`Analyzing ${playerPossessive()} game`, () => {
    cancelled = true;
    cancel();
  });
  const job = analysis.finish(match, (done, total) => progress.update(total ? done / total : 1, `Checked ${done} of ${total} of ${playerPossessive()} moves`));
  cancel = job.cancel;
  try {
    const review = await job.promise;
    progress.close();
    return cancelled ? null : review;
  } catch (error) {
    progress.close();
    // A disposed analysis belonged to a match that has since been abandoned.
    if (!cancelled && !analysis.disposed) {
      await hud.showPanel("Couldn't analyze the game", [String(error)], [{ id: "ok", label: "Back", primary: true }]);
    }
    return null;
  }
}

table.onTurn = placeSeats;

table.onResize = () => {
  // A new scale changes how much room the review and replay take from the table: measure again.
  if (updateUiScale()) return table.resize();
  placeSeats();
  if (overlay) overlay.relayout();
  else game.relayout();
};

table.onCardClick = (key) => {
  if (overlay) overlay.cardClicked?.(key);
  else game.cardClicked(key);
};

/** New game from the menu: asks first if that would abandon a match. */
async function askNewGame(): Promise<void> {
  // At a friend's table or watching a game, "New game" means leaving it, which that screen confirms.
  if (overlay?.leave) return overlay.leave();
  // Today's deal on the table: the button leaves it, and the hands wait as they are.
  if (todayActive()) {
    const resume = game.pause();
    const again = todayOnTable() === "again";
    const choice = await hud.showPanel(
      "Leave today's deal?",
      [again ? "This time through isn't counted, and isn't kept. Your result for the day stays as it is." : "The hands wait as you leave them. Pick them up again from Practice any time today."],
      [
        { id: "keep", label: "Keep playing", primary: true },
        { id: "leave", label: "Leave" },
      ],
      { escapeId: "keep" },
    );
    resume();
    if (choice !== "leave" || !todayActive()) return;
    leaveToday();
    return resumeOwn();
  }
  if (resultFirst()) return;
  if (game.inProgress || waitingGame()) {
    const resume = game.pause();
    const choice = await hud.showPanel(
      "Start a new game?",
      ["The game in progress will be abandoned."],
      [
        { id: "keep", label: "Keep playing", primary: true },
        { id: "new", label: "New game", danger: true },
      ],
      { escapeId: "keep" },
    );
    resume();
    if (choice !== "new") return;
  }
  void game.newMatch();
}

/** A header button: an icon, with its name beside it where the header has room (`text`). */
function iconButton(label: string, paths: string, onClick: () => void, text = ""): HTMLButtonElement {
  const button = document.createElement("button");
  button.className = `btn secondary icon-btn${text ? " labelled" : ""}`;
  button.setAttribute("aria-label", label);
  button.title = label;
  button.innerHTML = menuIcon(paths, 18);
  if (text) {
    const name = document.createElement("span");
    name.className = "btn-label";
    name.textContent = text;
    button.append(name);
  }
  button.addEventListener("click", onClick);
  return button;
}

/** Runs a menu sheet with the game held still behind it. */
async function sheet(show: () => Promise<unknown>): Promise<void> {
  const resume = game.pause();
  try {
    await show();
  } finally {
    resume();
    refreshDots();
  }
}

/** The Settings sheet: settings and nothing else. `backLabel` when it was opened from the Menu. */
async function settingsSheet(matchLevel: BotLevel | null, backLabel?: string): Promise<"done" | "back"> {
  return openSettings(
    hud,
    settings,
    (s) => {
      applySettings(s, true);
      game.adoptLevel();
    },
    { matchLevel, ...(backLabel ? { backLabel } : {}) },
  );
}

/** The Online sheet: the account, a table with friends, sharing this game live. Resolves with whether a table took over the table. */
async function onlineSheet(): Promise<boolean> {
  return loadOnline ? (await need(loadOnline)).openSheet() : false;
}

// The places in the app, each a row of the Menu with its state beside it. The header's buttons run the
// same rows. Another part of the game adds its own with registerMenuRow (see ui/menu.ts).

/** Set while a row runs that was picked from the Menu sheet: its sheet then offers the way back to it. */
let viaMenu = false;
const backLabel = () => (viaMenu ? "Menu" : undefined);
/** Rows that put something on the table can't be used while a review, a puzzle or a friend's table has it. */
const tableFree = () => !overlay;

/** Whether the home page can be gone to: not from it, nor while a review, a puzzle, a friend's table or Today's deal has the table (each has its own way out). */
const homeFree = () => tableFree() && !autoplay && !todayActive() && !homePage.shown;

registerMenuRow({
  id: "home",
  order: MENU_ORDER.home,
  label: "Home",
  icon: '<path d="M4 11.200L12 4l8 7.200V19a1.500 1.500 0 0 1-1.500 1.500h-13A1.500 1.500 0 0 1 4 19zM9.500 20.500v-6h5v6"/>',
  status: () => (game.inProgress ? "Your game waits as it is" : "Today, your last game, everything else"),
  available: () => homeFree(),
  run: async () => ({ home: true }),
});
registerMenuRow({
  id: "daily",
  order: MENU_ORDER.daily,
  label: "Daily puzzle",
  icon: '<rect x="3.500" y="5" width="17" height="15.500" rx="2.500"/><path d="M3.500 10h17M8 3v4M16 3v4"/>',
  status: dailyStatus,
  waiting: () => !dailyPlayed(),
  done: dailyPlayed,
  available: tableFree,
  run: async () => ({ borrowed: await dailyDirect() }),
});
/** "Hand 2 of 4 · pick it back up": where today's four hands stand. */
function todayLine(): string {
  const status = todayStatus();
  if (status.state === "new") return "4 hands, the same for everyone · not played yet";
  if (status.state === "playing") return `Hand ${status.hand} of 4 · pick it back up`;
  const points = (n: number) => `${n > 0 ? "+" : n < 0 ? "\u2212" : ""}${Math.abs(n)}`;
  const you = `you ${points(status.score)}${status.bot === null ? "" : `, the bot ${points(status.bot)}`}`;
  return `Played · ${you}`;
}
registerMenuRow({
  id: "today",
  order: MENU_ORDER.today,
  label: "Today's deal",
  icon: '<rect x="4.500" y="3" width="11" height="15" rx="2"/><path d="M8.500 21h9a2 2 0 0 0 2-2V7.500"/>',
  status: () => todayLine(),
  waiting: () => todayStatus().state !== "done",
  done: () => todayStatus().state === "done",
  available: tableFree,
  // It opens once the sheet (or the result it was picked over) has closed: see settle and matchMenu.
  run: async () => {
    todayWanted = true;
    return {};
  },
});
registerMenuRow({
  id: "lessons",
  order: MENU_ORDER.lessons,
  label: "Lessons",
  icon: '<path d="M12 6.500c-2-1.500-4.800-2-8.500-2v13.500c3.700 0 6.500.500 8.500 2 2-1.500 4.800-2 8.500-2V4.500c-3.700 0-6.500.500-8.500 2zM12 6.500V20"/>',
  status: () => "Count trump and keep track of the cards",
  available: tableFree,
  run: async () => {
    const back = backLabel();
    const practice = await need(loadPractice);
    return asYou(() => practice.lessonsLoop(tableHost, back));
  },
});
registerMenuRow({
  id: "practice",
  order: MENU_ORDER.practice,
  label: "Practice",
  icon: '<circle cx="12" cy="12" r="9.500"/><circle cx="12" cy="12" r="5.200"/><circle cx="12" cy="12" r="1.200"/>',
  status: async () => {
    const practice = await loadPractice();
    const { solvedCount, loadPractice: stored } = await import("./puzzles/store");
    return `${solvedCount(stored().progress)} of ${practice.PACK.length} puzzles solved`;
  },
  available: tableFree,
  run: async () => ({ borrowed: await practiceLoop() }),
});
registerMenuRow({
  id: "rush",
  order: MENU_ORDER.rush,
  label: "Puzzle Rush",
  icon: '<path d="M13 2.500L5 13.500h6l-1 8 8-11h-6z"/>',
  status: async () => {
    const best = await rushBest();
    return best > 0 ? `Best ${best}` : "3 minutes · three misses end it";
  },
  available: tableFree,
  run: async () => ({ borrowed: await rushDirect() }),
});
registerMenuRow({
  id: "lab",
  order: MENU_ORDER.lab,
  label: "Hand lab",
  icon: '<path d="M9.500 3h5M10.500 3v6.200L5.300 18a2 2 0 0 0 1.700 3h10a2 2 0 0 0 1.700-3l-5.200-8.800V3M8 15h8"/>',
  status: () => "Try a hand on thousands of deals",
  available: tableFree,
  run: async () => labLoop(),
});
registerMenuRow({
  id: "settle",
  order: MENU_ORDER.settle,
  label: "Settle it",
  icon: '<path d="M12 3.500v17M8 20.500h8M4.500 6.500h15M5.500 6.500L2.500 13.500a3 3 0 0 0 6 0zM18.500 6.500l-3 7a3 3 0 0 0 6 0z"/>',
  status: () => "Answers to hands players argue about",
  available: tableFree,
  run: async () => settleLoop(),
});
registerMenuRow({
  id: "stats",
  order: MENU_ORDER.stats,
  label: "Stats and past games",
  icon: '<path d="M5 20v-7M12 20V4M19 20v-11"/>',
  status: async () => {
    const last = loadHistory()[0];
    const game = last ? `last game ${last.won ? "won" : "lost"} ${last.scores[0]}–${last.scores[1]}` : "No finished games yet";
    try {
      const rating = (await loadProgress()).loadProgressState().game;
      return rating.games > 0 ? `Game rating ${rating.rating} · ${game}` : game;
    } catch {
      return game;
    }
  },
  available: tableFree,
  run: async () => ({ borrowed: await statsLoop() }),
});
registerMenuRow({
  id: "open",
  order: MENU_ORDER.open,
  label: "Open a game from another app",
  icon: '<path d="M4 18.500V6a1.500 1.500 0 0 1 1.500-1.500H10l2 2.500h6.500A1.500 1.500 0 0 1 20 8.500v10a1.500 1.500 0 0 1-1.500 1.500h-13A1.500 1.500 0 0 1 4 18.500zM12 16.500v-6M9.500 13l2.500-2.500 2.500 2.500"/>',
  status: () => "Get the full review of its .egn file",
  available: tableFree,
  run: openFromFile,
});
if (__ONLINE__) {
  registerMenuRow({
    id: "online",
    order: MENU_ORDER.online,
    label: "Online",
    icon: '<circle cx="9" cy="8.500" r="3.200"/><path d="M2.800 19.500c.600-3.300 3.100-5 6.200-5s5.600 1.700 6.200 5M16 5.600a3.200 3.200 0 0 1 0 5.800M18.300 14.900c1.600.700 2.600 2.300 2.900 4.600"/>',
    status: () => "Account, play with friends, share live",
    available: tableFree,
    run: async () => ({ borrowed: await onlineSheet() }),
  });
}
registerMenuRow({
  id: "help",
  order: MENU_ORDER.help,
  label: "How to play",
  icon: '<circle cx="12" cy="12" r="9.500"/><path d="M9.300 9.200a2.800 2.800 0 1 1 4.300 2.400c-.900.600-1.600 1.200-1.600 2.400M12 17.300v.100"/>',
  status: () => "Rules, controls, the review",
  run: async () => {
    const label = backLabel();
    const left = await openHelp(hud, { ...(label ? { backLabel: label } : {}), lab: tableFree() });
    // Its link to the Hand lab: the lab opens in its place, and its way back is to the table.
    if (left === "lab") return { borrowed: (await labLoop({}, undefined)).borrowed };
    return { back: left === "back" };
  },
});
registerMenuRow({
  id: "settings",
  order: MENU_ORDER.settings,
  label: "Settings",
  icon: '<circle cx="12" cy="12" r="3.200"/><path d="M19.400 13.500a7.600 7.600 0 0 0 0-3l2-1.500-2-3.500-2.400 1a7.600 7.600 0 0 0-2.600-1.500L14 2.500h-4l-.400 2.500A7.600 7.600 0 0 0 7 6.500l-2.400-1-2 3.500 2 1.500a7.600 7.600 0 0 0 0 3l-2 1.500 2 3.500 2.400-1a7.600 7.600 0 0 0 2.600 1.500l.400 2.500h4l.400-2.500a7.600 7.600 0 0 0 2.600-1.500l2.400 1 2-3.500z"/>',
  status: () => `${LEVEL_LABELS[settings.botLevel]} bots · sounds ${settings.sound ? "on" : "off"}`,
  run: async () => ({ back: (await settingsSheet(game.inProgress ? game.level : (waitingGame()?.level ?? null), backLabel())) === "back" }),
});
/** What is on the screen under a sheet, for a message about it: a short name to store, and in words. */
function screenNow(): { screen: string; place: string; game?: string | null } {
  if (homePage.shown) return { screen: "home", place: "the home page" };
  if (overlay) return { screen: "over-table", place: "a review, a puzzle or a friends' table" };
  if (todayActive()) return { screen: "today", place: "Today's deal" };
  return resultUnder ? { screen: "result", place: "a game's result", game: resultUnder.game } : { screen: "table", place: "the game" };
}
if (loadFeedback) {
  registerMenuRow({
    id: "feedback",
    order: MENU_ORDER.feedback,
    label: "Send feedback",
    icon: '<path d="M5.500 4.500h13a2 2 0 0 1 2 2v8.500a2 2 0 0 1-2 2H12l-4.500 3.800V17h-2a2 2 0 0 1-2-2V6.500a2 2 0 0 1 2-2zM8 9h8M8 12.500h5"/>',
    status: () => "Say what works and what doesn't",
    run: async () => {
      const label = backLabel();
      const { openFeedback } = await need(loadFeedback);
      return { back: (await openFeedback({ ...screenNow(), ...(label ? { backLabel: label } : {}) })) === "back" };
    },
  });
}
registerMenuRow({
  id: "new",
  order: MENU_ORDER.newGame,
  // While Today's deal has the table this is the way out of it, as the header's button is.
  label: () => (todayActive() ? "Leave today's deal" : "New game"),
  icon: '<path d="M12 5v14M5 12h14"/>',
  // At a friend's table or watching a game, "New game" means leaving it, which that screen confirms.
  status: () => (todayActive() ? "The hands wait as they are" : overlay?.leave ? "Leaves this table" : game.inProgress || waitingGame() ? "Ends the game in progress" : "Deals a fresh game"),
  apart: true,
  run: async () => ({ newGame: true }),
});

/** Runs one row and says what became of it; an unknown row (one not built in) is nothing. */
async function runRow(row: MenuRow | undefined): Promise<MenuOutcome> {
  if (!row || row.available?.() === false) return {};
  try {
    return (await row.run()) ?? {};
  } catch (error) {
    console.error(error);
    return {};
  }
}

/** The Menu sheet, until a row is picked that doesn't come back to it. */
async function menuLoop(): Promise<MenuOutcome> {
  let borrowed = false;
  for (;;) {
    const row = await openMenu(hud);
    if (!row) return { borrowed };
    viaMenu = true;
    const outcome = await runRow(row).finally(() => (viaMenu = false));
    borrowed ||= outcome.borrowed === true;
    if (outcome.newGame) return { borrowed, newGame: true };
    if (outcome.home) return { borrowed, home: true };
    if (!outcome.back) return { borrowed };
  }
}

/** What a row, or the Menu, left behind at the table: what it borrowed is put back, and a new game asked for is started. */
async function settle(outcome: MenuOutcome): Promise<void> {
  // Today's deal picked in there (its row, or Practice's) opens now that the sheet is out of the way.
  if (outcome.home) return goHome();
  // The home page steps aside for whatever takes the screen, even what leaves the table alone (the Hand lab).
  if (outcome.borrowed || todayWanted || (atHome && !homePage.shown && !todayActive())) resumeOwn();
  if (outcome.newGame) await askNewGame();
}

/** A header button or one of the home page's: its row, with the game held still behind it. While a match's result is up, that dialog runs it instead. */
function showRow(id: string): Promise<void> {
  if (headerRoute) return Promise.resolve(headerRoute(id));
  if (id === "new") return askNewGame();
  return sheet(async () => settle(await runRow(menuRow(id))));
}

function showMenu(): Promise<void> {
  if (headerRoute) return Promise.resolve(headerRoute("menu"));
  return sheet(async () => settle(await menuLoop()));
}

// A wide header has a button for each place, Practice and Stats by name where there is room. A phone
// held upright has room for one: Menu.
const headerButton = (id: string, label: string, text = "") => {
  const row = menuRow(id)!;
  const button = iconButton(label, row.icon, () => void showRow(id), text);
  button.classList.add("wide-only");
  return button;
};
const homeButton = headerButton("home", "Home");
const practiceButton = headerButton("practice", "Practice", "Practice");
const statsButton = headerButton("stats", "Stats", "Stats");
const labButton = headerButton("lab", "Hand lab: try a hand on thousands of deals");
const helpButton = headerButton("help", "How to play");
const settingsButton = headerButton("settings", "Settings");
const onlineButton = __ONLINE__ ? headerButton("online", "Online: account, play with friends, share live") : null;

const dot = () => {
  const node = document.createElement("span");
  node.className = "wait-dot";
  node.setAttribute("aria-hidden", "true");
  return node;
};
practiceButton.append(dot());

const menuButton = document.createElement("button");
menuButton.className = "btn secondary menu-btn narrow-only";
menuButton.innerHTML = menuIcon('<path d="M4 7h16M4 12h16M4 17h16"/>', 18);
const menuName = document.createElement("span");
menuName.textContent = "Menu";
menuButton.append(menuName, dot());
menuButton.addEventListener("click", () => void showMenu());

// The one button here that throws a game away is the quiet one.
const newGame = document.createElement("button");
newGame.className = "btn ghost new-game wide-only";
newGame.textContent = "New game";
newGame.addEventListener("click", () => void showRow("new"));
// While Today's deal has the table the button is the way out of it.
const labelNewGame = (today: boolean) => {
  newGame.textContent = today ? "Leave" : "New game";
  newGame.title = today ? "Leave today's deal: the hands wait as they are" : "";
};
onTodayActive((on) => {
  labelNewGame(on);
  refreshDots();
});
hud.menu.setAttribute("role", "toolbar");
hud.menu.setAttribute("aria-label", "Game menu");
hud.menu.append(homeButton, ...(onlineButton ? [onlineButton] : []), practiceButton, statsButton, labButton, helpButton, settingsButton, newGame, menuButton);

/** The gold dots: on Practice while today's puzzle is unplayed, and on Menu while any of its rows has something waiting. */
function refreshDots(): void {
  const daily = !dailyPlayed();
  homeButton.hidden = !homeFree();
  practiceButton.classList.toggle("waiting", daily);
  practiceButton.setAttribute("aria-label", daily ? "Practice: today's puzzle not played yet" : "Practice");
  practiceButton.title = daily ? "Practice · today's puzzle is waiting" : "Practice";
  const any = menuWaiting();
  menuButton.classList.toggle("waiting", any);
  menuButton.setAttribute("aria-label", any ? "Menu: something new today" : "Menu");
  homePage.refresh();
  followFeedback(false);
}
onMenuChange(refreshDots);
refreshDots();
// A tab left open overnight: the new day's puzzle is waiting when it is looked at again.
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) refreshDots();
});

const hideLastTrick = (): void => {
  if (overlay?.toggleLastTrick) overlay.toggleLastTrick(false);
  else game.toggleLastTrick(false);
};
hud.lastTrickButton.addEventListener("click", () => (overlay?.toggleLastTrick ? overlay.toggleLastTrick() : game.toggleLastTrick()));

// Hold L to look at the last trick; 1 to 5 play the card in that place in your hand.
window.addEventListener("keydown", (e) => {
  if (e.key === "Escape") hideLastTrick();
  if (e.repeat || typingOrShortcut(e) || hud.modalOpen) return;
  if (overlay) {
    // A friend table has the same card keys; a review or replay has its own.
    if (e.key.toLowerCase() === "l") overlay.toggleLastTrick?.(true);
    else if (e.key >= "1" && e.key <= "6" && e.key.length === 1) overlay.pickByIndex?.(Number(e.key) - 1);
    return;
  }
  if (e.key === "Backspace") {
    // The card you just played comes back, while it still can.
    if (game.takeBack()) e.preventDefault();
  } else if (e.key.toLowerCase() === "l") game.toggleLastTrick(true);
  // In a game on cards played before: the rest of the hand as last time, or finished for you.
  else if (e.key.toLowerCase() === "f") void game.skipHand();
  else if (e.key.toLowerCase() === "r") game.redo();
  else if (e.key >= "1" && e.key <= "6" && e.key.length === 1) game.pickByIndex(Number(e.key) - 1);
  // A bid key pressed before the bidding reaches you waits for your turn (the prompt has its own keys once it is up).
  else if (e.key.length === 1 && "poshcd".includes(e.key.toLowerCase())) game.queueBidKey(e.key.toLowerCase());
});
window.addEventListener("keyup", (e) => {
  if (e.key.toLowerCase() === "l") hideLastTrick();
});

/** A Hand lab link (#lab=CODE): the lab opens on that hand and runs it; what the page would have opened on comes after. */
const labLink = new URLSearchParams(location.hash.slice(1)).get("lab");
/** A link to an answer (#settle=ID), or to the list of questions (#settle). */
const settleLink = labLink === null ? new URLSearchParams(location.hash.slice(1)).get("settle") : null;
/** A link to one hand of the Practice pack (#puzzle=ID). */
const puzzleLink = new URLSearchParams(location.hash.slice(1)).get("puzzle");
/** A link to where games from other apps are opened (#open). */
const openLink = new URLSearchParams(location.hash.slice(1)).has("open");
const shared = readSharedLink();
/** A link to a friend's table or to a game being shared live. */
const onlineLink = loadOnline && !shared ? readOnlineLink() : null;
/** Today's deal had the table when the page was closed: back to it, exactly as it was. */
const todayOpen = (): boolean => !shared && !autoplay && todayActive();
/** What is kept is read when it is wanted, not once: a link's screen may be up for a while, with the game played on in another tab. */
const savedGame = (): StoredMatch | null => {
  const saved = shared || autoplay ? null : loadSavedMatch();
  return saved && playerMoved(saved.match) ? saved : null;
};
const finishedGame = (): StoredMatch | null => (shared || autoplay || savedGame() ? null : loadFinishedMatch());
/** Whether there is a game of theirs to go back to: it is never dealt over from under a link. */
const gameWaits = (): boolean => todayOpen() || savedGame() !== null;
/** Whether nobody has played here, or said what bots to play against: an answered puzzle alone leaves that open. */
const newHere = (): boolean => !settingsKept() && !gameWaits() && finishedGame() === null && loadHistory().length === 0;

/** A finished game whose result may never have come up is kept and rated as any other (once) before a new one takes its place. */
function settleFinished(): void {
  const under = loadSavedMatch();
  const last = autoplay || (under && playerMoved(under.match)) ? null : loadFinishedMatch();
  if (!last) return;
  if (!loadSameCards(last.match)?.skipped.length) {
    recordMatch(last.match, last.level);
    online?.syncSoon();
    loadProgress().then((progress) => void progress.matchFinished(last.match, last.level, { friends: false }), () => {});
  }
  clearFinishedMatch();
}

/** Opens the page on whatever it has to go back to: a link, a game under way, a finished one, the welcome, or the empty table. `fromButton` when a button of a link's screen was pressed for it. */
function begin(fromButton = false): void {
  const [saved, finished] = [savedGame(), finishedGame()];
  if (onlineLink && loadOnline) {
    // Straight to the table or the game being watched; your own game is picked back up afterwards.
    void need(loadOnline)
      .then((o) => o.openLink(onlineLink))
      .then(resumeOwn);
  } else if (shared?.ok) void openShared(shared.match, shared.name, shared.level, shared.at);
  else if (shared) {
    void hud
      .showPanel("This game link doesn't work", ["It may have been cut off when it was copied."], [{ id: "new", label: "New game", primary: true }])
      .then(() => {
        clearSharedLink();
        resumeOwn();
      });
  } else if (todayOpen()) {
    labelNewGame(true);
    startToday();
  } else if (saved) void game.resume(saved.match, saved.level, null, fromButton);
  else if (finished) {
    // The page was closed on a finished game: back to its result, review and replay.
    showFinished(finished);
  } else if (autoplay) void game.newMatch();
  else if (firstVisit && !settingsKept()) {
    // A new player answers one question, which picks the bots to start against, and the cards are dealt.
    void openWelcome(hud).then((level) => {
      settings.botLevel = level;
      saveSettings(settings);
      applySettings(settings, false);
      void game.newMatch();
    });
  } else {
    // Nothing to go back to (a match you haven't moved in is no game yet): the table, and what to do first.
    home();
  }
}
/** What comes after a link's own screen, which may have been up for a while. */
function afterLink(): void {
  takeKeptSettings();
  begin(true);
}
if (labLink !== null) {
  // The table stays empty behind it; closing the lab opens the page as it would have opened without the link.
  game.clearTable();
  void sheet(() => labLoop({ code: labLink }, undefined)).then(afterLink);
} else if (settleLink !== null) {
  game.clearTable();
  void sheet(() => settleLoop({ id: settleLink }, undefined)).then(afterLink);
} else if (puzzleLink !== null) {
  game.clearTable();
  let play: Awaited<ReturnType<typeof linkedHand>> = null;
  void sheet(async () => {
    play = await linkedHand(puzzleLink);
  }).then(() => {
    clearSharedLink();
    if (!play || gameWaits()) return afterLink();
    const { on } = play;
    if (!on && firstVisit) return afterLink();
    takeKeptSettings();
    if (newHere()) {
      // They know the game, and have just said what they would do in it: the bots of "I play", with no question in between.
      settings.botLevel = "strong";
      saveSettings(settings);
      applySettings(settings, false);
    }
    settleFinished();
    if (!on) return void game.newMatch();
    if (on.before) opening = { before: on.before, match: on.match };
    void game.playFrom(on.match);
  });
} else if (openLink) {
  game.clearTable();
  void showRow("open").then(() => {
    clearSharedLink();
    if (!homePage.shown && !game.inProgress) afterLink();
  });
} else begin();

// Gone back to with the browser's own buttons, a page can come out of memory with an old table: the game is as it was saved last.
window.addEventListener("pageshow", (e) => {
  if (e.persisted && !game.idle) location.reload();
});

// Opening another game link in this tab only changes the #fragment; reload to show it.
window.addEventListener("hashchange", () => {
  const hash = new URLSearchParams(location.hash.slice(1));
  if (hash.has("g") || hash.has("lab") || hash.has("settle") || hash.has("puzzle") || hash.has("open") || (loadOnline && readOnlineLink())) location.reload();
});

// Once the table is up and the first cards are out, fetch the parts left for later, so the analysis is there
// when the first hand ends and the review, replay and Stats open without a wait.
function warmUp(): void {
  const idle: (run: () => void) => void = "requestIdleCallback" in window ? (run) => requestIdleCallback(run, { timeout: 4000 }) : (run) => setTimeout(run, 300);
  const quiet = () => {};
  idle(() => {
    // One more in the day's total of visits, unless that is off (launch/counts.ts).
    if (__ONLINE__ && !autoplay) void countVisit("main");
    loadAnalysis().catch(quiet);
    idle(() => {
      loadReviewUi().catch(quiet);
      loadStats().catch(quiet);
      loadShareSheet().catch(quiet);
      loadPractice().catch(quiet);
      loadProgress().catch(quiet);
      loadToday().catch(quiet);
      // Signed in on this device (or sharing its games live): the online part is needed to sync and to send.
      if (loadOnline && wantsOnlineAtStart()) loadOnline().catch(quiet);
    });
  });
}
// Coming back from a sign-in (an emailed link, Google): the online part finishes it, so it can't wait.
if (loadOnline && returningFromSignIn()) loadOnline().catch(() => {});
if (document.readyState === "complete") setTimeout(warmUp, 1500);
else window.addEventListener("load", () => setTimeout(warmUp, 1500));

// Offline play: a service worker keeps the built files after the first visit (production builds only).
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  const register = () => void navigator.serviceWorker.register("/sw.js").catch(() => {});
  if (document.readyState === "complete") register();
  else window.addEventListener("load", register);
}
