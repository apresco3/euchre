import { appVersion, browserFamily } from "./device";
import { type Backend, callLaunch, launchEnabled } from "./rpc";

/**
 * Feedback: a message, a way to be reached if the writer wants one, and just enough about where it was
 * written to act on it. No screen of its own here (that is feedbackSheet.ts), so that the simple page
 * can use it with a screen in its own manner.
 */

/** Whether feedback can be sent at all: hide every way to it when this is false. */
export const feedbackEnabled: boolean = launchEnabled;

export const MAX_MESSAGE = 1000;
export const MAX_CONTACT = 120;

/** What goes with a message besides what was typed. Shown on the sheet before anything is sent. */
export interface FeedbackFacts {
  /** The screen it came from: small letters, digits, "-" and ":" ("home", "settle:next", "simple:start"). */
  readonly screen: string;
  readonly version: string;
  /** The window's size: "390x664". */
  readonly viewport: string;
  readonly browser: string;
}

export function feedbackFacts(screen: string): FeedbackFacts {
  return {
    screen: screen.toLowerCase().replace(/[^a-z0-9:-]+/g, "-").slice(0, 60) || "unknown",
    version: appVersion().toLowerCase().replace(/[^a-z0-9 .-]+/g, "-").slice(0, 40),
    viewport: `${Math.round(window.innerWidth)}x${Math.round(window.innerHeight)}`,
    browser: browserFamily(),
  };
}

export interface FeedbackDraft {
  readonly message: string;
  readonly contact: string;
  /** Made up for this message (newKey), and the same each time it is tried, so that it is never stored twice. */
  readonly key: string;
  /** A game to look at with it (gameNote in ui/share.ts), when the writer left that ticked. */
  readonly game?: string | null;
}

export function newKey(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const hex = [...b].map((n) => n.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** What became of it. Anything but "sent" may be tried again with the same draft. */
export type FeedbackResult = "sent" | "offline" | "busy" | "failed";

export const RESULT_TEXT: Record<Exclude<FeedbackResult, "sent">, string> = {
  offline: "Can't reach the server. Your message is still here. Check your connection and try again.",
  busy: "A lot of messages are coming in just now. Yours is still here. Please try again later.",
  failed: "That didn't go through. Your message is still here. Please try again.",
};

/** The text as it is stored: no control characters but line breaks and tabs, nothing at the ends. */
export function cleanText(raw: string, most: number): string {
  const text = raw.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "").trim();
  return text.slice(0, most).trim();
}

export async function sendFeedback(draft: FeedbackDraft, facts: FeedbackFacts, to?: Backend): Promise<FeedbackResult> {
  if (!to && !feedbackEnabled) return "failed";
  try {
    const status = await callLaunch(
      "send_feedback",
      {
        p_key: draft.key,
        p_message: cleanText(draft.message, MAX_MESSAGE),
        p_contact: cleanText(draft.contact, MAX_CONTACT) || null,
        p_screen: facts.screen,
        p_version: facts.version,
        p_viewport: facts.viewport,
        p_browser: facts.browser,
        // Only when there is one: a message without a game asks for nothing the database may not have yet.
        ...(draft.game ? { p_game: draft.game } : {}),
      },
      to,
    );
    if (status >= 200 && status < 300) return "sent";
    return status === 429 ? "busy" : "failed";
  } catch {
    return "offline";
  }
}
