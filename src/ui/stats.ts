import { type HistoryEntry, type Totals, totals } from "../game/history";
import { type Hud, choosePanel, el } from "./hud";
import { LEVEL_LABELS } from "./settings";
import { type Progress, START_RATING, loadPractice, overall, solvedCount } from "../puzzles/store";
import { CATEGORIES, CATEGORY_LABELS } from "../puzzles/types";
import { profile, profileCard } from "../progress/ui";

/** The Stats screen: totals over your finished games, the accuracy trend, and the games themselves. */

export type StatsChoice = { type: "close" } | { type: "clear" } | { type: "practice" } | { type: "replay" | "review"; entry: HistoryEntry };

const percent = (part: number, whole: number) => (whole === 0 ? "–" : `${Math.round((100 * part) / whole)}%`);
const oneDecimal = (n: number) => n.toFixed(1);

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
    tile(sum.accuracy === null ? "–" : oneDecimal(sum.accuracy), "Avg accuracy", sum.reviewed ? `${sum.reviewed} reviewed` : "Review a game to see it"),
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
  svg.setAttribute("aria-label", `Accuracy over your last ${shown.length} reviewed games, from ${oneDecimal(shown[0]!)} to ${oneDecimal(shown.at(-1)!)}`);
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
  const accuracy = el("span", "game-accuracy", entry.accuracy === undefined ? "" : oneDecimal(entry.accuracy));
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
 * How Practice is going: the rating, puzzles solved, the best streak, and for each kind of decision the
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
    figures.append("Rating ", rating, ` · ${solvedCount(progress)} solved · ${percent(sum.solved, sum.tried)} at the first move · best streak ${progress.bestStreak}`);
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

/** Shows the stats and resolves with what was asked for: close, clear the history, or open one of the games. */
export async function openStats(hud: Hud, entries: readonly HistoryEntry[]): Promise<StatsChoice> {
  const body = el("div", "sheet stats-sheet");
  const scroll = el("div", "sheet-scroll");
  // Your profile first: the game rating, the week's goals and the badges.
  scroll.append(profileCard(profile()));
  if (entries.length === 0) {
    scroll.append(el("p", "sheet-empty", "No finished games yet. Play one to the end and it is kept here, with its replay and review."));
    scroll.append(el("div", "sheet-heading", "Practice"), practiceBlock(loadPractice().progress));
  } else {
    const sum = totals(entries);
    scroll.append(el("div", "sheet-heading", "Your games"), tiles(sum));
    const chart = trendChart(sum.trend);
    if (chart) scroll.append(chart);
    scroll.append(el("div", "sheet-heading", "Practice"), practiceBlock(loadPractice().progress));
    const list = el("ol", "game-list");
    list.setAttribute("aria-label", "Past games, newest first");
    entries.forEach((entry, i) => list.append(gameRow(entry, i)));
    scroll.append(el("div", "sheet-heading", "Past games"), list);
  }
  body.append(scroll);
  const buttons = [{ id: "close", label: "Done", primary: true }, ...(entries.length ? [{ id: "clear", label: "Clear history" }] : [])];
  const choice = await hud.showPanel("Stats", [body], buttons, { escapeId: "close", className: "sheet-panel" });
  const [kind, index] = choice.split(":");
  const entry = entries[Number(index)];
  if ((kind === "replay" || kind === "review") && entry) return { type: kind, entry };
  return { type: choice === "clear" ? "clear" : choice === "practice" ? "practice" : "close" };
}
