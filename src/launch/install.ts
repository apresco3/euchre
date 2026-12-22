import { isIosSafari, runsInstalled } from "./device";

/**
 * Adding the game to the Home Screen: whether a browser can do it from a button (`beforeinstallprompt`),
 * or has to be told how (Safari on an iPhone or iPad), and whether the quiet tip on the home page is due.
 */

export const TIP_KEY = "euchre.launch.installTip";

/** Chromium's event: kept until the player asks for it. */
interface InstallPrompt extends Event {
  prompt(): Promise<unknown>;
  readonly userChoice: Promise<{ readonly outcome: "accepted" | "dismissed" }>;
}

let waiting: InstallPrompt | null = null;
let justInstalled = false;

export type InstallWay =
  /** It runs as an app already. */
  | "installed"
  /** The browser's own dialog can be opened. */
  | "button"
  /** Share, then Add to Home Screen. */
  | "ios"
  /** Whatever the browser's menu has. */
  | "menu";

/** Listens for the browser's offer. Call it as the page starts (the offer can come early); `changed` when the answer of installWay may have. */
export function watchInstall(changed: () => void): void {
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    waiting = e as InstallPrompt;
    changed();
  });
  window.addEventListener("appinstalled", () => {
    waiting = null;
    justInstalled = true;
    dismissTip();
    changed();
  });
}

export function installWay(): InstallWay {
  if (runsInstalled() || justInstalled) return "installed";
  if (waiting) return "button";
  return isIosSafari() ? "ios" : "menu";
}

/** Opens the browser's install dialog; resolves with whether the player said yes. The offer is good for one go. */
export async function askInstall(): Promise<boolean> {
  const offer = waiting;
  waiting = null;
  if (!offer) return false;
  try {
    await offer.prompt();
    return (await offer.userChoice).outcome === "accepted";
  } catch {
    return false;
  }
}

/** Whether the tip is due, and which: never on a first visit or before anything was played, once dismissed, or where there is nothing useful to say. */
export function tipFor(at: { readonly way: InstallWay; readonly firstVisit: boolean; readonly played: boolean; readonly dismissed: boolean }): "button" | "ios" | null {
  if (at.firstVisit || !at.played || at.dismissed) return null;
  return at.way === "button" || at.way === "ios" ? at.way : null;
}

export function tipDismissed(): boolean {
  try {
    return localStorage.getItem(TIP_KEY) !== null;
  } catch {
    // It couldn't be remembered: rather no tip than one that comes back every time.
    return true;
  }
}

export function dismissTip(): void {
  try {
    localStorage.setItem(TIP_KEY, "no");
  } catch {
    // Storage unavailable: tipDismissed says so.
  }
}
