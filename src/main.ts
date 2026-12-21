import "./style.css";
import { SEATS } from "./engine/hand";
import { MatchAnalysis } from "./analysis/client";
import type { MatchState } from "./engine/match";
import { GameController, type GameSettings, HUMAN, type MatchEndChoice } from "./game/controller";
import { type GameReview, latestReview, nextReview } from "./analysis/analyze";
import { ReplayView } from "./ui/replay";
import { type ReviewSpot, ReviewView } from "./ui/review";
import { Table3D } from "./table/scene";
import { Hud, TEAM_NAMES, playerPossessive, setPlayerName, typingOrShortcut } from "./ui/hud";
import { clearSharedLink, readSharedLink, shareMatch } from "./ui/share";
import { clearFinishedMatch, loadFinishedMatch, loadSavedMatch, saveFinishedMatch } from "./game/save";
import { type HistoryEntry, clearHistory, loadHistory, recordMatch, recordReviewAccuracy } from "./game/history";
import { decodeMatch } from "./engine/record";
import type { BotLevel } from "./ai/search";
import { LEVEL_LABELS, SPEED_FACTORS, type Settings, loadSettings, openSettings } from "./ui/settings";
import { openStats } from "./ui/stats";
import { isFirstVisit, openHelp } from "./ui/help";
import { setSoundEnabled } from "./ui/sound";
import { matchStats } from "./ui/summary";
import { setFourColor } from "./table/cardArt";

const canvas = document.querySelector<HTMLCanvasElement>("#table")!;
const table = new Table3D(canvas);
const hud = new Hud(document.body);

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
      return at && table.project(at);
    }),
  );
  hud.setHandTop(table.handTop());
};
placeSeats();

/** The review or replay on screen, if any; it owns the table layout while open. */
let overlay: { relayout(): void } | null = null;

/** Reviews the match being played, hand by hand as each one ends, so little is left to analyze afterwards. */
let live: { match: MatchState; analysis: MatchAnalysis } | null = null;

const game = new GameController(table, hud, gameSettings, afterMatch, {
  onMatchStart(match) {
    live?.analysis.dispose();
    live = null;
    // A match picked back up: its finished hands get reviewed in the background like the rest.
    if (match.history.length > 0) {
      live = { match, analysis: new MatchAnalysis(HUMAN) };
      match.history.forEach((_, i) => live!.analysis.addHand(match, i + 1));
    }
  },
  onHandFinished(match) {
    // Each hand makes a new match object; the seed and the hands so far tell whether it is the same match.
    if (!live || live.match.seed !== match.seed) live = { match, analysis: new MatchAnalysis(HUMAN) };
    live.match = match;
    live.analysis.addHand(match, match.history.length + 1);
  },
});

/** The end-of-game panel. Review and replay come back here; the choice that leaves starts the next match. */
async function afterMatch(match: MatchState, level: BotLevel = game.level): Promise<MatchEndChoice> {
  if (!autoplay) {
    // Kept until you move on, so a reload at the end of a game doesn't lose its review.
    saveFinishedMatch(match, level);
    recordMatch(match, level);
  }
  const choice = await matchEnd(match, level);
  clearFinishedMatch();
  return choice;
}

function matchEnd(match: MatchState, level: BotLevel): Promise<MatchEndChoice> {
  const [us, them] = match.scores;
  if (live?.match !== match) {
    live?.analysis.dispose();
    live = { match, analysis: new MatchAnalysis(HUMAN) };
  }
  const lines = [`Final score ${us}–${them} · ${LEVEL_LABELS[level]} bots`, matchStats(match)];
  // The history keeps your accuracy once the game has been reviewed.
  const reviewed = autoplay ? undefined : (review: GameReview) => recordReviewAccuracy(match, review.accuracy);
  return matchMenu(match, match.winner === 0 ? "You win!" : `${TEAM_NAMES[1]} win`, lines, false, live.analysis, reviewed);
}

/** A game someone shared: look through it, or play the same cards yourself. */
async function openShared(match: MatchState, name: string | null): Promise<void> {
  setPlayerName(name ?? "Player");
  hud.refreshNames();
  game.show(match);
  const winner = TEAM_NAMES[match.winner!];
  const [a, b] = match.scores;
  const hands = match.history.length + 1;
  // Nothing was analyzed while a shared game was played, so its review starts from scratch.
  const analysis = new MatchAnalysis(HUMAN);
  const lines = [`${winner} won ${a}–${b} in ${hands} hands`, matchStats(match)];
  const choice = await matchMenu(match, name ? `${name}'s game` : "A shared game", lines, true, analysis);
  analysis.dispose();
  setPlayerName(null);
  hud.refreshNames();
  clearSharedLink();
  // Looking at someone's game doesn't cost you your own: a match you had under way picks back up.
  const mine = choice === "new" && !autoplay ? loadSavedMatch() : null;
  if (mine) void game.resume(mine.match, mine.level);
  else void game.newMatch(choice === "rematch" ? match : undefined);
}

