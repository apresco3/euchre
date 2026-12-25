import { BOT_LEVELS, type BotLevel } from "../ai/search";
import { DEFAULT_LEVEL, isBotLevel } from "../game/save";
import { asksNotToTrack, countsOff, setCounts } from "../launch/counts";
import { askInstall, installWay } from "../launch/install";
import { type Hud, choosePanel, el } from "./hud";

declare const __ONLINE__: boolean;

/** Player preferences, kept in localStorage, and the sheet that edits them. */

export type AnimationSpeed = "slow" | "normal" | "fast" | "instant";

export interface Settings {
  speed: AnimationSpeed;
  /** Leave each finished trick on the table until you tap. */
  pauseAfterTrick: boolean;
  /** Play your last card of a hand for you. */
  autoPlayLast: boolean;
  /** A card you just played can be taken back for about a second (solo games only). On unless it says false. */
  takeBack?: boolean;
  sound: boolean;
  /** Clubs green, diamonds blue. */
  fourColor: boolean;
  /** Each seat's place from the dealer beside its name ("West S1"). On unless it says false. */
  seatNumbers?: boolean;
  /** Each of your moves is graded as you make it, and the grades are counted (game/feedback.ts). On unless it says false. */
  feedback?: boolean;
  /** How strong the bots are, from the next game dealt. */
  botLevel: BotLevel;
}

/** Multipliers for every animation and wait; smaller is faster. */
export const SPEED_FACTORS: Record<AnimationSpeed, number> = { slow: 1.5, normal: 1, fast: 0.55, instant: 0.12 };
const SPEED_LABELS: Record<AnimationSpeed, string> = { slow: "Slow", normal: "Normal", fast: "Fast", instant: "Instant" };

export const LEVEL_LABELS: Record<BotLevel, string> = { casual: "Casual", strong: "Strong", expert: "Expert" };
const LEVEL_HINTS: Record<BotLevel, string> = {
  casual: "Plays by feel: overrates aces and kings, calls on thin trump, plays half its cards by habit",
  strong: "A sound club player: bids carefully and reads the bidding, but doesn't count cards",
  expert: "Counts cards and reads every bid and play; the review's own standard",
};

const KEY = "euchre.settings";

export function defaultSettings(): Settings {
  const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  return { speed: calm ? "fast" : "normal", pauseAfterTrick: false, autoPlayLast: true, takeBack: true, sound: false, fourColor: false, seatNumbers: true, feedback: true, botLevel: DEFAULT_LEVEL };
}

export function loadSettings(): Settings {
  const settings = defaultSettings();
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Record<keyof Settings, unknown>>;
    if (isBotLevel(saved.botLevel)) settings.botLevel = saved.botLevel;
    if (typeof saved.speed === "string" && saved.speed in SPEED_FACTORS) settings.speed = saved.speed as AnimationSpeed;
    for (const key of ["pauseAfterTrick", "autoPlayLast", "takeBack", "sound", "fourColor", "seatNumbers", "feedback"] as const) {
      if (typeof saved[key] === "boolean") settings[key] = saved[key];
    }
  } catch {
    // Unreadable settings: use the defaults.
  }
  return settings;
}

/** Keeps the settings; also how settings synced from your account are put in place. */
export function saveSettings(settings: Settings): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(settings));
  } catch {
    // Storage unavailable: the choice lasts until the page closes.
  }
}

export interface SettingsContext {
  /** The level of the match under way, if there is one: it keeps that level whatever is picked here. */
  readonly matchLevel: BotLevel | null;
  /** Where the sheet was opened from, when that is a place to go back to ("Menu"): it gets a way back there, top left. */
  readonly backLabel?: string;
}

/**
 * Opens the settings sheet. Each change is saved and passed to `apply` at once.
 * Resolves when it closes: "back" if it was left by its way back to where it was opened from.
 * It holds settings and nothing else: the other sheets are in the header, or in the Menu on a phone.
 */
export async function openSettings(hud: Hud, settings: Settings, apply: (settings: Settings) => void, context: SettingsContext): Promise<"done" | "back"> {
  for (;;) {
    const picked = await settingsPanel(hud, settings, apply, context);
    try {
      // The two sheets that open from here come back here.
      if (picked === "install") {
        const way = installWay();
        if (way === "button") await askInstall();
        else if (way !== "installed") await (await import("../launch/installSheet")).openInstallHelp(hud, way, "Settings");
        continue;
      }
      if (__ONLINE__ && picked === "feedback") {
        if ((await (await import("../launch/feedbackSheet")).openFeedback({ screen: "settings", place: "Settings", backLabel: "Settings" })) === "back") continue;
        return "done";
      }
    } catch (error) {
      // Its files didn't download: the settings are still there.
      console.error(error);
      continue;
    }
    return picked === "back" ? "back" : "done";
  }
}

