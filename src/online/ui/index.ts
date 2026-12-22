import "./online.css";
import { BOT_LEVELS, type BotLevel } from "../../ai/search";
import { cardKey, createDeck } from "../../engine/cards";
import type { Seat } from "../../engine/hand";
import type { MatchState } from "../../engine/match";
import { type Placement, deckPlacement } from "../../table/layout";
import type { Table3D } from "../../table/scene";
import { type Hud, SEAT_NAMES, TEAM_NAMES, choosePanel, el } from "../../ui/hud";
import { LEVEL_LABELS } from "../../ui/settings";
import { MAX_NAME, cleanName } from "../../ui/share";
import { type Account, currentAccount, ensurePlayer, localName, nameIfUnnamed, onAccount, rememberName, setDisplayName, signInWithEmail, signInWithGoogle, signOut, startAuth } from "../auth";
import { errorText } from "../client";
import type { OnlineLink } from "../config";
import { EMAIL_SIGN_IN, readOnlineLink } from "../config";
import { DELAYS, type Delay, LiveShare, freshToken, loadLiveSettings, saveLiveSettings, watchLive, watchUrl, watcherList } from "../live";
import { type Frame, frameOfMatch } from "../protocol";
import { TableSession } from "../session";
import { localChanged, syncNow, syncStatus } from "../sync";
import { type TableRow, belongsTo, createTable, joinTable } from "../tables";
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
    button.dataset.key = `${name}:${option}`;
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
  let tried = 0;
  const sync = async (): Promise<void> => {
    const account = currentAccount();
    if (!account || account.guest || !navigator.onLine) return;
    tried = Date.now();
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
    if (document.visibilityState === "visible") {
      syncSoon(300);
      return;
    }
    // Leaving (a locked phone, another tab): send what is still waiting now, since the page may not run again
    // for hours. Should it be cut off half way, the next sync picks up from what did arrive.
    const account = currentAccount();
    if (account && !account.guest && localChanged(account)) void sync();
  });
  // What the game stores (a finished game, a puzzle answered, a setting) is noticed here and sent up;
  // every few minutes the account is read anyway, for what other devices have done.
  window.setInterval(() => {
    const account = currentAccount();
    if (!account || account.guest || document.visibilityState !== "visible") return;
    // After a failure, not so often.
    if (syncStatus().error && Date.now() - tried < 30_000) return;
    if (localChanged(account) || Date.now() - syncStatus().at > 5 * 60_000) void sync();
  }, 5_000);

  // --- Sharing a game live ---------------------------------------------------------------------

  let live = loadLiveSettings();
  let share: LiveShare | null = null;
  /** The friend table or watched game on screen, if any: its frames are the ones shared, not the solo game's. */
  let tableFrame: (() => Frame | null) | null = null;
  let onWatchers: (() => void) | null = null;

  /**
   * Whether the solo game has been dealt. A page opened on a table or watch link goes straight there, and
   * the match the game holds meanwhile is one nobody has seen: it must not go out to watchers as a game.
   */
  let soloStarted = readOnlineLink() === null;
  const soloFrame = (): Frame | null => {
    const match = soloStarted ? ctx.soloMatch() : null;
    return match ? frameOfMatch(match, [currentAccount()?.name ?? localName(), SEAT_NAMES[1]!, "Partner", SEAT_NAMES[3]!]) : null;
  };
  const shareFrame = (frame: Frame | null): void => {
    if (share && frame) share.push(frame);
  };
  /** While this device's games are going out, a chip under the score says so: it is easy to forget it was left on. */
  let liveRetry = 0;
  const liveChip = el("button", "chip chip-btn online-live-chip");
  liveChip.type = "button";
  const liveText = el("span");
  const liveSaid = el("span", "seat-place-said");
  liveSaid.setAttribute("role", "status");
  liveChip.append(liveText);
  /** Pressed: the names of everyone watching, instead of how many. */
  let liveOpen = false;
  let liveCount = 0;
  const showWatchers = (): void => {
    const names = share?.watchers ?? [];
    const list = watcherList(names);
    if (names.length === 0) liveOpen = false;
    liveText.textContent = names.length === 0 ? "Sharing live" : liveOpen ? `${list} watching` : names.length === 1 && names[0] ? `${names[0]} watching` : `${names.length} watching`;
    liveChip.classList.toggle("open", liveOpen);
    liveChip.setAttribute("aria-expanded", String(liveOpen));
    liveChip.title = names.length === 0 ? "Nobody is watching yet. Turn sharing off in the Online sheet." : `${list} watching from your seat. Turn sharing off in the Online sheet.`;
    // Someone new: the chip gives one soft pulse, and a screen reader hears who it is.
    if (names.length > liveCount) {
      liveChip.classList.remove("joined");
      void liveChip.offsetWidth;
      liveChip.classList.add("joined");
    }
    if (names.length !== liveCount) liveSaid.textContent = names.length === 0 ? "Nobody is watching now" : `${list} watching`;
    liveCount = names.length;
  };
  liveChip.addEventListener("click", () => {
    liveOpen = !liveOpen;
    showWatchers();
  });
  const applyLive = (): void => {
    window.clearTimeout(liveRetry);
    share?.stop();
    share = null;
    saveLiveSettings(live);
    showWatchers();
    if (!live.on) {
      liveChip.remove();
      liveSaid.remove();
    } else (hud.root.querySelector(".corner .chips") ?? hud.root.querySelector(".corner"))?.append(liveChip, liveSaid);
    if (!live.on) return;
    window.clearTimeout(liveRetry);
    try {
      share = new LiveShare(live.token, live.delay);
    } catch {
      // Switched off and straight back on: the channel just left is still closing. Once it has, try again.
      liveRetry = window.setTimeout(applyLive, 600);
      return;
    }
    share.onWatchers = () => {
      showWatchers();
      onWatchers?.();
    };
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
        // The same link, and no "stopped sharing" for whoever is watching: only how far behind they are changes.
        live = { ...live, delay: d };
        saveLiveSettings(live);
        if (share) share.setDelay(d);
        else applyLive();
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
      const watchers = () => (count.textContent = share && share.watchers.length > 0 ? `${watcherList(share.watchers)} watching now` : "Nobody is watching yet");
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
    const who = (account: Account | null) => (account ? `${account.id} ${account.guest}` : "");
    let shown = who(currentAccount());
    box.replaceChildren(...accountRows(currentAccount()));
    const stop = onAccount((account) => {
      // The sheet has closed: stop following.
      if (!box.isConnected) return stop();
      if (who(account) !== shown) {
        shown = who(account);
        // Signing out replaces the button that was pressed: the focus stays in the section, not lost to the page.
        const held = box.contains(document.activeElement);
        box.replaceChildren(...accountRows(account));
        if (held) box.querySelector<HTMLElement>("input, button")?.focus();
        return;
      }
      // The same player under a new name (just saved, or their profile has arrived): the rows stay as they
      // are, with what they say and where the cursor is; only an untouched name field follows.
      const field = box.querySelector<HTMLInputElement>('[data-role="display-name"]');
      if (account && field && field !== document.activeElement && account.name !== "Player") field.value = account.name;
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
      name.setAttribute("autocomplete", "nickname");
      name.dataset.role = "display-name";
      const save = el("button", "btn secondary", "Save");
      save.type = "button";
      const saveName = async () => {
        save.disabled = true;
        const problem = await setDisplayName(name.value);
        save.disabled = false;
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
    const form = el("form", "share-row online-email");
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
    // One name, not two: until something else is typed here, this is the account's name as it is now.
    let followed = name.value;
    const stop = onAccount((account) => {
      if (!box.isConnected) return stop();
      if (!account || account.guest || account.name === "Player" || name.value !== followed) return;
      name.value = followed = account.name;
    });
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
    // The database's own words come without a full stop.
    const text = errorText(error).trim();
    await hud.showPanel(title, [/[.!?…]$/.test(text) ? text : `${text}.`], [{ id: "ok", label: "Back", primary: true }], { className: "online-note" });
  }

  /** Who to sit down as: the name just typed (remembered for next time), else the account's or this device's. */
  async function player(name: string | null): Promise<Account> {
    if (name) rememberName(name);
    const account = await ensurePlayer(name ?? localName());
    // A signed-in player who hasn't picked a name yet: the one they sit down under is the one they picked.
    if (name) void nameIfUnnamed(name);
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
    // On a phone there is no room beside the buttons: there the line goes under the score instead, and
    // only when it says more than which table this is (online.css shows one or the other).
    const under = el("div", "chip online-chip online-chip-under", label);
    under.setAttribute("role", "status");
    under.classList.toggle("quiet", onShare !== null);
    hud.root.querySelector(".corner")?.append(under);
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
      set: (text) => {
        chip.textContent = under.textContent = text ?? label;
        under.classList.toggle("quiet", onShare !== null && text === null);
      },
      remove: () => {
        bar.remove();
        under.remove();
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
    squareDeck();
  }

  function squareDeck(): void {
    const deck = new Map<string, Placement>();
    createDeck().forEach((card, i) => deck.set(cardKey(card), deckPlacement(2, i)));
    void table.sync(deck, { instant: true });
  }

  /**
   * While a lobby or a question is up before a table is drawn, the table is spoken for: turning the
   * phone or resizing the window must not lay the solo game's cards back out behind it.
   */
  async function holdingTable<T>(during: () => Promise<T>): Promise<T> {
    let release = () => {};
    const held = ctx.open((done) => {
      release = done;
      return { relayout: squareDeck, cardClicked: () => {}, toggleLastTrick: () => {}, pickByIndex: () => {}, leave: () => {} };
    });
    try {
      return await during();
    } finally {
      release();
      await held;
    }
  }

  /** The seats and teams under the names of the people at a table, until the function returned is called. */
  function nameSeats(left: string, partner: string, right: string): () => void {
    const seats = [...SEAT_NAMES];
    const teams = [...TEAM_NAMES];
    SEAT_NAMES[1] = left;
    SEAT_NAMES[2] = partner;
    SEAT_NAMES[3] = right;
    TEAM_NAMES[0] = `You & ${partner}`;
    TEAM_NAMES[1] = `${left} & ${right}`;
    hud.refreshNames();
    return () => {
      seats.forEach((name, seat) => (SEAT_NAMES[seat] = name));
      teams.forEach((name, team) => (TEAM_NAMES[team] = name));
      hud.refreshNames();
    };
  }

  /** The lobby: who sits where, the host's options, and the link to send. Resolves once the game starts, or with "left". */
  async function lobby(session: TableSession, handlers: { onLobby: () => void }): Promise<"started" | "left"> {
    const body = el("div", "settings online-lobby");
    // The invitation never changes, so it is made once and left alone: the link can sit selected (after
    // Copy, say) while friends arrive and the seats under it are redrawn.
    const invite = el("div", "online-section");
    invite.append(
      el("div", "setting-hint", `Send friends this link, or the code ${session.table.code}. They can join without an account.`),
      linkRow(`${location.origin}${location.pathname}#t=${session.table.code}`, "Link to this table"),
    );
    body.append(invite);
    let drawn = "";
    const render = () => {
      const t = session.table;
      const names = session.names;
      // The table's rows are read again every few seconds; only a real change redraws the lobby (and then
      // whichever button had the focus keeps it).
      const now = JSON.stringify([t.code, t.host_id, t.bot_level, t.turn_seconds, session.seats, [...session.present].sort()]);
      if (now === drawn) return;
      drawn = now;
      const focused = body.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.key : undefined;

      const seats = el("div", "online-seats");
      const team = (title: string, pair: readonly Seat[]) => {
        const column = el("div", "online-team");
        column.append(el("div", "panel-title", title));
        for (const seat of pair) {
          const taken = session.seats.find((s) => s.seat === seat);
          const mine = taken?.user_id === session.account.id;
          const chair = el("button", `online-seat${taken ? " taken" : ""}${mine ? " mine" : ""}`);
          chair.type = "button";
          chair.dataset.key = `seat:${seat}`;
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
      while (invite.nextSibling) invite.nextSibling.remove();
      body.append(seats, options, status);
      if (focused) [...body.querySelectorAll<HTMLElement>("[data-key]")].find((node) => node.dataset.key === focused && !node.hasAttribute("disabled"))?.focus();
    };
    handlers.onLobby = () => {
      if (session.table.status !== "lobby") choosePanel(body, "started");
      else render();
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
      if (!closed && session.table.status === "lobby") left = (await holdingTable(() => lobby(session, handlers))) === "left";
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
            view.cover();
            const choice = await hud.showPanel(
              "Leave the table?",
              [session.isHost ? "You are the host: the game ends for everyone at the table." : "A bot takes your seat. You can come back with the same link while the game is on."],
              [
                { id: "stay", label: "Keep playing", primary: true },
                { id: "leave", label: session.isHost ? "End the game" : "Leave" },
              ],
              { escapeId: "stay", className: "online-note" },
            );
            if (choice === "leave") {
              left = true;
              done();
            } else view.resume();
          };
          const shareSheet = async () => {
            const body = el("div", "settings online-sheet");
            body.append(liveControls());
            view.cover();
            await hud.showPanel("Share this game", [body], [{ id: "done", label: "Done", primary: true }], { escapeId: "done", className: "settings-panel online-panel" });
            onWatchers = null;
            view.resume();
          };
          const bar = tableBar(`Table ${session.table.code}`, "Leave", () => void confirmLeave(), () => void shareSheet());
          tableFrame = () => view.current;
          // Until the first position arrives (a moment, or the host's next move for someone joining mid-hand).
          const SITTING = "Taking your seat…";
          hud.setNote(SITTING);
          handlers.onFrame = (frame) => {
            hud.clearNote(SITTING);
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
            hud.clearNote(SITTING);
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
      if (closed && !match && !left) await hud.showPanel("The table has closed", ["The host ended the game."], [{ id: "ok", label: "OK", primary: true }], { className: "online-note" });
      if (match && !left) {
        // The result, the review and the replay call the seats by the names of who sat in them.
        const at = (turn: number) => session.names[((session.seat + turn) % 4) as Seat]!;
        const title = match.winner === 0 ? "You win!" : `${at(1)} & ${at(3)} win`;
        const restore = nameSeats(at(1), at(2), at(3));
        try {
          await ctx.finished(match, session.table.bot_level, title);
        } finally {
          restore();
        }
        syncSoon();
      }
    }
    return true;
  }

  // --- Watching --------------------------------------------------------------------------------

  /** What the player being watched sees this watcher as: a name they chose here, never one from Google. */
  const watcherName = (): string | null => [currentAccount()?.name, localName()].find((n) => n && n !== "Player" && n !== "Guest") ?? null;

  async function watch(token: string): Promise<void> {
    // Signed in, the name comes from the account.
    await startAuth().catch(() => {});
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
        onWaiting: (reason, delay) => {
          if (over) return;
          const text =
            reason === "connecting"
              ? "Connecting…"
              : reason === "stopped"
                ? "They have stopped sharing"
                : reason === "delayed"
                  ? delay
                    ? `Connected. Their game is shown ${delay === 60 ? "a minute" : `${delay}s`} behind, so it will be a moment…`
                    : "Connected. Waiting for their next game…"
                  : "Waiting for the player to come online…";
          bar.set(text);
          if (!view.current) hud.setNote(text);
        },
      }, watcherName());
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

  /**
   * Someone who followed a friend's link and has never given a name here is asked for one first, so the
   * table doesn't see them as "Player". Resolves with the name (null: none given), or "cancel".
   */
  async function askName(code: string): Promise<string | null | "cancel"> {
    await startAuth().catch(() => {});
    if ([currentAccount()?.name, localName()].some((n) => n && n !== "Player")) return null;
    // Coming back to a table they already sit at: straight in, the game may be waiting for them.
    if (currentAccount() && (await belongsTo(code).catch(() => false))) return null;
    const body = el("div", "settings online-sheet");
    const box = el("div", "online-section");
    const name = textField("Your name", "", MAX_NAME);
    name.setAttribute("aria-label", "Your name at the table");
    name.setAttribute("autocomplete", "nickname");
    name.addEventListener("keydown", (e) => {
      if (e.key === "Enter") choosePanel(body, "join");
    });
    box.append(el("div", "setting-hint", "A friend has invited you to their table. What should the others call you?"), name);
    body.append(box);
    const asked = hud.showPanel(
      `Join table ${code}`,
      [body],
      [
        { id: "join", label: "Sit down", primary: true },
        { id: "cancel", label: "Not now" },
      ],
      { className: "settings-panel online-panel" },
    );
    name.focus();
    return (await asked) === "join" ? cleanName(name.value) : "cancel";
  }

  return {
    openSheet,
    async openLink(link) {
      if (link.kind === "watch") return watch(link.token);
      // The page opened on the link, so nothing of the solo game is under way: an empty table behind the question.
      ctx.takeTable();
      clearTable();
      const name = await holdingTable(() => askName(link.code));
      if (name === "cancel" || !(await joinByCode(link.code, name))) clearLinkFromAddress();
    },
    soloChanged(match) {
      soloStarted = true;
      if (share && !tableFrame) share.push(frameOfMatch(match, [currentAccount()?.name ?? localName(), SEAT_NAMES[1]!, "Partner", SEAT_NAMES[3]!]));
    },
    syncSoon: () => syncSoon(),
  };
}
