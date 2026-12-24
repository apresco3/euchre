import "./home.css";
import { BOT_LEVELS, type BotLevel } from "../ai/search";
import type { Card } from "../engine/cards";
import { CLEARED_KEY, type HistoryEntry, loadHistory } from "../game/history";
import { absorbed, countedUpTo, keyDay, loadHabits, streakOf } from "../progress/habits";
import { pruneSkillGames, skillProfile } from "../progress/skills";
import { loadProgressState } from "../progress/store";
import { dayKey, dayNumber, dayOf, loadDaily } from "../puzzles/daily";
import type { Category } from "../puzzles/types";
import { todayStatus } from "../today/index";
import { type Hud, el, miniCard } from "./hud";
import { type HomeChallenge, type HomeInput, type HomeModel, homeModel } from "./homeData";
import { menuIcon, menuRow } from "./menu";
import { LEVEL_LABELS } from "./settings";
import { SHARE_ICON } from "../launch/installIcons";
import { NAME_KEY, cleanName } from "./share";

/**
 * The home page: what the app opens on when there is no game to go straight back to, and where the
 * Home row of the Menu (the house in a wide header) comes to. A page over the dimmed table, not a
 * dialog: the header stays in use above it. One gold button plays (or picks the game under way back
 * up); under it are the day's two challenges, the last game with its review, and the other places.
 *
 * What it says is worked out in homeData.ts from what is read here. It draws nothing while it stands:
 * the entrance is a few hundred milliseconds of CSS, and none at all with reduced motion or at the
 * Instant speed.
 */

/** The places the page's rows and links go: each is a row of the Menu (see main.ts). */
/** The same game with big cards and few words, a page of its own. */
export const SIMPLE_PAGE = "/simple";
/** Lessons for someone who has never played (src/simple/course.ts). */
export const LEARN_PAGE = "/learn";

export type HomePlace = "today" | "daily" | "lessons" | "practice" | "rush" | "lab" | "settle" | "stats" | "online" | "open" | "feedback";

export interface HomeActions {
  /** The gold button: deal a game, or go back to the one under way. */
  play(): void;
  /** "New game" beside a game under way: asks before it is thrown away. */
  newGame(): void;
  /** The bots for the next game dealt. */
  setLevel(level: BotLevel): void;
  open(place: HomePlace): void;
  /** The review of a finished game. */
  review(entry: HistoryEntry): void;
  /** Practice, opened on one set. */
  practice(set: Category): void;
  /** The tip about the Home Screen, when it is due (launch/install.ts): with a button for it, or how it is done in Safari. */
  installTip(played: boolean): "button" | "ios" | null;
  install(): void;
  dismissTip(): void;
}

/** Kept when the line about signing in has been closed: it isn't shown again. */
const ACCOUNT_OFFER_KEY = "euchre.homeAccountOffer";

function stored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** Whether a player (not a guest at a friends' table) is signed in on this device, from the session the sign-in keeps. */
function signedIn(): boolean {
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i) ?? "";
      if (!key.startsWith("sb-") || !key.endsWith("-auth-token")) continue;
      const session = JSON.parse(localStorage.getItem(key) ?? "null") as { user?: { is_anonymous?: unknown } } | null;
      if (session?.user && session.user.is_anonymous !== true) return true;
    }
  } catch {
    // Unreadable: nobody is signed in as far as this page can say.
  }
  return false;
}

/** Reads what the page is made from. `game` is the match under way, when there is one to go back to. */
export function readHome(from: { level: BotLevel; game: HomeInput["game"]; online: boolean; now?: Date }): HomeInput {
  const now = from.now ?? new Date();
  const today = dayOf(now);
  const history = loadHistory();
  const daily = loadDaily();
  const progress = loadProgressState();
  // The same days the Stats screen counts: those the rest of the game knows of are read in (see progress/index.ts).
  const kept = loadHabits();
  const habits = absorbed(kept, { history, counted: countedUpTo(kept), daily, puzzleDays: progress.days });
  const cleared = Number(stored(CLEARED_KEY)) || 0;
  let lastPlayed = null;
  for (const key of Object.keys(habits.days)) {
    const day = keyDay(key);
    if (day && dayNumber(day) <= dayNumber(today) && (!lastPlayed || dayNumber(day) > dayNumber(lastPlayed))) lastPlayed = day;
  }
  return {
    now,
    name: cleanName(stored(NAME_KEY)),
    level: from.level,
    game: from.game,
    today: todayStatus(now),
    daily: daily[dayKey(today)],
    history,
    streak: streakOf(habits, today),
    rating: progress.game,
    skills: skillProfile(pruneSkillGames(habits.skills, cleared > 0 ? cleared : 0)),
    lastPlayed,
    online: { built: from.online, signedIn: from.online && signedIn(), dismissed: stored(ACCOUNT_OFFER_KEY) !== null },
  };
}

