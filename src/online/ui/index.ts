import "./online.css";
import { BOT_LEVELS, type BotLevel } from "../../ai/search";
import { cardKey, createDeck } from "../../engine/cards";
import type { Seat } from "../../engine/hand";
import type { MatchState } from "../../engine/match";
import { type Placement, deckPlacement } from "../../table/layout";
import type { Table3D } from "../../table/scene";
import { type Hud, SEAT_NAMES, choosePanel, el } from "../../ui/hud";
import { LEVEL_LABELS } from "../../ui/settings";
import { MAX_NAME, cleanName } from "../../ui/share";
import { type Account, currentAccount, ensurePlayer, localName, onAccount, rememberName, setDisplayName, signInWithEmail, signInWithGoogle, signOut, startAuth } from "../auth";
import { errorText } from "../client";
import type { OnlineLink } from "../config";
import { EMAIL_SIGN_IN } from "../config";
import { DELAYS, type Delay, LiveShare, freshToken, loadLiveSettings, saveLiveSettings, watchLive, watchUrl } from "../live";
import { type Frame, frameOfMatch } from "../protocol";
import { TableSession } from "../session";
import { localChanged, syncNow, syncStatus } from "../sync";
import { type TableRow, createTable, joinTable } from "../tables";
import { LiveTable } from "./liveTable";

export { dailyBoard, submitDaily } from "../daily";
export { mountDailyBoard } from "./leaderboard";

/**
 * The online screens: the account sheet, the lobby of a friend table, the table itself, and watching
 * a game. Fetched apart from the game (with the Supabase client), and only when the site has the
 * online features built in.
 */

/** What an online screen on the table answers to, on top of what a review or replay does (see main.ts). */
export interface OnlineOverlay {
  relayout(): void;
  cardClicked(key: string): void;
  toggleLastTrick(show?: boolean): void;
  pickByIndex(index: number): void;
  /** Asked for when the player reaches for "New game": leaving is theirs to confirm. */
  leave(): void;
}

/** What the online screens need from the game around them. */
export interface OnlineContext {
  readonly hud: Hud;
  readonly table: Table3D;
  /** A sync changed the stored settings: read them again and put them into effect. */
  settingsSynced(): void;
  autoPlayLast(): boolean;
  /** Development aid (`?autoplay`): moves at a friend table are made at random. */
  readonly autoplay: boolean;
  /** The solo game stops where it is (it is saved after every move) and gives the table up. */
  takeTable(): void;
  /** Puts an online screen in charge of the table until it calls `done`. */
  open(make: (done: () => void) => OnlineOverlay): Promise<void>;
  /** A match played with friends is over: into the history, then the usual result screen with its review. */
  finished(match: MatchState, level: BotLevel, title: string): Promise<void>;
  /** The solo match on the table right now, or null while something else has the table. */
  soloMatch(): MatchState | null;
}

export interface Online {
  /** The Online sheet. Resolves with whether the table was taken over (so the solo game needs picking back up). */
  openSheet(): Promise<boolean>;
  /** A table or watch link the page was opened with. Resolves when that is over. */
  openLink(link: OnlineLink): Promise<void>;
  /** The solo game moved on (for sharing it live). */
  soloChanged(match: MatchState): void;
  /** Something a sync covers was just stored (a finished game, say). */
  syncSoon(): void;
}

const TURN_TIMES = [0, 30, 60] as const;

