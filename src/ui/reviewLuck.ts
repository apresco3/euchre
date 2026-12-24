import type { HandSplit, LuckSplit } from "../analysis/luck";

/**
 * "Cards or play?" on the review's summary: one sentence, a bar split into
 * the cards and each side's play, and a table hand by hand. The figures come
 * from splitLuck (src/analysis/luck.ts), where the split is defined; this
 * file is the words and the drawing.
 */

/** Who the review is about and what the sides are called. */
export interface LuckVoice {
  /** The shared game's player, or null when the reader is the player. */
  readonly name: string | null;
  /** The other side, as the table names it: "West & East". */
  readonly opponents: string;
  /** Each seat's name as the table shows it, by places round from the reviewed seat: self, left, partner, right. */
  readonly seats: readonly [string, string, string, string];
}

const half = (v: number) => Math.round(v * 2) / 2;

/** "about 2 points", "about half a point". */
function about(points: number, unit: boolean): string {
  const n = Math.abs(points);
  if (n === 0.5) return "about half a point";
  return `about ${n}${unit ? (n === 1 ? " point" : " points") : ""}`;
}

/**
 * The headline: who won by how much, which side the cards favoured and what
 * the play did, each to the nearest half point (the figures are estimates).
 */
export function luckSentence(split: Pick<LuckSplit, "result" | "cards" | "play">, voice: LuckVoice): string {
  const who = voice.name ?? "You";
  const side = voice.name ? `${voice.name}'s side` : "your side";
  const r = split.result;
  const lead = r > 0 ? `${who} won by ${r}.` : r < 0 ? `${who} lost by ${-r}.` : "The game ended level.";
  const cards = half(split.cards);
  const play = half(split.play);
  const cardsPart = cards === 0 ? "The cards were about even" : `The cards favoured ${cards > 0 ? side : voice.opponents} by ${about(cards, true)}`;
  const playPart = play === 0 ? "the play made little difference" : `the play ${play > 0 ? "gained" : "cost"} ${cards > 0 && play !== 0 ? "it" : side} ${about(play, false)}`;
  return `${lead} ${cardsPart}; ${playPart}.`;
}

/** A figure to a tenth with its sign: "+0.6", "−2.1", "0". */
export function tenth(v: number): string {
  const n = Math.abs(v);
  if (n < 0.05) return "0";
  return `${v > 0 ? "+" : "−"}${n.toFixed(1)}`;
}

/** A whole number of points with its sign: a real result. */
const whole = (v: number) => (v === 0 ? "0" : `${v > 0 ? "+" : "−"}${Math.abs(v)}`);

