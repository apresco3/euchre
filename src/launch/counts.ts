import { dayKey, dayNumber, dayOf } from "../puzzles/daily";
import { runsInstalled } from "./device";
import { type Backend, callLaunch, launchEnabled } from "./rpc";

/**
 * How many people try the game, and how many come back: a number that goes up by one, at most once a day
 * for each device and page. What is sent is the date, which page, whether it runs as an installed app, and
 * two ranges: days since the first visit here, and days used. The database adds it to a total and keeps
 * nothing else (supabase/migrations/20261222020000_launch.sql). The dates it is worked out from stay on
 * the device.
 *
 *   countVisit("main")     once the page is up and idle. Never throws, never makes anything wait.
 */

export type VisitPage = "main" | "simple";

/** Not among the keys that make a browser "one that has had the game open" (isFirstVisit in ui/settings.ts). */
export const VISITS_KEY = "euchre.launch.visits";
/** The parts of the game counted today (uses.ts). */
export const USES_KEY = "euchre.launch.uses";
export const COUNTS_OFF_KEY = "euchre.launch.countsOff";

/** The site itself. Any other address at vercel.app is a preview of it. */
const HOME = "euchre-room.vercel.app";

export interface VisitLog {
  /** The first day and the latest one, as "2026-12-22", and how many different days. */
  readonly first: string;
  readonly last: string;
  readonly days: number;
  /** The day each page was last counted on. */
  readonly sent: Partial<Record<VisitPage, string>>;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const isDay = (value: unknown): value is string => typeof value === "string" && DAY.test(value);

export function parseVisits(text: string | null): VisitLog | null {
  try {
    const raw = JSON.parse(text ?? "null") as Partial<Record<keyof VisitLog, unknown>> | null;
    if (!raw || !isDay(raw.first) || !isDay(raw.last) || !Number.isInteger(raw.days) || (raw.days as number) < 1) return null;
    const sent = (raw.sent ?? {}) as Partial<Record<VisitPage, unknown>>;
    return { first: raw.first, last: raw.last, days: raw.days as number, sent: { ...(isDay(sent.main) ? { main: sent.main } : {}), ...(isDay(sent.simple) ? { simple: sent.simple } : {}) } };
  } catch {
    return null;
  }
}

/** The log with `today` in it. A clock set back changes nothing but the latest day. */
export function withDay(log: VisitLog | null, today: string): VisitLog {
  if (!log) return { first: today, last: today, days: 1, sent: {} };
  if (log.last === today) return log;
  return { ...log, last: today, days: log.days + 1 };
}

export function sinceFirst(days: number): string {
  if (days <= 0) return "0";
  if (days === 1) return "1";
  if (days <= 6) return "2-6";
  if (days <= 13) return "7-13";
  return days <= 29 ? "14-29" : "30+";
}

export function daysUsed(days: number): string {
  if (days <= 1) return "1";
  if (days === 2) return "2";
  if (days <= 5) return "3-5";
  return days <= 10 ? "6-10" : "11+";
}

const between = (from: string, to: string): number => {
  const number = (key: string) => dayNumber({ y: Number(key.slice(0, 4)), m: Number(key.slice(5, 7)), d: Number(key.slice(8, 10)) });
  return number(to) - number(from);
};

export interface Visit {
  readonly p_day: string;
  readonly p_page: VisitPage;
  readonly p_installed: boolean;
  readonly p_since_first: string;
  readonly p_days_used: string;
}

/** What to send for a visit today, and the log to keep; nothing to send when this page has been counted today. */
export function visitOf(kept: VisitLog | null, today: string, page: VisitPage, installed: boolean): { log: VisitLog; visit: Visit | null } {
  const log = withDay(kept, today);
  if (log.sent[page] === today) return { log, visit: null };
  return {
    log: { ...log, sent: { ...log.sent, [page]: today } },
    visit: { p_day: today, p_page: page, p_installed: installed, p_since_first: sinceFirst(between(log.first, today)), p_days_used: daysUsed(log.days) },
  };
}

/** What the browser says about itself and its owner's wishes. */
export interface Asked {
  readonly doNotTrack?: string | null;
  readonly globalPrivacyControl?: boolean;
  readonly webdriver?: boolean;
  readonly userAgent: string;
}

/** Whether the browser asks sites not to track (Do Not Track or Global Privacy Control). */
export function asksNotToTrack(browser: Asked = navigator as Asked): boolean {
  return browser.globalPrivacyControl === true || browser.doNotTrack === "1" || browser.doNotTrack === "yes";
}

function automated(browser: Asked): boolean {
  return browser.webdriver === true || /bot\b|crawl|spider|headless|lighthouse|preview/i.test(browser.userAgent);
}

/** Whether visits to this address are people using the site: not a developer's machine, nor a preview of a release. */
export function countedHost(host: string): boolean {
  const name = host.toLowerCase();
  if (!name.includes(".") || /^[\d.]+$/.test(name) || name.includes(":") || /\.(localhost|local|test|internal|lan)$/.test(name)) return false;
  return !name.endsWith(".vercel.app") || name === HOME;
}

export function countsOff(): boolean {
  try {
    return localStorage.getItem(COUNTS_OFF_KEY) !== null;
  } catch {
    return true;
  }
}

/** The switch in Settings, for this device and both pages, and for the parts used (uses.ts). Off also forgets the dates kept for it. */
export function setCounts(on: boolean): void {
  try {
    if (on) localStorage.removeItem(COUNTS_OFF_KEY);
    else {
      localStorage.setItem(COUNTS_OFF_KEY, "1");
      localStorage.removeItem(VISITS_KEY);
      localStorage.removeItem(USES_KEY);
    }
  } catch {
    // Storage unavailable: nothing is counted then either.
  }
}

/** Whether this browser, here, may be counted at all. */
export function mayCount(host: string, browser: Asked, off: boolean): boolean {
  return !off && countedHost(host) && !asksNotToTrack(browser) && !automated(browser);
}

/** Counts this visit if it is the page's first of the day here. Call it once the page is up. */
export async function countVisit(page: VisitPage, to?: Backend): Promise<void> {
  try {
    if (!to && !launchEnabled) return;
    if (!mayCount(location.hostname, navigator as Asked, countsOff()) || navigator.onLine === false) return;
    const { log, visit } = visitOf(parseVisits(localStorage.getItem(VISITS_KEY)), dayKey(dayOf(new Date())), page, runsInstalled());
    if (!visit) return;
    // Kept first, so that whatever becomes of the request there is no second one today; not kept, not sent.
    localStorage.setItem(VISITS_KEY, JSON.stringify(log));
    await callLaunch("count_visit", { ...visit }, to);
  } catch {
    // Not counted.
  }
}
