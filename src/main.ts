import "./style.css";
import { SEATS } from "./engine/hand";
import { GameController } from "./game/controller";
import { Table3D } from "./table/scene";
import { Hud, TEAM_NAMES } from "./ui/hud";

const canvas = document.querySelector<HTMLCanvasElement>("#table")!;
const table = new Table3D(canvas);
const hud = new Hud(document.body);

const params = new URLSearchParams(location.search);
const autoplay = params.has("autoplay");
if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) table.speed = 0.35;
if (params.has("speed")) table.speed = Number(params.get("speed"));

const placeSeats = () => hud.positionSeats(SEATS.map((s) => table.project(table.seatAnchor(s))));
placeSeats();

const game = new GameController(table, hud, { botSamples: 32, autoplay }, async (match) => {
  const won = match.winner === 0;
  const [us, them] = match.scores;
  return (await hud.showPanel(
    won ? "You win!" : `${TEAM_NAMES[1]} win`,
    [`Final score ${us}–${them}`],
    [{ id: "new", label: "New game", primary: true }],
  )) as "new";
});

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
