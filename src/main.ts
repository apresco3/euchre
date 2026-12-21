import "./style.css";
import { SEATS } from "./engine/hand";
import { analyzeInWorker } from "./analysis/client";
import type { MatchState } from "./engine/match";
import { GameController, HUMAN } from "./game/controller";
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

const game = new GameController(table, hud, { botSamples: 32, autoplay }, async (match) => {
  const won = match.winner === 0;
  const [us, them] = match.scores;
  const choice = await hud.showPanel(
    won ? "You win!" : `${TEAM_NAMES[1]} win`,
    [`Final score ${us}–${them}`],
    [
      { id: "review", label: "Review game", primary: true },
      { id: "new", label: "New game" },
    ],
  );
  if (choice === "review") void reviewMatch(match);
  return choice as "new" | "review";
});

/** Analyzes a finished match, then opens the review. */
async function reviewMatch(match: MatchState): Promise<void> {
  let cancelled = false;
  const job = analyzeInWorker(match, HUMAN, (done, total) => progress.update(done / total, `Checked ${done} of ${total} decisions`));
  const progress = hud.showProgress("Analyzing your game", () => {
    cancelled = true;
    job.cancel();
    void game.newMatch();
  });
  try {
    const review = await job.promise;
    progress.close();
    if (cancelled) return;
    new ReviewView(review, table, hud, HUMAN, () => void game.newMatch());
  } catch (error) {
    progress.close();
    if (cancelled) return;
    await hud.showPanel("Couldn't analyze the game", [String(error)], [{ id: "ok", label: "New game", primary: true }]);
    void game.newMatch();
  }
}

table.onResize = () => {
  placeSeats();
  game.relayout();
};

const newGame = document.createElement("button");
newGame.className = "btn secondary";
newGame.textContent = "New game";
newGame.addEventListener("click", () => void game.newMatch());
hud.menu.append(newGame);

void game.newMatch();