/** A finished match being looked at: its analysis, and the review once that is done. */
interface Study {
  readonly match: MatchState;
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
  void nextReview(review)?.then(
    (next) => followReview(study, next),
    () => {}, // The analysis was dropped; what arrived so far stands.
  );
}

/** Opens the review (analyzing first if need be); "Watch from here" goes to the replay and back. */
async function reviewFlow(study: Study): Promise<void> {
  if (!study.review) {
    const review = await analyze(study.match, study.analysis);
    if (!review) return;
    gotReview(study, review);
  }
  let at: ReviewSpot | null = null;
  for (;;) {
    const review = latestReview(study.review!);
    let watch: ReviewSpot | null = null;
    await open((done) => new ReviewView(review, table, hud, HUMAN, done, { startAt: at, onWatch: (spot) => (watch = spot) }));
    if (!watch) break;
    // "Watch from here": replay from that move, then come back to the same move in the review.
    at = watch;
    await open((done) => new ReplayView(study.match, table, hud, HUMAN, done, review, watch));
  }
}

/** Plays the match back. Grades show up in the replay as soon as the background analysis is ready. */
async function replayFlow(study: Study): Promise<void> {
  if (study.review || study.analysis.disposed) {
    await open((done) => new ReplayView(study.match, table, hud, HUMAN, done, study.review));
    return;
  }
  let view: ReplayView | null = null;
  const job = study.analysis.finish(study.match, () => {});
  job.promise.then((r) => {
    gotReview(study, r);
    view?.setReview(r);
  }, () => {});
  await open((done) => (view = new ReplayView(study.match, table, hud, HUMAN, done, study.review)));
  job.cancel();
}

async function matchMenu(
  match: MatchState,
  title: string,
  lines: (string | Node)[],
  shared: boolean,
  analysis: MatchAnalysis,
  onReview?: (review: GameReview) => void,
): Promise<MatchEndChoice> {
  const study: Study = { match, analysis, review: null, onReview };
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
      ],
      { className: "match-over" },
    );
    if (choice === "review") await reviewFlow(study);
    else if (choice === "replay") await replayFlow(study);
    else if (choice === "share") await shareMatch(hud, match);
    else return choice as MatchEndChoice;
    game.restore();
  }
}

/**
 * The Stats screen. Opening one of its past games takes over the table, so a match under way
 * is set aside (it is saved after every move) and picked back up when Stats closes.
 */
