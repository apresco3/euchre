import "./style.css";
import { SEATS } from "./engine/hand";
import { MatchAnalysis } from "./analysis/client";
import type { MatchState } from "./engine/match";
import { GameController, HUMAN, type MatchEndChoice } from "./game/controller";
import type { GameReview } from "./analysis/analyze";
import { ReplayView } from "./ui/replay";
import { ReviewView } from "./ui/review";
import { Table3D } from "./table/scene";
import { Hud, TEAM_NAMES, playerPossessive, setPlayerName } from "./ui/hud";
import { clearSharedLink, readSharedLink, shareMatch } from "./ui/share";

const canvas = document.querySelector<HTMLCanvasElement>("#table")!;
const table = new Table3D(canvas);
const hud = new Hud(document.body);

const params = new URLSearchParams(location.search);
const autoplay = params.has("autoplay");
if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) table.speed = 0.35;
if (params.has("speed")) table.speed = Number(params.get("speed"));

const placeSeats = () =>
  hud.positionSeats(
    SEATS.map((s) => table.project(table.seatAnchor(s))),
    { width: canvas.clientWidth, height: canvas.clientHeight },
  );
placeSeats();

/** The review or replay on screen, if any; it owns the table layout while open. */
let overlay: { relayout(): void } | null = null;

/** Reviews the match being played, hand by hand as each one ends, so little is left to analyze afterwards. */
let live: { match: MatchState; analysis: MatchAnalysis } | null = null;

const game = new GameController(table, hud, { botSamples: 96, autoplay }, afterMatch, {
  onMatchStart() {
    live?.analysis.dispose();
    live = null;
  },
  onHandFinished(match) {
    // Each hand makes a new match object; the seed and the hands so far tell whether it is the same match.
    if (!live || live.match.seed !== match.seed) live = { match, analysis: new MatchAnalysis(HUMAN) };
    live.match = match;
    live.analysis.addHand(match, match.history.length + 1);
  },
});

/** The end-of-game panel. Review and replay come back here; the choice that leaves starts the next match. */
function afterMatch(match: MatchState): Promise<MatchEndChoice> {
  const [us, them] = match.scores;
  if (live?.match !== match) {
    live?.analysis.dispose();
    live = { match, analysis: new MatchAnalysis(HUMAN) };
  }
  return matchMenu(match, match.winner === 0 ? "You win!" : `${TEAM_NAMES[1]} win`, [`Final score ${us}–${them}`], false, live.analysis);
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
  const choice = await matchMenu(match, name ? `${name}'s game` : "A shared game", [`${winner} won ${a}–${b} in ${hands} hands`], true, analysis);
  analysis.dispose();
  setPlayerName(null);
  hud.refreshNames();
  clearSharedLink();
  void game.newMatch(choice === "rematch" ? match.seed : undefined);
}

async function matchMenu(
  match: MatchState,
  title: string,
  lines: string[],
  shared: boolean,
  analysis: MatchAnalysis,
): Promise<MatchEndChoice> {
  let review: GameReview | null = null;
  for (;;) {
    const choice = await hud.showPanel(title, lines, [
      shared ? { id: "replay", label: "Watch replay", primary: true } : { id: "review", label: "Review game", primary: true },
      shared ? { id: "review", label: "Review game" } : { id: "replay", label: "Watch replay" },
      ...(shared ? [] : [{ id: "share", label: "Share" }]),
      { id: "rematch", label: shared ? "Play these cards" : "Play same cards" },
      { id: "new", label: "New game" },
    ]);
    if (choice === "review") {
      review ??= await analyze(match, analysis);
      if (review) await open((done) => new ReviewView(review!, table, hud, HUMAN, done));
    } else if (choice === "replay") {
      await open((done) => new ReplayView(match, table, hud, HUMAN, done));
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

const newGame = document.createElement("button");
newGame.className = "btn secondary";
newGame.textContent = "New game";
newGame.addEventListener("click", () => void game.newMatch());
hud.menu.append(newGame);

const shared = readSharedLink();
if (shared?.ok) void openShared(shared.match, shared.name);
else if (shared) {
  void hud
    .showPanel("This game link doesn't work", ["It may have been cut off when it was copied."], [{ id: "new", label: "New game", primary: true }])
    .then(() => {
      clearSharedLink();
      void game.newMatch();
    });
} else void game.newMatch();

// Opening another game link in this tab only changes the #fragment; reload to show it.
window.addEventListener("hashchange", () => {
  if (new URLSearchParams(location.hash.slice(1)).has("g")) location.reload();
});
