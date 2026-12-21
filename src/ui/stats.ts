import { type HistoryEntry, type Totals, totals } from "../game/history";
import { type Hud, choosePanel, el } from "./hud";
import { LEVEL_LABELS } from "./settings";
import { type Progress, START_RATING, loadPractice, overall, solvedCount } from "../puzzles/store";
import { CATEGORIES, CATEGORY_LABELS, type Category } from "../puzzles/types";
import { badgesBlock, goalsList, profile, profileHead, ratingTiles } from "../progress/ui";
import { recapCard, recapHead, skillsBlock, streakCard } from "../progress/habitsUi";
import "./stats.css";

/** The Stats screen: totals over your finished games, the accuracy trend, and the games themselves. */

export type StatsChoice = { type: "close" } | { type: "clear" } | { type: "practice"; set?: Category } | { type: "replay" | "review"; entry: HistoryEntry };

const percent = (part: number, whole: number) => (whole === 0 ? "–" : `${Math.round((100 * part) / whole)}%`);
/** Accuracy as the review writes it: a whole percent. */
const accuracyText = (n: number) => `${Math.round(n)}%`;

function tile(value: string, name: string, detail = ""): HTMLDivElement {
  const node = el("div", "stat-tile");
  node.append(el("div", "stat-value", value), el("div", "stat-name", name));
  if (detail) node.append(el("div", "stat-detail", detail));
  return node;
}

function tiles(sum: Totals): HTMLDivElement {
  const t = sum.tally;
  const grid = el("div", "stat-tiles");
  grid.append(
    tile(String(sum.games), sum.games === 1 ? "Game" : "Games", `${sum.wins} won · ${sum.games - sum.wins} lost`),
    tile(percent(sum.wins, sum.games), "Win rate"),
    tile(sum.accuracy === null ? "–" : accuracyText(sum.accuracy), "Avg accuracy", sum.reviewed ? `${sum.reviewed} reviewed` : "Review a game to see it"),
    tile(percent(t.yourCallsMade, t.yourCalls), "Your calls made", t.yourCalls ? `${t.yourCallsMade} of ${t.yourCalls}` : "No calls yet"),
    tile(`${t.euchresFor} · ${t.euchresAgainst}`, "Euchres for · against"),
    tile(t.lonersTried ? `${t.lonersMade} of ${t.lonersTried}` : "–", "Loners made", t.lonersTried ? "" : "None tried yet"),
  );
  return grid;
}

const SVG = "http://www.w3.org/2000/svg";

/** Accuracy of the reviewed games in order, as a small line; null with fewer than two. */
function trendChart(values: readonly number[]): HTMLDivElement | null {
  const shown = values.slice(-30);
  if (shown.length < 2) return null;
  const width = 320;
  const height = 64;
  const pad = 6;
  const low = Math.min(70, Math.floor(Math.min(...shown) / 10) * 10);
  const x = (i: number) => pad + (i * (width - 2 * pad)) / (shown.length - 1);
  const y = (v: number) => pad + ((100 - v) * (height - 2 * pad)) / (100 - low);
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  // Stretched to the box's width; the line and dots keep their own thickness (non-scaling strokes).
  svg.setAttribute("preserveAspectRatio", "none");
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", `Accuracy over your last ${shown.length} reviewed games, from ${accuracyText(shown[0]!)} to ${accuracyText(shown.at(-1)!)}`);
  const line = document.createElementNS(SVG, "polyline");
  line.setAttribute("points", shown.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" "));
  line.setAttribute("class", "trend-line");
  svg.append(line);
  shown.forEach((v, i) => {
    // A zero-length round-capped stroke: a dot that stays round however the chart is stretched.
    const dot = document.createElementNS(SVG, "path");
    dot.setAttribute("d", `M${x(i).toFixed(1)} ${y(v).toFixed(1)}h0`);
    dot.setAttribute("class", i === shown.length - 1 ? "trend-dot last" : "trend-dot");
    svg.append(dot);
  });
  const box = el("div", "trend");
  const head = el("div", "trend-head");
  head.append(el("span", "", "Accuracy by game"), el("span", "", `${low}–100`));
  box.append(head, svg);
  return box;
}

const dateFormat = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const fullDate = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

function gameRow(entry: HistoryEntry, index: number): HTMLLIElement {
  const row = el("li", "game-row");
  const when = el("time", "game-date", dateFormat.format(entry.at));
  when.dateTime = new Date(entry.at).toISOString();
  when.title = fullDate.format(entry.at);
  const result = el("span", `game-result ${entry.won ? "won" : "lost"}`);
  result.append(el("span", "game-badge", entry.won ? "W" : "L"), `${entry.scores[0]}–${entry.scores[1]}`);
  result.setAttribute("aria-label", `${entry.won ? "Won" : "Lost"} ${entry.scores[0]} to ${entry.scores[1]}`);
  const level = el("span", "game-level", LEVEL_LABELS[entry.level]);
  const accuracy = el("span", "game-accuracy", entry.accuracy === undefined ? "" : accuracyText(entry.accuracy));
  if (entry.accuracy !== undefined) accuracy.title = "Review accuracy";
  const actions = el("span", "game-actions");
  for (const [id, label] of [["replay", "Replay"], ["review", "Review"]] as const) {
    const button = el("button", "chip chip-btn", label);
    button.type = "button";
    button.setAttribute("aria-label", `${label} the game of ${fullDate.format(entry.at)}`);
    button.addEventListener("click", () => choosePanel(button, `${id}:${index}`));
    actions.append(button);
  }
  row.append(when, result, level, accuracy, actions);
  return row;
}