async function statsLoop(): Promise<void> {
  const studies = new Map<string, Study>();
  let borrowed = false;
  for (;;) {
    const choice = await openStats(hud, loadHistory());
    if (choice.type === "close") break;
    if (choice.type === "clear") {
      const sure = await hud.showPanel(
        "Clear your history?",
        ["Every finished game and its stats will be forgotten. This can't be undone."],
        [
          { id: "keep", label: "Keep it", primary: true },
          { id: "clear", label: "Clear history" },
        ],
        { escapeId: "keep" },
      );
      if (sure === "clear") clearHistory();
      continue;
    }
    const study = studies.get(choice.entry.code) ?? studyOf(choice.entry);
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
  if (!borrowed) return;
  const mine = autoplay ? null : loadSavedMatch();
  if (mine) void game.resume(mine.match, mine.level);
  else void game.newMatch();
}

function studyOf(entry: HistoryEntry): Study | null {
  try {
    const match = decodeMatch(entry.code);
    return { match, analysis: new MatchAnalysis(HUMAN), review: null, onReview: (review) => recordReviewAccuracy(match, review.accuracy) };
  } catch {
    return null;
  }
}

/** Shows a review or replay and resolves when it closes. */
function open(make: (done: () => void) => { relayout(): void }): Promise<void> {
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

table.onResize = () => {
  placeSeats();
  if (overlay) overlay.relayout();
  else game.relayout();
};

table.onCardClick = (key) => {
  if (!overlay) game.cardClicked(key);
};

/** New game from the menu: asks first if that would abandon a match. */
async function askNewGame(): Promise<void> {
  if (game.inProgress) {
    const resume = game.pause();
    const choice = await hud.showPanel(
      "Start a new game?",
      ["The game in progress will be abandoned."],
      [
        { id: "keep", label: "Keep playing", primary: true },
        { id: "new", label: "New game" },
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

const showSettings = () =>
  sheet(async () => {
    const matchLevel = game.inProgress ? game.level : null;
    const picked = await openSettings(
      hud,
      settings,
      (s) => {
        applySettings(s, true);
        game.adoptLevel();
      },
      { matchLevel },
    );
    if (picked === "help") await openHelp(hud);
    else if (picked === "stats") await statsLoop();
  });

// On a phone held upright the header only has room for Settings and New game; these two are in Settings there.
const statsButton = iconButton("Stats", '<path d="M5 20v-7M12 20V4M19 20v-11"/>', () => {
  if (!overlay) void sheet(statsLoop);
});
const helpButton = iconButton("How to play", '<circle cx="12" cy="12" r="9.5"/><path d="M9.300 9.200a2.800 2.800 0 1 1 4.300 2.400c-.900.600-1.600 1.200-1.600 2.400M12 17.300v.100"/>', () => void sheet(() => openHelp(hud)));
const settingsButton = iconButton(
  "Settings",
  '<circle cx="12" cy="12" r="3.200"/><path d="M19.400 13.500a7.600 7.600 0 0 0 0-3l2-1.500-2-3.500-2.400 1a7.600 7.600 0 0 0-2.600-1.500L14 2.500h-4l-.400 2.500A7.600 7.600 0 0 0 7 6.500l-2.400-1-2 3.500 2 1.500a7.600 7.600 0 0 0 0 3l-2 1.500 2 3.500 2.400-1a7.600 7.600 0 0 0 2.600 1.500l.400 2.500h4l.400-2.500a7.600 7.600 0 0 0 2.600-1.500l2.400 1 2-3.500z"/>',
  () => void showSettings(),
);

const newGame = document.createElement("button");
newGame.className = "btn secondary new-game";
newGame.textContent = "New game";
newGame.addEventListener("click", () => void askNewGame());
hud.menu.setAttribute("role", "toolbar");
hud.menu.setAttribute("aria-label", "Game menu");
statsButton.classList.add("wide-only");
helpButton.classList.add("wide-only");
hud.menu.append(statsButton, helpButton, settingsButton, newGame);

hud.lastTrickButton.addEventListener("click", () => game.toggleLastTrick());

// Hold L to look at the last trick; 1 to 5 play the card in that place in your hand.
window.addEventListener("keydown", (e) => {
  if (e.key === "Escape") game.toggleLastTrick(false);
  if (e.repeat || typingOrShortcut(e) || overlay || hud.modalOpen) return;
  if (e.key.toLowerCase() === "l") game.toggleLastTrick(true);
  else if (e.key >= "1" && e.key <= "6" && e.key.length === 1) game.pickByIndex(Number(e.key) - 1);
});
window.addEventListener("keyup", (e) => {
  if (e.key.toLowerCase() === "l") game.toggleLastTrick(false);
});

const shared = readSharedLink();
const saved = shared || autoplay ? null : loadSavedMatch();
const finished = shared || autoplay || saved ? null : loadFinishedMatch();
if (shared?.ok) void openShared(shared.match, shared.name);
else if (shared) {
  void hud
    .showPanel("This game link doesn't work", ["It may have been cut off when it was copied."], [{ id: "new", label: "New game", primary: true }])
    .then(() => {
      clearSharedLink();
      const mine = autoplay ? null : loadSavedMatch();
      if (mine) void game.resume(mine.match, mine.level);
      else void game.newMatch();
    });
} else if (saved) void game.resume(saved.match, saved.level);
else if (finished) {
  // The page was closed on a finished game: back to its result, review and replay.
  game.show(finished.match);
  void afterMatch(finished.match, finished.level).then((choice) => game.newMatch(choice === "rematch" ? finished.match : undefined));
} else if (firstVisit && !autoplay) {
  // A new player reads the rules and controls first; the cards are dealt when the sheet closes.
  void openHelp(hud, true).then(() => game.newMatch());
} else void game.newMatch();

// Opening another game link in this tab only changes the #fragment; reload to show it.
window.addEventListener("hashchange", () => {
  if (new URLSearchParams(location.hash.slice(1)).has("g")) location.reload();
});

// Offline play: a service worker keeps the built files after the first visit (production builds only).
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => void navigator.serviceWorker.register("/sw.js").catch(() => {}));
}
