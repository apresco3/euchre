/** What the launch parts (counts, feedback, the Home Screen tip) need to know about the browser they run in. */

export interface BrowserFacts {
  readonly userAgent: string;
  readonly maxTouchPoints: number;
}

const here = (): BrowserFacts => navigator;

export type BrowserFamily = "Chrome" | "Safari" | "Firefox" | "Edge" | "Samsung Internet" | "Opera" | "Other";

/** The browser's family and nothing finer: no version, no system, no device. */
export function browserFamily({ userAgent: ua }: BrowserFacts = here()): BrowserFamily {
  if (/\bEdg(e|A|iOS)?\//.test(ua)) return "Edge";
  if (/\b(OPR|OPT|OPX|Opera)\b/.test(ua)) return "Opera";
  if (/\bSamsungBrowser\//.test(ua)) return "Samsung Internet";
  if (/\b(Firefox|FxiOS)\//.test(ua)) return "Firefox";
  if (/\b(Chrome|CriOS|Chromium)\//.test(ua)) return "Chrome";
  if (/\bVersion\/.*\bSafari\//.test(ua)) return "Safari";
  return "Other";
}

/** Safari on an iPhone or iPad (an iPad calls itself a Mac; no Mac has a touch screen), and not a page inside another app. */
export function isIosSafari(facts: BrowserFacts = here()): boolean {
  const ios = /\b(iPhone|iPad|iPod)\b/.test(facts.userAgent) || (/\bMacintosh\b/.test(facts.userAgent) && facts.maxTouchPoints > 1);
  return ios && browserFamily(facts) === "Safari";
}

/** Whether the page runs as an app of its own, from the Home Screen or the dock. */
export function runsInstalled(): boolean {
  if ((navigator as Navigator & { standalone?: boolean }).standalone === true) return true;
  return ["standalone", "minimal-ui", "fullscreen"].some((mode) => window.matchMedia(`(display-mode: ${mode})`).matches);
}

/** The build, as the page says it (put in by vite.config.ts): "2026-12-22 4f8c5b6". */
export function appVersion(): string {
  return document.querySelector<HTMLMetaElement>('meta[name="app-version"]')?.content ?? "";
}
