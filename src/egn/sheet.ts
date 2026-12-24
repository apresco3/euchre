import "./sheet.css";
import type { Seat } from "../engine/hand";
import { type Hud, el } from "../ui/hud";
import { EgnError } from "./notation";
import { type EgnGame, type Imported, readEgn, toMatch } from "./read";

/** A game picked to look at: whose seat it is seen from, and the four players by our seats (South first). */
export interface OpenedGame extends Imported {
  readonly title: string | null;
  readonly players: readonly [string, string, string, string];
}

/**
 * Asks for a game file from another app and whose game it is. The file is read here, on the device, and
 * goes nowhere. Resolves with "back" or null when it was left without one.
 */
export async function askForGame(hud: Hud, backLabel?: string): Promise<OpenedGame | "back" | null> {
  for (;;) {
    const game = await askFile(hud, backLabel);
    if (game === "back" || game === null) return game;
    const who = await hud.showPanel(
      "Which player?",
      ["We'll show the game from their seat and review their moves."],
      game.players.map((name, i) => ({ id: String(i), label: name })),
      { className: "egn-who", sheet: true, escapeId: "back", backId: "back", backLabel: "Back", closeId: "close" },
    );
    if (who === "back") continue;
    if (who === "close") return null;
    const me = Number(who) as Seat;
    const players = [0, 1, 2, 3].map((i) => game.players[(me + i) % 4]!) as [string, string, string, string];
    return { ...toMatch(game, me), title: game.title, players };
  }
}

function askFile(hud: Hud, backLabel?: string): Promise<EgnGame | "back" | null> {
  let picked: EgnGame | null = null;
  const box = el("div", "egn-pick");
  const drop = el("label", "egn-file");
  const input = el("input");
  input.type = "file";
  // Phones know no such type, and would grey the files out if only it were asked for.
  if (!window.matchMedia("(pointer: coarse)").matches) input.accept = ".egn,.json,application/json";
  drop.append(el("strong", "", "Choose a file"), el("span", "egn-small", "An .egn file from Trickster Cards, Euchre U, Bower or NextSuit"), input);
  const paste = el("details", "egn-paste");
  const area = el("textarea");
  area.setAttribute("aria-label", "The file's text");
  area.spellcheck = false;
  area.placeholder = '{ "fileType": "Euchre Game Notation", …';
  paste.append(el("summary", "", "Or paste its text"), area);
  const error = el("p", "egn-error");
  error.setAttribute("role", "alert");
  box.append(drop, paste, error);

  const use = (text: string) => {
    error.textContent = "";
    try {
      const game = readEgn(text);
      // Whether a hand of it can be used is the same from every seat: found out now, while another file can be picked.
      toMatch(game, 0);
      picked = game;
      box.dispatchEvent(new CustomEvent("panel-choose", { detail: "go", bubbles: true }));
    } catch (e) {
      error.textContent = e instanceof EgnError ? e.message : "That file couldn't be read.";
    }
  };
  const take = (file: File | undefined) => {
    if (!file) return;
    if (file.size > 3_000_000) return void (error.textContent = "That file is too big to be a game.");
    file.text().then(use, () => (error.textContent = "That file couldn't be read."));
  };
  input.addEventListener("change", () => {
    take(input.files?.[0]);
    // The same file can be picked again after a change to it.
    input.value = "";
  });
  drop.addEventListener("dragover", (e) => {
    e.preventDefault();
    drop.classList.add("over");
  });
  drop.addEventListener("dragleave", () => drop.classList.remove("over"));
  drop.addEventListener("drop", (e) => {
    e.preventDefault();
    drop.classList.remove("over");
    take(e.dataTransfer?.files[0]);
  });
  area.addEventListener("input", () => {
    // Pasted whole, it opens at once; half a file typed by hand is left alone.
    if (area.value.trim().endsWith("}")) use(area.value);
    else error.textContent = "";
  });
  return hud
    .showPanel("Open a game", ["Played somewhere else? Open the game's file to replay it and get the full review. It stays on your device.", box], [], {
      sheet: true,
      escapeId: "close",
      closeId: "close",
      ...(backLabel ? { backId: "back", backLabel } : {}),
    })
    .then((choice) => (choice === "go" ? picked : choice === "back" ? "back" : null));
}

/** "Bo & Di won 10–7 in 11 hands.", and what the reader should know about the file. */
export function aboutGame(game: OpenedGame, left: number): string[] {
  const { match, players, stopped } = game;
  const hands = match.history.length + 1;
  const team = (t: number) => `${players[t]} & ${players[t + 2]}`;
  const [us, them] = match.scores;
  const lead = us >= them ? 0 : 1;
  const score = `${Math.max(us, them)}–${Math.min(us, them)}`;
  const count = `${hands} ${hands === 1 ? "hand" : "hands"}`;
  const lines = [
    match.winner !== null ? `${team(match.winner)} won ${score} in ${count}.` : us === them ? `${score} after ${count}.` : `${team(lead)} led ${score} after ${count}.`,
    `West is ${players[1]}, Partner is ${players[2]}, East is ${players[3]}.`,
  ];
  if (stopped) lines.push(stopped);
  // "Show all hands" shows them like any others.
  if (match.outside?.deals.some((d) => d.guessed.length > 0)) lines.push(`The file leaves out cards nobody saw, so we filled in ones that fit.${left > 0 ? ` ${left} of ${players[0]}'s ${left === 1 ? "moves depends on them and isn't" : "moves depend on them and aren't"} graded.` : ""}`);
  return lines;
}
