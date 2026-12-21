import "./progress.css";
import { el } from "../ui/hud";
import { playSound } from "../ui/sound";
import { BADGES, type Badge, type BadgeGroup, GROUP_LABELS, type Goal, type MatchOutcome, type Profile, onUnlock, streak } from "./index";
import { streakStrip } from "./habitsUi";
import { BOT_RATINGS, PROVISIONAL_GAMES } from "./rating";

/**
 * What progress looks like: the strip under a match's result (headline, rating change, new badges),
 * the toast for a badge unlocked elsewhere, and the profile card at the top of Stats.
 * None of it is ever on the table during a hand.
 */

export * from "./index";

const calm = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** A badge drawn as a chip. */
export function badgeChip(badge: Badge, locked = false): HTMLSpanElement {
  const chip = el("span", `badge-chip group-${badge.group}${locked ? " locked" : ""}`);
  chip.setAttribute("aria-hidden", "true");
  chip.append(el("span", `badge-glyph${badge.glyph.length > 1 ? " small" : ""}`, badge.glyph));
  return chip;
}

/** Counts a number up (or down) to its new value over most of a second. */
function countTo(node: HTMLElement, from: number, to: number, then: () => void): void {
  if (from === to || calm()) {
    node.textContent = String(to);
    then();
    return;
  }
  const started = performance.now();
  const length = 900;
  const step = (now: number) => {
    const t = Math.min(1, (now - started) / length);
    const eased = 1 - (1 - t) ** 3;
    node.textContent = String(Math.round(from + (to - from) * eased));
    if (t < 1 && node.isConnected) requestAnimationFrame(step);
    else {
      node.textContent = String(to);
      then();
    }
  };
  requestAnimationFrame(step);
}

const MAX_SHOWN = 4;

const signedText = (n: number) => `${n > 0 ? "+" : n < 0 ? "−" : "±"}${Math.abs(n)}`;

/**
 * The strip under a match's result. Built once per match: the first time it is on screen the rating
 * counts to its new value and the badges arrive one by one; put up again (after the review, say) it is still.
 */
export function outcomeStrip(outcome: MatchOutcome): HTMLDivElement {
  const strip = el("div", "progress-strip");
  strip.append(el("p", "coach-line", outcome.headline));

  const row = el("div", "rating-row");
  const value = el("span", "rating-value", String(outcome.after));
  const label = el("span", "rating-label", "Game rating");
  row.append(label, value);
  const notes: string[] = [];
  if (outcome.unrated) {
    row.classList.add("unrated");
    notes.push(outcome.unrated === "friends" ? "Games with friends don't change it" : "Unrated: you had seen these deals");
  } else {
    const delta = el("span", `rating-delta ${outcome.delta >= 0 ? "up" : "down"}`, signedText(outcome.delta));
    delta.setAttribute("aria-label", `${outcome.delta >= 0 ? "up" : "down"} ${Math.abs(outcome.delta)}`);
    row.append(delta);
    if (outcome.peak && outcome.games > 1) notes.push("Your best yet");
    if (outcome.streak >= 2) notes.push(`${outcome.streak} wins in a row`);
    if (outcome.provisional) notes.push(outcome.games >= PROVISIONAL_GAMES ? "Settled after this game" : `Settling: game ${outcome.games} of ${PROVISIONAL_GAMES}`);
  }
  if (notes.length > 0) row.append(el("span", "rating-note", notes.join(" · ")));
  row.title = `Your game rating. It moves with every game finished against the bots: Casual tables are rated ${BOT_RATINGS.casual}, Strong ${BOT_RATINGS.strong}, Expert ${BOT_RATINGS.expert}.`;
  strip.append(row);
  // The day streak, with today's dot filled by this game. Never shown for a game counted before (a reload at its result).
  if (outcome.fresh) {
    try {
      strip.append(streakStrip(streak()));
    } catch (error) {
      console.error(error);
    }
  }

  if (outcome.badges.length > 0) {
    const list = el("ul", "badge-row");
    list.setAttribute("aria-label", outcome.badges.length === 1 ? "New badge" : "New badges");
    // A first game can unlock a handful at once: the first few are named, the rest are in Stats.
    const shown = outcome.badges.slice(0, MAX_SHOWN);
    shown.forEach((b, i) => {
      const item = el("li", "badge-new");
      item.style.setProperty("--i", String(i));
      const text = el("span", "badge-new-text");
      text.append(el("span", "badge-new-name", b.name), el("span", "badge-new-how", b.how));
      item.append(badgeChip(b), text);
      list.append(item);
    });
    strip.append(el("div", "badge-row-title", outcome.badges.length === 1 ? "New badge" : `${outcome.badges.length} new badges`), list);
    if (outcome.badges.length > shown.length) strip.append(el("p", "badge-more", `and ${outcome.badges.length - shown.length} more, in Stats`));
  }

  if (outcome.fresh && !calm()) {
    // Played once, when the strip first reaches the screen.
    strip.classList.add("arriving");
    let played = false;
    const watch = new MutationObserver(() => {
      if (!strip.isConnected || played) return;
      played = true;
      watch.disconnect();
      const settle = () => {
        strip.classList.add("counted");
        if (outcome.badges.length > 0) setTimeout(() => playSound("unlock"), 250);
        else if (!outcome.unrated && outcome.delta > 0) playSound("up");
        setTimeout(() => strip.classList.remove("arriving", "counted"), 1600 + 220 * Math.min(MAX_SHOWN, outcome.badges.length));
      };
      if (outcome.unrated) settle();
      else countTo(value, outcome.before, outcome.after, settle);
    });
    if (!outcome.unrated) value.textContent = String(outcome.before);
    watch.observe(document.body, { childList: true, subtree: true });
  }
  return strip;
}

