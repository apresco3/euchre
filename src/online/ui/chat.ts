import "./chat.css";
import { toLocal } from "../protocol";
import type { Hud } from "../../ui/hud";
import { el } from "../../ui/hud";
import { playSound } from "../../ui/sound";
import type { TableChat } from "../chat";
import { type ChatLine, MAX_LINE } from "../chatLog";
import { errorText } from "../client";
import type { TableSession } from "../session";

/**
 * The chat on screen: one box with the lines, a few things to say with one tap, and a field (`chatBox`), which
 * stands in the lobby and under the result; and during a game a button in the corner that opens it beside the
 * table, with each new line shown for a moment under the name of whoever said it (`chatDock`).
 */

/** What people say at a card table, for a thumb. */
const QUICK = ["Nice hand", "Well played", "Good luck", "Oops!", "Thanks", "One sec", "Good game"];
/** How long a line stays under its speaker's name: longer for a longer one. */
const popMs = (text: string): number => 4500 + Math.min(4500, text.length * 45);

function button(label: string, cls: string, onClick: () => void): HTMLButtonElement {
  const b = el("button", cls, label);
  b.type = "button";
  b.addEventListener("click", onClick);
  return b;
}

/**
 * A button that takes somebody off the table. Someone who is there is asked about first (on the button itself:
 * it may be in a dialog already), since they can't come back; the chair of someone who is away is freed at once,
 * and they can. `say` has a line to say more in, which a screen reader reads out.
 */
export function removeButton(who: { readonly name: string; readonly away: boolean }, cls: string, remove: () => Promise<void>, say: (text: string) => void): HTMLButtonElement {
  let sure = who.away;
  let timer = 0;
  const draw = (asking: boolean): void => {
    b.textContent = who.away ? "Free seat" : asking ? "Remove for good?" : "Remove";
    b.setAttribute("aria-label", who.away ? `Free ${who.name}'s seat` : asking ? `Remove ${who.name} for good? Press again` : `Remove ${who.name} from the table`);
    b.classList.toggle("sure", asking);
  };
  const b = button("", cls, () => {
    window.clearTimeout(timer);
    if (!sure) {
      sure = true;
      draw(true);
      say(`Tap again to remove ${who.name}. They can't come back to this table.`);
      timer = window.setTimeout(() => {
        sure = false;
        draw(false);
        say("");
      }, 5000);
      return;
    }
    b.disabled = true;
    say("");
    remove().catch((error: unknown) => {
      b.disabled = false;
      say(errorText(error));
    });
  });
  draw(false);
  b.title = who.away ? "They are away. Their seat is freed, and they can come back to a free one." : "A bot takes their seat, and they can't come back to this table.";
  return b;
}

export interface ChatBox {
  readonly node: HTMLDivElement;
  /** The cursor into the field. */
  focus(): void;
  /** Whether something is half written, with the cursor in it. */
  writing(): boolean;
  stop(): void;
}