const SVG = "http://www.w3.org/2000/svg";
const CHEVRON = '<path d="M9 5.500l6.500 6.500L9 18.500"/>';
const TICK = '<path d="M5 12.500l4.500 4.500L19 7.500"/>';

/** The mark beside the name: two cards, one over the other, the top one a spade. Drawn here; nothing is fetched. */
const MARK =
  '<svg class="wordmark-mark" viewBox="0 0 34 32" width="34" height="32" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.600" stroke-linejoin="round">' +
  '<rect x="4.500" y="6" width="15" height="21" rx="2.600" transform="rotate(-14 12 16.500)" opacity="0.55"/>' +
  '<rect x="14" y="5.500" width="15" height="21" rx="2.600" transform="rotate(9 21.500 16)" fill="#151916"/>' +
  '<path transform="rotate(9 21.500 16)" fill="currentColor" stroke="none" d="M21.500 10.200c-1.700 2.300-4.300 3.700-4.300 6.200a2.300 2.300 0 0 0 3.700 1.800c-.100 1.100-.500 1.900-1.100 2.600h3.400c-.600-.700-1-1.500-1.100-2.600a2.300 2.300 0 0 0 3.700-1.800c0-2.500-2.600-3.900-4.300-6.200z"/>' +
  "</svg>";

function icon(paths: string, size: number, className: string): HTMLSpanElement {
  const node = el("span", className);
  node.setAttribute("aria-hidden", "true");
  node.innerHTML = menuIcon(paths, size);
  return node;
}

/** The rating's latest games as a small line; drawn only when there are a few (see homeData.ts). */
function sparkline(series: readonly number[]): SVGSVGElement {
  const width = 44;
  const height = 16;
  const low = Math.min(...series);
  const span = Math.max(1, Math.max(...series) - low);
  const x = (i: number) => 1.5 + (i * (width - 3)) / (series.length - 1);
  const y = (v: number) => height - 2 - ((v - low) * (height - 4)) / span;
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  svg.setAttribute("width", String(width));
  svg.setAttribute("height", String(height));
  svg.setAttribute("class", "home-spark");
  svg.setAttribute("aria-hidden", "true");
  const line = document.createElementNS(SVG, "polyline");
  line.setAttribute("points", series.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" "));
  const end = document.createElementNS(SVG, "circle");
  end.setAttribute("cx", x(series.length - 1).toFixed(1));
  end.setAttribute("cy", y(series.at(-1)!).toFixed(1));
  end.setAttribute("r", "1.8");
  svg.append(line, end);
  return svg;
}

/** The two bowers and the rest of a hand in spades. */
const FAN: readonly Card[] = [
  { suit: "spades", rank: "J" },
  { suit: "clubs", rank: "J" },
  { suit: "spades", rank: "A" },
  { suit: "spades", rank: "K" },
  { suit: "spades", rank: "Q" },
];

const signed = (n: number) => `${n > 0 ? "+" : n < 0 ? "\u2212" : ""}${Math.abs(n)}`;

export class HomePage {
  readonly root = el("main", "home");
  private readonly page = el("div", "home-page");
  private shownNow = false;

