import "./card.css";
import "./today.css";
import { BotClient } from "../ai/client";
import type { HandState } from "../engine/hand";
import type { MatchState } from "../engine/match";
import type { SetPlay } from "../game/controller";
import { type Day, dayKey, dayLabel, dayOf } from "../puzzles/daily";
import { type Hud, SUIT_NAMES, el, suitSpan } from "../ui/hud";
import { playSound } from "../ui/sound";
import { TODAY_HANDS, type Versus, botSet, handInPlay, handPoints, rebuildSet, sealed, setMoves, setOver, shareLines, signed, todayMatch, todaySeed, total, verdict, versus } from "./deal";
import { onTodayActive, setTodayActive, todayActive } from "./index";
import { type TodayPlay, clearPlay, loadPlay, loadToday, recordBot, recordToday, savePlay } from "./store";

/**
 * The screens of Today's deal: the introduction, the four hands on the game's own table (the game
 * loop plays them as a set, see game/controller.ts `playSet`), and the result beside the bot's.
 * `openToday` is the one way in; src/main.ts calls it for `openTodaysDeal()`.
 */

declare const __ONLINE__: boolean;
/** The online calls, fetched only where the build has the online features. */
const loadApi = () => (__ONLINE__ ? import("../online/api") : Promise.resolve(null));

/** A finished set put on the table to be gone through. */
export interface TodayStudy {
  review(): Promise<void>;
  replay(): Promise<void>;
  dispose(): void;
}

/** What the page lends Today's deal: the table's game loop and the screens every finished game has. */
export interface TodayHost {
  readonly hud: Hud;
  /** Development aid (`?autoplay`): a bot plays the player's seat, and nothing is recorded. */
  readonly autoplay: boolean;
  /** Holds the game on the table still while a dialog is up; returns how to let it go on. */
  hold(): () => void;
  /** Whether nothing is being played on the table, so that leaving has to put the player's own game back. */
  idle(): boolean;
  /** Whether a game of the player's own is under way, to say that it will be kept. */
  gameWaiting(): boolean;
  /** Lays a finished set on the table, to stand behind its result. */
  show(match: MatchState): void;
  /** Puts a set on the table and plays it from where it stands. */
  play(match: MatchState, set: SetPlay): void;
  /**
   * A finished set to look through, with the review and replay any finished game has. `own`: the
   * player's play (its mistakes go to Practice); otherwise `name` is who sat South.
   */
  study(match: MatchState, options: { own: boolean; name?: string }): TodayStudy;
  /** Hands the table back to the player's own game. */
  back(): void;
  /**
   * A counted result was stored. `first`: the day's result itself, just now (the day counts as
   * played); false when only the bot's score was added to it. An account's sync may want to send either.
   */
  stored(first: boolean): void;
}

// The bot's four hands

interface BotResult {
  readonly points: readonly number[];
  readonly moves: string;
}

/** The bot's set by seed, worked out once a session (it is the same every time) in a bot worker of its own. */
const botSets = new Map<number, Promise<BotResult>>();

function botResult(seed: number): Promise<BotResult> {
  let job = botSets.get(seed);
  if (!job) {
    const bot = new BotClient();
    job = botSet(seed, async (view, options) => (await bot.choose(view, options)).action)
      .then((match) => ({ points: handPoints(match!), moves: setMoves(match!) }))
      .finally(() => bot.dispose());
    botSets.set(seed, job);
    // A failure is forgotten, so asking again tries again.
    job.catch(() => botSets.delete(seed));
  }
  return job;
}

// The chip under the score while the set is played

const chip = el("div", "chip today-chip");

function showChip(hud: Hud, match: MatchState, counted: boolean): void {
  const hand = handInPlay(match);
  // A phone has room for a few words beside the cards: "Today · 2 of 4".
  const long = el("span", "today-chip-long", `${counted ? "Today's deal" : "Not counted"} · Hand ${hand} of ${TODAY_HANDS}`);
  const short = el("span", "today-chip-short", `${counted ? "Today" : "Not counted"} · ${hand} of ${TODAY_HANDS}`);
  short.setAttribute("aria-hidden", "true");
  chip.replaceChildren(long, short);
  chip.title = counted ? "Four hands, the same for everyone today" : "Today's deal, played again: your result for the day stays as it is";
  if (!chip.isConnected) (hud.root.querySelector(".corner .chips") ?? hud.root.querySelector(".corner"))?.append(chip);
}