// The toast: a badge unlocked away from a match's result (a review, a puzzle, a Puzzle Rush).

let toastBox: HTMLDivElement | null = null;
const waiting: Badge[] = [];
let showing = false;

function nextToast(): void {
  const badge = waiting.shift();
  if (!badge) {
    showing = false;
    return;
  }
  showing = true;
  if (!toastBox) {
    toastBox = el("div", "badge-toasts");
    toastBox.setAttribute("role", "status");
    toastBox.setAttribute("aria-live", "polite");
    document.body.append(toastBox);
  }
  const toast = el("div", "badge-toast");
  const text = el("span", "badge-new-text");
  text.append(el("span", "badge-toast-title", "Badge unlocked"), el("span", "badge-new-name", badge.name), el("span", "badge-new-how", badge.how));
  toast.append(badgeChip(badge), text);
  toastBox.replaceChildren(toast);
  playSound("unlock");
  setTimeout(() => toast.classList.add("leaving"), 3600);
  setTimeout(() => {
    toast.remove();
    nextToast();
  }, 4000);
}

/** Shows badges just unlocked, one after another. */
export function toastBadges(badges: readonly Badge[]): void {
  waiting.push(...badges);
  if (!showing) nextToast();
}

onUnlock(toastBadges);

// The profile card

const dateFormat = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });

function goalRow(goal: Goal): HTMLLIElement {
  const done = Math.min(goal.done, goal.target);
  const row = el("li", `goal${goal.done >= goal.target ? " met" : ""}`);
  const bar = el("span", "goal-bar");
  bar.setAttribute("aria-hidden", "true");
  const fill = el("span", "goal-fill");
  fill.style.width = `${(100 * done) / goal.target}%`;
  bar.append(fill);
  row.append(el("span", "goal-name", goal.label), bar, el("span", "goal-count", goal.done >= goal.target ? "✓" : `${done} / ${goal.target}`));
  row.setAttribute("aria-label", `${goal.label}: ${done} of ${goal.target}`);
  return row;
}

function tile(value: string, name: string, detail: string): HTMLDivElement {
  const node = el("div", "stat-tile");
  node.append(el("div", "stat-value", value), el("div", "stat-name", name), el("div", "stat-detail", detail));
  return node;
}

