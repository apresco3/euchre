import type { Hud } from "../../ui/hud";
import { currentAccount, onAccount } from "../auth";
import { type Friend, type Invite, friends, inOrder } from "../friends";

/** The friends list as it shows in the Online sheet and in a table's lobby, and an invitation as it comes in. */

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

const small = (label: string, onClick: (b: HTMLButtonElement) => void, className = "btn secondary friend-btn"): HTMLButtonElement => {
  const b = el("button", className, label);
  b.type = "button";
  b.addEventListener("click", () => onClick(b));
  return b;
};

const words = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const whereabouts = (f: Friend): string => (f.playing ? "At a table" : f.here ? "Online" : "Offline");

function row(name: string, note: string, on: boolean, ...buttons: HTMLElement[]): HTMLDivElement {
  const line = el("div", `friend-row${on ? " here" : ""}`);
  const who = el("div", "friend-who");
  who.append(el("span", "friend-name", name), el("span", "friend-note", note));
  const side = el("div", "friend-side");
  side.append(...buttons);
  line.append(who, side);
  return line;
}

/** "Friends" in the Online sheet. `invite` opens a table and asks this friend to it. */
export function friendsBox(linkRow: (url: string, label: string) => HTMLElement, invite: (friend: Friend) => void): HTMLDivElement {
  const box = el("div", "online-section friends");
  const status = el("div", "setting-hint online-status");
  status.setAttribute("role", "status");
  const list = el("div", "friend-list");
  const adding = el("div", "friend-add");
  let removing: string | null = null;
  const tell = (error: unknown) => (status.textContent = words(error));
  const render = () => {
    const account = currentAccount();
    if (!account || account.guest) {
      box.replaceChildren(el("div", "setting-name", "Friends"), el("div", "setting-hint", "Sign in to keep a friends list, see who is online and invite them with one tap."));
      return;
    }
    if (!list.isConnected) box.replaceChildren(el("div", "setting-name", "Friends"), list, adding, status);
    const { friends: all, asks } = friends.now;
    list.replaceChildren(
      ...asks.map((a) => row(a.name, "would like to be friends", true, small("Accept", () => void friends.answer(a.id, true).catch(tell), "btn primary friend-btn"), small("No", () => void friends.answer(a.id, false).catch(tell)))),
      ...inOrder(all).map((f) =>
        removing === f.id
          ? row(f.name, "Take them off your list?", false, small("Remove", () => void friends.remove(f.id).then(() => (removing = null), tell).then(render)), small("Keep", () => ((removing = null), render())))
          : row(f.name, whereabouts(f), f.here || f.playing, small("Invite", () => invite(f)), Object.assign(small("×", () => ((removing = f.id), render()), "btn friend-more"), { ariaLabel: `Remove ${f.name}`, title: "Remove" })),
      ),
    );
    if (all.length === 0 && asks.length === 0) list.append(el("div", "setting-hint", "Nobody here yet. Send a friend your link: when they open it, you're on each other's lists."));
    if (!adding.hasChildNodes()) {
      const add = small("Add a friend", async (b) => {
        b.disabled = true;
        try {
          const fresh = small("Make a new link", () => void friends.link(true).then(show, tell), "link-btn");
          fresh.title = "The old one stops working";
          const show = (url: string) => adding.replaceChildren(el("div", "setting-hint", "Send this to a friend. Anyone who opens it is added to your list, so don't post it in public."), linkRow(url, "Your friend link"), fresh);
          show(await friends.link());
        } catch (error) {
          b.disabled = false;
          tell(error);
        }
      }, "btn secondary online-wide");
      adding.append(add);
    }
  };
  render();
  follow(box, render);
  return box;
}

/** "Invite friends" in a table's lobby; `refresh` when somebody has sat down or got up. */
export function inviteBox(tableId: string, seated: () => readonly string[]): { readonly node: HTMLDivElement; readonly refresh: () => void } {
  const box = el("div", "online-section friends");
  const asked = new Set<string>();
  const status = el("div", "setting-hint online-status");
  status.setAttribute("role", "status");
  const render = () => {
    const free = inOrder(friends.now.friends).filter((f) => !seated().includes(f.id));
    box.hidden = free.length === 0;
    const list = el("div", "friend-list");
    list.append(
      ...free.map((f) => {
        const b = small(asked.has(f.id) ? "Invited" : "Invite", () => {
          b.disabled = true;
          void friends.invite(f.id, tableId).then(
            () => {
              asked.add(f.id);
              status.textContent = f.here || f.playing ? `${f.name} has been asked.` : `${f.name} isn't online. They'll see it if they open the game in the next 10 minutes; the link above works any time.`;
              render();
            },
            (error: unknown) => {
              b.disabled = false;
              status.textContent = words(error);
            },
          );
        });
        b.disabled = asked.has(f.id);
        return row(f.name, whereabouts(f), f.here || f.playing, b);
      }),
    );
    box.replaceChildren(el("div", "setting-name", "Invite friends"), list, status);
  };
  render();
  follow(box, render);
  return { node: box, refresh: render };
}

