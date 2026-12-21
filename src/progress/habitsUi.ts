import "./habits.css";
import { choosePanel, el } from "../ui/hud";
import { CATEGORY_LABELS, type Category } from "../puzzles/types";
import { type Streak, type StreakDay, streakLine } from "./habits";
import { BIDDING_KINDS, MIN_DECISIONS, MIN_GAMES, type SkillProfile, type SkillRow, type WeekRecap, changeText, recapText, rowDetail, weekLabel } from "./skills";

/**
 * What the day streak, the skill profile and the week's recap look like: the row of seven dots (in
 * Stats, and small under a match's result), the rows by kind of decision, and the card for last week.
 */

const WEEKDAY_LETTERS = ["S", "M", "T", "W", "T", "F", "S"];
const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const weekday = (d: StreakDay) => new Date(Date.UTC(d.day.y, d.day.m - 1, d.day.d)).getUTCDay();

function dayWords(d: StreakDay): string {
  const name = d.today ? "Today" : WEEKDAY_NAMES[weekday(d)]!;
  if (d.status === "counted") return `${name}: ${d.did || "played"}`;
  if (d.status === "forgiven") return `${name}: a day off, covered`;
  return d.status === "today" ? "Today: still open" : `${name}: nothing played`;
}

/** The last seven days as dots, oldest first, today last. `letters` puts the weekday under each. */
export function streakDots(streak: Streak, letters = true): HTMLOListElement {
  const list = el("ol", "streak-dots");
  list.setAttribute("aria-label", "The last seven days");
  for (const d of streak.days) {
    const item = el("li", `streak-day ${d.status}${d.today ? " is-today" : ""}`);
    item.title = dayWords(d);
    const dot = el("span", "streak-dot", d.status === "counted" ? "✓" : "");
    dot.setAttribute("aria-hidden", "true");
    item.append(dot);
    if (letters) {
      const letter = el("span", "streak-letter", WEEKDAY_LETTERS[weekday(d)]!);
      letter.setAttribute("aria-hidden", "true");
      item.append(letter);
    }
    item.append(el("span", "sr-only", dayWords(d)));
    list.append(item);
  }
  return list;
}

/** The streak as Stats shows it: the run's length, the week of dots, and a line that never scolds. */
export function streakCard(streak: Streak): HTMLDivElement {
  const card = el("div", "streak-card");
  const count = el("div", "streak-count");
  count.append(el("span", "streak-number", String(streak.current)), el("span", "streak-unit", "day streak"));
  count.setAttribute("aria-label", `Day streak: ${streak.current} ${streak.current === 1 ? "day" : "days"}`);
  count.title = "A day counts when you finish a game or a review, answer the daily puzzle or do three practice puzzles. One missed day in any seven is covered.";
  const side = el("div", "streak-side");
  side.append(streakDots(streak), el("p", "streak-line", streakLine(streak)));
  card.append(count, side);
  return card;
}

/** The streak in one line, for under a match's result: seven small dots and the run's name. */
export function streakStrip(streak: Streak): HTMLDivElement {
  const strip = el("div", "streak-strip");
  const text = streak.current > 0 ? `${streak.current}-day streak` : "Day streak";
  strip.append(streakDots(streak, false), el("span", "streak-strip-text", text));
  return strip;
}

const percent = (n: number) => `${Math.round(n)}%`;

function practiceButton(cat: Category, label = `Practice ${CATEGORY_LABELS[cat].toLowerCase()}`): HTMLButtonElement {
  const go = el("button", "chip chip-btn", label);
  go.type = "button";
  go.addEventListener("click", () => choosePanel(go, `practice:${cat}`));
  return go;
}

function skillRow(row: SkillRow, mark: "strong" | "work" | ""): HTMLLIElement {
  const item = el("li", `skill-row${row.enough ? "" : " thin"}${mark ? ` ${mark}` : ""}`);
  const text = el("span", "skill-text");
  const short = row.n - row.sound;
  const note = row.enough
    ? `${row.n} decisions · ${short === 0 ? "all Good or better" : `${short} short of Good`}`
    : row.n === 0
      ? "None yet"
      : `${row.n} of ${MIN_DECISIONS} decisions so far`;
  text.append(el("span", "skill-name", row.label), el("span", "skill-note", note));
  const bar = el("span", "skill-bar");
  bar.setAttribute("aria-hidden", "true");
  const fill = el("span", "skill-fill");
  // Nearly every figure is between 50 and 100: the bar shows that half, so differences can be seen.
  // A kind still short of a figure shows how far along it is instead, in grey.
  fill.style.width = row.enough ? `${Math.max(4, Math.min(100, (row.accuracy - 50) * 2))}%` : `${(100 * row.n) / MIN_DECISIONS}%`;
  bar.append(fill);
  item.append(text, bar, el("span", "skill-value", row.enough ? percent(row.accuracy) : "–"));
  item.title = row.enough ? `${row.note}. ${rowDetail(row)}.` : `${row.note}. A figure shows after ${MIN_DECISIONS} decisions.`;
  item.setAttribute("aria-label", row.enough ? `${row.label}: accuracy ${percent(row.accuracy)}. ${rowDetail(row)}.` : `${row.label}: ${note}.`);
  return item;
}

