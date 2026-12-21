import { el } from "../../ui/hud";
import { type TodayRow, signedIn, todayBoard } from "../today";

/** The board of Today's deal as a small list, in the manner of the daily puzzle's (leaderboard.ts). */

const signed = (n: number): string => (n > 0 ? `+${n}` : n < 0 ? `\u2212${-n}` : "0");

/** A row of the list: a player's, or the Expert bot's score set among them (it has no place number). */
type Line = { readonly kind: "player"; readonly row: TodayRow; readonly place: number } | { readonly kind: "bot"; readonly net: number };

function item(line: Line): HTMLLIElement {
  if (line.kind === "bot") {
    const node = el("li", "daily-row today-board-bot");
    node.append(el("span", "daily-place", ""), el("span", "daily-name", "Expert bot"), el("span", "daily-mark", "in your seat"), el("span", "daily-time", signed(line.net)));
    return node;
  }
  const { row, place } = line;
  const node = el("li", `daily-row${row.you ? " you" : ""}`);
  node.append(el("span", "daily-place", String(place)), el("span", "daily-name", row.you ? `${row.name} (you)` : row.name), el("span", "daily-mark", ""), el("span", "daily-time", signed(row.net)));
  return node;
}

/** How many players show before "Show all": the top of the board, and the player's own row if it is further down. */
const TOP = 5;

/**
 * Fills `container` with the day's board, for a signed-in player ("signed-out" otherwise, with nothing
 * drawn; null when the board can't be read). The bot's score, when given, sits among the players where it ranks: above anyone it beat,
 * below anyone level with it or better.
 */
export async function mountTodayBoard(container: HTMLElement, dateKey: string, bot: number | null): Promise<"shown" | "signed-out" | null> {
  if (!(await signedIn())) return "signed-out";
  // Read before anything is drawn: a board that can't be read (offline, no table yet) leaves no trace.
  const read = await todayBoard(dateKey);
  if (!read) return null;
  const box = el("div", "daily-board");
  const title = el("div", "panel-title", "Today's board");
  const list = el("ol", "daily-list");
  const status = el("div", "setting-hint", "");
  status.setAttribute("role", "status");
  const more = el("button", "link-btn daily-more");
  more.type = "button";
  more.hidden = true;
  box.append(title, list, status, more);
  container.replaceChildren(box);
  const rows: TodayRow[] = read;
  let all = false;
  const draw = () => {
    const mine = rows.findIndex((r) => r.you);
    const items: HTMLLIElement[] = [];
    let botShown = bot === null;
    rows.forEach((row, i) => {
      if (!botShown && row.net < bot!) {
        items.push(item({ kind: "bot", net: bot! }));
        botShown = true;
      }
      if (!all && i >= TOP && i !== mine) return;
      // The player's own row, further down than the ones shown: a gap says so.
      if (!all && i === mine && i > TOP) items.push(el("li", "daily-gap", "…"));
      items.push(item({ kind: "player", row, place: i + 1 }));
    });
    if (!botShown && rows.length > 0) items.push(item({ kind: "bot", net: bot! }));
    list.replaceChildren(...items);
    const shown = items.filter((node) => !node.classList.contains("daily-gap") && !node.classList.contains("today-board-bot")).length;
    more.hidden = rows.length <= TOP || (!all && shown === rows.length);
    more.textContent = all ? "Show fewer" : `Show all ${rows.length}`;
    more.setAttribute("aria-expanded", String(all));
  };
  more.addEventListener("click", () => {
    all = !all;
    draw();
  });
  draw();
  status.textContent = rows.length === 0 ? "Nobody has posted a result yet." : "";
  status.hidden = rows.length > 0;
  return "shown";
}