/** The profile as a line of text to send to a friend. */
export function profileText(p: Profile): string {
  const g = p.state.game;
  const held = BADGES.filter((b) => p.state.badges[b.id] !== undefined).length;
  const best = Math.max(0, ...p.world.history.flatMap((e) => (e.accuracy === undefined ? [] : [e.accuracy])));
  const parts = [`Euchre Room · game rating ${g.rating}`, `${g.wins}–${g.games - g.wins}`];
  if (best > 0) parts.push(`best accuracy ${Math.round(best)}%`);
  parts.push(`${held} of ${BADGES.length} badges`);
  return parts.join(" · ");
}

const GROUP_COLORS: Record<BadgeGroup, string> = { table: "#d9bd7a", review: "#4fa6e3", practice: "#7fbf6a" };

/** The profile as a picture (1200 × 630), for sharing. */
export function profileImage(p: Profile): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = 1200;
  canvas.height = 630;
  const c = canvas.getContext("2d")!;
  const felt = c.createRadialGradient(600, 260, 80, 600, 315, 760);
  felt.addColorStop(0, "#2f7a45");
  felt.addColorStop(1, "#0f2a1a");
  c.fillStyle = felt;
  c.fillRect(0, 0, 1200, 630);
  c.fillStyle = "rgba(12, 16, 14, 0.82)";
  c.beginPath();
  c.roundRect(60, 60, 1080, 510, 28);
  c.fill();
  c.strokeStyle = "rgba(255, 255, 255, 0.14)";
  c.lineWidth = 2;
  c.stroke();
  const font = (weight: number, size: number) => `${weight} ${size}px system-ui, -apple-system, "Segoe UI", sans-serif`;
  const g = p.state.game;
  c.fillStyle = "#d9bd7a";
  c.font = font(600, 26);
  c.fillText("EUCHRE ROOM", 110, 130);
  c.fillStyle = "#b9b2a2";
  c.font = font(600, 24);
  c.fillText("GAME RATING", 110, 205);
  c.fillStyle = "#f4efe3";
  c.font = font(800, 150);
  c.fillText(String(g.rating), 104, 340);
  c.font = font(500, 30);
  c.fillStyle = "#b9b2a2";
  const best = Math.max(0, ...p.world.history.flatMap((e) => (e.accuracy === undefined ? [] : [e.accuracy])));
  const facts = [`Best ${g.peak}`, `${g.wins} won · ${g.games - g.wins} lost`, ...(g.bestStreak >= 2 ? [`Best run ${g.bestStreak} wins`] : []), ...(best > 0 ? [`Best accuracy ${Math.round(best)}%`] : [])];
  facts.forEach((line, i) => c.fillText(line, 110, 400 + i * 42));
  // The badges held, as chips, in rows on the right.
  const held = BADGES.filter((b) => p.state.badges[b.id] !== undefined);
  c.fillStyle = "#b9b2a2";
  c.font = font(600, 24);
  c.fillText(`BADGES ${held.length} / ${BADGES.length}`, 640, 205);
  // Up to three rows of six at full size; more than that and every badge still fits, eight to a row and smaller.
  const many = held.length > 18;
  const perRow = many ? 8 : 6;
  const pitch = many ? 56 : 78;
  const radius = many ? 23 : 31;
  held.forEach((b, i) => {
    const x = 640 + radius + (i % perRow) * pitch;
    const y = 231 + radius + Math.floor(i / perRow) * pitch;
    c.fillStyle = GROUP_COLORS[b.group];
    c.beginPath();
    c.arc(x, y, radius, 0, Math.PI * 2);
    c.fill();
    c.strokeStyle = "rgba(255, 255, 255, 0.75)";
    c.lineWidth = many ? 2 : 3;
    c.setLineDash(many ? [5, 5] : [7, 7]);
    c.beginPath();
    c.arc(x, y, radius - (many ? 5 : 6), 0, Math.PI * 2);
    c.stroke();
    c.setLineDash([]);
    c.fillStyle = "#16201a";
    c.font = font(800, (b.glyph.length > 1 ? 22 : 28) * (many ? 0.74 : 1));
    c.textAlign = "center";
    c.textBaseline = "middle";
    c.fillText(b.glyph, x, y + 1);
    c.textAlign = "left";
    c.textBaseline = "alphabetic";
  });
  if (held.length === 0) {
    c.font = font(500, 26);
    c.fillText("None yet", 640, 250);
  }
  c.fillStyle = "#b9b2a2";
  c.font = font(500, 22);
  c.textAlign = "right";
  c.fillText(location.host, 1090, 535);
  c.textAlign = "left";
  return canvas;
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const box = document.createElement("textarea");
    box.value = text;
    box.style.position = "fixed";
    box.style.opacity = "0";
    document.body.append(box);
    box.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch {
      ok = false;
    }
    box.remove();
    return ok;
  }
}

