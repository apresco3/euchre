import "./style.css";
import { SEATS } from "./engine/hand";
import type { MatchAnalysis } from "./analysis/client";
import type { MatchState } from "./engine/match";
import { GameController, type GameSettings, HUMAN, type MatchEndChoice } from "./game/controller";
import type { DecisionReview, GameReview, HandReview } from "./analysis/analyze";
import type { ReplayView } from "./ui/replay";
import type { ReviewSpot, ReviewUi } from "./ui/review";
import { Table3D } from "./table/scene";
import { celebrate } from "./table/moments";
import { Hud, TEAM_NAMES, playerPossessive, setPlayerName, typingOrShortcut, updateUiScale } from "./ui/hud";
import { clearSharedLink, readSharedLink } from "./ui/share";
import { DEFAULT_LEVEL, clearFinishedMatch, loadFinishedMatch, loadSavedMatch, saveFinishedMatch } from "./game/save";
import { type HistoryEntry, clearHistory, loadHistory, recordMatch, recordReviewAccuracy } from "./game/history";
import { decodeMatch } from "./engine/record";
import { BOT_LEVELS, type BotLevel } from "./ai/search";
import { BotClient } from "./ai/client";
import { botSeed } from "./game/botSeed";
import { TODAY_LEVEL } from "./today/deal";
import { leaveToday, onTodayActive, setTodayActive, setTodayOpener, todayActive, todayOnTable } from "./today/index";
import { observe } from "./engine/view";
import type { Action } from "./engine/hand";
import { LEVEL_LABELS, SPEED_FACTORS, type Settings, isFirstVisit, loadSettings, openSettings } from "./ui/settings";
import { openHelp } from "./ui/help";
import { setSoundEnabled } from "./ui/sound";
import { matchStats } from "./ui/summary";
import { setFourColor } from "./table/cardArt";
import { readOnlineLink, returningFromSignIn, wantsOnlineAtStart } from "./online/config";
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
type AnalysisKit = Pick<typeof import("./analysis/client"), "MatchAnalysis"> & Pick<typeof import("./analysis/analyze"), "latestReview" | "nextReview">;
/** The analysis kit once it has arrived, for the places that can't wait for it. */
let analysisKit: AnalysisKit | null = null;
const loadAnalysis = lazy(async (): Promise<AnalysisKit> => {
  const [client, analyze] = await Promise.all([import("./analysis/client"), import("./analysis/analyze")]);
  return (analysisKit = { MatchAnalysis: client.MatchAnalysis, latestReview: analyze.latestReview, nextReview: analyze.nextReview });
});
const loadReviewUi = lazy(async () => {
  const [review, replay] = await Promise.all([import("./ui/review"), import("./ui/replay")]);
  return { ReviewView: review.ReviewView, ReplayView: replay.ReplayView };
});
const loadStats = lazy(() => import("./ui/stats"));
const loadShareSheet = lazy(() => import("./ui/shareSheet"));
/** Practice: the puzzle pack, the puzzle screen and the look through your own games for mistakes. */
const loadPractice = lazy(() => import("./ui/practice"));
/** Today's deal: its introduction, the chip while its four hands are played, and its result (src/today). */
const loadToday = lazy(() => import("./today/ui"));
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
  gameSettings.botLevel = s.botLevel;
  setSoundEnabled(s.sound);
  const fourColor = document.body.classList.contains("four-color");
  if (fourColor !== s.fourColor) {
    setFourColor(s.fourColor);
    document.body.classList.toggle("four-color", s.fourColor);
    if (redraw) table.redrawFaces();
  }
}
applySettings(settings, true);

