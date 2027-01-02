import "./online.css";
import { BOT_LEVELS, type BotLevel } from "../../ai/search";
import { cardKey, createDeck } from "../../engine/cards";
import type { Seat } from "../../engine/hand";
import type { MatchState } from "../../engine/match";
import type { CoveredMove } from "../../game/covered";
import { countUse } from "../../launch/uses";
import { type Placement, deckPlacement } from "../../table/layout";
import type { Table3D } from "../../table/scene";
import { type Hud, SEAT_NAMES, TEAM_NAMES, choosePanel, el } from "../../ui/hud";
import { LEVEL_LABELS } from "../../ui/settings";
import { MAX_NAME, cleanName } from "../../ui/share";
import { describeTable } from "../../ui/tableText";
import { type Account, accountNamed, currentAccount, ensurePlayer, localName, nameIfUnnamed, onAccount, rememberName, setDisplayName, signInWithEmail, signInWithGoogle, signOut, startAuth } from "../auth";
import { errorText } from "../client";
import type { OnlineLink } from "../config";
import { EMAIL_SIGN_IN, readOnlineLink } from "../config";
import { DELAYS, type Delay, LiveShare, type LiveView, freshToken, loadLiveSettings, saveLiveSettings, watchLive, watchUrl, watcherList } from "../live";
import { newestToShow, packHand } from "../openHands";
import { type Frame, frameOfMatch } from "../protocol";
import { TableSession } from "../session";
import { localChanged, syncNow, syncStatus } from "../sync";
import { type Friend, friends, keepLink, keptLink } from "../friends";
import { TableChat } from "../chat";
import { chairsFor } from "./chairs";
import { type ChatBox, chatBox, chatDock, removeButton } from "./chat";
import { askTablemates, friendsBox, inviteBox, showInvites } from "./friends";
import { type SeatRow, type TableRow, belongsTo, createTable, fetchSeats, fetchTable, joinTable, leaveSeat, reopenTable } from "../tables";
import { LiveTable } from "./liveTable";
import { OpenTable, WAITING_NOTE } from "./openTable";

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
  /**
   * A match played with friends is over: into the history, then the usual result screen with its review.
   * `covered` are the moves a bot made in the player's chair, `again` a line about another game at this
   * table. Resolves with whether the player asked for one.
   */
  finished(match: MatchState, level: BotLevel, title: string, covered: readonly CoveredMove[], again: Node): Promise<"again" | "same" | null>;
  /** The solo match on the table right now, or null while something else has the table. */
  soloMatch(): MatchState | null;
  /** Whether that match is only what the table holds behind the home page: nobody has been dealt it. */
  soloIdle(): boolean;
  /**
   * The solo match being played, made fit to have its finished hands shown with everyone's cards (see
   * GameController.sealDeals). "seen" when it can't be, its cards having been played before; null when no
   * game of the player's own is being played (Today's deal, an empty table).
   */
  openSolo(): MatchState | "seen" | null;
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

const newMatchId = (): string => [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, "0")).join("");

const TURN_TIMES = [0, 30, 60] as const;