// However the table is given up (the page's own way out included), the chip goes with it.
onTodayActive((on) => {
  if (!on) chip.remove();
});

function parseDay(key: string): Day {
  const [y, m, d] = key.split("-").map(Number);
  return { y: y!, m: m!, d: d! };
}

/** Gives the table up: back to the player's own game if nothing else is being played on it. */
function leave(host: TodayHost): void {
  chip.remove();
  setTodayActive(false);
  if (host.idle()) host.back();
}

/**
 * Opens Today's deal: the hands where they were left, the result if the day is done, else the
 * introduction. Resolves once the player has chosen (the hands then play on the table, and the
 * result comes up by itself after the fourth).
 */
export async function openToday(host: TodayHost): Promise<void> {
  const release = host.hold();
  try {
    await enter(host);
  } finally {
    release();
  }
}

async function enter(host: TodayHost): Promise<void> {
  const today = dayOf(new Date());
  let play = loadPlay();
  // A set left unfinished on an earlier day is gone with its day (one on the table as midnight passes is finished as that day's).
  if (play && play.day !== dayKey(today) && !todayActive()) {
    clearPlay();
    play = null;
  }
  if (play) {
    const day = parseDay(play.day);
    const match = rebuildSet(todaySeed(day), play.moves);
    if (match && setOver(match)) return showResult(host, viewOfPlay(host, day, play, match));
    if (match) return startPlay(host, day, match, play.counted);
    clearPlay();
  }
  const result = loadToday()[dayKey(today)];
  if (result) {
    const match = result.moves ? rebuildSet(todaySeed(today), result.moves) : null;
    return showResult(host, { day: today, you: result.you, match: match && setOver(match) ? match : null, kind: "counted" });
  }
  const choice = await host.hud.showPanel(
    `Today's deal · ${dayLabel(today)}`,
    [
      "Four hands, the same cards for everyone today. You sit South with a bot partner against two bots: Experts, whatever your difficulty setting.",
      "After the fourth hand you see what an Expert bot made of the same cards in your seat. The score is your side's points less the other side's.",
      `The first time through is the one that counts; afterwards you can play the hands again for fun. Your rating isn't touched${host.gameWaiting() ? ", and the game you have under way is kept" : ""}.`,
    ],
    [
      { id: "play", label: "Deal the first hand", primary: true },
      { id: "later", label: "Not now" },
    ],
    { escapeId: "later", className: "today-intro" },
  );
  if (choice !== "play") return leave(host);
  startPlay(host, today, todayMatch(today), true);
}

function startPlay(host: TodayHost, day: Day, match: MatchState, counted: boolean): void {
  const key = dayKey(day);
  const save = (at: MatchState) => {
    if (!host.autoplay) savePlay({ day: key, moves: setMoves(at), counted, open: true });
  };
  save(match);
  setTodayActive(true);
  // Worked out while the hands are played, and kept to itself until they are over.
  botResult(match.seed).catch(() => {});
  showChip(host.hud, match, counted);
  host.play(match, {
    hands: TODAY_HANDS,
    lastLabel: "See how you did",
    save,
    dealt: (at) => showChip(host.hud, at, counted),
    over: (at) => void finished(host, day, at, counted),
  });
}

/** The fourth hand's result has been seen: the day's result is recorded (the first time), and shown. */
async function finished(host: TodayHost, day: Day, match: MatchState, counted: boolean): Promise<void> {
  chip.remove();
  const you = handPoints(match);
  // A set the development autoplay went through counts for nothing.
  let kind: View["kind"] = counted && !host.autoplay ? "counted" : "again";
  if (counted && !host.autoplay) {
    const { first } = recordToday(dayKey(day), { at: Date.now(), you, moves: setMoves(match) });
    if (first) host.stored(true);
    else kind = "elsewhere";
  }
  // The set closes quietly: one soft note as the result comes up, whichever way it went (the hands had their own moments).
  if (!host.autoplay) playSound("up");
  await showResult(host, { day, you, match, kind });
}

/** The result to show for a set that was reloaded at its end. */
function viewOfPlay(host: TodayHost, day: Day, play: TodayPlay, match: MatchState): View {
  const logged = loadToday()[dayKey(day)];
  const kind = !play.counted ? "again" : logged && logged.moves !== play.moves ? "elsewhere" : "counted";
  // The page was closed between the last card and the result: the day is recorded now.
  if (play.counted && !logged && recordToday(dayKey(day), { at: Date.now(), you: handPoints(match), moves: play.moves }).first) host.stored(true);
  return { day, you: handPoints(match), match, kind };
}