/** Sends the profile on its way: the system's share sheet with the picture on a phone; elsewhere the text is copied and the picture saved. */
async function shareProfile(p: Profile, how: "text" | "image"): Promise<string> {
  const link = `${location.origin}${location.pathname}`;
  const text = profileText(p);
  if (how === "text") {
    const touch = window.matchMedia("(pointer: coarse)").matches;
    if (touch && navigator.share) {
      try {
        await navigator.share({ text: `${text}\n${link}` });
        return "Shared";
      } catch (e) {
        if (e instanceof DOMException && e.name === "AbortError") return "";
      }
    }
    return (await copyText(`${text}\n${link}`)) ? "Copied" : "Couldn't copy";
  }
  const blob = await new Promise<Blob | null>((resolve) => profileImage(p).toBlob(resolve, "image/png"));
  if (!blob) return "Couldn't make it";
  const file = new File([blob], "euchre-room-profile.png", { type: "image/png" });
  if (window.matchMedia("(pointer: coarse)").matches && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], text });
      return "Shared";
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") return "";
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = file.name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  return "Saved";
}

const hasProfile = (p: Profile) => p.state.game.games > 0 || Object.keys(p.state.badges).length > 0;

/**
 * The top of Stats: "Your profile" with Share and Picture beside it, in a place of their own. Null for
 * someone with no game and no badge yet: there is nothing to send.
 */
export function profileHead(p: Profile): HTMLDivElement | null {
  if (!hasProfile(p)) return null;
  const head = el("div", "profile-head");
  const share = el("span", "profile-share");
  const said = el("span", "profile-said");
  said.setAttribute("role", "status");
  const shareButton = (label: string, how: "text" | "image", title: string) => {
    const b = el("button", "chip chip-btn", label);
    b.type = "button";
    b.title = title;
    b.addEventListener("click", () => {
      void shareProfile(p, how).then((result) => {
        said.textContent = result;
        setTimeout(() => (said.textContent = ""), 2200);
      });
    });
    return b;
  };
  share.append(said, shareButton("Share", "text", "Copy your game rating, record and badges as a line of text"), shareButton("Picture", "image", "Your profile as a picture to send or post"));
  head.append(el("div", "sheet-heading", "Your profile"), share);
  return head;
}

/** The game rating, the record and the run of wins. */
export function ratingTiles(p: Profile): HTMLDivElement {
  const g = p.state.game;
  const tiles = el("div", "stat-tiles profile-tiles");
  const rating = tile(String(g.rating), "Game rating", g.games === 0 ? "Finish a game to start it" : g.games < PROVISIONAL_GAMES ? `Settling · best ${g.peak}` : `Best ${g.peak}`);
  rating.classList.add("rating-tile");
  if (g.games > 0 && g.games < PROVISIONAL_GAMES) rating.querySelector(".stat-detail")!.replaceChildren(el("span", "keep", "Settling ·"), " ", el("span", "keep", `best ${g.peak}`));
  rating.title = `Moves with every game finished against the bots. Casual tables are rated ${BOT_RATINGS.casual}, Strong ${BOT_RATINGS.strong}, Expert ${BOT_RATINGS.expert}: beating stronger bots is worth more.`;
  tiles.append(
    rating,
    tile(g.games === 0 ? "–" : `${g.wins}–${g.games - g.wins}`, "Rated games", g.games === 0 ? "Won–lost" : `${g.games} played`),
    tile(String(g.streak), g.streak === 1 ? "Win in a row" : "Wins in a row", `Best ${g.bestStreak}`),
  );
  return tiles;
}