function clearLinkFromAddress(): void {
  if (/[#&](t|w|f)=/.test(location.hash)) history.replaceState(null, "", location.pathname + location.search);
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
  friends.start();
  showInvites(hud, () => sitting?.session.table.code ?? null, (invite) => {
    // The page opens again on the table: whatever is on it now is kept as it is.
    location.hash = `#t=${invite.code}`;
  });
  // A friend's link that was opened before signing in.
  onAccount((account) => {
    const code = account && !account.guest ? keptLink() : null;
    if (!code) return;
    keepLink(null);
    void friends.add(code).then((name) => hud.showPanel("New friend", [`${name} is on your friends list, and you are on theirs. Find them under Online.`], [{ id: "ok", label: "OK", primary: true }], { className: "online-note" }), () => {});
  });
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
  /** The friend table on screen, if any: its game is the one shared, not the solo one. */
  let sitting: { readonly session: TableSession; readonly frame: () => Frame | null } | null = null;
  let onWatchers: (() => void) | null = null;
  /** The sheet's line about everyone's cards at this table, while the sheet is open. */
  let onOpenSaid: (() => void) | null = null;

  /**
   * Whether the solo game has been dealt. A page opened on a table or watch link goes straight there, and
   * the match the game holds meanwhile is one nobody has seen: it must not go out to watchers as a game.
   */
  let soloStarted = readOnlineLink() === null;
  const soloNames = () => [currentAccount()?.name ?? localName(), SEAT_NAMES[1]!, "Partner", SEAT_NAMES[3]!];
  /** What watchers are told a match apart by: made up, since its seed must never leave this browser. */
  let openId = { seed: -1, id: "" };
  const shareHand = (match: MatchState, names: readonly string[], me: Seat, since: number): void => {
    if (openId.seed !== match.seed) openId = { seed: match.seed, id: newMatchId() };
    share!.setIdle(false);
    const n = newestToShow(match, since);
    if (n !== null) share!.pushHand(packHand(match, n, openId.id, names, me));
  };
  const shareSolo = (match: MatchState): void => {
    if (!share) return;
    if (live.view === "mine") return share.push(frameOfMatch(match, soloNames()));
    const open = ctx.openSolo();
    if (open && open !== "seen") shareHand(open, soloNames(), 0, 1);
    else share.setIdle(true);
  };
  /** At a friends' table: this seat's position. (Finished hands with everyone's cards come from the server, to the host: onShown below.) */
  const shareTable = (frame: Frame | null): void => {
    if (!share || !sitting) return;
    if (live.view === "mine") {
      if (frame) share.push(frame);
      return;
    }
    if (!sitting.session.openAsked.on) share.setIdle(true);
  };
  /** Puts where things stand in front of the watchers: sharing has just begun, or what they see has changed. */
  const shareNow = (): void => {
    if (sitting) {
      // The table is asked before anything of the other players is shown (server/run.ts).
      sitting.session.setOpen(live.on && live.view === "open");
      return shareTable(sitting.frame());
    }
    const match = soloStarted ? ctx.soloMatch() : null;
    // Shared from the home page: watchers wait for the game that is played, and aren't shown the one behind it.
    if (match && !(live.view === "mine" && ctx.soloIdle())) shareSolo(match);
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
    const asking = live.view === "open" && sitting?.session.isHost ? sitting.session.openAsked : undefined;
    const quiet = asking && !asking.on ? (asking.refused.length > 0 ? "Cards not shown" : "Asking the table") : null;
    liveText.textContent = quiet ? quiet : names.length === 0 ? "Sharing live" : liveOpen ? `${list} watching` : names.length === 1 && names[0] ? `${names[0]} watching` : `${names.length} watching`;
    liveChip.classList.toggle("open", liveOpen);
    liveChip.setAttribute("aria-expanded", String(liveOpen));
    liveChip.title = names.length === 0 ? "Nobody is watching yet. Turn sharing off in the Online sheet." : `${list} watching${live.view === "open" ? ", one hand behind, with everyone's cards" : " from your seat"}. Turn sharing off in the Online sheet.`;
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
    if (!live.on) {
      sitting?.session.setOpen(false);
      return;
    }
    window.clearTimeout(liveRetry);
    try {
      share = new LiveShare(live.token, live.delay, live.view);
    } catch {
      // Switched off and straight back on: the channel just left is still closing. Once it has, try again.
      liveRetry = window.setTimeout(applyLive, 600);
      return;
    }
    share.onWatchers = () => {
      showWatchers();
      onWatchers?.();
      sitting?.session.setWatching(share?.watchers.length ?? 0);
    };
    shareNow();
  };
  if (live.on) applyLive();

  /** The controls for sharing: on or off, what watchers see, how far behind they are, and the link. */
  function liveControls(): HTMLDivElement {
    const box = el("div", "online-section");
    const toggle = el("label", "setting toggle");
    const text = el("span", "setting-text");
    text.append(el("span", "setting-name", "Share live"), el("span", "setting-hint", "Anyone with your link can watch. You choose what they see."));
    const input = el("input");
    input.type = "checkbox";
    input.checked = live.on;
    toggle.append(text, input);
    const more = el("div", "online-live-more");
    const count = el("div", "setting-hint");
    count.setAttribute("role", "status");
    const render = () => {
      const session = sitting?.session ?? null;
      const guest = session !== null && !session.isHost;
      const view = segmented<LiveView>("Watchers see", ["mine", "open"], (v) => (v === "mine" ? "Your cards" : "Everyone's cards, one hand behind"), () => live.view, (v) => {
        if (v === live.view) return;
        live = { ...live, view: v };
        saveLiveSettings(live);
        share?.setView(v);
        shareNow();
        showWatchers();
        render();
        more.querySelector<HTMLElement>(`[data-key="Watchers see:${v}"]`)?.focus();
      });
      view.classList.add("online-live-view");
      if (guest) {
        const all = view.querySelector<HTMLButtonElement>('[data-key="Watchers see:open"]')!;
        all.disabled = true;
        all.setAttribute("aria-pressed", "false");
      }
      view.append(
        el(
          "div",
          "setting-hint",
          guest
            ? `Only the host can show everyone's cards.${live.view === "open" ? " Nothing of this table is sent until you pick Your cards." : " Watchers see your cards, and nobody else's."}`
            : live.view === "mine"
              ? "They watch from your seat and see your cards, and nobody else's."
              : "All four hands, face up. A hand is sent only once it is over, so nobody watching can tip anyone off.",
        ),
      );
      const table = el("div", "online-open-said");
      const sayOpen = () => {
        const hosting = session?.isHost ? session : null;
        const line = (text: string) => el("div", "setting-hint", text);
        if (!live.on || live.view !== "open" || guest) return table.replaceChildren();
        if (!hosting) return table.replaceChildren(...(ctx.openSolo() !== "seen" ? [] : [line("The cards of this game have been played before, so none of it is shown this way. Your next new game will be.")]));
        const { refused, unanswered, on } = hosting.openAsked;
        if (refused.length > 0) {
          const again = el("button", "link-btn", "Ask again");
          again.type = "button";
          again.addEventListener("click", () => hosting.setOpen(true, true));
          table.replaceChildren(line(`${watcherList(refused)} said no, so nothing of this table is shown.`), again);
        } else if (!on) table.replaceChildren(line(`These are the others' cards too, so they are asked first. Waiting for ${watcherList(unanswered)}. Nothing is shown until everyone has said yes.`));
        else table.replaceChildren(...(hosting.seats.length > 1 ? [line("Everyone at the table has said yes. They see that it is on, and any of them can stop it.")] : []));
      };
      onOpenSaid = sayOpen;
      sayOpen();
      // Switched off, only the choice is there: made first, nothing goes out the other way for a moment.
      if (!live.on) return more.replaceChildren(view);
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
      more.replaceChildren(linkRow(watchUrl(live.token), "Link to watch this game"), view, table, ...(live.view === "mine" ? [delay] : []), count, fresh);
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
      let asked: Friend | null = null;
      body.append(accountSection(), friendsSection(body), friendsBox(linkRow, (friend) => {
        asked = friend;
        choosePanel(body, "create");
      }));
      if (ctx.soloMatch()) body.append(liveControls());
      const choice = await hud.showPanel("Online", [body], [{ id: "done", label: "Done", primary: true }], { escapeId: "done", className: "settings-panel online-panel" });
      onWatchers = onOpenSaid = null;
      const name = cleanName(body.querySelector<HTMLInputElement>('[data-role="name"]')?.value);
      if (choice === "create") {
        if (await hostTable(name, asked)) borrowed = true;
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

  async function hostTable(name: string | null, guest: Friend | null = null): Promise<boolean> {
    try {
      const account = await player(name);
      const row = await createTable(account.name, "strong");
      if (guest) await friends.invite(guest.id, row.id).catch(() => {});
      void countUse("friends");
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
      void countUse("friends");
      return await playTable(row, account);
    } catch (error) {
      await problem("Couldn't join that table", error);
      return false;
    }
  }

  // --- A friend table --------------------------------------------------------------------------

  /** The bar that stands in for the game's menu while a table or a watched game is on screen. */
  function tableBar(label: string, leaveLabel: string, onLeave: () => void, onShare: (() => void) | null): { set(text: string | null): void; low(on: boolean): void; remove(): void } {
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
      // With every hand face up the names and bids come up under the score: there the line goes above the bottom hand.
      low: (on) => {
        under.classList.toggle("low", on);
        document.body.classList.toggle("open-hands", on);
        // First in the page there, so that a dialog lies over it.
        if (on) hud.root.prepend(under);
        else hud.root.querySelector(".corner")?.append(under);
      },
      remove: () => {
        bar.remove();
        under.remove();
        document.body.classList.remove("online-live", "open-hands");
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
    describeTable(null);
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
  async function lobby(session: TableSession, chat: TableChat, handlers: { onLobby: () => void }, closed: () => boolean): Promise<"started" | "left"> {
    const body = el("div", "settings online-lobby");
    // The invitation never changes, so it is made once and left alone: the link can sit selected (after
    // Copy, say) while friends arrive and the seats under it are redrawn.
    const invite = el("div", "online-section");
    invite.append(
      el("div", "setting-hint", `Invite friends with this link or the code ${session.table.code}. No account needed.`),
      linkRow(`${location.origin}${location.pathname}#t=${session.table.code}`, "Link to this table"),
    );
    body.append(invite);
    const friendly = inviteBox(session.table.id, () => session.seats.map((s) => s.user_id));
    // These stay where they are while what is in them is drawn again: somebody may be writing in the chat between them.
    const seats = el("div", "online-seats");
    const talk = el("div", "online-section online-chat");
    const box = chatBox(chat, true);
    talk.append(el("div", "setting-name", "Chat"), box.node);
    const options = el("div", "online-section");
    const status = el("div", "setting-hint online-status");
    status.setAttribute("role", "status");
    body.append(seats, talk, friendly.node, options, status);
    let drawn = "";
    const render = () => {
      const t = session.table;
      const names = session.names;
      // The table's rows are read again every few seconds; only a real change redraws the lobby (and then
      // whichever button had the focus keeps it).
      const now = JSON.stringify([t.code, t.host_id, t.bot_level, t.turn_seconds, t.same_cards, session.seats, [...session.present].sort()]);
      if (now === drawn) return;
      drawn = now;
      const focused = body.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.key : undefined;

      // The table as it will be dealt: the player nearest, their partner across from them.
      const { around, teams } = chairsFor(session.seats, session.account.id, t.host_id, session.present, names);
      const table = el("div", "online-table");
      around.forEach(({ seat, name, role, note, move, taken, remove }, place) => {
        const chair = el(move ? "button" : "div", `online-seat at-${["me", "left", "partner", "right"][place]}${taken ? " taken" : ""}`);
        if (role) chair.append(el("span", "online-seat-role", role));
        chair.append(el("span", "online-seat-name", name));
        if (note && !move) chair.append(el("span", "online-seat-hint", note));
        if (move) {
          (chair as HTMLButtonElement).type = "button";
          chair.dataset.key = `seat:${seat}`;
          chair.append(el("span", "online-seat-move", move));
          chair.addEventListener("click", () => void session.sit(seat).catch((error: unknown) => (status.textContent = errorText(error))));
        }
        if (remove) {
          const free = removeButton(remove, "online-seat-remove", () => session.remove(remove.user, remove.away), (text) => (status.textContent = text));
          free.dataset.key = `remove:${remove.user}`;
          chair.append(free);
        }
        table.append(chair);
      });
      table.setAttribute("role", "group");
      table.setAttribute("aria-label", teams);
      seats.replaceChildren(table);
      status.textContent = "";
      // Nobody to talk to but bots: no chat, unless something has been said already.
      talk.hidden = session.seats.length < 2 && chat.log.lines.length === 0;
      options.replaceChildren();
      if (t.same_cards !== null) options.append(segmented<string>("Cards", ["New cards", "Same as last game"], (c) => c, () => (session.table.same_cards ? "Same as last game" : "New cards"), (c) => void session.setSameCards(c !== "New cards").catch(() => {})));
      if (session.isHost) {
        options.append(
          segmented<BotLevel>("Bots in the empty seats", Object.keys(BOT_LEVELS) as BotLevel[], (l) => LEVEL_LABELS[l], () => session.table.bot_level, (l) => void session.setOptions(l, session.table.turn_seconds).catch(() => {})),
          segmented<number>("Time for a move", TURN_TIMES, (s) => (s === 0 ? "No limit" : `${s}s`), () => session.table.turn_seconds, (s) => void session.setOptions(session.table.bot_level, s).catch(() => {})),
          el("div", "setting-hint", "If anyone drops out, a bot covers for them."),
        );
      } else {
        const host = session.seats.find((s) => s.user_id === t.host_id)?.name ?? "the host";
        options.append(el("div", "setting-hint", `${LEVEL_LABELS[t.bot_level]} bots · ${t.turn_seconds ? `${t.turn_seconds}s a move` : "no time limit"} · waiting for ${host} to deal`));
      }
      friendly.refresh();
      if (focused) [...body.querySelectorAll<HTMLElement>("[data-key]")].find((node) => node.dataset.key === focused && !node.hasAttribute("disabled"))?.focus();
    };
    const heard = chat.onChange(() => (talk.hidden = session.seats.length < 2 && chat.log.lines.length === 0));
    handlers.onLobby = () => {
      // (The dialog goes, and the field with it: whoever is writing goes on in the next one, see chatBox.)
      const turnTo = (id: string) => {
        chat.writing = box.writing();
        choosePanel(body, id);
      };
      if (session.table.status !== "lobby") return turnTo("started");
      render();
      // The table has become this player's (its host left, or was themself in another browser): theirs are the host's buttons now.
      if (session.isHost !== asHost) turnTo("again");
    };
    render();
    let asHost = session.isHost;
    try {
      for (;;) {
        asHost = session.isHost;
        const buttons = asHost
          ? [
              { id: "deal", label: "Deal the cards", primary: true },
              { id: "left", label: "Close table" },
            ]
          : [{ id: "left", label: "Leave table" }];
        const choice = await hud.showPanel(`Table ${session.table.code}`, [body], buttons, { className: "settings-panel online-panel" });
        if (choice === "left") return "left";
        // (Closed: there is nothing to sit at any more, and the caller says so.)
        if (choice === "started" || choice === "closed") return "started";
        if (choice === "deal") {
          try {
            await session.begin();
            return "started";
          } catch (error) {
            await problem("Couldn't start the game", error);
            if (closed()) return "started";
          }
        }
      }
    } finally {
      heard();
      box.stop();
    }
  }

  /** Sits at a table until the match is over or the player leaves. Resolves true: the table was taken over. `same`: this player asked for the last game's cards again. */
  async function playTable(row: TableRow, account: Account): Promise<boolean> {
    // From the lobby to the last result: what is said at the table goes on through all of it.
    const chat = new TableChat(row.id, account.id, account.name);
    try {
      return await playGame(row, account, chat);
    } finally {
      chat.stop();
    }
  }

  async function playGame(row: TableRow, account: Account, chat: TableChat, same = false): Promise<boolean> {
    ctx.takeTable();
    clearTable();
    history.replaceState(null, "", `${location.pathname}${location.search}#t=${row.code}`);
    const handlers = {
      onLobby: () => {},
      onFrame: (_frame: Frame) => {},
      onNotice: (_text: string | null) => {},
      onOpen: () => {},
      onClosed: () => {},
    };
    let closed = false;
    const session = new TableSession(row, account, {
      onLobby: () => handlers.onLobby(),
      onFrame: (frame) => handlers.onFrame(frame),
      onNotice: (text) => handlers.onNotice(text),
      onOpen: () => handlers.onOpen(),
      onShown: (hand) => {
        if (!share || live.view !== "open") return;
        share.setIdle(false);
        share.pushHand(hand);
      },
      onClosed: () => {
        closed = true;
        handlers.onClosed();
      },
    });
    let left = false;
    let again = false;
    let sameNext = false;
    try {
      // The frames that arrive before the table is drawn are kept for it.
      const early: Frame[] = [];
      handlers.onFrame = (frame) => early.push(frame);
      handlers.onClosed = () => hud.answerPanel("closed");
      await session.start();
      if (!closed) chat.start();
      if (same && !closed) await session.setSameCards(true).catch(() => {});
      if (!closed && session.table.status === "lobby") left = (await holdingTable(() => lobby(session, chat, handlers, () => closed))) === "left";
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
            turnSeconds: () => session.table.turn_seconds,
          });
          const confirmLeave = async () => {
            view.cover();
            const choice = await hud.showPanel(
              "Leave the table?",
              ["A bot takes your seat, and the game goes on. You can come back with the same link while it does."],
              [
                { id: "stay", label: "Keep playing", primary: true },
                { id: "leave", label: "Leave" },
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
            onWatchers = onOpenSaid = null;
            view.resume();
          };
          const bar = tableBar(`Table ${session.table.code}`, "Leave", () => void confirmLeave(), () => void shareSheet());
          sitting = { session, frame: () => view.current };
          const cards = openCards(session);
          const dock = chatDock(hud, chat, session);
          handlers.onLobby = () => dock.refresh();
          handlers.onOpen = () => {
            cards.show();
            if (session.isHost) shareTable(view.current);
            showWatchers();
            onOpenSaid?.();
          };
          if (live.on) shareNow();
          session.setWatching(share?.watchers.length ?? 0);
          handlers.onOpen();
          // Until the first position arrives (a moment, or the host's next move for someone joining mid-hand).
          const SITTING = "Taking your seat…";
          hud.setNote(SITTING);
          let mine = false;
          handlers.onFrame = (frame) => {
            hud.clearNote(SITTING);
            view.push(frame);
            shareTable(frame);
            const now = frame.view.turn === 0 && frame.view.phase !== "done";
            if (now && !mine) dock.asked();
            mine = now;
          };
          handlers.onNotice = (text) => bar.set(text);
          handlers.onClosed = () => done();
          for (const frame of early) handlers.onFrame(frame);
          const finish = done;
          let ended = false;
          done = () => {
            if (ended) return;
            ended = true;
            sitting = null;
            handlers.onOpen = () => {};
            handlers.onLobby = () => {};
            cards.remove();
            dock.remove();
            showWatchers();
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
      if (closed && !match && !left) await noLongerHere();
      if (match && !left) {
        // The result, the review and the replay call the seats by the names of who sat in them.
        const at = (turn: number) => session.names[((session.seat + turn) % 4) as Seat]!;
        const title = match.winner === 0 ? "You win!" : `${at(1)} & ${at(3)} win`;
        const restore = nameSeats(at(1), at(2), at(3));
        const next = nextGame(session);
        let talk: ChatBox | null = null;
        try {
          const mates = askTablemates(session.seats.map((s) => ({ id: s.user_id, name: s.name })));
          const foot = el("div", "after-table");
          // Somebody to say "good game" to.
          if (session.seats.length > 1) talk = chatBox(chat, true);
          foot.append(next.line, ...(talk ? [talk.node] : []), ...(mates ? [mates] : []));
          const choice = await ctx.finished(match, session.table.bot_level, title, session.covered, foot);
          again = choice !== null;
          sameNext = choice === "same";
        } finally {
          next.stop();
          talk?.stop();
          restore();
        }
        syncSoon();
        // Their chair is free for whoever comes next, and if they were the host, the next player is.
        if (!again) void leaveSeat(row.id).catch(() => {});
      } else if (!left && !closed && session.table.status === "lobby") {
        // The host was off to the next game before the end of this one had arrived here.
        again = true;
      }
    }
    if (!again) return true;
    try {
      const table = await sameTable(session, chat);
      if (table) return await playGame(table, account, chat, sameNext);
    } catch (error) {
      await problem("Couldn't set up another game", error);
    }
    void leaveSeat(row.id).catch(() => {});
    return true;
  }

  /** Said to somebody whose table or chair is gone. (Which of the two can't be told: either way they can read nothing of it any more.) */
  const noLongerHere = () => hud.showPanel("You're no longer at this table", ["The host has closed the table or freed your seat, or you sat down again in another browser."], [{ id: "ok", label: "OK", primary: true }], { className: "online-note" });

  const hostName = (session: TableSession, first = false): string => session.seats.find((s) => s.user_id === session.table.host_id)?.name ?? (first ? "The host" : "the host");

  /** The table is gone, or has nobody to deal at it: there is no other game to come. */
  const deserted = (table: TableRow | null, seats: readonly SeatRow[]): boolean => !table || !seats.some((s) => s.user_id === table.host_id);

  /** What a table whose game this player has finished is at now. (For a moment after the last card it still says "playing".) */
  const nowAt = (table: TableRow): TableRow["status"] => (table.status === "playing" && table.state?.final ? "done" : table.status);

  /** The line on the result screen about another game at the same table; for a guest it says when the host is ready. */
  function nextGame(session: TableSession): { readonly line: HTMLElement; stop(): void } {
    const line = el("p", "again-line", session.isHost ? "Play again keeps this table: same friends, same seats." : `Play again keeps your seat at ${hostName(session)}'s table.`);
    line.setAttribute("role", "status");
    if (session.isHost) return { line, stop: () => {} };
    let stopped = false;
    let timer = 0;
    const look = async () => {
      try {
        const [table, seats] = await Promise.all([fetchTable(session.table.id), fetchSeats(session.table.id)]);
        if (stopped) return;
        const gone = deserted(table, seats);
        const mine = !gone && table!.host_id === session.account.id;
        // (A table that can't be read: it is closed, or this player has been taken off it.)
        const said = !table ? "You're no longer at this table." : mine ? "The host has left, so the table is yours. Play again keeps it: same friends, same seats." : gone ? `${hostName(session, true)} has left the table.` : nowAt(table!) === "lobby" ? `${hostName(session, true)} is ready for another game.` : nowAt(table!) === "playing" ? "The next game has started. A bot is playing for you until you join." : null;
        if (said && line.textContent !== said) line.textContent = said;
        line.classList.toggle("ready", said !== null && !gone);
        if (gone) return;
      } catch {
        // Offline for a moment: looked at again below.
      }
      if (!stopped) timer = window.setTimeout(() => void look(), 4000);
    };
    void look();
    return {
      line,
      stop: () => {
        stopped = true;
        window.clearTimeout(timer);
      },
    };
  }

  /** The same table ready for its next game: the host sets it up, everyone else waits for that. Null: there won't be one, or they left. */
  async function sameTable(session: TableSession, chat: TableChat): Promise<TableRow | null> {
    const id = session.table.id;
    if (session.isHost) {
      hud.setNote("Setting up the table…");
      try {
        await reopenTable(id);
        return await fetchTable(id);
      } finally {
        hud.clearNote("Setting up the table…");
      }
    }
    let ready: TableRow | null = null;
    let timer = 0;
    let waiting = true;
    const look = async () => {
      try {
        const [table, seats] = await Promise.all([fetchTable(id), fetchSeats(id)]);
        if (!waiting) return;
        if (!table) return hud.answerPanel("out");
        if (deserted(table, seats)) return hud.answerPanel("gone");
        // The host has got up and this player has the table now.
        if (table!.host_id === session.account.id && nowAt(table!) === "done") {
          await reopenTable(id);
          ready = await fetchTable(id);
          return hud.answerPanel("ready");
        }
        if (nowAt(table!) !== "done") {
          ready = table;
          return hud.answerPanel("ready");
        }
      } catch {
        // Looked at again below.
      }
      if (waiting) timer = window.setTimeout(() => void look(), 2000);
    };
    const talk = chatBox(chat, true);
    const choice = await holdingTable(() => {
      const asked = hud.showPanel("Waiting for the next game", [`${hostName(session, true)} hasn't set up another game yet. It starts here as soon as they do.`, talk.node], [{ id: "leave", label: "Leave table" }], { className: "online-note online-waiting" });
      void look();
      return asked;
    });
    talk.stop();
    waiting = false;
    window.clearTimeout(timer);
    if (choice === "out") await noLongerHere();
    if (choice === "gone") await hud.showPanel("The table has closed", [`${hostName(session, true)} has left the table.`], [{ id: "ok", label: "OK", primary: true }], { className: "online-note" });
    return ready;
  }

  /**
   * For a player who isn't the host: being asked whether everyone's cards may be shown to people watching,
   * and, while they are, a label with how many are watching that also stops it. Neither is a dialog: a
   * hand may be in play, and the question waits beside it.
   */
  function openCards(session: TableSession): { show(): void; remove(): void } {
    const chip = el("button", "chip chip-btn online-live-chip online-open-chip");
    chip.type = "button";
    const card = el("div", "panel online-ask");
    card.setAttribute("role", "group");
    const text = el("p");
    text.setAttribute("role", "status");
    const buttons = el("div", "prompt-buttons");
    card.append(text, buttons);
    let open = false;
    const button = (label: string, kind: string, onClick: () => void) => {
      const b = el("button", `btn ${kind}`, label);
      b.type = "button";
      b.addEventListener("click", onClick);
      return b;
    };
    const show = () => {
      const notice = session.openNotice;
      const host = session.seats.find((s) => s.user_id === session.table.host_id)?.name ?? "The host";
      if (!notice?.on) chip.remove();
      else {
        chip.textContent = notice.watching === 0 ? "Cards shown after each hand" : `Cards shown after each hand · ${notice.watching}\u00a0watching`;
        chip.title = `${host} is sharing this table. People watching see everyone's cards once a hand is over.`;
        if (!chip.isConnected) hud.root.querySelector(".corner .chips")?.append(chip);
      }
      chip.setAttribute("aria-expanded", String(open));
      const asking = notice?.unanswered === true;
      if (!notice || (!asking && !open)) {
        open = false;
        card.remove();
        return;
      }
      const words = asking
        ? `${host} would like to let people watch this table with everyone's cards, yours too. A hand is shown only once it is over, never while it is played. Is that all right?`
        : `People watching see everyone's cards, yours too, once a hand is over. ${notice.watching === 0 ? "Nobody is watching now." : notice.watching === 1 ? "One person is watching." : `${notice.watching} people are watching.`}`;
      if (card.isConnected && text.textContent === words) return;
      text.textContent = words;
      card.setAttribute("aria-label", asking ? "The host is asking" : "Sharing with everyone's cards");
      const close = (yes: boolean | null) => {
        open = false;
        if (yes !== null) session.answerOpen(yes);
        show();
      };
      buttons.replaceChildren(
        ...(asking ? [button("Yes, that's fine", "primary", () => close(true)), button("No", "secondary", () => close(false))] : [button("Keep it on", "primary", () => close(null)), button("Stop showing cards", "secondary", () => close(false))]),
      );
      if (!card.isConnected) hud.root.append(card);
    };
    chip.addEventListener("click", () => {
      open = !open;
      show();
    });
    return {
      show,
      remove: () => {
        chip.remove();
        card.remove();
      },
    };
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
      /** What is on the table: the sharer's own seat, or finished hands with everyone's cards. Made when the first of either arrives. */
      let seat: LiveTable | null = null;
      let all: OpenTable | null = null;
      const seatView = (): LiveTable => {
        if (all) {
          all.dispose();
          all = null;
          bar.low(false);
          clearTable();
        }
        return (seat ??= new LiveTable(table, hud, {
          watching: true,
          onResultSeen: (frame) => {
            if (frame.winner !== null) over = true;
          },
        }));
      };
      const allView = (): OpenTable => {
        if (all) return all;
        if (seat) {
          seat.dispose();
          seat = null;
          over = false;
          clearTable();
        }
        bar.low(true);
        return (all = new OpenTable(table, hud, (hand) => bar.set(`Watching ${hand.names[0]} · one hand behind`)));
      };
      const bar = tableBar("Connecting…", "Stop watching", () => finish(), null);
      const stop = watchLive(token, {
        onFrame: (frame, delay) => {
          const view = seatView();
          hud.setNote("");
          bar.set(`Watching ${frame.names[0]}${delay ? ` · ${delay}s behind` : ""}`);
          view.push(frame);
        },
        onHand: (hand) => allView().push(hand),
        onWaiting: (reason, delay) => {
          if (reason === "open" || reason === "idle") {
            const view = allView();
            const idle = reason === "idle";
            if (!view.current) {
              bar.set(idle ? "Connected" : "Watching · one hand behind");
              hud.setNote(idle ? "Connected. Nothing of their present game is shown yet…" : WAITING_NOTE);
            }
            return;
          }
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
          if (!seat?.current && !all?.current) hud.setNote(text);
        },
      }, watcherName());
      const finish = () => {
        stop();
        bar.remove();
        hud.setNote("");
        seat?.dispose();
        all?.dispose();
        done();
      };
      const view = () => all ?? seat;
      return { relayout: () => (view()?.current ? view()!.relayout() : squareDeck()), cardClicked: (key) => view()?.cardClicked(key), toggleLastTrick: (show) => view()?.toggleLastTrick(show), pickByIndex: () => {}, leave: finish };
    });
    clearLinkFromAddress();
  }

  /**
   * Someone who followed a friend's link and has never given a name here is asked for one first, so the
   * table doesn't see them as "Player". Resolves with the name (null: none given), or "cancel".
   */
  async function askName(code: string): Promise<string | null | "cancel"> {
    await accountNamed().catch(() => {});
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
      if (link.kind === "friend") {
        clearLinkFromAddress();
        await startAuth().catch(() => {});
        const account = currentAccount();
        if (account && !account.guest) {
          try {
            const name = await friends.add(link.code);
            await hud.showPanel("New friend", [`${name} is on your friends list, and you are on theirs. Find them under Online.`], [{ id: "ok", label: "OK", primary: true }], { className: "online-note" });
          } catch (error) {
            await problem("Couldn't add that friend", error);
          }
          return;
        }
        const choice = await hud.showPanel("Add a friend", ["Someone wants to play euchre with you here. Sign in and you're on each other's friends lists: you see when the other is online, and can invite them with one tap."], [{ id: "google", label: "Continue with Google", primary: true }, { id: "no", label: "Not now" }], { className: "online-note" });
        if (choice !== "google") return;
        keepLink(link.code);
        const wrong = await signInWithGoogle();
        if (wrong) await problem("Couldn't sign in", wrong);
        return;
      }
      // The page opened on the link, so nothing of the solo game is under way: an empty table behind the question.
      ctx.takeTable();
      clearTable();
      const name = await holdingTable(() => askName(link.code));
      if (name === "cancel" || !(await joinByCode(link.code, name))) clearLinkFromAddress();
    },
    soloChanged(match) {
      soloStarted = true;
      if (!sitting) shareSolo(match);
    },
    syncSoon: () => syncSoon(),
  };
}
