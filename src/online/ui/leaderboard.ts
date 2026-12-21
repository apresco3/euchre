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

/** How many rows show before "Show all": the top of the board, and the player's own row if it is further down. */
const TOP = 5;

/**
 * Fills `container` with the board for `dateKey` (YYYY-MM-DD) and returns a function that reads it
 * again, e.g. after the player's own result has been posted.
 *
 * The board is short until asked for in full (the top few and the player's own place), and never
 * scrolls on its own: it sits in sheets that scroll already.
 */
export function mountDailyBoard(container: HTMLElement, dateKey: string): () => Promise<void> {
  const box = el("div", "daily-board");
  const title = el("div", "panel-title", "Today's leaderboard");
  const list = el("ol", "daily-list");
  const status = el("div", "setting-hint", "Loading…");
  status.setAttribute("role", "status");
  const more = el("button", "link-btn daily-more");
  more.type = "button";
  more.hidden = true;
  box.append(title, list, status, more);
  container.replaceChildren(box);
  let rows: DailyRow[] = [];
  let all = false;
  const draw = () => {
    const mine = rows.findIndex((r) => r.you);
    const items: HTMLLIElement[] = [];
    rows.forEach((r, i) => {
      if (!all && i >= TOP && i !== mine) return;
      // The player's own row, further down than the ones shown: a gap says so.
      if (!all && i === mine && i > TOP) items.push(el("li", "daily-gap", "…"));
      items.push(row(r, i + 1));
    });
    list.replaceChildren(...items);
    const hidden = rows.length - items.filter((item) => !item.classList.contains("daily-gap")).length;
    more.hidden = rows.length <= TOP || (!all && hidden === 0);
    more.textContent = all ? "Show fewer" : `Show all ${rows.length}`;
    more.setAttribute("aria-expanded", String(all));
  };
  more.addEventListener("click", () => {
    all = !all;
    draw();
  });
  const load = async () => {
    rows = await dailyBoard(dateKey);
    draw();
    status.textContent = rows.length === 0 ? "Nobody has posted a result yet." : "";
    status.hidden = rows.length > 0;
  };
  void load();
  return load;
}