  constructor(
    private readonly hud: Hud,
    private readonly read: () => HomeInput,
    private readonly actions: HomeActions,
    /** Whether the entrance may move (not at the Instant speed; the stylesheet leaves it out for reduced motion). */
    private readonly mayMove: () => boolean = () => true,
  ) {
    this.root.hidden = true;
    this.root.setAttribute("aria-labelledby", "home-title");
    const scrim = el("div", "home-scrim");
    scrim.setAttribute("aria-hidden", "true");
    this.root.append(scrim, this.page);
    // Under the dialogs (which make it inert like the rest of the table) and over everything else of the table's.
    hud.root.insertBefore(this.root, hud.root.querySelector(":scope > .overlay"));
    // Enter or Space plays from anywhere on the page that isn't a control of its own.
    window.addEventListener("keydown", (e) => {
      if (!this.shownNow || hud.modalOpen || e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key !== "Enter" && e.key !== " ") return;
      const at = e.target;
      if (at instanceof HTMLElement && at.closest("button, a, input, select, textarea")) return;
      e.preventDefault();
      this.actions.play();
    });
    // A tab left open overnight: the new day's challenges are there when it is looked at again.
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) this.refresh();
    });
  }

  get shown(): boolean {
    return this.shownNow;
  }

  /** Puts the page up (or brings what it says up to date, if it is up already). */
  show(): void {
    const arriving = !this.shownNow;
    this.shownNow = true;
    this.root.hidden = false;
    this.hud.root.classList.add("home-open");
    document.body.classList.add("at-home");
    this.render();
    if (arriving) {
      this.root.scrollTop = 0;
      this.root.classList.toggle("home-enter", this.mayMove());
      if (!this.hud.modalOpen) this.root.querySelector<HTMLButtonElement>(".home-play-btn")?.focus({ preventScroll: true });
    }
  }

  hide(): void {
    if (!this.shownNow) return;
    this.shownNow = false;
    this.root.hidden = true;
    this.root.classList.remove("home-enter");
    this.hud.root.classList.remove("home-open");
    document.body.classList.remove("at-home");
    this.page.replaceChildren();
  }

  /** What the page says, brought up to date where it stands; the focus stays where it was. */
  refresh(): void {
    if (!this.shownNow) return;
    this.root.classList.remove("home-enter");
    this.render();
  }

  private render(): void {
    const held = document.activeElement instanceof HTMLElement && this.page.contains(document.activeElement) ? document.activeElement.dataset.key : undefined;
    const model = homeModel(this.read());
    // Nothing to report yet: a hand of cards lies where a regular's page is full.
    const fan = model.fresh ? [this.fan()] : [];
    this.page.replaceChildren(this.head(), ...fan, this.hero(model), this.play(model), this.today(model), ...this.last(model), this.more(model), ...this.foot(model), ...this.tell());
    if (held) this.page.querySelector<HTMLElement>(`[data-key="${held}"]`)?.focus({ preventScroll: true });
  }

  private button(className: string, key: string, onClick: () => void): HTMLButtonElement {
    const b = el("button", className);
    b.type = "button";
    b.dataset.key = key;
    b.addEventListener("click", onClick);
    return b;
  }

  private head(): HTMLElement {
    const head = el("header", "home-head");
    const title = el("h1", "wordmark");
    title.id = "home-title";
    title.innerHTML = MARK;
    const name = el("span", "wordmark-name");
    name.append(el("span", "wordmark-a", "Euchre"), " ", el("span", "wordmark-b", "Room"));
    title.append(name);
    head.append(title);
    return head;
  }

  /** The best hand there is, fanned: the two bowers and the rest of the trump suit. */
  private fan(): HTMLElement {
    const fan = el("div", "home-fan");
    fan.setAttribute("aria-hidden", "true");
    fan.append(...FAN.map((c) => miniCard(c)));
    return fan;
  }

  private hero(model: HomeModel): HTMLElement {
    const hero = el("div", "home-hero");
    hero.append(el("p", "home-greeting", model.greeting));
    if (model.welcome) hero.append(el("p", "home-welcome", model.welcome));
    if (model.streak || model.rating) {
      const facts = el("ul", "home-facts");
      if (model.streak) {
        const item = el("li", "home-fact home-streak");
        const dots = el("span", "home-dots");
        dots.setAttribute("aria-hidden", "true");
        for (const day of model.streak.days) dots.append(el("i", `home-dot ${day.status}`));
        if (model.streak.days.length > 0) item.append(dots);
        item.append(el("strong", "", model.streak.name));
        if (model.streak.note) item.append(el("span", "home-fact-note", model.streak.note));
        facts.append(item);
      }
      if (model.rating) {
        const item = el("li", "home-fact home-rating");
        item.append(el("span", "home-fact-name", "Rating"), el("strong", "", String(model.rating.value)));
        if (model.rating.series.length > 1) item.append(sparkline(model.rating.series));
        if (model.rating.change) {
          const change = el("span", `home-fact-note ${model.rating.change > 0 ? "up" : "down"}`, `${signed(model.rating.change)} last game`);
          item.append(change);
        }
        facts.append(item);
      }
      hero.append(facts);
    }
    return hero;
  }

  private play(model: HomeModel): HTMLElement {
    const box = el("div", "home-play");
    const play = this.button("home-play-btn", "play", () => this.actions.play());
    // Short of room, the detail breaks after its dot and nowhere else: "Expert bots ·" over "hand 1".
    const detail = model.play.detail.split(" · ").map((part) => part.replaceAll(" ", "\u00a0")).join("\u00a0· ");
    play.append(el("span", "home-play-label", model.play.label), el("span", "home-play-detail", detail));
    box.append(play);

    const row = el("div", "home-level");
    const group = el("div", "home-seg");
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", model.play.resumes ? "Bots for a new game" : "Bots");
    for (const level of Object.keys(BOT_LEVELS) as BotLevel[]) {
      const b = this.button("home-seg-btn", `level-${level}`, () => this.actions.setLevel(level));
      b.textContent = LEVEL_LABELS[level];
      b.setAttribute("aria-pressed", String(level === model.level));
      group.append(b);
    }
    if (model.play.resumes) {
      const fresh = this.button("home-new", "new", () => this.actions.newGame());
      fresh.textContent = "New game";
      row.append(fresh, group);
      row.classList.add("with-new");
    } else {
      const name = el("span", "home-level-name", "Play against");
      name.setAttribute("aria-hidden", "true");
      row.append(name, group);
    }
    box.append(row);
    return box;
  }

  private challenge(c: HomeChallenge): HTMLLIElement {
    const item = el("li");
    const row = this.button(`home-row ${c.state}`, c.id, () => this.actions.open(c.id));
    const text = el("span", "home-row-text");
    text.append(el("span", "home-row-name", c.name), el("span", "home-row-note", c.note));
    const state = el("span", "home-row-state");
    if (c.state === "done") state.append(icon(TICK, 18, "home-row-tick"), el("span", "home-said", c.status));
    else state.append(el("span", "home-row-status", c.status), icon(CHEVRON, 14, "home-row-go"));
    row.append(text, state);
    item.append(row);
    return item;
  }

  private today(model: HomeModel): HTMLElement {
    const section = el("section", "home-section home-today");
    const title = el("h2", "home-title", "Today");
    title.id = "home-today-title";
    title.append(el("span", "home-title-note", model.day));
    section.setAttribute("aria-labelledby", title.id);
    const list = el("ul", "home-rows");
    list.append(...model.challenges.map((c) => this.challenge(c)));
    section.append(title, list);
    return section;
  }

  private last(model: HomeModel): HTMLElement[] {
    const last = model.last;
    if (!last) return [];
    const section = el("section", "home-section home-last");
    const title = el("h2", "home-title", "Last game");
    title.id = "home-last-title";
    section.setAttribute("aria-labelledby", title.id);
    const row = this.button(`home-row ${last.won ? "won" : "lost"}`, "review", () => this.actions.review(last.entry));
    const text = el("span", "home-row-text");
    text.append(el("span", "home-row-name", last.title), el("span", "home-row-note", last.detail));
    const state = el("span", "home-row-state");
    state.append(el("span", "home-row-status", "Review"), icon(CHEVRON, 14, "home-row-go"));
    row.append(text, state);
    section.append(title, row);
    if (model.suggestion) {
      const set = model.suggestion.set;
      const line = el("p", "home-suggest");
      const go = this.button("home-link", "suggest", () => this.actions.practice(set));
      go.append(model.suggestion.action, icon(CHEVRON, 12, "home-link-go"));
      line.append(el("span", "", model.suggestion.text), " ", go);
      section.append(line);
    }
    return [section];
  }

  private more(model: HomeModel): HTMLElement {
    const nav = el("nav", "home-more");
    nav.setAttribute("aria-label", "More to do");
    // The header or the Menu has all of them, Stats included; here are the ones to pick up on a whim.
    const places: [HomePlace, string][] = [
      ["lessons", "Lessons"],
      ["practice", "Practice"],
      ["rush", "Rush"],
      ["lab", "Lab"],
      ["settle", "Settle it"],
      model.friends ? ["online", "Friends"] : ["stats", "Stats"],
    ];
    const full: Partial<Record<HomePlace, string>> = { rush: "Puzzle Rush", lab: "Hand lab", online: "Play with friends" };
    for (const [place, name] of places) {
      const b = this.button("home-place", place, () => this.actions.open(place));
      const row = menuRow(place);
      if (row) b.append(icon(row.icon, 20, "home-place-icon"));
      b.append(el("span", "", name));
      if (full[place]) b.setAttribute("aria-label", full[place]);
      nav.append(b);
    }
    return nav;
  }

  /** One quiet line at the foot of the page at most: the tip about the Home Screen, or else the one about signing in. */
  private foot(model: HomeModel): HTMLElement[] {
    const tip = this.actions.installTip(!model.fresh);
    if (!tip) return this.account(model);
    const line = el("div", "home-tip");
    const text = el("p", "home-tip-text");
    if (tip === "ios") {
      text.append("Keep it on your Home Screen: tap ", el("strong", "", "Share"), icon(SHARE_ICON, 17, "home-tip-icon"), " then ", el("strong", "", "Add to Home Screen"), ".");
      line.append(text);
    } else {
      text.append("Keep it as an app, and play without a connection.");
      const go = this.button("home-tip-go", "install", () => this.actions.install());
      go.textContent = "Install";
      line.append(text, go);
    }
    line.append(this.dismiss("tip-no", () => this.actions.dismissTip()));
    return [line];
  }

  /** Quiet ways on, last on the page: the simple page (src/simple), a game brought from another app, and writing in (only where messages can be sent: the Menu has the row then). */
  private tell(): HTMLElement[] {
    const open = this.button("home-link home-tell", "open", () => this.actions.open("open"));
    open.textContent = "Review a game from another app";
    const row = el("div", "home-tells");
    const simple = el("a", "home-link home-tell home-simple", "Simpler version, bigger cards");
    simple.href = SIMPLE_PAGE;
    const learn = el("a", "home-link home-tell", "New to euchre? Learn to play");
    learn.href = LEARN_PAGE;
    row.append(learn, simple, open);
    if (!menuRow("feedback")) return [row];
    const go = this.button("home-link home-tell", "feedback", () => this.actions.open("feedback"));
    go.textContent = "Send feedback";
    row.append(go);
    return [row];
  }

  /** The cross at the end of such a line; the line doesn't come back. */
  private dismiss(key: string, forget: () => void): HTMLButtonElement {
    const no = this.button("home-dismiss", key, () => {
      forget();
      // The focus goes to the page's main button, not to nowhere.
      this.render();
      this.root.querySelector<HTMLButtonElement>(".home-play-btn")?.focus({ preventScroll: true });
    });
    no.setAttribute("aria-label", "Don't show this again");
    no.title = "Don't show this again";
    no.innerHTML = menuIcon('<path d="M6 6l12 12M18 6L6 18"/>', 12);
    return no;
  }

  private account(model: HomeModel): HTMLElement[] {
    if (!model.signIn) return [];
    const line = el("p", "home-account");
    const go = this.button("home-link", "account", () => this.actions.open("online"));
    go.textContent = "Sign in to keep your games on every device";
    const no = this.dismiss("account-no", () => {
      try {
        localStorage.setItem(ACCOUNT_OFFER_KEY, "no");
      } catch {
        // Not kept: it is offered again next time.
      }
    });
    line.append(go, no);
    return [line];
  }
}