/** The lines, the quick words and the field. What is shown counts as read while the box can be seen. `inSheet`: it stands in a dialog. */
export function chatBox(chat: TableChat, inSheet = false): ChatBox {
  const node = el("div", `chat${inSheet ? " in-sheet" : ""}`);
  const log = el("div", "chat-log");
  log.setAttribute("role", "log");
  log.setAttribute("aria-label", "What has been said");
  log.tabIndex = 0;
  const status = el("div", "chat-status");
  status.setAttribute("role", "status");
  const form = el("form", "chat-form");
  const field = el("input", "online-input chat-field");
  field.type = "text";
  field.maxLength = MAX_LINE;
  field.placeholder = "Say something";
  field.setAttribute("aria-label", "Say something to the table");
  field.setAttribute("autocomplete", "off");
  field.setAttribute("enterkeyhint", "send");
  const send = el("button", "btn primary chat-send", "Send");
  send.type = "submit";
  form.append(field, send);
  field.value = chat.draft;
  field.addEventListener("input", () => (chat.draft = field.value));
  const say = async (text: string): Promise<void> => {
    status.textContent = "";
    const why = await chat.say(text);
    if (why) status.textContent = why;
  };
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const text = field.value;
    field.value = chat.draft = "";
    void say(text);
    // (The button took the focus: back to the field, so that a phone's keyboard stays up.)
    field.focus();
  });
  const quick = el("div", "chat-quick");
  quick.setAttribute("role", "group");
  quick.setAttribute("aria-label", "Say it with one tap");
  quick.append(...QUICK.map((words) => button(words, "chip chip-btn", () => void say(words))));
  // The keys of the game are not for what is typed here.
  node.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && inSheet && document.activeElement === field) {
      // In a dialog with one way out Escape would take it, and here that is leaving the table: it only leaves the field.
      e.stopPropagation();
      field.blur();
    } else if (e.key !== "Escape" && e.key !== "Tab") e.stopPropagation();
  });
  node.append(log, status, quick, form);

  const rows = new Map<number, HTMLElement>();
  const row = (line: ChatLine): HTMLElement => {
    const mine = line.user === chat.me;
    const r = el("div", `chat-line${mine ? " mine" : ""}${line.state ? ` ${line.state}` : ""}`);
    r.append(el("span", "chat-who", mine ? "You" : line.name), " ", el("span", "chat-text", line.text));
    // (Read out once it is there, and not twice.)
    if (line.state === "sending") r.setAttribute("aria-hidden", "true");
    if (line.state === "failed") r.append(button("Try again", "link-btn", () => void chat.retry(line.id).then((why) => (status.textContent = why ?? ""))));
    return r;
  };
  const shown = (): boolean => node.isConnected && node.getClientRects().length > 0 && document.visibilityState === "visible";
  /** Whether the newest line is in sight: then the next one is brought into it too, and a phone that is turned keeps it there. */
  let atEnd = true;
  log.addEventListener("scroll", () => (atEnd = log.scrollHeight - log.scrollTop - log.clientHeight < 40));
  const render = (): void => {
    const lines = chat.log.lines;
    const key = (l: ChatLine) => `${l.id}:${l.state ?? ""}`;
    const keep = new Set(lines.map((l) => l.id));
    for (const [id, r] of rows) {
      if (keep.has(id)) continue;
      r.remove();
      rows.delete(id);
    }
    let before: Element | null = log.firstElementChild;
    for (const line of lines) {
      let r = rows.get(line.id);
      if (!r || r.dataset.key !== key(line)) {
        const fresh = row(line);
        fresh.dataset.key = key(line);
        if (r) {
          if (before === r) before = fresh;
          r.replaceWith(fresh);
        } else {
          log.insertBefore(fresh, before);
          before = fresh;
        }
        rows.set(line.id, fresh);
        r = fresh;
      }
      if (before === r) before = r.nextElementSibling;
      else log.insertBefore(r, before);
    }
    node.classList.toggle("empty", lines.length === 0);
    if (atEnd || lines.at(-1)?.user === chat.me) log.scrollTop = log.scrollHeight;
    if (shown()) chat.look();
  };
  const stops = [chat.onChange(render)];
  const back = () => shown() && chat.look();
  document.addEventListener("visibilitychange", back);
  // (Put on the page after it was filled: the last line is then the one to see, and whoever was writing in the box before it goes on here.)
  const sizes = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => {
    if (!shown()) return;
    if (atEnd) log.scrollTop = log.scrollHeight;
    if (chat.writing) {
      chat.writing = false;
      field.focus({ preventScroll: true });
      field.setSelectionRange(field.value.length, field.value.length);
    }
    chat.look();
  });
  sizes?.observe(log);
  render();
  const writing = (): boolean => document.activeElement === field && field.value !== "";
  return {
    node,
    writing,
    focus: () => field.focus({ preventScroll: true }),
    stop: () => {
      if (writing()) chat.writing = true;
      for (const stop of stops) stop();
      document.removeEventListener("visibilitychange", back);
      sizes?.disconnect();
    },
  };
}

/** The speech bubble on the button. */
const ICON = '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 5.5h16a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-8.500L7 20.500v-4H4a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1z"/></svg>';