const placeSeats = () => {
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
  // With your name above your hand, the bid buttons and notes go above the name (see style.css).
  hud.root.classList.toggle("name-above", table.nameAbove);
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

const game = new GameController(table, hud, gameSettings, afterMatch, {
  onMatchStart(match) {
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
    withAnalysis((kit) => {
      // Each hand makes a new match object; the seed and the hands so far tell whether it is the same match.
      if (!live || live.match.seed !== match.seed) {
        live?.analysis.dispose();
        live = { match, analysis: newLiveAnalysis(kit) };
      }
      live.match = match;
      live.analysis.setLevel(game.level);
      live.analysis.addHand(match, match.history.length + 1);
    });
  },
  onChange(match) {
    // Today's deal is the same cards for everyone: it isn't sent to people watching this device's games.
    if (!todayActive()) online?.soloChanged(match);
  },
});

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
          Object.assign(settings, loadSettings());
          applySettings(settings, true);
          game.adoptLevel();
        },
        autoPlayLast: () => gameSettings.autoPlayLast === true,
        autoplay,
        takeTable: () => game.show(game.current),
        open,
        soloMatch: () => (overlay || todayActive() ? null : game.current),
        async finished(match, level, title) {
          if (!autoplay) recordMatch(match, level);
          game.show(match);
          const analysis = new (await need(loadAnalysis)).MatchAnalysis(HUMAN);
          analysis.setLevel(level);
          const [us, them] = match.scores;
          const reviewed = autoplay ? undefined : (review: GameReview) => reviewedOwn(match, review, Date.now());
          const strip = autoplay ? [] : await progressStrip(match, level, true);
          const choice = await matchMenu(match, title, [`Final score ${us}–${them} · played with friends`, ...strip, matchStats(match)], false, analysis, level, reviewed);
          analysis.dispose();
          rematchNext = choice === "rematch" ? match : null;
        },
      }));
    })
  : null;

/** The end-of-game panel. Review and replay come back here; the choice that leaves starts the next match. */
async function afterMatch(match: MatchState, level: BotLevel = game.level): Promise<MatchEndChoice> {
  if (!autoplay) {
    // Kept until you move on, so a reload at the end of a game doesn't lose its review.
    saveFinishedMatch(match, level);
    recordMatch(match, level);
    online?.syncSoon();
  }
  const choice = await matchEnd(match, level);
  clearFinishedMatch();
  // Left for something else that wants the table (Today's deal): the game loop deals nothing, so the page does.
  if (choice === "leave") setTimeout(resumeOwn, 0);
  return choice;
}