// The result

interface View {
  readonly day: Day;
  readonly you: readonly number[];
  /** The set as it was played, when its moves are at hand (a result from another device's older days has none). */
  readonly match: MatchState | null;
  /**
   * Whose result this is: the day's counted one; a set played again afterwards, which changes
   * nothing; or one finished here after another device's result for the day had already arrived.
   */
  readonly kind: "counted" | "again" | "elsewhere";
}

/** What happened in a hand, from South's side, in a word or two. */
function handTag(hand: HandState): (string | Node)[] {
  const result = hand.result;
  if (!result || result.kind !== "played" || hand.trump === null) return [];
  const ours = result.makers === 0;
  const euchred = result.scoringTeam !== result.makers;
  const how = ours ? (euchred ? "Euchred" : result.points === 4 ? "Loner made" : result.points === 2 ? "March" : "Made it") : euchred ? "Euchre" : result.points === 4 ? "Their loner" : result.points === 2 ? "Their march" : "They made it";
  const suit = suitSpan(hand.trump);
  suit.title = `${SUIT_NAMES[hand.trump]} were trump`;
  return [suit, ` ${how}`];
}

const VERSUS_WORDS: Record<Versus, string> = { better: "better than the bot", level: "level with the bot", worse: "behind the bot" };

function cell(className: string, points: number | null, tag: (string | Node)[]): HTMLElement {
  const node = el("div", `today-cell ${className}`);
  node.setAttribute("role", "cell");
  node.append(el("span", "today-points", points === null ? "…" : signed(points)));
  const note = el("span", "today-tag");
  note.append(...tag);
  node.append(note);
  return node;
}

/** The comparison: a headline, then each hand's points beside the bot's. Filled in when the bot's set arrives. */
function resultBody(view: View): { body: HTMLDivElement; setBot(bot: BotResult | null, failed?: boolean): void; board: HTMLDivElement } {
  const body = el("div", "sheet today-sheet");
  const scroll = el("div", "sheet-scroll");
  const headline = el("div", "today-verdict");
  headline.setAttribute("role", "status");
  const sub = el("p", "today-sub");
  const grid = el("div", "today-hands");
  grid.setAttribute("role", "table");
  grid.setAttribute("aria-label", "Hand by hand: your points and the bot's");
  const note = el("p", "today-note");
  const board = el("div", "today-board");
  const mine = view.match ? [...view.match.history, view.match.hand] : [];
  const yours = total(view.you);

  const setBot = (bot: BotResult | null, failed = false): void => {
    const botMatch = bot ? rebuildSet(todaySeed(view.day), bot.moves) : null;
    const its = botMatch ? [...botMatch.history, botMatch.hand] : [];
    const head = el("div", "today-row today-head");
    head.setAttribute("role", "row");
    for (const [name, text] of [["today-hand", "Hand"], ["today-you", "You"], ["today-bot", "Expert bot"], ["today-mark", ""]] as const) {
      const h = el("div", `today-cell ${name}`, text);
      h.setAttribute("role", "columnheader");
      head.append(h);
    }
    const rows = view.you.map((points, i) => {
      const row = el("div", "today-row");
      row.setAttribute("role", "row");
      const number = el("div", "today-cell today-hand", String(i + 1));
      number.setAttribute("role", "rowheader");
      number.setAttribute("aria-label", `Hand ${i + 1}`);
      const how: Versus | null = bot ? versus(points, bot.points[i]!) : null;
      const mark = el("div", "today-cell today-mark");
      mark.setAttribute("role", "cell");
      const square = el("span", `today-square ${how ?? "pending"}`);
      if (how) {
        square.setAttribute("role", "img");
        square.setAttribute("aria-label", how === "level" ? "Level with the bot" : `${Math.abs(points - bot!.points[i]!)} ${VERSUS_WORDS[how]}`);
        square.title = square.getAttribute("aria-label")!;
      }
      mark.append(square);
      row.append(number, cell("today-you", points, mine[i] ? handTag(mine[i]!) : []), cell("today-bot", bot ? bot.points[i]! : null, its[i] ? handTag(its[i]!) : []), mark);
      return row;
    });
    const sum = el("div", "today-row today-total");
    sum.setAttribute("role", "row");
    const label = el("div", "today-cell today-hand", "All");
    label.setAttribute("role", "rowheader");
    label.setAttribute("aria-label", "All four hands");
    const blank = el("div", "today-cell today-mark");
    blank.setAttribute("role", "cell");
    sum.append(label, cell("today-you", yours, []), cell("today-bot", bot ? total(bot.points) : null, []), blank);
    grid.replaceChildren(head, ...rows, sum);

    headline.className = `today-verdict ${bot ? versus(yours, total(bot.points)) : "pending"}`;
    headline.textContent = bot ? verdict(yours, total(bot.points)) : failed ? `You made ${signed(yours)}` : "The bot is playing its four hands…";
    sub.textContent = failed ? "The bot's hands couldn't be worked out just now. Open Today's deal again to see them." : "Your side's points less the other side's, hand by hand.";
  };
  setBot(null);
  const when = dayLabel(view.day);
  note.textContent =
    view.kind === "again"
      ? "Played again for the fun of it: your result for the day stays as it was."
      : view.kind === "elsewhere"
        ? `You had already played the hands of ${when} on another device, and that result is the one that stands.`
        : `Your result for ${when}. It isn't rated.`;
  scroll.append(headline, sub, grid, note, board);
  body.append(scroll);
  return { body, setBot, board };
}

