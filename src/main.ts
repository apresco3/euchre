import "./style.css";
import { SEATS } from "./engine/hand";
import { analyzeInWorker } from "./analysis/client";
import type { MatchState } from "./engine/match";
import { GameController, HUMAN, type MatchEndChoice } from "./game/controller";
import type { GameReview } from "./analysis/analyze";
import { ReplayView } from "./ui/replay";
import { ReviewView } from "./ui/review";
import { Table3D } from "./table/scene";
import { Hud, TEAM_NAMES } from "./ui/hud";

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

const game = new GameController(table, hud, { botSamples: 32, autoplay }, afterMatch);

/** The end-of-game panel. Review and replay come back here; the choice that leaves starts the next match. */
async function afterMatch(match: MatchState): Promise<MatchEndChoice> {
  const won = match.winner === 0;
  const [us, them] = match.scores;
  let review: GameReview | null = null;
  for (;;) {
    const choice = await hud.showPanel(
      won ? "You win!" : `${TEAM_NAMES[1]} win`,
      [`Final score ${us}–${them}`],
      [
        { id: "review", label: "Review game", primary: true },
        { id: "replay", label: "Watch replay" },
        { id: "rematch", label: "Play same cards" },
        { id: "new", label: "New game" },
      ],
    );
    if (choice === "review") {
      review ??= await analyze(match);
      if (review) await open((done) => new ReviewView(review!, table, hud, HUMAN, done));
    } else if (choice === "replay") {
      await open((done) => new ReplayView(match, table, hud, HUMAN, done));
    } else return choice as MatchEndChoice;
    game.relayout();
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

/** Analyzes a finished match with a progress bar; null if cancelled or it failed. */
async function analyze(match: MatchState): Promise<GameReview | null> {
  let cancelled = false;
  const job = analyzeInWorker(match, HUMAN, (done, total) => progress.update(done / total, `Checked ${done} of ${total} decisions`));
  const progress = hud.showProgress("Analyzing your game", () => {
    cancelled = true;
    job.cancel();
  });
  try {
    const review = await job.promise;
    progress.close();
    return cancelled ? null : review;
  } catch (error) {
    progress.close();
    if (!cancelled) await hud.showPanel("Couldn't analyze the game", [String(error)], [{ id: "ok", label: "Back", primary: true }]);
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

void game.newMatch();