/** This week's three goals. */
export function goalsList(p: Profile): HTMLUListElement {
  const goals = el("ul", "goals");
  for (const goal of p.goals) goals.append(goalRow(goal));
  return goals;
}

/**
 * The badges: the ones held, then the three to go for next with how far along each is, and the whole
 * catalog behind "All 37 badges" (a newcomer isn't met by a wall of grey discs).
 */
export function badgesBlock(p: Profile): HTMLDivElement {
  const box = el("div", "profile-badges");
  const held = BADGES.filter((b) => p.state.badges[b.id] !== undefined);
  box.append(el("div", "sheet-heading", `Badges · ${held.length} of ${BADGES.length}`));
  const detail = el("p", "badge-detail");
  detail.setAttribute("aria-live", "polite");
  let chosen: HTMLButtonElement | null = null;
  const cellOf = (b: Badge): HTMLButtonElement => {
    const at = p.state.badges[b.id];
    const cell = el("button", `badge-cell${at === undefined ? " locked" : ""}`);
    cell.type = "button";
    cell.title = `${b.name}: ${b.how}`;
    cell.setAttribute("aria-label", `${b.name}. ${b.how} ${at === undefined ? "Not yet unlocked." : `Unlocked ${dateFormat.format(at)}.`}`);
    cell.append(badgeChip(b, at === undefined));
    cell.addEventListener("click", () => {
      chosen?.classList.remove("chosen");
      chosen = cell;
      cell.classList.add("chosen");
      detail.hidden = false;
      detail.replaceChildren(el("strong", "", b.name), ` · ${b.how} `, el("span", "badge-detail-when", at === undefined ? "Not yet unlocked" : `Unlocked ${dateFormat.format(at)}`));
    });
    return cell;
  };

  if (held.length > 0) {
    const grid = el("div", "badge-grid badge-held");
    grid.setAttribute("role", "group");
    grid.setAttribute("aria-label", "Badges you hold");
    for (const b of held) grid.append(cellOf(b));
    detail.textContent = "Tap a badge to see what earned it.";
    box.append(grid, detail);
  } else {
    detail.hidden = true;
  }

  if (p.next.length > 0) {
    const list = el("ul", "badge-next");
    list.setAttribute("aria-label", "Badges to go for next");
    for (const n of p.next) {
      const item = el("li", "badge-next-item");
      const text = el("span", "badge-new-text");
      text.append(el("span", "badge-new-name", n.badge.name), el("span", "badge-new-how", n.badge.how));
      item.append(badgeChip(n.badge, true), text);
      // A badge earned in one go (a march, a shutout) has no count to show.
      if (n.target > 1) {
        const big = n.target >= 1000;
        const count = el("span", "badge-next-count", big ? `${n.done} / ${n.target}` : `${n.done} of ${n.target}`);
        item.append(count);
      }
      list.append(item);
    }
    box.append(el("div", "badge-group-name", held.length > 0 ? "Next up" : "The first to go for"), list);
  }

  const all = el("div", "badge-all");
  all.hidden = true;
  all.id = "badge-all";
  for (const group of ["table", "review", "practice"] as const) {
    const grid = el("div", "badge-grid");
    grid.setAttribute("role", "group");
    grid.setAttribute("aria-label", GROUP_LABELS[group]);
    for (const b of BADGES.filter((x) => x.group === group)) grid.append(cellOf(b));
    all.append(el("div", "badge-group-name", GROUP_LABELS[group]), grid);
  }
  const toggle = el("button", "link-btn badge-all-toggle", `All ${BADGES.length} badges`);
  toggle.type = "button";
  toggle.setAttribute("aria-expanded", "false");
  toggle.setAttribute("aria-controls", all.id);
  toggle.addEventListener("click", () => {
    all.hidden = !all.hidden;
    toggle.setAttribute("aria-expanded", String(!all.hidden));
    toggle.textContent = all.hidden ? `All ${BADGES.length} badges` : "Fewer badges";
    if (!all.hidden && held.length === 0) {
      detail.hidden = false;
      detail.textContent = "Tap a badge to see what earns it.";
      all.before(detail);
    }
  });
  box.append(toggle, all);
  return box;
}