/** Sends text on its way: the system's share sheet on a phone, the clipboard elsewhere. Resolves with what to say about it. */
async function sendText(text: string): Promise<string> {
  const touch = window.matchMedia("(pointer: coarse)").matches;
  if (touch && navigator.share) {
    try {
      await navigator.share({ text });
      return "Shared";
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") return "";
    }
  }
  try {
    await navigator.clipboard.writeText(text);
    return "Copied";
  } catch {
    const box = el("textarea");
    box.value = text;
    box.className = "today-copy-box";
    document.body.append(box);
    box.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch {
      ok = false;
    }
    box.remove();
    return ok ? "Copied" : "Couldn't copy";
  }
}

const LINK_KEY = "euchre.todayShareLink";

/** The result as a few lines of text, to look at before it is sent; a link is added only if asked for. */
async function shareResult(hud: Hud, view: View, bot: BotResult): Promise<void> {
  const body = el("div", "today-share");
  const preview = el("pre", "today-share-text");
  preview.setAttribute("aria-label", "What will be sent");
  let withLink = false;
  try {
    withLink = localStorage.getItem(LINK_KEY) === "1";
  } catch {
    // Storage unavailable: no link, as at first.
  }
  const text = () => shareLines(view.day, view.you, bot.points, withLink ? `${location.origin}${location.pathname}` : undefined);
  // The squares are set a little apart here; what is sent is the plain text.
  const draw = () => {
    const [title, row = "", ...rest] = text().split("\n");
    const squares = el("span", "today-share-squares", row.slice(0, row.indexOf(" ")));
    preview.replaceChildren(`${title}\n`, squares, row.slice(row.indexOf(" ")), ...rest.map((line) => `\n${line}`));
  };
  draw();
  const row = el("label", "setting toggle today-share-link");
  const words = el("span", "setting-text");
  words.append(el("span", "setting-name", "Add a link"), el("span", "setting-hint", "The game's address, on a line of its own"));
  const input = el("input");
  input.type = "checkbox";
  input.checked = withLink;
  input.addEventListener("change", () => {
    withLink = input.checked;
    try {
      localStorage.setItem(LINK_KEY, withLink ? "1" : "0");
    } catch {
      // Not remembered, then.
    }
    draw();
  });
  row.append(words, input);
  const touch = window.matchMedia("(pointer: coarse)").matches && "share" in navigator;
  const idle = touch ? "Share" : "Copy";
  const send = el("button", "btn primary today-share-send", idle);
  send.type = "button";
  const said = el("span", "sr-only");
  said.setAttribute("role", "status");
  send.addEventListener("click", () => {
    void sendText(text()).then((result) => {
      if (!result) return;
      send.textContent = result;
      said.textContent = result;
      setTimeout(() => (send.textContent = idle), 2200);
    });
  });
  body.append(preview, row, send, said);
  await hud.showPanel("Share your result", ["It says how you did against the bot, and nothing about the cards.", body], [{ id: "back", label: "Back" }], { escapeId: "back", className: "today-share-panel" });
}

