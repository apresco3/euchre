import { type FeedbackDraft, type FeedbackFacts, type FeedbackResult, MAX_MESSAGE, RESULT_TEXT, cleanText, newKey } from "../launch/feedback";

/** A note to whoever makes the game: what was written, and what became of it. The screen for it is showNote (screens.ts). */

export interface Note {
  readonly draft: FeedbackDraft;
  readonly sending: boolean;
  /** What to say under the box: why it is not sent yet. */
  readonly problem: string;
  /** It has been tried before. */
  readonly tried: boolean;
}

export const newNote = (): Note => ({ draft: { message: "", contact: "", key: newKey() }, sending: false, problem: "", tried: false });

/** Typed in: nothing may change under a message that is on its way. */
export const written = (note: Note, more: Partial<Pick<FeedbackDraft, "message" | "contact">>): Note => (note.sending ? note : { ...note, draft: { ...note.draft, ...more }, problem: "" });

/** Send was pressed: null when there is nothing to do, since it is on its way already. */
export function pressedSend(note: Note): Note | null {
  if (note.sending) return null;
  if (cleanText(note.draft.message, MAX_MESSAGE) === "") return { ...note, problem: "Write a few words first." };
  return { ...note, sending: true, problem: "" };
}

/** What came back. A note that was sent leaves an empty one; any other keeps its words, and its key. */
export const answered = (note: Note, result: FeedbackResult): Note => (result === "sent" ? newNote() : { ...note, sending: false, tried: true, problem: RESULT_TEXT[result] });

export const sendText = ({ sending, tried }: Note): string => (sending ? "Sending" : tried ? "Try again" : "Send");

/** What goes with it, said before it is sent. */
export const attachedText = ({ viewport, browser, version }: FeedbackFacts): string =>
  `Sent with it: this page, window size (${viewport.replace("x", " × ")}), browser (${browser})${version ? `, app version (${version})` : ""}. Not your name.`;

/** How little room of the `whole` height the phone's keyboard leaves: enough (or there is none up), little, or hardly any (a phone on its side). */
export const roomFor = (height: number, whole: number): "" | "tight" | "tiny" => (height > whole * 0.85 ? "" : height < 260 ? "tiny" : height < 430 ? "tight" : "");

export const TITLE = "Tell us what you think";