/**
 * How Practice is going: the puzzle rating, puzzles solved, the most solved in a row, and for each kind of decision the
 * share of puzzles solved at the first move.
 */
function practiceBlock(progress: Progress): HTMLDivElement {
  const box = el("div", "practice-stats");
  const sum = overall(progress);
  const head = el("div", "practice-stats-head");
  const figures = el("span", "practice-stats-figures");
  if (sum.tried === 0) figures.append("Puzzles from bot games and from your own mistakes. None tried yet.");
  else {
    const rating = el("strong", "", String(Math.round(progress.rating)));
    rating.title = `Starts at ${START_RATING}; goes up when the first move is the best one, by more on harder puzzles`;
    figures.append("Puzzle rating ", rating, ` · ${solvedCount(progress)} solved · ${percent(sum.solved, sum.tried)} at the first move · most in a row ${progress.bestStreak}`);
  }
  const go = el("button", "chip chip-btn", sum.tried === 0 ? "Start practice" : "Practice");
  go.type = "button";
  go.addEventListener("click", () => choosePanel(go, "practice"));
  head.append(figures, go);
  box.append(head);
  if (sum.tried > 0) {
    const list = el("ul", "practice-cats");
    list.setAttribute("aria-label", "Puzzles solved at the first move, by kind");
    for (const c of CATEGORIES) {
      const t = progress.cats[c];
      const row = el("li", "practice-cat");
      const bar = el("span", "practice-cat-bar");
      bar.setAttribute("aria-hidden", "true");
      const fill = el("span", "practice-cat-fill");
      fill.style.width = t.tried ? `${(100 * t.solved) / t.tried}%` : "0";
      bar.append(fill);
      row.append(el("span", "practice-cat-name", CATEGORY_LABELS[c]), bar, el("span", "practice-cat-value", t.tried ? `${percent(t.solved, t.tried)} · ${t.solved} of ${t.tried}` : "–"));
      list.append(row);
    }
    box.append(list);
  }
  return box;
}

/** Games shown before "All games" is asked for. */
const GAMES_SHOWN = 3;

/**
 * The past games, newest first: the latest few, the rest behind "All games", and at the end of the
 * list the quiet way to clear the history (which asks before it does anything: see main.ts).
 */
function pastGames(entries: readonly HistoryEntry[]): HTMLDivElement {
  const box = el("div", "past-games");
  const list = el("ol", "game-list");
  list.setAttribute("aria-label", "Past games, newest first");
  entries.forEach((entry, i) => {
    const row = gameRow(entry, i);
    if (i >= GAMES_SHOWN) row.hidden = true;
    list.append(row);
  });
  const foot = el("div", "past-games-foot");
  if (entries.length > GAMES_SHOWN) {
    const more = el("button", "link-btn", `All ${entries.length} games`);
    more.type = "button";
    more.setAttribute("aria-expanded", "false");
    more.addEventListener("click", () => {
      const open = more.getAttribute("aria-expanded") !== "true";
      more.setAttribute("aria-expanded", String(open));
      more.textContent = open ? "Fewer games" : `All ${entries.length} games`;
      [...list.children].forEach((row, i) => ((row as HTMLElement).hidden = !open && i >= GAMES_SHOWN));
    });
    foot.append(more);
  }
  const clear = el("button", "link-btn past-games-clear", "Clear history");
  clear.type = "button";
  clear.addEventListener("click", () => choosePanel(clear, "clear"));
  foot.append(clear);
  box.append(list, foot);
  return box;
}

/**
 * Shows the stats and resolves with what was asked for: close, clear the history, practise (a kind of
 * puzzle, when asked from the skill profile), or open one of the games.
 *
 * In order: the game rating and the day streak with the week's goals; the past games; the totals and
 * how your play goes by kind of decision; last week; the badges; Practice.
 */
export async function openStats(hud: Hud, entries: readonly HistoryEntry[]): Promise<StatsChoice> {
  const body = el("div", "sheet stats-sheet");
  const scroll = el("div", "sheet-scroll");
  const p = profile();
  const head = profileHead(p);
  if (head) scroll.append(head);
  scroll.append(ratingTiles(p), el("div", "sheet-heading", "This week"), streakCard(p.streak), goalsList(p));
  if (entries.length === 0) {
    scroll.append(el("div", "sheet-heading", "Past games"), el("p", "sheet-empty", "Finish a game and it shows up here, with its replay and its review."));
  } else {
    const sum = totals(entries);
    scroll.append(el("div", "sheet-heading", "Past games"), pastGames(entries));
    scroll.append(el("div", "sheet-heading", "Your games"), tiles(sum));
    const chart = trendChart(sum.trend);
    if (chart) scroll.append(chart);
    scroll.append(el("div", "sheet-heading", "Your play, by kind of decision"), skillsBlock(p.skills));
    if (p.recap) scroll.append(recapHead(p.recap), recapCard(p.recap));
  }
  scroll.append(badgesBlock(p));
  scroll.append(el("div", "sheet-heading", "Practice"), practiceBlock(loadPractice().progress));
  body.append(scroll);
  const choice = await hud.showPanel("Stats", [body], [{ id: "close", label: "Done", primary: true }], { escapeId: "close", closeId: "close", className: "sheet-panel" });
  const [kind, index] = choice.split(":");
  const entry = entries[Number(index)];
  if ((kind === "replay" || kind === "review") && entry) return { type: kind, entry };
  if (kind === "practice") return (CATEGORIES as readonly string[]).includes(index ?? "") ? { type: "practice", set: index as Category } : { type: "practice" };
  return { type: choice === "clear" ? "clear" : "close" };
}