/** The chat during a game. `refresh` when somebody has sat down, got up or gone away; `asked` when the turn has come to this player. */
export function chatDock(hud: Hud, chat: TableChat, session: TableSession): { refresh(): void; asked(): void; remove(): void } {
  const dock = el("div", "chat-dock");
  const toggle = el("button", "skip-btn chat-btn");
  toggle.type = "button";
  const label = el("span", "", "Chat");
  const count = el("span", "chat-count");
  toggle.innerHTML = ICON;
  toggle.append(label, count);
  const panel = el("div", "panel chat-panel");
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", "Table chat");
  const pops = el("div", "chat-pops");
  pops.setAttribute("role", "status");
  pops.setAttribute("aria-atomic", "false");
  const box = chatBox(chat);
  const people = el("div", "chat-people");
  const said = el("div", "chat-status");
  said.setAttribute("role", "status");
  const head = el("div", "chat-head");
  // Who is here, to mute or (the host) remove: opened when it is wanted, so that on a phone the room goes to what is said.
  const players = button("Players", "link-btn", () => list(Boolean(people.hidden)));
  const list = (on: boolean): void => {
    people.hidden = !on;
    players.setAttribute("aria-expanded", String(on));
  };
  list(false);
  head.append(el("div", "chat-title", "Table chat"), players, button("Close", "link-btn", () => set(false)));
  panel.append(head, people, said, box.node);
  let open = false;
  const others = () => session.seats.filter((s) => s.user_id !== chat.me);

  const set = (on: boolean): void => {
    open = on;
    toggle.setAttribute("aria-expanded", String(on));
    dock.classList.toggle("open", on);
    if (on) {
      dock.append(panel);
      pops.replaceChildren();
      // On a phone the keyboard waits until it is asked for: most of what is said there is one tap.
      if (!window.matchMedia("(pointer: coarse)").matches) box.focus();
      chat.look();
    } else {
      const inside = panel.contains(document.activeElement);
      panel.remove();
      list(false);
      // (Under a dialog the button is out of sight, and the keys are the dialog's again.)
      if (inside) ((hud.modalOpen ? hud.root.querySelector<HTMLElement>(".overlay .prompt-buttons .primary") : null) ?? toggle).focus({ preventScroll: true });
    }
  };
  toggle.addEventListener("click", () => set(!open));
  panel.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    e.stopPropagation();
    set(false);
  });

  let drawn = "";
  const refresh = (): void => {
    const unread = chat.log.unread;
    // With only bots to talk to there is nothing to open, unless something has been said already.
    dock.hidden = others().length === 0 && chat.log.lines.length === 0;
    if (dock.hidden && open) set(false);
    count.textContent = unread > 0 ? String(Math.min(unread, 99)) : "";
    toggle.setAttribute("aria-label", unread > 0 ? `Chat, ${unread} new` : "Chat");
    const now = JSON.stringify([others().map((s) => [s.user_id, s.name, session.present.has(s.user_id), chat.log.isMuted(s.user_id)]), session.isHost]);
    if (now === drawn) return;
    drawn = now;
    people.replaceChildren(
      ...others().map((s) => {
        const row = el("div", "chat-person");
        const muted = chat.log.isMuted(s.user_id);
        const away = session.present.size > 0 && !session.present.has(s.user_id);
        const mute = button(muted ? "Unmute" : "Mute", "link-btn", () => chat.mute(s.user_id, !muted));
        mute.setAttribute("aria-label", `${muted ? "Unmute" : "Mute"} ${s.name}`);
        mute.title = muted ? "Show what they say again" : "Hide what they say, on this device only. They aren't told.";
        row.append(el("span", "chat-person-name", away ? `${s.name} (away)` : s.name), mute);
        if (session.isHost) row.append(removeButton({ name: s.name, away }, "link-btn chat-remove", () => session.remove(s.user_id, away), (text) => (said.textContent = text)));
        return row;
      }),
    );
  };

  /** A line under the name of whoever said it, over the backs of their cards at most, and never over the bid buttons; or, while a hand's result has the table, by itself at the top, with the name. */
  const pop = (line: ChatLine): void => {
    if (open || document.visibilityState !== "visible") return;
    playSound("said");
    const seat = session.seats.find((s) => s.user_id === line.user)?.seat;
    const place = seat === undefined ? null : toLocal(seat, session.seat);
    const up = hud.modalOpen;
    const name = place === null || up ? null : hud.seatBox(place);
    const p = el("div", "chat-pop");
    if (name) p.append(el("span", "seat-place-said", `${line.name}: `));
    p.append(el("span", "chat-pop-text", name ? line.text : `${line.name}: ${line.text}`));
    if (name && place !== null) p.dataset.place = String(place);
    // At the sides it stops short of the cards in the middle of the table.
    if (name && place !== 2) p.style.maxWidth = `${Math.round(Math.max(110, Math.min(230, dock.offsetWidth / 2 - 48)))}px`;
    if (up) p.style.maxWidth = `${Math.round(Math.min(440, dock.offsetWidth - 16))}px`;
    for (const old of pops.querySelectorAll<HTMLElement>(".chat-pop")) if (up || old.dataset.user === line.user) old.remove();
    p.dataset.user = line.user;
    pops.append(p);
    const room = dock.getBoundingClientRect();
    const scale = room.width > 0 ? room.width / dock.offsetWidth : 1;
    const [w, h] = [p.offsetWidth, p.offsetHeight];
    const [width, height] = [dock.offsetWidth, dock.offsetHeight];
    const at = name ? { x: (name.left + name.width / 2 - room.left) / scale, top: (name.top - room.top) / scale, bottom: (name.bottom - room.top) / scale } : { x: width / 2, top: 0, bottom: up ? 2 : 60 };
    const x = Math.max(8, Math.min(width - w - 8, at.x - w / 2));
    const asked = hud.askedBox();
    const hits = (y: number): boolean => asked !== null && x * scale + room.left < asked.right && (x + w) * scale + room.left > asked.left && y * scale + room.top < asked.bottom && (y + h) * scale + room.top > asked.top;
    const below = at.bottom + 6;
    const y = (below + h > height - 8 || hits(below)) && at.top - h - 6 > 4 ? at.top - h - 6 : below;
    p.style.left = `${Math.round(x)}px`;
    p.style.top = `${Math.round(y)}px`;
    window.setTimeout(() => p.remove(), popMs(line.text));
  };

  const stops = [chat.onChange(refresh), chat.onLine(pop)];
  dock.append(pops, toggle);
  hud.root.append(dock);
  document.body.classList.add("chatting");
  set(false);
  refresh();
  // Somebody was writing in the lobby when the cards were dealt.
  if (chat.writing && !dock.hidden) set(true);
  return {
    refresh,
    asked: () => {
      // On a phone held sideways the box lies over the bid buttons and some of the hand: it makes way, unless something is being written.
      const field = document.activeElement?.matches(".chat-field") === true;
      if (open && !field && !hud.root.classList.contains("name-above") && window.matchMedia("(max-height: 540px) and (pointer: coarse)").matches) set(false);
    },
    remove: () => {
      for (const stop of stops) stop();
      box.stop();
      dock.remove();
      document.body.classList.remove("chatting");
    },
  };
}
