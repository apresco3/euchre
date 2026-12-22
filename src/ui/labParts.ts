import { el } from "./hud";
import type { GridCellView } from "./labModel";

/**
 * What the Hand lab's screen and "Settle it" (settle.ts) are both built from: a full page over the
 * table with the way one level up at its top left and Close at its top right, the score grid, and a
 * link to copy. Styled in lab.css.
 */

export function button(className: string, content: string | (string | Node)[], onClick: () => void, key = ""): HTMLButtonElement {
  const b = el("button", className);
  b.type = "button";
  b.append(...(typeof content === "string" ? [content] : content));
  b.addEventListener("click", onClick);
  if (key) b.dataset.k = key;
  return b;
}

export const ICON = (path: string, size = 14) =>
  `<svg viewBox="0 0 24 24" width="${size}" height="${size}" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.600" stroke-linecap="round" stroke-linejoin="round"><path d="${path}"/></svg>`;

/** The way one level up: "‹ Menu". `where` is where it goes, as in "Back to the review". */
export function upButton(where: string, onUp: () => void): HTMLButtonElement {
  const up = button("lab-up", [], onUp);
  up.innerHTML = ICON("M14.500 6L8.500 12l6 6");
  up.append(where.replace(/^the /, "").replace(/^./, (c) => c.toUpperCase()));
  up.setAttribute("aria-label", `Back to ${where}`);
  return up;
}

export function closeButton(where: string, onClose: () => void): HTMLButtonElement {
  const out = button("btn secondary lab-close", [], onClose);
  out.innerHTML = ICON("M6 6l12 12M18 6L6 18");
  out.append("Close");
  out.setAttribute("aria-label", `Close: back to ${where}`);
  return out;
}

/** Puts the rest of the page out of reach while `root` is over it; the function returned gives it back. */
export function inertBehind(root: HTMLElement): () => void {
  const nodes = [...document.body.children].filter((n) => n !== root && !n.hasAttribute("inert"));
  for (const node of nodes) node.setAttribute("inert", "");
  return () => {
    for (const node of nodes) node.removeAttribute("inert");
  };
}

/** Copies `text`; where the clipboard is off limits the link itself is put in `status` to copy by hand. */
export async function copyLink(text: string, url: string, status: HTMLElement, label: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    status.textContent = "Copied";
  } catch {
    const box = el("input", "lab-input");
    box.readOnly = true;
    box.value = url;
    box.setAttribute("aria-label", label);
    status.replaceChildren(box);
    box.focus();
    box.select();
  }
}

export interface ScoreGridSpec {
  readonly cells: readonly (readonly Pick<GridCellView, "us" | "them" | "text" | "tone" | "strength" | "spoken">[])[];
  /** The two options: plus and minus. */
  readonly first: string;
  readonly second: string;
  /** The score of the hand, marked on the grid, and what the legend calls it. */
  readonly here: readonly [number, number];
  readonly hereName: string;
  readonly picked: readonly [number, number];
  /** A cell was picked; `byKey` when it was with the arrow keys, which then need the focus on it (see focusCell). */
  readonly onPick: (us: number, them: number, byKey: boolean) => void;
}

/** The score grid, your score down the side and theirs across the top; the picked cell in words; and the legend. */
export function scoreGrid(spec: ScoreGridSpec): [HTMLElement, HTMLElement, HTMLElement] {
  const { cells, first, second, here: at, picked } = spec;
  const table = el("table", "lab-grid");
  table.append(el("caption", "lab-sr", `Change in chance of winning, ${first} minus ${second}, at every score. Rows are your score, columns theirs.`));
  const thead = el("thead");
  const top = el("tr");
  const corner = el("th", "lab-grid-corner");
  corner.append(el("span", "lab-grid-them", "They"), el("span", "lab-grid-you", "You"));
  top.append(corner);
  for (let them = 0; them < 10; them++) {
    const cell = el("th", "", String(them));
    cell.scope = "col";
    cell.setAttribute("aria-label", `They have ${them}`);
    top.append(cell);
  }
  thead.append(top);
  const tbody = el("tbody");
  cells.forEach((row, us) => {
    const tr = el("tr");
    const head = el("th", "", String(us));
    head.scope = "row";
    head.setAttribute("aria-label", `You have ${us}`);
    tr.append(head);
    for (const cell of row) {
      const td = el("td");
      const here = cell.us === at[0] && cell.them === at[1];
      const on = cell.us === picked[0] && cell.them === picked[1];
      const b = button(`lab-cell ${cell.tone}${here ? " here" : ""}${on ? " on" : ""}`, cell.text, () => spec.onPick(cell.us, cell.them, false), `cell-${cell.us}-${cell.them}`);
      b.style.setProperty("--s", cell.strength.toFixed(2));
      b.setAttribute("aria-label", `${cell.spoken}${here ? `. ${spec.hereName.replace(/^./, (c) => c.toUpperCase())}` : ""}`);
      b.setAttribute("aria-pressed", String(on));
      b.tabIndex = on ? 0 : -1;
      td.append(b);
      tr.append(td);
    }
    tbody.append(tr);
  });
  table.append(thead, tbody);
  table.addEventListener("keydown", (e) => {
    const step: Record<string, [number, number]> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
    const move = step[e.key];
    if (!move) return;
    e.preventDefault();
    spec.onPick(Math.max(0, Math.min(9, picked[0] + move[0])), Math.max(0, Math.min(9, picked[1] + move[1])), true);
  });
  const wrap = el("div", "lab-grid-wrap");
  wrap.append(table);
  const figures = el("p", "lab-grid-figures", cells[picked[0]]![picked[1]]!.spoken + ".");
  figures.setAttribute("role", "status");
  const legend = el("ul", "lab-legend");
  const key = (cls: string, sample: string, text: string) => {
    const li = el("li");
    li.append(el("span", `lab-cell lab-key ${cls}`, sample), el("span", "", text));
    return li;
  };
  legend.append(key("first", "+", `${first} wins more`), key("second", "−", `${second} wins more`), key("close", "≈", "too close to call"), key("here close", "", spec.hereName));
  return [wrap, figures, legend];
}

/** Puts the focus on a cell of a grid drawn again. */
export function focusCell(inside: HTMLElement, us: number, them: number): void {
  (inside.querySelector(`[data-k="cell-${us}-${them}"]`) as HTMLElement | null)?.focus();
}