async function matchEnd(match: MatchState, level: BotLevel): Promise<MatchEndChoice> {
  const [us, them] = match.scores;
  const kit = await need(loadAnalysis);
  if (live?.match !== match) {
    live?.analysis.dispose();
    live = { match, analysis: newLiveAnalysis(kit, level) };
  }
  // What the game did for your rating and badges; an autoplayed game does nothing for either.
  const strip = autoplay ? [] : await progressStrip(match, level, false);
  const lines = [`Final score ${us}–${them} · ${LEVEL_LABELS[level]} bots`, ...strip, matchStats(match)];
  const reviewed = autoplay ? undefined : (review: GameReview) => reviewedOwn(match, review, Date.now());
  return matchMenu(match, match.winner === 0 ? "You win!" : `${TEAM_NAMES[1]} win`, lines, false, live.analysis, level, reviewed);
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
  recordReviewAccuracy(match, review.accuracy);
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
async function openShared(match: MatchState, name: string | null, linked: BotLevel | null): Promise<void> {
  // The bots the game was played against, when the link says (older links don't: Experts then).
  const level = linked ?? DEFAULT_LEVEL;
  guestName = name ?? "Player";
  setPlayerName(guestName);
  hud.refreshNames();
  game.show(match);
  const winner = TEAM_NAMES[match.winner!];
  const [a, b] = match.scores;
  const hands = match.history.length + 1;
  // Nothing was analyzed while a shared game was played, so its review starts from scratch.
  const analysis = new (await need(loadAnalysis)).MatchAnalysis(HUMAN);
  analysis.setLevel(level);
  const lines = [`${winner} won ${Math.max(a, b)}–${Math.min(a, b)} in ${hands} hands${linked ? ` · ${LEVEL_LABELS[linked]} bots` : ""}`, matchStats(match)];
  const choice = await matchMenu(match, name ? `${name}'s game` : "A shared game", lines, true, analysis, level);
  analysis.dispose();
  guestName = null;
  setPlayerName(null);
  hud.refreshNames();
  clearSharedLink();
  // Today's deal had the table before the link was opened (or was picked from this game's menu): back to it.
  if (choice === "leave" || (choice === "new" && todayActive())) return resumeOwn();
  // Playing the shared game's cards is a game of its own: Today's deal waits to be picked up from Practice.
  setTodayActive(false);
  // Looking at someone's game doesn't cost you your own: a match you had under way picks back up.
  const mine = choice === "new" && !autoplay ? loadSavedMatch() : null;
  if (mine) void game.resume(mine.match, mine.level);
  else void game.newMatch(choice === "rematch" ? match : undefined);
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
}

function gotReview(study: Study, review: GameReview): void {
  if (study.review) return;
  followReview(study, review);
}

/** Keeps the study on the fullest version of its review as the analysis settles the close decisions. */
function followReview(study: Study, review: GameReview): void {
  study.review = review;
  try {
    study.onReview?.(review);
  } catch (error) {
    console.error(error);
  }
  // A review only exists once the analysis kit does.
  void analysisKit!.nextReview(review)?.then(
    (next) => followReview(study, next),
    () => {}, // The analysis was dropped; what arrived so far stands.
  );
}

/** The bot the review asks "what would you have done here?"; started the first time it is needed. */
let reviewBot: BotClient | null = null;

/** What a bot of the game's level does in the player's seat at a decision: the search the table's bots ran, with the seed that move had. */
function botMoveFor(study: Study): (hand: HandReview, decision: DecisionReview) => Promise<Action> {
  return async (hand, d) => {
    reviewBot ??= new BotClient();
    const seed = botSeed(study.match.seed, hand.handNumber, d.step);
    const { action } = await reviewBot.choose(observe(d.before, d.seat), { ...BOT_LEVELS[study.level], seed });
    return action;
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
  const { ReviewView, ReplayView } = await need(loadReviewUi);
  const { latestReview } = await need(loadAnalysis);
  let at = start;
  // What the reader had set (whose moves, every hand face up, the filter) comes back with them from the replay.
  const ui: ReviewUi = {};
  for (;;) {
    const review = latestReview(study.review!);
    let watch: ReviewSpot | null = null;
    await open(
      (done) =>
        new ReviewView(review, table, hud, HUMAN, done, {
          startAt: at,
          ui,
          onWatch: (spot) => (watch = spot),
          botMove: botMoveFor(study),
          botLevel: LEVEL_LABELS[study.level],
        }),
    );
    if (!watch) break;
    at = watch;
    let asked: ReviewSpot | null = null;
    await open((done) => new ReplayView(study.match, table, hud, HUMAN, done, review, watch, (spot) => (asked = spot)));
    at = asked ?? at;
  }
}

/** Plays the match back. Grades show up in the replay as soon as the background analysis is ready; "Why?" on one opens the review there. */
async function replayFlow(study: Study): Promise<void> {
  let asked: ReviewSpot | null = null;
  const explain = (spot: ReviewSpot) => (asked = spot);
  const { ReplayView } = await need(loadReviewUi);
  if (study.review || study.analysis.disposed) {
    await open((done) => new ReplayView(study.match, table, hud, HUMAN, done, study.review, null, study.analysis.disposed && !study.review ? undefined : explain));
  } else {
    let view: ReplayView | null = null;
    const job = study.analysis.finish(study.match, () => {});
    job.promise.then((r) => {
      gotReview(study, r);
      view?.setReview(r);
    }, () => {});
    await open((done) => (view = new ReplayView(study.match, table, hud, HUMAN, done, study.review, null, explain)));
    job.cancel();
  }
  if (asked && study.review) await reviewFlow(study, asked);
}

async function matchMenu(
  match: MatchState,
  title: string,
  lines: (string | Node)[],
  shared: boolean,
  analysis: MatchAnalysis,
  level: BotLevel,
  onReview?: (review: GameReview) => void,
): Promise<MatchEndChoice> {
  const study: Study = { match, level, analysis, review: null, onReview };
  for (;;) {
    const choice = await hud.showPanel(
      title,
      lines,
      [
        shared ? { id: "replay", label: "Watch replay", primary: true } : { id: "review", label: "Review game", primary: true },
        shared ? { id: "review", label: "Review game" } : { id: "replay", label: "Watch replay" },
        ...(shared ? [] : [{ id: "share", label: "Share" }]),
        { id: "rematch", label: shared ? "Play these cards" : "Play same cards" },
        { id: "new", label: "New game" },
        // The header is out of reach under this dialog, so its sheets are offered here.
        { id: "practice", label: "Practice", minor: true },
        { id: "stats", label: "Stats", minor: true },
        { id: "settings", label: "Settings", minor: true },
      ],
      { className: "match-over" },
    );
    if (choice === "review") await reviewFlow(study);
    else if (choice === "replay") await replayFlow(study);
    else if (choice === "share") await (await need(loadShareSheet)).shareMatch(hud, match, level);
    else if (choice === "stats" || choice === "settings" || choice === "practice") {
      // A past game opened from Stats (or a puzzle) borrows the table; this match goes back on it afterwards.
      const borrowed = choice === "stats" ? await statsLoop() : choice === "practice" ? await practiceLoop() : await settingsSheet(null);
      // Today's deal was picked in one of them: this result gives up the table for it.
      if (todayWanted) return "leave";
      if (borrowed) game.show(match);
    } else {
      // The same deals again: you have seen them, so that game is played unrated.
      if (choice === "rematch") void loadProgress().then((progress) => progress.markUnrated(match.seed), () => {});
      return choice as MatchEndChoice;
    }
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
          "Every finished game and its stats will be forgotten; your rating and badges stay. This can't be undone.",
          // Clearing travels with the sync (see online/merge.ts): said wherever there is an account to be signed in to.
          ...(__ONLINE__ ? ["If you're signed in, the games are cleared on your other devices too."] : []),
        ],
        [
          { id: "keep", label: "Keep it", primary: true },
          { id: "clear", label: "Clear history", danger: true },
        ],
        { escapeId: "keep" },
      );
      if (sure === "clear") clearHistory();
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
  const guest = guestName;
  if (guest) {
    setPlayerName(null);
    hud.refreshNames();
  }
  try {
    return await runPractice(practice, start);
  } finally {
    if (guest) {
      setPlayerName(guest);
      hud.refreshNames();
    }
  }
}

/** A kind of puzzle to open Practice on (asked for from the skill profile in Stats). */
type PracticeStart = Parameters<Awaited<ReturnType<typeof loadPractice>>["practiceLoop"]>[0]["start"];

function runPractice(practice: Awaited<ReturnType<typeof loadPractice>>, start?: PracticeStart): Promise<boolean> {
  return practice.practiceLoop({
    ...(start ? { start } : {}),
    hud,
    table,
    history: loadHistory,
    // The game on the table stops there (it is saved after every move) and gives the table up.
    takeTable: () => game.show(game.current),
    // Picked from the sheet's Today rows: it opens once the sheet is out of the way (see resumeOwn).
    today: () => (todayWanted = true),
    open: async (make) => {
      await open(make);
      game.restore();
    },
  });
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
      gameWaiting: () => !todayActive() && game.inProgress,
      show: (match) => game.show(match),
      play: (match, set) => void game.playSet(match, TODAY_LEVEL, set),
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
 * saved after every move), else to a new one.
 */
function resumeOwn(): void {
  const again = rematchNext;
  rematchNext = null;
  if (again) {
    setTodayActive(false);
    return void game.newMatch(again);
  }
  if (todayWanted || todayActive()) return startToday();
  const mine = autoplay ? null : loadSavedMatch();
  if (mine) void game.resume(mine.match, mine.level);
  else void game.newMatch();
}

function studyOf(entry: HistoryEntry, kit: AnalysisKit): Study | null {
  try {
    const match = decodeMatch(entry.code);
    const onReview = (review: GameReview) => reviewedOwn(match, review, entry.at);
    const analysis = new kit.MatchAnalysis(HUMAN);
    analysis.setLevel(entry.level);
    return { match, level: entry.level, analysis, review: null, onReview };
  } catch {
    return null;
  }
}

/** Shows a review or replay and resolves when it closes. */
function open(make: (done: () => void) => Overlay): Promise<void> {
  return new Promise((resolve) => {
    overlay = make(() => {
      overlay = null;
      resolve();
    });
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
  if (game.inProgress) {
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

function iconButton(label: string, paths: string, onClick: () => void): HTMLButtonElement {
  const button = document.createElement("button");
  button.className = "btn secondary icon-btn";
  button.setAttribute("aria-label", label);
  button.title = label;
  button.innerHTML = `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`;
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
  }
}

/** The Settings sheet, and Help, Stats or Practice when opened from it. Resolves with whether Stats or Practice took over the table. */
async function settingsSheet(matchLevel: BotLevel | null): Promise<boolean> {
  const picked = await openSettings(
    hud,
    settings,
    (s) => {
      applySettings(s, true);
      game.adoptLevel();
    },
    { matchLevel, online: __ONLINE__ && !overlay },
  );
  if (picked === "help") await openHelp(hud);
  else if (picked === "online") return onlineSheet();
  else if (picked === "stats") return statsLoop();
  else if (picked === "practice") return practiceLoop();
  return false;
}

/** The Online sheet: the account, a table with friends, sharing this game live. Resolves with whether a table took over the table. */
async function onlineSheet(): Promise<boolean> {
  return loadOnline ? (await need(loadOnline)).openSheet() : false;
}

const showOnline = () =>
  sheet(async () => {
    if (await onlineSheet()) resumeOwn();
  });

// Each of these hands the table back if it borrowed it, and goes to Today's deal if that was picked inside it.
const showSettings = () =>
  sheet(async () => {
    if ((await settingsSheet(game.inProgress ? game.level : null)) || todayWanted) resumeOwn();
  });

const showStats = () =>
  sheet(async () => {
    if ((await statsLoop()) || todayWanted) resumeOwn();
  });

const showPractice = () =>
  sheet(async () => {
    if ((await practiceLoop()) || todayWanted) resumeOwn();
  });

// On a phone held upright the header only has room for Settings and New game; these three are in Settings there.
const practiceButton = iconButton("Practice", '<circle cx="12" cy="12" r="9.500"/><circle cx="12" cy="12" r="5.200"/><circle cx="12" cy="12" r="1.200"/>', () => {
  if (!overlay) void showPractice();
});
const statsButton = iconButton("Stats", '<path d="M5 20v-7M12 20V4M19 20v-11"/>', () => {
  if (!overlay) void showStats();
});
const helpButton = iconButton("How to play", '<circle cx="12" cy="12" r="9.5"/><path d="M9.300 9.200a2.800 2.800 0 1 1 4.300 2.400c-.900.600-1.600 1.200-1.600 2.400M12 17.300v.100"/>', () => void sheet(() => openHelp(hud)));
const settingsButton = iconButton(
  "Settings",
  '<circle cx="12" cy="12" r="3.200"/><path d="M19.400 13.500a7.600 7.600 0 0 0 0-3l2-1.500-2-3.500-2.400 1a7.600 7.600 0 0 0-2.600-1.500L14 2.500h-4l-.400 2.500A7.600 7.600 0 0 0 7 6.500l-2.400-1-2 3.500 2 1.500a7.600 7.600 0 0 0 0 3l-2 1.500 2 3.500 2.400-1a7.600 7.600 0 0 0 2.600 1.500l.400 2.500h4l.400-2.500a7.600 7.600 0 0 0 2.600-1.500l2.400 1 2-3.500z"/>',
  () => void showSettings(),
);

const onlineButton = __ONLINE__
  ? iconButton("Online: account, play with friends, share live", '<circle cx="9" cy="8.500" r="3.200"/><path d="M2.800 19.500c.600-3.300 3.100-5 6.200-5s5.600 1.700 6.200 5M16 5.600a3.200 3.200 0 0 1 0 5.800M18.300 14.900c1.600.700 2.600 2.300 2.900 4.600"/>', () => {
      if (!overlay) void showOnline();
    })
  : null;

const newGame = document.createElement("button");
newGame.className = "btn secondary new-game";
newGame.textContent = "New game";
newGame.addEventListener("click", () => void askNewGame());
// While Today's deal has the table the button is the way out of it.
const labelNewGame = (today: boolean) => {
  newGame.textContent = today ? "Leave" : "New game";
  newGame.title = today ? "Leave today's deal: the hands wait as they are" : "";
};
onTodayActive(labelNewGame);
hud.menu.setAttribute("role", "toolbar");
hud.menu.setAttribute("aria-label", "Game menu");
statsButton.classList.add("wide-only");
helpButton.classList.add("wide-only");
practiceButton.classList.add("wide-only");
onlineButton?.classList.add("wide-only");
hud.menu.append(...(onlineButton ? [onlineButton] : []), practiceButton, statsButton, helpButton, settingsButton, newGame);

hud.lastTrickButton.addEventListener("click", () => (overlay?.toggleLastTrick ? overlay.toggleLastTrick() : game.toggleLastTrick()));

// Hold L to look at the last trick; 1 to 5 play the card in that place in your hand.
window.addEventListener("keydown", (e) => {
  if (e.key === "Escape") (overlay?.toggleLastTrick ?? game.toggleLastTrick.bind(game))(false);
  if (e.repeat || typingOrShortcut(e) || hud.modalOpen) return;
  if (overlay) {
    // A friend table has the same card keys; a review or replay has its own.
    if (e.key.toLowerCase() === "l") overlay.toggleLastTrick?.(true);
    else if (e.key >= "1" && e.key <= "6" && e.key.length === 1) overlay.pickByIndex?.(Number(e.key) - 1);
    return;
  }
  if (e.key.toLowerCase() === "l") game.toggleLastTrick(true);
  else if (e.key >= "1" && e.key <= "6" && e.key.length === 1) game.pickByIndex(Number(e.key) - 1);
  // A bid key pressed before the bidding reaches you waits for your turn (the prompt has its own keys once it is up).
  else if (e.key.length === 1 && "poshcd".includes(e.key.toLowerCase())) game.queueBidKey(e.key.toLowerCase());
});
window.addEventListener("keyup", (e) => {
  if (e.key.toLowerCase() === "l") (overlay?.toggleLastTrick ?? game.toggleLastTrick.bind(game))(false);
});

const shared = readSharedLink();
/** A link to a friend's table or to a game being shared live. */
const onlineLink = loadOnline && !shared ? readOnlineLink() : null;
/** Today's deal had the table when the page was closed: back to it, exactly as it was. */
const todayOpen = !shared && !autoplay && todayActive();
const saved = shared || autoplay ? null : loadSavedMatch();
const finished = shared || autoplay || saved ? null : loadFinishedMatch();
if (onlineLink && loadOnline) {
  // Straight to the table or the game being watched; your own game is picked back up afterwards.
  void need(loadOnline)
    .then((o) => o.openLink(onlineLink))
    .then(resumeOwn);
} else if (shared?.ok) void openShared(shared.match, shared.name, shared.level);
else if (shared) {
  void hud
    .showPanel("This game link doesn't work", ["It may have been cut off when it was copied."], [{ id: "new", label: "New game", primary: true }])
    .then(() => {
      clearSharedLink();
      resumeOwn();
    });
} else if (todayOpen) {
  labelNewGame(true);
  startToday();
} else if (saved) void game.resume(saved.match, saved.level);
else if (finished) {
  // The page was closed on a finished game: back to its result, review and replay.
  game.show(finished.match);
  void afterMatch(finished.match, finished.level).then((choice) => (choice === "leave" ? undefined : game.newMatch(choice === "rematch" ? finished.match : undefined)));
} else if (firstVisit && !autoplay) {
  // A new player reads the rules and controls first; the cards are dealt when the sheet closes.
  void openHelp(hud, true).then(() => game.newMatch());
} else void game.newMatch();

// Opening another game link in this tab only changes the #fragment; reload to show it.
window.addEventListener("hashchange", () => {
  if (new URLSearchParams(location.hash.slice(1)).has("g") || (loadOnline && readOnlineLink())) location.reload();
});

// Once the table is up and the first cards are out, fetch the parts left for later, so the analysis is there
// when the first hand ends and the review, replay and Stats open without a wait.
function warmUp(): void {
  const idle: (run: () => void) => void = "requestIdleCallback" in window ? (run) => requestIdleCallback(run, { timeout: 4000 }) : (run) => setTimeout(run, 300);
  const quiet = () => {};
  idle(() => {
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
