import type { MatchState } from "../engine/match";
import { decodeMatch, encodeMatch } from "../engine/record";
import type { Hud } from "./hud";

/**
 * Game links. The whole match travels in the URL's #fragment, which browsers
 * never send to the server, so no game data is stored or logged anywhere.
 * Format: #g=<record>&n=<player name>
 */

const NAME_KEY = "euchre.playerName";
const MAX_NAME = 20;

export function cleanName(raw: string | null | undefined): string | null {
  const name = (raw ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_NAME);
  return name === "" ? null : name;
}

export function shareUrl(match: MatchState, name: string | null): string {
  const params = new URLSearchParams({ g: encodeMatch(match) });
  if (name) params.set("n", name);
  return `${location.origin}${location.pathname}#${params.toString()}`;
}

export type SharedLink = { ok: true; match: MatchState; name: string | null } | { ok: false };

/** The shared game in this page's URL, if there is one. */
export function readSharedLink(): SharedLink | null {
  const params = new URLSearchParams(location.hash.slice(1));
  const code = params.get("g");
  if (code === null) return null;
  try {
    return { ok: true, match: decodeMatch(code), name: cleanName(params.get("n")) };
  } catch {
    return { ok: false };
  }
}

/** Drops the shared game from the address bar once you move on to your own game. */
export function clearSharedLink(): void {
  if (location.hash) history.replaceState(null, "", location.pathname + location.search);
}

/** Asks for an optional name, then copies (or, on phones, shares) the link. */
export async function shareMatch(hud: Hud, match: MatchState): Promise<void> {
  const field = document.createElement("label");
  field.className = "share-field";
  const input = document.createElement("input");
  input.type = "text";
  input.maxLength = MAX_NAME;
  input.placeholder = "Your name (optional)";
  input.setAttribute("autocomplete", "nickname");
  input.value = localStorage.getItem(NAME_KEY) ?? "";
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") (input.closest(".panel")?.querySelector(".btn.primary") as HTMLButtonElement | null)?.click();
  });
  field.append(input);
  setTimeout(() => input.focus(), 0);

  const choice = await hud.showPanel(
    "Share this game",
    ["Anyone with the link can watch the replay, see the review, and play the same cards.", field],
    [
      { id: "share", label: "Get link", primary: true },
      { id: "back", label: "Back" },
    ],
    { escapeId: "back" },
  );
  if (choice !== "share") return;

  const name = cleanName(input.value);
  if (name) localStorage.setItem(NAME_KEY, name);
  else localStorage.removeItem(NAME_KEY);
  const url = shareUrl(match, name);

  // Phones get the system share sheet; elsewhere, copy to the clipboard.
  const touch = window.matchMedia("(pointer: coarse)").matches;
  if (touch && navigator.share) {
    try {
      await navigator.share({ title: "Euchre game", url });
      return;
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") return;
    }
  }
  let copied = false;
  try {
    await navigator.clipboard.writeText(url);
    copied = true;
  } catch {
    // Fall through: show the link to copy by hand.
  }
  const box = document.createElement("input");
  box.className = "share-link";
  box.readOnly = true;
  box.value = url;
  box.setAttribute("aria-label", "Link to this game");
  box.addEventListener("focus", () => box.select());
  // Where the clipboard is off limits (some embedded browsers), the link is there to copy by hand, with a button that tries again.
  const copy = document.createElement("button");
  copy.type = "button";
  copy.className = "btn secondary share-copy";
  copy.textContent = copied ? "Copy again" : "Copy";
  copy.addEventListener("click", async () => {
    box.focus();
    box.select();
    let ok = false;
    try {
      await navigator.clipboard.writeText(url);
      ok = true;
    } catch {
      try {
        ok = document.execCommand("copy");
      } catch {
        ok = false;
      }
    }
    copy.textContent = ok ? "Copied" : "Press ⌘C or Ctrl+C";
  });
  const row = document.createElement("div");
  row.className = "share-row";
  row.append(box, copy);
  if (!copied) setTimeout(() => box.select(), 0);
  await hud.showPanel(copied ? "Link copied" : "Copy this link", copied ? ["Paste it anywhere to send it.", row] : ["The link holds the whole game; nothing is stored online.", row], [
    { id: "ok", label: "Done", primary: true },
  ]);
}
