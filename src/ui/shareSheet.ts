import type { BotLevel } from "../ai/search";
import type { MatchState } from "../engine/match";
import type { GameReview } from "../analysis/analyze";
import type { Hud } from "./hud";
import { MAX_NAME, NAME_KEY, cleanName, shareUrl } from "./share";

/** The Share dialog. Kept apart from share.ts (which every visit needs, to read a game link) so it is only fetched when used. */

/** Asks for an optional name, then copies (or, on phones, shares) the link. */
export async function shareMatch(hud: Hud, match: MatchState, level?: BotLevel, file: { readonly review?: GameReview | null; readonly players?: readonly [string, string, string, string] | undefined } = {}): Promise<void> {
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
  if (!file.players) setTimeout(() => input.focus(), 0);

  const choice = await hud.showPanel(
    "Share this game",
    [match.outside ? "Anyone with the link can watch the replay and see the review." : "Anyone with the link can watch the replay, see the review, and play the same cards.", ...(file.players ? [] : [field])],
    // Cancel on the left, the way forward on the right in gold; on a phone the dialog sits above the keyboard's edge.
    [
      { id: "back", label: "Cancel" },
      { id: "share", label: "Get link", primary: true },
      { id: "file", label: "Save as a file for other euchre apps (.egn)", minor: true },
    ],
    { escapeId: "back", sheet: true },
  );
  if (choice !== "share" && choice !== "file") return;

  // Somebody else's game goes by the name it came with; yours is not touched.
  const name = file.players ? cleanName(file.players[0]) : cleanName(input.value);
  if (file.players) {
    // Nothing to remember.
  } else if (name) localStorage.setItem(NAME_KEY, name);
  else localStorage.removeItem(NAME_KEY);
  if (choice === "file") return saveFile(match, file.players ?? [name ?? "Player", "West", "North", "East"], file.review ?? null);
  const url = shareUrl(match, name, match.outside ? undefined : level);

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

/** The game as an .egn file (src/egn), its review's grades along with it: handed to the system on a phone, saved elsewhere. */
async function saveFile(match: MatchState, players: readonly [string, string, string, string], review: GameReview | null): Promise<void> {
  const { writeEgn } = await import("../egn/write");
  const text = writeEgn(match, { players, review });
  const file = new File([text], `euchre-${match.scores[0]}-${match.scores[1]}.egn`, { type: "application/json" });
  if (window.matchMedia("(pointer: coarse)").matches && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      return;
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") return;
    }
  }
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = file.name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