/** Keeps something on screen up to date with the list for as long as it is on the page. */
function follow(node: HTMLElement, render: () => void): void {
  const stops = [friends.watch(), friends.onChange(() => refresh()), onAccount(() => refresh())];
  let shown = false;
  const refresh = () => {
    if (node.isConnected) shown = true;
    else if (shown) return void stops.forEach((stop) => stop());
    render();
  };
  // (Taken off the page with no change to notice it by: looked at now and then.)
  const timer = window.setInterval(() => {
    if (node.isConnected) shown = true;
    else {
      stops.forEach((stop) => stop());
      window.clearInterval(timer);
    }
  }, 3000);
}

/** After a game: asks the people who were at the table (not guests, not friends already) to be friends. Null when there is nobody to ask. */
export function askTablemates(mates: readonly { readonly id: string; readonly name: string }[]): HTMLElement | null {
  const account = currentAccount();
  if (!account || account.guest) return null;
  const known = new Set(friends.now.friends.map((f) => f.id));
  const strangers = mates.filter((m) => m.id !== account.id && !known.has(m.id));
  if (strangers.length === 0) return null;
  const box = el("div", "friend-mates");
  for (const mate of strangers) {
    const b = small(`Add ${mate.name} as a friend`, () => {
      b.disabled = true;
      friends.ask(mate.id).then(
        () => (b.textContent = friends.now.friends.some((f) => f.id === mate.id) ? `${mate.name} is on your list` : `${mate.name} has been asked`),
        (error: unknown) => (b.textContent = words(error)),
      );
    }, "chip chip-btn");
    box.append(b);
  }
  return box;
}

/** Shows an invitation in the middle of the screen, over whatever is there (blurred meanwhile), until it is answered or has run out. `join` goes to the table. */
export function showInvites(hud: Hud, busy: () => string | null, join: (invite: Invite) => void): void {
  const cover = el("div", "friend-cover");
  const card = el("div", "panel result friend-invite");
  card.setAttribute("role", "dialog");
  card.setAttribute("aria-modal", "true");
  card.setAttribute("aria-label", "An invitation");
  const line = el("p");
  line.setAttribute("role", "status");
  const buttons = el("div", "prompt-buttons");
  card.append(el("h2", "", "Play with friends?"), line, buttons);
  cover.append(card);
  let before: Element | null = null;
  let since = 0;
  /** It can come up under a finger on its way to a card: taps in its first moment are not answers. */
  const soon = () => performance.now() - since < 500;
  const close = () => {
    cover.remove();
    if (before instanceof HTMLElement && before.isConnected) before.focus();
  };
  // The keys of the game under it are not for it, and Tab stays on the two buttons.
  cover.addEventListener("keydown", (e) => {
    e.stopPropagation();
    const all = [...buttons.querySelectorAll("button")];
    if (e.key === "Escape" && !soon()) all[1]?.click();
    if (e.key === "Tab") {
      e.preventDefault();
      all[document.activeElement === all[0] ? 1 : 0]?.focus();
    }
  });
  let shown = "";
  friends.onChange(({ invites }) => {
    const invite = invites.find((i) => i.code !== busy());
    const key = invite ? `${invite.id}:${invite.code}` : "";
    if (key === shown) return;
    shown = key;
    if (!invite) return close();
    line.textContent = `${invite.name} is asking you to their table.`;
    const away = () => {
      if (soon()) return;
      close();
      void friends.seen(invite.id).catch(() => {});
    };
    buttons.replaceChildren(
      small("Join", () => {
        if (soon()) return;
        close();
        void friends.seen(invite.id).catch(() => {}).then(() => join(invite));
      }, "btn primary"),
      small("Not now", away, "btn secondary"),
    );
    if (!cover.isConnected) before = document.activeElement;
    since = performance.now();
    hud.root.append(cover);
    buttons.querySelector("button")!.focus({ preventScroll: true });
  });
}