/** Reviewed games by kind of decision, with the strongest kind, the one to work on and a way to practise it. */
export function skillsBlock(profile: SkillProfile): HTMLDivElement {
  const box = el("div", "skills");
  if (profile.games === 0) {
    box.append(el("p", "skills-empty", "Review a game and this fills in: how your bids, discards, leads and defence each went, and which is worth a little practice."));
    return box;
  }
  if (profile.judged) {
    const calls = el("div", "skill-calls");
    const strong = profile.strongest!;
    const call = (kind: string, title: string, row: SkillRow | null, text: string) => {
      const c = el("div", `skill-call ${kind}`);
      c.append(el("span", "skill-call-title", title), el("span", "skill-call-name", row ? `${row.label} · ${percent(row.accuracy)}` : text));
      return c;
    };
    calls.append(call("strong", "Strongest", strong, ""));
    const work = call("work", "To work on", profile.work, "Nothing to single out");
    if (profile.work) work.append(practiceButton(profile.work.practice));
    calls.append(work);
    box.append(calls);
  } else {
    const more = Math.max(0, MIN_GAMES - profile.games);
    box.append(
      el(
        "p",
        "skills-empty",
        `From ${profile.games} reviewed ${profile.games === 1 ? "game" : "games"}. A few more reviewed games and this will name what you do best and what to work on${more > 0 ? ` (it takes ${MIN_GAMES} games, and ${MIN_DECISIONS} decisions of a kind)` : ` (it takes ${MIN_DECISIONS} decisions of a kind)`}.`,
      ),
    );
  }
  const mark = (row: SkillRow) => (profile.strongest?.kind === row.kind ? "strong" : profile.work?.kind === row.kind ? "work" : "");
  for (const [title, rows] of [
    ["Bidding", profile.rows.filter((r) => BIDDING_KINDS.includes(r.kind))],
    ["Card play", profile.rows.filter((r) => !BIDDING_KINDS.includes(r.kind))],
  ] as const) {
    const list = el("ul", "skill-rows");
    list.setAttribute("aria-label", `${title}: accuracy by kind of decision`);
    for (const row of rows) list.append(skillRow(row, mark(row)));
    box.append(el("div", "badge-group-name", title), list);
  }
  box.append(el("p", "skills-foot", `Accuracy as in the review, from your ${profile.games === 1 ? "reviewed game" : `${profile.games} reviewed games`}. A kind shows a figure after ${MIN_DECISIONS} decisions.`));
  return box;
}

async function copy(text: string): Promise<string> {
  const link = `${location.origin}${location.pathname}`;
  const full = `${text}\n${link}`;
  if (window.matchMedia("(pointer: coarse)").matches && navigator.share) {
    try {
      await navigator.share({ text: full });
      return "Shared";
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") return "";
    }
  }
  try {
    await navigator.clipboard.writeText(full);
    return "Copied";
  } catch {
    return "Couldn't copy";
  }
}

/** Last week in one card: games, wins, accuracy against the week before, the best of it, and one thing to try. */
export function recapCard(recap: WeekRecap): HTMLDivElement {
  const card = el("div", "week-recap");
  const figures = el("div", "week-recap-figures");
  const figure = (value: string, name: string) => {
    const f = el("div", "week-recap-figure");
    f.append(el("span", "week-recap-value", value), el("span", "week-recap-name", name));
    return f;
  };
  figures.append(figure(`${recap.wins} of ${recap.games}`, recap.games === 1 ? "game won" : "games won"));
  if (recap.accuracy !== null) figures.append(figure(percent(recap.accuracy), recap.change === null ? "accuracy" : `accuracy · ${changeText(recap.change)}`));
  figures.append(figure(`${recap.days} of 7`, "days played"));
  card.append(figures);
  const lines = el("dl", "week-recap-lines");
  const line = (term: string, ...what: (string | Node)[]) => {
    const dd = el("dd", "");
    dd.append(...what);
    lines.append(el("dt", "", term), dd);
  };
  if (recap.best) line("Best of it", recap.best);
  line("To try", recap.next);
  card.append(lines);
  if (recap.practice) {
    const row = el("div", "week-recap-go");
    row.append(practiceButton(recap.practice));
    card.append(row);
  }
  return card;
}

/** The heading over the recap, with its Share button. */
export function recapHead(recap: WeekRecap): HTMLDivElement {
  const head = el("div", "profile-head");
  const share = el("span", "profile-share");
  const said = el("span", "profile-said");
  said.setAttribute("role", "status");
  const b = el("button", "chip chip-btn", "Share");
  b.type = "button";
  b.title = "Copy last week as a line of text";
  b.addEventListener("click", () => {
    void copy(recapText(recap)).then((result) => {
      said.textContent = result;
      setTimeout(() => (said.textContent = ""), 2200);
    });
  });
  share.append(said, b);
  head.append(el("div", "sheet-heading", `Last week · ${weekLabel(recap)}`), share);
  return head;
}