/** The same in words, for screen readers: "plus 0.6", "minus 2.1", "0". */
function spoken(v: number): string {
  const n = Math.abs(v);
  if (n < 0.05) return "0";
  return `${v > 0 ? "plus" : "minus"} ${n.toFixed(1)}`;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

type PartKey = "cards" | "you" | "partner" | "opponents";

interface Part {
  readonly key: PartKey;
  readonly label: string;
  readonly value: number;
}

function partsOf(split: LuckSplit, voice: LuckVoice): Part[] {
  return [
    { key: "cards", label: "Cards", value: split.cards },
    { key: "you", label: voice.name ? `${voice.name}'s play` : "Your play", value: split.you },
    { key: "partner", label: `${voice.seats[2]}'s play`, value: split.partner },
    { key: "opponents", label: "Opponents' play", value: split.opponents },
  ];
}

/**
 * The bar: everything that went against the side runs left of the zero
 * line, everything for it runs right, cards nearest the line. Each part has
 * its own pattern as well as its colour, the same as its key in the list.
 */
function bar(parts: readonly Part[], voice: LuckVoice): HTMLElement {
  const box = el("span", "luck-bar-box");
  box.setAttribute("aria-hidden", "true");
  const track = el("span", "luck-bar");
  const shown = parts.filter((p) => Math.abs(p.value) >= 0.05);
  const against = shown.filter((p) => p.value < 0);
  const forSide = shown.filter((p) => p.value > 0);
  const total = shown.reduce((n, p) => n + Math.abs(p.value), 0) || 1;
  const segment = (p: Part) => {
    const s = el("span", `luck-seg luck-${p.key}`);
    s.style.flexGrow = String(Math.abs(p.value) / total);
    return s;
  };
  // Against: outermost first, so that the cards sit at the zero line.
  for (const p of [...against].reverse()) track.append(segment(p));
  track.append(el("span", "luck-zero"));
  for (const p of forSide) track.append(segment(p));
  const ends = el("span", "luck-ends");
  ends.append(el("span", "", `◀ for ${voice.opponents}`), el("span", "", `for ${voice.name ? `${voice.name}'s side` : "your side"} ▶`));
  box.append(track, ends);
  return box;
}

export interface LuckSectionOptions {
  readonly voice: LuckVoice;
  /** Whether the hand-by-hand table is showing, and where a change of that is kept. */
  readonly open: boolean;
  readonly onToggle: (open: boolean) => void;
  /** Opens a hand in the Moves tab; null for a hand with no move to open. */
  readonly openHand: (handNumber: number) => (() => void) | null;
  /** One line on how a hand went, for the link's label. */
  readonly handSummary: (handNumber: number) => string;
  /** False once the analysis has stopped for good with the deals still unvalued. */
  readonly dealsComing: boolean;
}

/** The whole section once the split is known. */
export function luckSection(split: LuckSplit, options: LuckSectionOptions): HTMLElement {
  const { voice } = options;
  const box = el("div", "summary-luck");
  box.append(el("h3", "", "Cards or play?"));
  box.append(el("p", "luck-line", luckSentence(split, voice)));

  const parts = partsOf(split, voice);
  const chart = el("button", "luck-chart");
  chart.type = "button";
  const key = el("span", "luck-key");
  for (const p of parts) {
    const row = el("span", "luck-key-row");
    row.append(el("span", `luck-swatch luck-${p.key}`), el("span", "luck-key-name", p.label), el("span", "luck-key-value", tenth(p.value)));
    key.append(row);
  }
  const total = el("span", "luck-key-row luck-key-total");
  total.append(el("span", "luck-swatch luck-none"), el("span", "luck-key-name", "Result"), el("span", "luck-key-value", whole(split.result)));
  key.append(total);
  const more = el("span", "luck-more");
  const moreText = el("span");
  more.append(moreText, el("span", "luck-chevron"));
  chart.append(bar(parts, voice), key, more);
  const figures = `${parts.map((p) => `${p.label} ${spoken(p.value)}`).join(", ")}, Result ${split.result < 0 ? "minus " : split.result > 0 ? "plus " : ""}${Math.abs(split.result)}`;
  box.append(chart);

  const table = handTable(split, options);
  table.id = "luck-hands";
  chart.setAttribute("aria-controls", table.id);
  const setOpen = (open: boolean) => {
    table.hidden = !open;
    chart.setAttribute("aria-expanded", String(open));
    chart.classList.toggle("open", open);
    moreText.textContent = open ? "Hide the hands" : "Show each hand";
    chart.setAttribute("aria-label", `Points for ${voice.name ? `${voice.name}'s side` : "your side"}: ${figures}. ${open ? "Hide" : "Show"} the table of hands.`);
  };
  let open = options.open;
  setOpen(open);
  chart.addEventListener("click", () => {
    open = !open;
    setOpen(open);
    options.onToggle(open);
  });
  box.append(table);

  const note = el("p", "summary-note luck-note");
  const whose = voice.name ? `${voice.name}'s` : "your";
  note.textContent =
    `An estimate, in points for ${whose} side. Play is the expected points each player gave up over their decisions (the opponents' count for ${whose} side), counted so that sampling noise leans neither way, so it can differ a little from the figures above; the cards are the rest of the result. ` +
    `Good to about half a point${split.settling ? "; moves are still being checked, so it can change" : ""}.`;
  box.append(note);
  return box;
}

/** "West's deal", "your deal". */
function dealOf(h: HandSplit, voice: LuckVoice, own: number): string {
  const place = (h.dealer - own + 4) % 4;
  if (place === 0) return voice.name ? `${voice.name}'s deal` : "your deal";
  return `${voice.seats[place]}'s deal`;
}

function handTable(split: LuckSplit, options: LuckSectionOptions): HTMLElement {
  const { voice } = options;
  const wrap = el("div", "luck-hands");
  const table = el("table", "luck-table");
  const side = voice.name ? `${voice.name}'s side` : "your side";
  table.append(el("caption", "sr-only", `Each hand's result split into cards and play, in points for ${side}`));
  const head = el("thead");
  const headRow = el("tr");
  const columns: [string, string][] = [
    ["Hand", ""],
    ["Cards", "The result less everyone's play: the deal and how the unseen cards fell"],
    [voice.name ?? "You", `Minus the expected points ${voice.name ?? "you"} gave up`],
    [voice.seats[2], `Minus the expected points ${voice.seats[2]} gave up`],
    ["Opp.", `The expected points ${voice.opponents} gave up`],
    ["Result", `What the hand scored for ${side}`],
  ];
  columns.forEach(([name, hint], i) => {
    const th = el("th", "", name);
    th.scope = "col";
    if (hint) th.title = hint;
    if (name === "Opp.") th.setAttribute("aria-label", "Opponents");
    if (i === 0) th.classList.add("luck-hand");
    headRow.append(th);
  });
  head.append(headRow);
  table.append(head);

  const own = split.seat;
  const cells = (row: HTMLTableRowElement, v: { cards: number; you: number; partner: number; opponents: number; result: number }) => {
    for (const [value, cls] of [
      [tenth(v.cards), ""],
      [tenth(v.you), ""],
      [tenth(v.partner), ""],
      [tenth(v.opponents), ""],
      [whole(v.result), "luck-result"],
    ] as const) {
      const td = el("td", cls, value);
      if (value === "0") td.classList.add("luck-nil");
      row.append(td);
    }
  };
  /** The line under a row: the cards figure taken apart. */
  const sub = (turnLabel: string, turn: number, dealt: number | null, fell: number | null): HTMLTableRowElement | null => {
    if (dealt === null && !options.dealsComing) return null;
    const row = el("tr", "luck-sub");
    row.append(el("td"));
    const td = el("td");
    td.colSpan = 5;
    const waiting = dealt === null || fell === null;
    if (waiting) td.setAttribute("aria-label", `Cards: ${turnLabel} ${spoken(turn)}; the deal is still being valued`);
    else td.setAttribute("aria-label", `Cards: dealt ${spoken(dealt)}, ${turnLabel} ${spoken(turn)}, fell ${spoken(fell)}`);
    td.append(`Dealt ${waiting ? "…" : tenth(dealt)}`, el("span", "luck-dot", " · "), `${turnLabel} ${tenth(turn)}`, el("span", "luck-dot", " · "), `fell ${waiting ? "…" : tenth(fell)}`);
    row.append(td);
    return row;
  };

  for (const h of split.hands) {
    const body = el("tbody", "luck-hand-rows");
    const row = el("tr", "luck-row");
    const th = el("th", "luck-hand");
    th.scope = "row";
    const open = options.openHand(h.handNumber);
    if (open) {
      const link = el("button", "luck-link", String(h.handNumber));
      link.type = "button";
      link.setAttribute("aria-label", `Hand ${h.handNumber}: ${options.handSummary(h.handNumber)}. Open in the Moves tab.`);
      link.title = `Open hand ${h.handNumber} in the Moves tab`;
      link.addEventListener("click", (e) => {
        e.stopPropagation();
        open();
      });
      // The whole pair of rows takes the tap; the button is what the keyboard and a screen reader find.
      body.classList.add("linked");
      body.addEventListener("click", open);
      th.append(link);
    } else th.textContent = String(h.handNumber);
    row.append(th);
    cells(row, h);
    body.append(row);
    const under = sub(dealOf(h, voice, own), h.turn, h.dealt, h.fell);
    if (under) body.append(under);
    table.append(body);
  }

  const foot = el("tfoot");
  const totals = el("tr", "luck-row");
  const all = el("th", "luck-hand", "All");
  all.scope = "row";
  totals.append(all);
  cells(totals, split);
  foot.append(totals);
  const under = sub("whose deal", split.turn, split.dealt, split.fell);
  if (under) foot.append(under);
  table.append(foot);
  wrap.append(table);
  wrap.append(
    el(
      "p",
      "summary-note luck-legend",
      `Cards + ${voice.name ?? "You"} + ${voice.seats[2]} + Opp. = Result, each rounded to a tenth (so a line can be a tenth out). Under each line, the cards taken apart: what the four hands were worth as dealt against an average deal, whose deal it was (worth about half a point to the dealer's side), and how the unseen cards fell.`,
    ),
  );
  return wrap;
}

/** The section while the other seats are still being analyzed. */
export function luckWaiting(done: number, total: number): HTMLElement {
  const box = el("div", "summary-luck waiting");
  box.setAttribute("aria-busy", "true");
  box.append(el("h3", "", "Cards or play?"));
  const track = el("span", "luck-bar luck-bar-waiting");
  track.setAttribute("aria-hidden", "true");
  box.append(track);
  const note = el("p", "summary-note", `Working out how much was the cards and how much the play… This needs everyone's moves checked: ${done} of ${total} ${total === 1 ? "hand" : "hands"} so far.`);
  box.append(note);
  return box;
}

/**
 * The same on the result screen, in short: the sentence, the bar and the four figures. Null while they are
 * being worked out: it then has the same shape, so that nothing under it moves when they arrive.
 */
export function luckResult(split: LuckSplit | null, voice: LuckVoice): Node[] {
  const none = { cards: 0, you: 0, partner: 0, opponents: 0 };
  const parts = partsOf({ ...none, ...split } as LuckSplit, voice);
  const title = el("span", "luck-title", "Cards or play?");
  const line = el("span", "luck-line", split ? luckSentence(split, voice).replace(/^(You|The game)[^.]*\. /, "") : "Checking everyone's moves to see how much was the cards…");
  const track = split ? (bar(parts, voice).firstElementChild as HTMLElement) : el("span", "luck-bar luck-bar-waiting");
  track.setAttribute("aria-hidden", "true");
  const key = el("span", "luck-key");
  for (const p of parts) {
    const row = el("span", "luck-key-row");
    row.append(el("span", `luck-swatch luck-${p.key}`), el("span", "luck-key-name", { cards: "Cards", you: "You", partner: voice.seats[2], opponents: "Opponents" }[p.key]), el("span", "luck-key-value", split ? tenth(p.value) : "…"));
    key.append(row);
  }
  return [title, line, track, key];
}
