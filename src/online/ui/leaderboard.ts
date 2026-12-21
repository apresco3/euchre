import { el } from "../../ui/hud";
import { type DailyRow, dailyBoard } from "../daily";

/** The daily puzzle's leaderboard as a small list, for whoever shows the daily puzzle to put on their screen. */

export function formatTime(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 100) / 10);
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const whole = Math.round(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

function row(entry: DailyRow, place: number): HTMLLIElement {
  const item = el("li", `daily-row${entry.you ? " you" : ""}`);
  item.append(el("span", "daily-place", String(place)), el("span", "daily-name", entry.you ? `${entry.name} (you)` : entry.name), el("span", `daily-mark ${entry.solvedFirstTry ? "solved" : "missed"}`, entry.solvedFirstTry ? "First try" : "Missed"), el("span", "daily-time", formatTime(entry.ms)));
  return item;
}

/**
 * Fills `container` with the board for `dateKey` (YYYY-MM-DD) and returns a function that reads it
 * again, e.g. after the player's own result has been posted.
 */
export function mountDailyBoard(container: HTMLElement, dateKey: string): () => Promise<void> {
  const box = el("div", "daily-board");
  const title = el("div", "panel-title", "Today's leaderboard");
  const list = el("ol", "daily-list");
  const status = el("div", "setting-hint", "Loading…");
  status.setAttribute("role", "status");
  box.append(title, list, status);
  container.replaceChildren(box);
  const load = async () => {
    const rows = await dailyBoard(dateKey);
    list.replaceChildren(...rows.map((r, i) => row(r, i + 1)));
    status.textContent = rows.length === 0 ? "Nobody has posted a result yet." : "";
    status.hidden = rows.length > 0;
  };
  void load();
  return load;
}