function settingsPanel(hud: Hud, settings: Settings, apply: (settings: Settings) => void, context: SettingsContext): Promise<string> {
  const changed = () => {
    saveSettings(settings);
    apply(settings);
  };
  const body = el("div", "settings");

  /** A row of buttons of which one is pressed. */
  const choice = <T extends string>(name: string, options: readonly T[], labels: Record<T, string>, get: () => T, set: (value: T) => void) => {
    const row = el("div", "setting stacked");
    row.append(el("div", "setting-name", name));
    const group = el("div", "segmented");
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", name);
    const buttons = options.map((option) => {
      const button = el("button", "segment", labels[option]);
      button.type = "button";
      button.addEventListener("click", () => {
        set(option);
        mark();
        changed();
      });
      group.append(button);
      return [option, button] as const;
    });
    const mark = () => buttons.forEach(([option, button]) => button.setAttribute("aria-pressed", String(option === get())));
    mark();
    row.append(group);
    body.append(row);
    return row;
  };

  const levelHint = el("div", "setting-hint");
  levelHint.setAttribute("aria-live", "polite");
  const describeLevel = () => {
    const held = context.matchLevel !== null && context.matchLevel !== settings.botLevel;
    levelHint.textContent = LEVEL_HINTS[settings.botLevel] + (held ? `. This game stays on ${LEVEL_LABELS[context.matchLevel!]}; the change starts with the next game.` : "");
  };
  choice("Bot difficulty", Object.keys(BOT_LEVELS) as BotLevel[], LEVEL_LABELS, () => settings.botLevel, (level) => {
    settings.botLevel = level;
    describeLevel();
  }).append(levelHint);
  describeLevel();

  choice("Animation speed", Object.keys(SPEED_FACTORS) as AnimationSpeed[], SPEED_LABELS, () => settings.speed, (speed) => (settings.speed = speed));

  const toggleRow = (name: string, hint: string, on: boolean, set: (on: boolean) => void): HTMLInputElement => {
    const row = el("label", "setting toggle");
    const text = el("span", "setting-text");
    text.append(el("span", "setting-name", name), el("span", "setting-hint", hint));
    const input = el("input");
    input.type = "checkbox";
    input.checked = on;
    input.addEventListener("change", () => set(input.checked));
    row.append(text, input);
    body.append(row);
    return input;
  };
  const toggle = (key: "pauseAfterTrick" | "autoPlayLast" | "takeBack" | "sound" | "fourColor" | "seatNumbers" | "feedback", name: string, hint: string) => {
    toggleRow(name, hint, settings[key] ?? true, (on) => {
      settings[key] = on;
      changed();
    });
  };
  toggle("feedback", "Feedback as you play", "Says how each move was once you've made it, and keeps count under the score");
  toggle("pauseAfterTrick", "Pause after each trick", "The trick stays on the table until you tap");
  toggle("autoPlayLast", "Auto-play your last card", "When it's the only card you have left");
  toggle("takeBack", "Take back a card", "For a second after you play it: tap it again, or press Backspace");
  toggle("fourColor", "Four-color deck", "Clubs green, diamonds blue");
  toggle("seatNumbers", "Seat numbers", "S1 sits left of the dealer and speaks first");
  toggle("sound", "Sounds and vibration", "Quiet card sounds; a short buzz with the big moments on a phone");

  /** A row with a button of its own, which closes the sheet with that id. */
  const action = (id: string, name: string, hint: string, label: string | null) => {
    const row = el("div", "setting");
    const text = el("span", "setting-text");
    text.append(el("span", "setting-name", name), el("span", "setting-hint", hint));
    row.append(text);
    if (label !== null) {
      const b = el("button", "btn secondary setting-action", label);
      b.type = "button";
      b.setAttribute("aria-label", `${label}: ${name}`);
      b.addEventListener("click", () => choosePanel(b, id));
      row.append(b);
    }
    body.append(row);
  };
  const way = installWay();
  action("install", "Add to Home Screen", way === "installed" ? "Done: it runs as an app here" : "Opens like an app, full screen, and works offline", way === "installed" ? null : way === "button" ? "Install" : "How");
  if (__ONLINE__) {
    // Nothing is counted where the browser asks for that, whatever the switch says; so it says off.
    const asked = asksNotToTrack();
    const counts = toggleRow("Count my visits", asked ? "Off: your browser asks sites not to track" : "Adds one to daily totals: visits, and which parts get used. Nothing about you", !asked && !countsOff(), setCounts);
    counts.disabled = asked;
    action("feedback", "Feedback", "Say what works and what doesn't", "Write");
  }
  const links = el("div", "setting setting-links");
  for (const [name, path] of [["Simpler version", "/simple"], ["Privacy", "/privacy"], ["Terms", "/terms"]] as const) {
    const a = el("a", "link-btn", name);
    a.href = path;
    links.append(a);
  }
  body.append(links);

  return hud.showPanel("Settings", [body], [{ id: "done", label: "Done", primary: true }], {
    escapeId: "done",
    closeId: "done",
    ...(context.backLabel ? { backId: "back", backLabel: context.backLabel } : {}),
    className: "settings-panel",
  });
}

/** Whether settings are kept here: bots were picked at the welcome, or something was set. */
export function settingsKept(): boolean {
  try {
    return localStorage.getItem(KEY) !== null;
  } catch {
    return false;
  }
}

/** Whether this browser has never had the game open: no welcome was shown and nothing of the game is stored. */
export function isFirstVisit(): boolean {
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i) ?? "";
      // What src/launch keeps (the days of visits) is not the game's: it is there after a look at the page.
      if (key.startsWith("euchre.") && !key.startsWith("euchre.launch.")) return false;
    }
    return true;
  } catch {
    return false;
  }
}