function clearLinkFromAddress(): void {
  if (/[#&](t|w)=/.test(location.hash)) history.replaceState(null, "", location.pathname + location.search);
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** A read-only box holding a link, with a Copy button (and the system share sheet on phones). */
function linkRow(url: string, label: string): HTMLDivElement {
  const row = el("div", "share-row");
  const box = el("input", "share-link");
  box.readOnly = true;
  box.value = url;
  box.setAttribute("aria-label", label);
  box.addEventListener("focus", () => box.select());
  const copy = el("button", "btn secondary share-copy", "Copy");
  copy.type = "button";
  copy.addEventListener("click", async () => {
    const touch = window.matchMedia("(pointer: coarse)").matches;
    if (touch && navigator.share) {
      try {
        await navigator.share({ title: "Euchre Room", url });
        return;
      } catch (e) {
        if (e instanceof DOMException && e.name === "AbortError") return;
      }
    }
    box.focus();
    box.select();
    copy.textContent = (await copyText(url)) ? "Copied" : "Press ⌘C or Ctrl+C";
  });
  row.append(box, copy);
  return row;
}

/** A row of buttons of which one is pressed, as in Settings. */
function segmented<T extends string | number>(name: string, options: readonly T[], label: (value: T) => string, get: () => T, set: (value: T) => void): HTMLDivElement {
  const row = el("div", "setting stacked");
  row.append(el("div", "setting-name", name));
  const group = el("div", "segmented");
  group.setAttribute("role", "group");
  group.setAttribute("aria-label", name);
  const buttons = options.map((option) => {
    const button = el("button", "segment", label(option));
    button.type = "button";
    button.addEventListener("click", () => {
      set(option);
      mark();
    });
    group.append(button);
    return [option, button] as const;
  });
  const mark = () => buttons.forEach(([option, button]) => button.setAttribute("aria-pressed", String(option === get())));
  mark();
  row.append(group);
  return row;
}

function textField(placeholder: string, value: string, maxLength: number, type = "text"): HTMLInputElement {
  const input = el("input", "online-input");
  input.type = type;
  input.placeholder = placeholder;
  input.value = value;
  input.maxLength = maxLength;
  return input;
}

export function startOnline(ctx: OnlineContext): Online {
  const { hud, table } = ctx;

  // --- Account and sync ------------------------------------------------------------------------

  let syncTimer = 0;
  const sync = async (): Promise<void> => {
    const account = currentAccount();
    if (!account || account.guest || !navigator.onLine) return;
    const outcome = await syncNow(account);
    if (outcome?.settingsChanged) ctx.settingsSynced();
  };
  const syncSoon = (ms = 1500): void => {
    window.clearTimeout(syncTimer);
    syncTimer = window.setTimeout(() => void sync(), ms);
  };
  let signedIn: string | null = null;
  onAccount((account) => {
    const id = account && !account.guest ? account.id : null;
    if (id && id !== signedIn) syncSoon(0);
    signedIn = id;
  });
  void startAuth().catch(() => {});
  window.addEventListener("online", () => syncSoon(500));
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") syncSoon(300);
  });
  // What the game stores (a finished game, a puzzle answered, a setting) is noticed here and sent up;
  // every few minutes the account is read anyway, for what other devices have done.
  window.setInterval(() => {
    const account = currentAccount();
    if (!account || account.guest || document.visibilityState !== "visible") return;
    if (localChanged(account) || Date.now() - syncStatus().at > 5 * 60_000) void sync();
  }, 20_000);

  // --- Sharing a game live ---------------------------------------------------------------------

  let live = loadLiveSettings();
  let share: LiveShare | null = null;
  /** The friend table or watched game on screen, if any: its frames are the ones shared, not the solo game's. */
  let tableFrame: (() => Frame | null) | null = null;
  let onWatchers: (() => void) | null = null;

  const soloFrame = (): Frame | null => {
    const match = ctx.soloMatch();
    return match ? frameOfMatch(match, [currentAccount()?.name ?? localName(), SEAT_NAMES[1]!, "Partner", SEAT_NAMES[3]!]) : null;
  };
  const shareFrame = (frame: Frame | null): void => {
    if (share && frame) share.push(frame);
  };
  const applyLive = (): void => {
    share?.stop();
    share = null;
    saveLiveSettings(live);
    if (!live.on) return;
    share = new LiveShare(live.token, live.delay);
    share.onWatchers = () => onWatchers?.();
    shareFrame(tableFrame ? tableFrame() : soloFrame());
  };
  if (live.on) applyLive();

  /** The controls for sharing: on or off, how far behind watchers are, and the link. */
  function liveControls(): HTMLDivElement {
    const box = el("div", "online-section");
    const toggle = el("label", "setting toggle");
    const text = el("span", "setting-text");
    text.append(el("span", "setting-name", "Share live"), el("span", "setting-hint", "Anyone with your link watches from your seat. They see your cards, and nobody else's."));
    const input = el("input");
    input.type = "checkbox";
    input.checked = live.on;
    toggle.append(text, input);
    const more = el("div", "online-live-more");
    const count = el("div", "setting-hint");
    count.setAttribute("role", "status");
    const render = () => {
      more.hidden = !live.on;
      if (!live.on) return;
      const delay = segmented<Delay>("Delay", DELAYS, (d) => (d === 0 ? "None" : d === 60 ? "1 min" : `${d}s`), () => live.delay, (d) => {
        live = { ...live, delay: d };
        applyLive();
      });
      delay.append(el("div", "setting-hint", "A delay keeps a watcher from helping you with the hand in play."));
      const fresh = el("button", "link-btn", "Make a new link");
      fresh.type = "button";
      fresh.title = "The old link stops working";
      fresh.addEventListener("click", () => {
        live = freshToken(live);
        applyLive();
        render();
      });
      const watchers = () => (count.textContent = share && share.watchers > 0 ? `${share.watchers} watching now` : "Nobody is watching yet");
      onWatchers = watchers;
      watchers();
      more.replaceChildren(linkRow(watchUrl(live.token), "Link to watch this game"), delay, count, fresh);
    };
    input.addEventListener("change", () => {
      live = { ...live, on: input.checked };
      applyLive();
      render();
    });
    render();
    box.append(toggle, more);
    return box;
  }

  // --- The Online sheet ------------------------------------------------------------------------

  function accountSection(): HTMLDivElement {
    const box = el("div", "online-section");
    box.replaceChildren(...accountRows(currentAccount()));
    const stop = onAccount((account) => {
      // The sheet has closed: stop following.
      if (!box.isConnected) stop();
      else box.replaceChildren(...accountRows(account));
    });
    return box;
  }

  function accountRows(account: Account | null): HTMLElement[] {
    const status = el("div", "setting-hint online-status");
    status.setAttribute("role", "status");
    if (account && !account.guest) {
      const head = el("div", "setting-name", "Your account");
      const who = el("div", "setting-hint", `Signed in as ${account.email ?? "a player"}. Your games, practice and settings follow you to every device you sign in on.`);
      const nameRow = el("div", "share-row");
      // Nothing is taken from Google: until a name is picked the field is empty and others see "Player".
      const name = textField("Pick a name others will see", account.name === "Player" ? "" : account.name, MAX_NAME);
      name.setAttribute("aria-label", "Display name");
      const save = el("button", "btn secondary", "Save");
      save.type = "button";
      const saveName = async () => {
        const problem = await setDisplayName(name.value);
        status.textContent = problem ?? "Name saved.";
      };
      save.addEventListener("click", () => void saveName());
      name.addEventListener("keydown", (e) => {
        if (e.key === "Enter") void saveName();
      });
      nameRow.append(name, save);
      const synced = syncStatus();
      status.textContent = synced.error ? "Not synced yet: it will try again." : synced.at ? "Synced." : "";
      const actions = el("div", "online-actions");
      const now = el("button", "link-btn", "Sync now");
      now.type = "button";
      now.addEventListener("click", async () => {
        status.textContent = "Syncing…";
        const outcome = await syncNow(account);
        if (outcome?.settingsChanged) ctx.settingsSynced();
        status.textContent = outcome ? `Synced. ${outcome.games} ${outcome.games === 1 ? "game" : "games"} in your history.` : `Couldn't sync: ${errorText(syncStatus().error ?? "no connection")}`;
      });
      const out = el("button", "link-btn", "Sign out");
      out.type = "button";
      out.addEventListener("click", () => void signOut());
      actions.append(now, out);
      return [head, who, nameRow, actions, status];
    }
    const head = el("div", "setting-name", account?.guest ? "Playing as a guest" : "Sign in");
    const why = el("div", "setting-hint", "Keep your games, practice and settings on every device. Playing alone never needs an account.");
    const form = el("form", "share-row");
    const email = textField("you@example.com", "", 254, "email");
    email.setAttribute("aria-label", "Email address");
    email.autocomplete = "email";
    email.required = true;
    const send = el("button", "btn secondary", "Email me a link");
    send.type = "submit";
    form.append(email, send);
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!email.value.trim()) return;
      send.disabled = true;
      status.textContent = "Sending…";
      const problem = await signInWithEmail(email.value);
      send.disabled = false;
      status.textContent = problem ?? "Check your email: the link in it signs you in on this device.";
    });
    const google = el("button", "btn secondary online-wide", "Continue with Google");
    google.type = "button";
    google.addEventListener("click", async () => {
      status.textContent = "Opening Google…";
      const problem = await signInWithGoogle();
      if (problem) status.textContent = problem;
    });
    return EMAIL_SIGN_IN ? [head, why, form, google, status] : [head, why, google, status];
  }

  function friendsSection(body: HTMLElement): HTMLDivElement {
    const box = el("div", "online-section");
    box.append(el("div", "setting-name", "Play with friends"), el("div", "setting-hint", "A private table for up to four. Bots take the empty chairs."));
    const name = textField("Your name", [currentAccount()?.name, localName()].find((n) => n && n !== "Player") ?? "", MAX_NAME);
    name.setAttribute("aria-label", "Your name at the table");
    name.setAttribute("autocomplete", "nickname");
    name.dataset.role = "name";
    const create = el("button", "btn primary online-wide", "Create a table");
    create.type = "button";
    create.addEventListener("click", () => choosePanel(body, "create"));
    const form = el("form", "share-row");
    const code = textField("Table code", "", 12);
    code.setAttribute("aria-label", "Table code");
    code.autocapitalize = "characters";
    code.autocomplete = "off";
    code.dataset.role = "code";
    const join = el("button", "btn secondary", "Join");
    join.type = "submit";
    form.append(code, join);
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      if (code.value.trim()) choosePanel(body, "join");
    });
    box.append(name, create, form);
    return box;
  }

  async function openSheet(): Promise<boolean> {
    let borrowed = false;
    for (;;) {
      const body = el("div", "settings online-sheet");
      body.append(accountSection(), friendsSection(body));
      if (ctx.soloMatch()) body.append(liveControls());
      const choice = await hud.showPanel("Online", [body], [{ id: "done", label: "Done", primary: true }], { escapeId: "done", className: "settings-panel online-panel" });
      onWatchers = null;
      const name = cleanName(body.querySelector<HTMLInputElement>('[data-role="name"]')?.value);
      if (choice === "create") {
        if (await hostTable(name)) borrowed = true;
      } else if (choice === "join") {
        const code = body.querySelector<HTMLInputElement>('[data-role="code"]')?.value.trim().toUpperCase() ?? "";
        if (await joinByCode(code, name)) borrowed = true;
      } else return borrowed;
      // Back from a table: the solo game is picked up by the caller.
      if (borrowed) return true;
    }
  }

  async function problem(title: string, error: unknown): Promise<void> {
    await hud.showPanel(title, [errorText(error)], [{ id: "ok", label: "Back", primary: true }]);
  }

  /** Who to sit down as: the name just typed (remembered for next time), else the account's or this device's. */
  async function player(name: string | null): Promise<Account> {
    if (name) rememberName(name);
    const account = await ensurePlayer(name ?? localName());
    return name && name !== account.name ? { ...account, name } : account;
  }

  async function hostTable(name: string | null): Promise<boolean> {
    try {
      const account = await player(name);
      const row = await createTable(account.name, "strong");
      return await playTable(row, account);
    } catch (error) {
      await problem("Couldn't open a table", error);
      return false;
    }
  }

  async function joinByCode(code: string, name: string | null = null): Promise<boolean> {
    try {
      const account = await player(name);
      const row = await joinTable(code, account.name);
      return await playTable(row, account);
    } catch (error) {
      await problem("Couldn't join that table", error);
      return false;
    }
  }

  // --- A friend table --------------------------------------------------------------------------

  /** The bar that stands in for the game's menu while a table or a watched game is on screen. */
  function tableBar(label: string, leaveLabel: string, onLeave: () => void, onShare: (() => void) | null): { set(text: string | null): void; remove(): void } {
    const bar = el("div", "online-bar");
    const chip = el("div", "chip online-chip", label);
    chip.setAttribute("role", "status");
    bar.append(chip);
    if (onShare) {
      const shareButton = el("button", "btn secondary", "Share live");
      shareButton.addEventListener("click", onShare);
      bar.append(shareButton);
    }
    const leave = el("button", "btn secondary", leaveLabel);
    leave.addEventListener("click", onLeave);
    bar.append(leave);
    hud.menu.append(bar);
    document.body.classList.add("online-live");
    return {
      set: (text) => (chip.textContent = text ?? label),
      remove: () => {
        bar.remove();
        document.body.classList.remove("online-live");
      },
    };
  }

  /** An empty table: the deck squared up, while there is nothing to show yet. */
  function clearTable(): void {
    hud.dismiss();
    hud.clearBids();
    hud.setTurn(null);
    hud.setTricks(null);
    hud.setTrump(null, null, false);
    hud.setTurnedDown(null);
    hud.setSittingOut(null);
    hud.lastTrickButton.hidden = true;
    table.setGlow([]);
    table.setBenched(new Set());
    table.setInteractive(new Set(), null);
    const deck = new Map<string, Placement>();
    createDeck().forEach((card, i) => deck.set(cardKey(card), deckPlacement(2, i)));
    void table.sync(deck, { instant: true });
  }

  /** The lobby: who sits where, the host's options, and the link to send. Resolves once the game starts, or with "left". */
  async function lobby(session: TableSession, handlers: { onLobby: () => void }): Promise<"started" | "left"> {
    const body = el("div", "settings online-lobby");
    const render = () => {
      const t = session.table;
      const names = session.names;
      const link = `${location.origin}${location.pathname}#t=${t.code}`;
      const invite = el("div", "online-section");
      invite.append(el("div", "setting-hint", `Send friends this link, or the code ${t.code}. They can join without an account.`), linkRow(link, "Link to this table"));

      const seats = el("div", "online-seats");
      const team = (title: string, pair: readonly Seat[]) => {
        const column = el("div", "online-team");
        column.append(el("div", "panel-title", title));
        for (const seat of pair) {
          const taken = session.seats.find((s) => s.seat === seat);
          const mine = taken?.user_id === session.account.id;
          const chair = el("button", `online-seat${taken ? " taken" : ""}${mine ? " mine" : ""}`);
          chair.type = "button";
          const away = taken && !mine && !session.present.has(taken.user_id);
          chair.append(el("span", "online-seat-name", taken ? `${taken.name}${mine ? " (you)" : ""}` : "Open seat"), el("span", "online-seat-hint", taken ? (taken.user_id === t.host_id ? "Host" : away ? "Away" : "Ready") : `Sit here, or ${names[seat]!.replace(" (bot)", "")} the bot plays`));
          chair.disabled = taken !== undefined;
          if (!taken) chair.addEventListener("click", () => void session.sit(seat).catch((error: unknown) => (status.textContent = errorText(error))));
          column.append(chair);
        }
        return column;
      };
      seats.append(team("Partners", [0, 2]), team("Partners", [1, 3]));

      const status = el("div", "setting-hint online-status");
      status.setAttribute("role", "status");
      const options = el("div", "online-section");
      if (session.isHost) {
        options.append(
          segmented<BotLevel>("Bots in the empty seats", Object.keys(BOT_LEVELS) as BotLevel[], (l) => LEVEL_LABELS[l], () => session.table.bot_level, (l) => void session.setOptions(l, session.table.turn_seconds).catch(() => {})),
          segmented<number>("Time for a move", TURN_TIMES, (s) => (s === 0 ? "No limit" : `${s}s`), () => session.table.turn_seconds, (s) => void session.setOptions(session.table.bot_level, s).catch(() => {})),
          el("div", "setting-hint", "Your browser deals and runs the bots, so keep this tab open while you play. A bot covers for anyone who drops out."),
        );
      } else {
        const host = session.seats.find((s) => s.user_id === t.host_id)?.name ?? "the host";
        options.append(el("div", "setting-hint", `${LEVEL_LABELS[t.bot_level]} bots · ${t.turn_seconds ? `${t.turn_seconds}s a move` : "no time limit"} · waiting for ${host} to deal`));
      }
      // Keep what is being typed or pressed from jumping: only the parts are replaced.
      body.replaceChildren(invite, seats, options, status);
    };
    handlers.onLobby = () => {
      if (session.table.status !== "lobby") choosePanel(body, "started");
      else if (!body.contains(document.activeElement) || document.activeElement instanceof HTMLButtonElement) render();
    };
    render();
    const buttons = session.isHost
      ? [
          { id: "deal", label: "Deal the cards", primary: true },
          { id: "left", label: "Close table" },
        ]
      : [{ id: "left", label: "Leave table" }];
    for (;;) {
      const choice = await hud.showPanel(`Table ${session.table.code}`, [body], buttons, { className: "settings-panel online-panel" });
      if (choice === "left") return "left";
      if (choice === "started") return "started";
      if (choice === "deal") {
        try {
          await session.begin();
          return "started";
        } catch (error) {
          await problem("Couldn't start the game", error);
        }
      }
    }
  }

  /** Sits at a table until the match is over or the player leaves. Resolves true: the table was taken over. */
  async function playTable(row: TableRow, account: Account): Promise<boolean> {
    ctx.takeTable();
    clearTable();
    history.replaceState(null, "", `${location.pathname}${location.search}#t=${row.code}`);
    const handlers = {
      onLobby: () => {},
      onFrame: (_frame: Frame) => {},
      onNotice: (_text: string | null) => {},
      onClosed: () => {},
    };
    let closed = false;
    const session = new TableSession(row, account, {
      onLobby: () => handlers.onLobby(),
      onFrame: (frame) => handlers.onFrame(frame),
      onNotice: (text) => handlers.onNotice(text),
      onClosed: () => {
        closed = true;
        handlers.onClosed();
      },
    });
    let left = false;
    try {
      // The frames that arrive before the table is drawn are kept for it.
      const early: Frame[] = [];
      handlers.onFrame = (frame) => early.push(frame);
      handlers.onClosed = () => hud.dismiss();
      await session.start();
      if (!closed && session.table.status === "lobby") left = (await lobby(session, handlers)) === "left";
      handlers.onLobby = () => {};
      if (!left && !closed) {
        session.setPace(table.speed);
        await ctx.open((done) => {
          const view = new LiveTable(table, hud, {
            onAction: (action, from) => session.act(action, from),
            onResultSeen: (frame) => {
              if (frame.winner !== null) void session.whenFinished(8000).then(() => done());
              else session.ready(frame.handNumber);
            },
            autoPlayLast: () => ctx.autoPlayLast(),
            autoplay: ctx.autoplay,
          });
          const confirmLeave = async () => {
            const choice = await hud.showPanel(
              "Leave the table?",
              [session.isHost ? "You are the host: the game ends for everyone at the table." : "A bot takes your seat. You can come back with the same link while the game is on."],
              [
                { id: "stay", label: "Keep playing", primary: true },
                { id: "leave", label: session.isHost ? "End the game" : "Leave" },
              ],
              { escapeId: "stay" },
            );
            if (choice === "leave") {
              left = true;
              done();
            } else view.resume();
          };
          const shareSheet = async () => {
            const body = el("div", "settings online-sheet");
            body.append(liveControls());
            await hud.showPanel("Share live", [body], [{ id: "done", label: "Done", primary: true }], { escapeId: "done", className: "settings-panel online-panel" });
            onWatchers = null;
            view.resume();
          };
          const bar = tableBar(`Table ${session.table.code}`, "Leave", () => void confirmLeave(), () => void shareSheet());
          tableFrame = () => view.current;
          handlers.onFrame = (frame) => {
            view.push(frame);
            shareFrame(frame);
          };
          handlers.onNotice = (text) => bar.set(text);
          handlers.onClosed = () => done();
          for (const frame of early) handlers.onFrame(frame);
          const finish = done;
          let ended = false;
          done = () => {
            if (ended) return;
            ended = true;
            tableFrame = null;
            handlers.onFrame = () => {};
            handlers.onNotice = () => {};
            handlers.onClosed = () => {};
            bar.remove();
            view.dispose();
            finish();
          };
          return { relayout: () => view.relayout(), cardClicked: (key) => view.cardClicked(key), toggleLastTrick: (show) => view.toggleLastTrick(show), pickByIndex: (i) => view.pickByIndex(i), leave: () => void confirmLeave() };
        });
      }
    } finally {
      clearLinkFromAddress();
      const match = session.finished;
      if (left && !match) await session.leave();
      else session.stop();
      if (closed && !match && !left) await hud.showPanel("The table has closed", ["The host ended the game."], [{ id: "ok", label: "OK", primary: true }]);
      if (match && !left) {
        const title = match.winner === 0 ? "You win!" : `${session.names[((session.seat + 1) % 4) as Seat]} & ${session.names[((session.seat + 3) % 4) as Seat]} win`;
        await ctx.finished(match, session.table.bot_level, title);
        syncSoon();
      }
    }
    return true;
  }

  // --- Watching --------------------------------------------------------------------------------

  async function watch(token: string): Promise<void> {
    ctx.takeTable();
    clearTable();
    await ctx.open((done) => {
      let over = false;
      const view = new LiveTable(table, hud, {
        watching: true,
        onResultSeen: (frame) => {
          if (frame.winner !== null) over = true;
        },
      });
      const bar = tableBar("Connecting…", "Stop watching", () => finish(), null);
      const stop = watchLive(token, {
        onFrame: (frame, delay) => {
          hud.setNote("");
          bar.set(`Watching ${frame.names[0]}${delay ? ` · ${delay}s behind` : ""}`);
          view.push(frame);
        },
        onWaiting: (reason) => {
          if (over) return;
          const text = reason === "connecting" ? "Connecting…" : reason === "stopped" ? "They have stopped sharing" : "Waiting for the player to come online…";
          bar.set(text);
          if (!view.current) hud.setNote(text);
        },
      });
      const finish = () => {
        stop();
        bar.remove();
        hud.setNote("");
        view.dispose();
        done();
      };
      return { relayout: () => view.relayout(), cardClicked: (key) => view.cardClicked(key), toggleLastTrick: (show) => view.toggleLastTrick(show), pickByIndex: () => {}, leave: finish };
    });
    clearLinkFromAddress();
  }

  return {
    openSheet,
    async openLink(link) {
      if (link.kind === "watch") await watch(link.token);
      else if (!(await joinByCode(link.code))) clearLinkFromAddress();
    },
    soloChanged(match) {
      if (share && !tableFrame) share.push(frameOfMatch(match, [currentAccount()?.name ?? localName(), SEAT_NAMES[1]!, "Partner", SEAT_NAMES[3]!]));
    },
    syncSoon: () => syncSoon(),
  };
}
