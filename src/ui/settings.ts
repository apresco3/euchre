import { type Hud, el } from "./hud";

/** Player preferences, kept in localStorage, and the sheet that edits them. */

export type AnimationSpeed = "slow" | "normal" | "fast" | "instant";

export interface Settings {
  speed: AnimationSpeed;
  /** Leave each finished trick on the table until you tap. */
  pauseAfterTrick: boolean;
  /** Play your last card of a hand for you. */
  autoPlayLast: boolean;
  sound: boolean;
  /** Clubs green, diamonds blue. */
  fourColor: boolean;
}

/** Multipliers for every animation and wait; smaller is faster. */
export const SPEED_FACTORS: Record<AnimationSpeed, number> = { slow: 1.5, normal: 1, fast: 0.55, instant: 0.12 };
const SPEED_LABELS: Record<AnimationSpeed, string> = { slow: "Slow", normal: "Normal", fast: "Fast", instant: "Instant" };

const KEY = "euchre.settings";

export function defaultSettings(): Settings {
  const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  return { speed: calm ? "fast" : "normal", pauseAfterTrick: false, autoPlayLast: true, sound: false, fourColor: false };
}

export function loadSettings(): Settings {
  const settings = defaultSettings();
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Record<keyof Settings, unknown>>;
    if (typeof saved.speed === "string" && saved.speed in SPEED_FACTORS) settings.speed = saved.speed as AnimationSpeed;
    for (const key of ["pauseAfterTrick", "autoPlayLast", "sound", "fourColor"] as const) {
      if (typeof saved[key] === "boolean") settings[key] = saved[key];
    }
  } catch {
    // Unreadable settings: use the defaults.
  }
  return settings;
}

function store(settings: Settings): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(settings));
  } catch {
    // Storage unavailable: the choice lasts until the page closes.
  }
}

/** Opens the settings sheet. Each change is saved and passed to `apply` at once; resolves when it closes. */
export async function openSettings(hud: Hud, settings: Settings, apply: (settings: Settings) => void): Promise<void> {
  const changed = () => {
    store(settings);
    apply(settings);
  };
  const body = el("div", "settings");

  const speedRow = el("div", "setting");
  speedRow.append(el("div", "setting-name", "Animation speed"));
  const group = el("div", "segmented");
  group.setAttribute("role", "group");
  group.setAttribute("aria-label", "Animation speed");
  const speedButtons = (Object.keys(SPEED_FACTORS) as AnimationSpeed[]).map((speed) => {
    const button = el("button", "segment", SPEED_LABELS[speed]);
    button.type = "button";
    button.addEventListener("click", () => {
      settings.speed = speed;
      mark();
      changed();
    });
    group.append(button);
    return [speed, button] as const;
  });
  const mark = () => speedButtons.forEach(([speed, button]) => button.setAttribute("aria-pressed", String(speed === settings.speed)));
  mark();
  speedRow.append(group);
  body.append(speedRow);

  const toggle = (key: "pauseAfterTrick" | "autoPlayLast" | "sound" | "fourColor", name: string, hint: string) => {
    const row = el("label", "setting toggle");
    const text = el("span", "setting-text");
    text.append(el("span", "setting-name", name), el("span", "setting-hint", hint));
    const input = el("input");
    input.type = "checkbox";
    input.checked = settings[key];
    input.addEventListener("change", () => {
      settings[key] = input.checked;
      changed();
    });
    row.append(text, input);
    body.append(row);
  };
  toggle("pauseAfterTrick", "Pause after each trick", "The trick stays on the table until you tap");
  toggle("autoPlayLast", "Auto-play your last card", "When it's the only card you have left");
  toggle("fourColor", "Four-color deck", "Clubs green, diamonds blue");
  toggle("sound", "Sounds", "Quiet card sounds");

  await hud.showPanel("Settings", [body], [{ id: "done", label: "Done", primary: true }], { escapeId: "done", className: "settings-panel" });
}
