import type { BotLevel } from "../ai/search";
import type { MatchState } from "../engine/match";
import type { Hud } from "./hud";
import { MAX_NAME, NAME_KEY, cleanName, shareUrl } from "./share";

/** The Share dialog. Kept apart from share.ts (which every visit needs, to read a game link) so it is only fetched when used. */

/** Asks for an optional name, then copies (or, on phones, shares) the link. */
export async function shareMatch(hud: Hud, match: MatchState, level?: BotLevel): Promise<void> {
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
    // Cancel on the left, the way forward on the right in gold; on a phone the dialog sits above the keyboard's edge.
    [
      { id: "back", label: "Cancel" },
      { id: "share", label: "Get link", primary: true },
    ],
    { escapeId: "back", sheet: true },
  );
  if (choice !== "share") return;

  const name = cleanName(input.value);
  if (name) localStorage.setItem(NAME_KEY, name);
  else localStorage.removeItem(NAME_KEY);
  const url = shareUrl(match, name, level);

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