/** Posts a counted result to the day's board (a signed-in player's first result of a day stands) and draws the board. */
async function showBoard(box: HTMLElement, view: View, bot: BotResult | null): Promise<void> {
  if (!__ONLINE__) return;
  try {
    const api = await loadApi();
    if (!api) return;
    const key = dayKey(view.day);
    if (view.kind === "counted") await api.submitToday(key, view.you);
    const shown = await api.mountTodayBoard(box, key, bot ? total(bot.points) : null);
    // Nobody signed in (or a guest): one quiet line says where the board is.
    if (shown === "signed-out") box.replaceChildren(el("p", "today-note", "Sign in under Online to see today's board."));
  } catch {
    // No board, then.
  }
}

async function showResult(host: TodayHost, view: View): Promise<void> {
  const key = dayKey(view.day);
  const seed = todaySeed(view.day);
  // Straight after the hands (the set on the go is still kept) a reload comes back to this result.
  setTodayActive(loadPlay() !== null);
  const logged = loadToday()[key];
  let bot: BotResult | null = logged?.bot && logged.botMoves ? { points: logged.bot, moves: logged.botMoves } : null;
  let failed = false;
  let current: ReturnType<typeof resultBody> | null = null;
  let boardDrawn = false;
  const drawBoard = () => {
    // Only the day's counted result has a board under it, and only today's.
    if (boardDrawn || !current || !bot || view.kind === "again" || key !== dayKey(dayOf(new Date()))) return;
    boardDrawn = true;
    void showBoard(current.board, view, bot);
  };
  if (!bot) {
    botResult(seed).then(
      (result) => {
        bot = result;
        const had = loadToday()[key];
        recordBot(key, result.points, result.moves);
        if (had && !had.bot) host.stored(false);
        current?.setBot(bot);
        drawBoard();
      },
      () => {
        failed = true;
        current?.setBot(null, true);
      },
    );
  }
  let own: TodayStudy | null = null;
  let its: TodayStudy | null = null;
  const done = todayActive() ? "Back to my game" : "Done";
  let again = false;
  for (;;) {
    // With nothing being played, the table shows the set the result is about (a game under way is left as it is).
    if (view.match && host.idle()) host.show(sealed(view.match));
    current = resultBody(view);
    current.setBot(bot, failed);
    boardDrawn = false;
    drawBoard();
    const choice = await host.hud.showPanel(
      `Today's deal · ${dayLabel(view.day)}`,
      [current.body],
      [
        ...(view.match ? [{ id: "review", label: "Review my play", primary: true }, { id: "replay", label: "Watch replay" }] : []),
        { id: "share", label: "Share result", primary: !view.match },
        { id: "done", label: done },
        { id: "bot", label: "Watch the bot's hands", minor: true },
        { id: "again", label: "Play the hands again", minor: true },
      ],
      { escapeId: "done", className: "sheet-panel today-panel" },
    );
    if (choice === "review" || choice === "replay") {
      if (!view.match) continue;
      own ??= host.study(sealed(view.match), { own: true });
      await (choice === "review" ? own.review() : own.replay());
    } else if (choice === "bot" || choice === "share") {
      const result = bot ?? (await waitForBot(host.hud, seed));
      if (!result) continue;
      bot = result;
      if (choice === "share") await shareResult(host.hud, view, result);
      else {
        const match = rebuildSet(seed, result.moves);
        if (!match) continue;
        its ??= host.study(sealed(match), { own: false, name: "The bot" });
        await its.replay();
      }
    } else {
      again = choice === "again";
      break;
    }
  }
  own?.dispose();
  its?.dispose();
  if (!host.autoplay) clearPlay();
  // "Play the hands again": the same deals, dealt afresh, and nothing of it recorded.
  if (again) startPlay(host, view.day, todayMatch(view.day), false);
  else leave(host);
}

/** The bot's set, with a word on the screen if it has to be waited for. Null if it couldn't be worked out. */
async function waitForBot(hud: Hud, seed: number): Promise<BotResult | null> {
  let cancel = (): void => {};
  const cancelled = new Promise<null>((resolve) => (cancel = () => resolve(null)));
  const progress = hud.showProgress("The bot is playing its four hands", cancel);
  try {
    return await Promise.race([botResult(seed).catch(() => null), cancelled]);
  } finally {
    progress.close();
  }
}
