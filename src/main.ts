import "./style.css";
import { SEATS } from "./engine/hand";
import { MatchAnalysis } from "./analysis/client";
import type { MatchState } from "./engine/match";
import { GameController, type GameSettings, HUMAN, type MatchEndChoice } from "./game/controller";
import type { GameReview } from "./analysis/analyze";
import { ReplayView } from "./ui/replay";
import { type ReviewSpot, ReviewView } from "./ui/review";
import { Table3D } from "./table/scene";
import { Hud, TEAM_NAMES, playerPossessive, setPlayerName } from "./ui/hud";
import { clearSharedLink, readSharedLink, shareMatch } from "./ui/share";
import { clearFinishedMatch, loadFinishedMatch, loadSavedMatch, saveFinishedMatch } from "./game/save";
import { SPEED_FACTORS, type Settings, loadSettings, openSettings } from "./ui/settings";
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

const settings = loadSettings();
const gameSettings: GameSettings = { botSamples: 96, autoplay };

/** Puts the settings into effect; `redraw` when the deck's colors may have changed. */
function applySettings(s: Settings, redraw: boolean): void {
  table.speed = speedOverride !== null && Number.isFinite(speedOverride) && speedOverride >= 0 ? speedOverride : SPEED_FACTORS[s.speed];
  gameSettings.pauseAfterTrick = s.pauseAfterTrick;
  gameSettings.autoPlayLast = s.autoPlayLast;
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
async function afterMatch(match: MatchState): Promise<MatchEndChoice> {
  // Kept until you move on, so a reload at the end of a game doesn't lose its review.
  if (!autoplay) saveFinishedMatch(match);
  const choice = await matchEnd(match);
  clearFinishedMatch();
  return choice;
}

function matchEnd(match: MatchState): Promise<MatchEndChoice> {
  const [us, them] = match.scores;
  if (live?.match !== match) {
    live?.analysis.dispose();
    live = { match, analysis: new MatchAnalysis(HUMAN) };
  }
  return matchMenu(match, match.winner === 0 ? "You win!" : `${TEAM_NAMES[1]} win`, [`Final score ${us}–${them}`, matchStats(match)], false, live.analysis);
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
  if (mine) void game.resume(mine);
  else void game.newMatch(choice === "rematch" ? match : undefined);
}

async function matchMenu(
  match: MatchState,
  title: string,
  lines: (string | Node)[],
  shared: boolean,
  analysis: MatchAnalysis,
): Promise<MatchEndChoice> {
  let review: GameReview | null = null;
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
    if (choice === "review") {
      review ??= await analyze(match, analysis);
      let at: ReviewSpot | null = null;
      while (review) {
        let watch: ReviewSpot | null = null;
        await open((done) => new ReviewView(review!, table, hud, HUMAN, done, { startAt: at, onWatch: (spot) => (watch = spot) }));
        if (!watch) break;
        // "Watch from here": replay from that move, then come back to the same move in the review.
        at = watch;
        await open((done) => new ReplayView(match, table, hud, HUMAN, done, review, watch));
      }
    } else if (choice === "replay") {
      let view: ReplayView | null = null;
      // Grades show up in the replay as soon as the background analysis is ready.
      if (!review && !analysis.disposed) {
        const job = analysis.finish(match, () => {});
        job.promise.then((r) => {
          review = r;
          view?.setReview(r);
        }, () => {});
        await open((done) => (view = new ReplayView(match, table, hud, HUMAN, done, review)));
        job.cancel();
      } else await open((done) => new ReplayView(match, table, hud, HUMAN, done, review));
    } else if (choice === "share") {
      await shareMatch(hud, match);
    } else return choice as MatchEndChoice;
    game.restore();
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
  const job = analysis.finish(match, (done, total) => progress.update(total ? done / total : 1, `Checked ${done} of ${total} decisions`));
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
    const choice = await hud.showPanel(
      "Start a new game?",
      ["The game in progress will be abandoned."],
      [
        { id: "keep", label: "Keep playing", primary: true },
        { id: "new", label: "New game" },
      ],
      { escapeId: "keep" },
    );
    if (choice !== "new") return;
  }
  void game.newMatch();
}

const settingsButton = document.createElement("button");
settingsButton.className = "btn secondary icon-btn";
settingsButton.setAttribute("aria-label", "Settings");
settingsButton.title = "Settings";
settingsButton.innerHTML =
  '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3.2"/><path d="M19.4 13.5a7.6 7.6 0 0 0 0-3l2-1.5-2-3.5-2.4 1a7.6 7.6 0 0 0-2.6-1.5L14 2.5h-4l-.4 2.5A7.6 7.6 0 0 0 7 6.500l-2.400-1-2 3.500 2 1.500a7.600 7.600 0 0 0 0 3l-2 1.500 2 3.500 2.400-1a7.600 7.600 0 0 0 2.600 1.500l.400 2.500h4l.400-2.500a7.600 7.600 0 0 0 2.600-1.500l2.400 1 2-3.500z"/></svg>';
settingsButton.addEventListener("click", () => void openSettings(hud, settings, (s) => applySettings(s, true)));

const newGame = document.createElement("button");
newGame.className = "btn secondary";
newGame.textContent = "New game";
newGame.addEventListener("click", () => void askNewGame());
hud.menu.append(settingsButton, newGame);

hud.lastTrickButton.addEventListener("click", () => game.toggleLastTrick());

// Hold L to look at the last trick.
const typing = (e: KeyboardEvent) => e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement;
window.addEventListener("keydown", (e) => {
  if (e.key === "Escape") game.toggleLastTrick(false);
  if (e.key.toLowerCase() !== "l" || e.repeat || e.metaKey || e.ctrlKey || e.altKey || typing(e) || overlay || hud.modalOpen) return;
  game.toggleLastTrick(true);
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
      if (mine) void game.resume(mine);
      else void game.newMatch();
    });
} else if (saved) void game.resume(saved);
else if (finished) {
  // The page was closed on a finished game: back to its result, review and replay.
  game.show(finished);
  void afterMatch(finished).then((choice) => game.newMatch(choice === "rematch" ? finished : undefined));
} else void game.newMatch();

// Opening another game link in this tab only changes the #fragment; reload to show it.
window.addEventListener("hashchange", () => {
  if (new URLSearchParams(location.hash.slice(1)).has("g")) location.reload();
});
