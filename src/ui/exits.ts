import { el } from "./hud";

/**
 * The way out of a screen that has the table (a puzzle, a Rush, a missed puzzle looked at again), the
 * same on each: one level up at the left of its header ("‹ Practice"), Close at the right, which goes
 * all the way back to the table. The way forward is the gold button at the right of its footer.
 */
export interface Exits {
  /** The place one level up, when there is one: its name is the button's ("Practice", "Results"). */
  readonly up?: string;
  /** Called after the screen has closed itself when Close was pressed and there is a level above to leave too. */
  readonly leave?: () => void;
}

const ICON = (path: string) =>
  `<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.600" stroke-linecap="round" stroke-linejoin="round"><path d="${path}"/></svg>`;

/** The header of such a screen: the way up (if any), its title, whatever it shows beside it, and Close. */
export function exitHeader(title: string, meta: HTMLElement, exits: Exits, close: () => void): HTMLElement {
  const header = el("header", `review-header exit-header${exits.up ? " has-up" : ""}`);
  if (exits.up) {
    const up = el("button", "exit-up");
    up.type = "button";
    up.innerHTML = ICON("M14.500 6L8.500 12l6 6");
    up.append(exits.up);
    up.setAttribute("aria-label", `Back to ${exits.up}`);
    up.title = `Back to ${exits.up} (Esc)`;
    up.addEventListener("click", close);
    header.append(up);
  }
  const out = el("button", "btn secondary review-close exit-close");
  out.type = "button";
  out.innerHTML = ICON("M6 6l12 12M18 6L6 18");
  out.append("Close");
  out.setAttribute("aria-label", "Close: back to the table");
  out.title = exits.up ? "Back to the table" : "Back to the table (Esc)";
  out.addEventListener("click", () => {
    close();
    exits.leave?.();
  });
  header.append(el("h2", "", title), meta, out);
  return header;
}
