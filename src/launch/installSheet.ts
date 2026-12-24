import "./install.css";
import { type Hud, el } from "../ui/hud";
import { menuIcon } from "../ui/menu";
import { ADD_ICON, SHARE_ICON } from "./installIcons";

declare const __ONLINE__: boolean;

function step(...content: (string | Node)[]): HTMLLIElement {
  const li = el("li");
  const text = el("span");
  text.append(...content);
  li.append(text);
  return li;
}

function icon(paths: string): HTMLSpanElement {
  const node = el("span", "install-icon");
  node.setAttribute("aria-hidden", "true");
  node.innerHTML = menuIcon(paths, 20);
  return node;
}

/** How to add the game to the Home Screen: in Safari on an iPhone or iPad step by step, elsewhere where to look. */
export async function openInstallHelp(hud: Hud, way: "ios" | "menu", backLabel?: string): Promise<void> {
  const body = el("div", "install-help");
  if (way === "ios") {
    const list = el("ol", "install-steps");
    // The icon stays on the line of the word before it.
    const screen = el("span", "install-keep");
    screen.append(el("strong", "", "Screen"), icon(ADD_ICON));
    list.append(
      step("Tap ", el("strong", "", "Share"), icon(SHARE_ICON), " in Safari's toolbar. If you don't see it, tap ••• first."),
      step("Scroll down and tap ", el("strong", "", "Add to Home "), screen),
      step("Tap ", el("strong", "", "Add"), "."),
    );
    body.append(list, el("p", "", "Don't see Add to Home Screen? The page may be open inside another app. Open it in Safari first."));
    body.append(el("p", "", `The app keeps games and stats of its own, apart from Safari's.${__ONLINE__ ? " To have yours in both, sign in under Online in each." : ""}`));
  } else {
    body.append(
      el("p", "", "Open your browser's menu and look for Install, Install app or Add to Home Screen."),
      el("p", "", "Not every browser has it. The game works the same in a tab, and without a connection once it has loaded."),
    );
  }
  await hud.showPanel("Add to Home Screen", [body], [{ id: "ok", label: "Done", primary: true }], { escapeId: "ok", closeId: "ok", ...(backLabel ? { backId: "back", backLabel } : {}), sheet: true, className: "install-panel" });
}
