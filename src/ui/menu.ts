import { type Hud, choosePanel, el } from "./hud";

/**
 * The Menu: every place in the app as a labelled row with its state beside it ("Daily puzzle · not played
 * yet", "Puzzle Rush · Best 14"). On a phone held upright it is the one button in the header, opening as
 * a sheet from the bottom edge; the header's own buttons on a wider screen run the same rows.
 *
 * Rows are registered, not listed here, so a part of the game that arrives later (Today's deal) adds its
 * own with `registerMenuRow` and nothing else changes:
 *
 *   registerMenuRow({ id: "today", order: MENU_ORDER.today, label: "Today's deal", icon: "<path …/>",
 *     status: () => (played ? "Played · 2 under par" : "Not played yet"), waiting: () => !played,
 *     run: async () => ({ borrowed: await openTodaysDeal() }) });
 */

/** What became of a row once it was done with. */
export interface MenuOutcome {
  /** It put something of its own on the table (a puzzle, a past game): the caller puts back what was there. */
  readonly borrowed?: boolean;
  /** It was left by its "one level up" button: the menu opens again. */
  readonly back?: boolean;
  /** A new game was asked for. */
  readonly newGame?: boolean;
  /** The home page was asked for. */
  readonly home?: boolean;
}

export interface MenuRow {
  readonly id: string;
  /** Where it goes in the list, lowest first: see MENU_ORDER. */
  readonly order: number;
  /** Its name; a function when the name follows what is on the table ("New game", "Leave today's deal"). */
  readonly label: string | (() => string);
  /** The inside of a 24×24 stroked SVG. */
  readonly icon: string;
  /** The line under the name: what is true right now. A promise fills in when it arrives. */
  readonly status?: () => string | Promise<string>;
  /** Something here is waiting for the player today (the day's puzzle unplayed): a gold dot, on the Menu button too. */
  readonly waiting?: () => boolean;
  /** Today's is done: a tick in place of the dot. */
  readonly done?: () => boolean;
  /** False while the row can't be used (it needs the table and a review has it). Left out of the list then. */
  readonly available?: () => boolean;
  /** Set apart under a rule at the end of the list: New game. */
  readonly apart?: boolean;
  readonly run: () => Promise<MenuOutcome | void>;
}

/** The places rows go. Leave gaps: a new row picks a number between two of these. */
export const MENU_ORDER = { home: 0, daily: 10, today: 20, lessons: 25, practice: 30, rush: 40, lab: 45, settle: 47, stats: 50, open: 55, online: 60, help: 70, settings: 80, feedback: 85, newGame: 1000 } as const;

const rows = new Map<string, MenuRow>();
const listeners = new Set<() => void>();

/** Adds a row (or replaces the one with the same id). */
export function registerMenuRow(row: MenuRow): void {
  rows.set(row.id, row);
  menuChanged();
}

export function menuRow(id: string): MenuRow | undefined {
  return rows.get(id);
}

/** The rows that can be used now, in order. */
export function menuRows(): MenuRow[] {
  return [...rows.values()].filter((row) => row.available?.() !== false).sort((a, b) => a.order - b.order);
}

/** Whether any row has something waiting: the dot on the Menu button. */
export function menuWaiting(): boolean {
  return menuRows().some((row) => safely(row.waiting) === true);
}

/** Told when a row is added or its state may have changed (see menuChanged). */
export function onMenuChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Call when what a row says may have changed (the day's puzzle was just played): the dots follow. */
export function menuChanged(): void {
  for (const listener of listeners) {
    try {
      listener();
    } catch (error) {
      console.error(error);
    }
  }
}

/** A row's own code must never take the menu down with it. */
function safely<T>(read: (() => T) | undefined): T | undefined {
  try {
    return read?.();
  } catch (error) {
    console.error(error);
    return undefined;
  }
}

export function menuIcon(paths: string, size = 20): string {
  return `<svg viewBox="0 0 24 24" width="${size}" height="${size}" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`;
}

function rowButton(row: MenuRow): HTMLButtonElement {
  const button = el("button", `menu-row${row.apart ? " apart" : ""}`);
  button.type = "button";
  const icon = el("span", "menu-row-icon");
  icon.innerHTML = menuIcon(row.icon);
  const text = el("span", "menu-row-text");
  const sub = el("span", "menu-row-sub");
  text.append(el("span", "menu-row-name", typeof row.label === "string" ? row.label : (safely(row.label) ?? "")), sub);
  const said = safely(row.status) ?? "";
  if (typeof said === "string") sub.textContent = said;
  else {
    void said.then(
      (line) => (sub.textContent = line),
      () => {},
    );
  }
  const waiting = safely(row.waiting) === true;
  const done = !waiting && safely(row.done) === true;
  const mark = el("span", `menu-row-mark${waiting ? " waiting" : done ? " done" : ""}`);
  mark.setAttribute("aria-hidden", "true");
  mark.innerHTML = waiting ? "" : done ? menuIcon('<path d="M5 12.500l4.500 4.500L19 7.500"/>', 18) : menuIcon('<path d="M9 5.500l6.500 6.500L9 18.500"/>', 16);
  button.append(icon, text, mark);
  button.addEventListener("click", () => choosePanel(button, row.id));
  return button;
}

/** Shows the menu and resolves with the row picked, or null if it was closed. */
export async function openMenu(hud: Hud): Promise<MenuRow | null> {
  const list = el("div", "menu-list");
  const shown = menuRows();
  for (const row of shown) {
    if (row.apart && list.childElementCount > 0) list.append(el("div", "menu-rule"));
    list.append(rowButton(row));
  }
  const picked = await hud.showPanel("Menu", [list], [], { escapeId: "close", closeId: "close", sheet: true, className: "menu-panel" });
  return shown.find((row) => row.id === picked) ?? null;
}
