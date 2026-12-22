import "./feedback.css";
import { el } from "../ui/hud";
import { button, inertBehind } from "../ui/labParts";
import { type FeedbackDraft, MAX_CONTACT, MAX_MESSAGE, RESULT_TEXT, cleanText, feedbackFacts, newKey, sendFeedback } from "./feedback";

/**
 * The feedback sheet: a box to write in, a line for how to be reached, and Send. It looks like the
 * table's other dialogs but stands on its own over the page, so that it opens over "Settle it" (a page
 * above the table and its dialogs) as well. Resolves when it closes: "back" when it
 * was left by its way back to the sheet it was opened from.
 */

export interface FeedbackStart {
  /** Where it was opened (see FeedbackFacts.screen). */
  readonly screen: string;
  /** That place in words, as the sheet says it: "Home", "Settle it". */
  readonly place: string;
  /** What the message is about, when that is one thing: a question of "Settle it". */
  readonly about?: string;
  /** What is asked above the box, when it isn't the usual question. */
  readonly ask?: string;
  /** The game it was opened from (gameNote in ui/share.ts): sent along unless the box for it is unticked. */
  readonly game?: string | null;
  /** The sheet it was opened from, when there is one to go back to ("Menu"): a way back there, top left. */
  readonly backLabel?: string;
}

/** What was typed and not sent, by where it was typed: closing the sheet by accident loses nothing. */
const drafts = new Map<string, FeedbackDraft & { readonly include: boolean }>();

export function openFeedback(start: FeedbackStart): Promise<"done" | "back"> {
  return new Promise((resolve) => {
    const kept = start.about ? `${start.screen} ${start.game ?? ""}` : "";
    const draft = drafts.get(kept) ?? { message: "", contact: "", key: newKey(), include: true };
    const facts = feedbackFacts(start.screen);
    const focusBefore = document.activeElement;

    const root = el("div", "overlay show feedback");
    const card = el("div", "panel result bottom-sheet feedback-panel");
    card.setAttribute("role", "dialog");
    card.setAttribute("aria-modal", "true");
    card.setAttribute("aria-labelledby", "feedback-title");
    card.tabIndex = -1;
    root.append(card);

    const heading = el("h2", "", start.about ? "Disagree? Tell us" : "Send feedback");
    heading.id = "feedback-title";
    const close = button("panel-head-btn", "", () => leave("done"));
    close.innerHTML = '<span class="panel-head-x" aria-hidden="true"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.600" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg></span>';
    close.append("Close");
    const head = el("div", "panel-head");
    const right = el("div", "panel-head-side right");
    right.append(close);
    const left = el("div", "panel-head-side left");
    if (start.backLabel) {
      const back = button("panel-head-btn", "", () => leave("back"));
      back.innerHTML = '<span class="panel-head-x" aria-hidden="true"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.600" stroke-linecap="round" stroke-linejoin="round"><path d="M14.500 6L8.500 12l6 6"/></svg></span>';
      back.append(start.backLabel);
      back.setAttribute("aria-label", `Back to ${start.backLabel}`);
      left.append(back);
    }
    head.append(left, heading, right);

    const form = el("form", "feedback-form");
    form.noValidate = true;
    if (start.about) {
      const about = el("p", "feedback-about", "About: ");
      about.append(el("strong", "", start.about));
      form.append(about);
    }
    const message = el("textarea", "feedback-box");
    message.id = "feedback-message";
    message.maxLength = MAX_MESSAGE;
    message.rows = 5;
    message.value = draft.message;
    const messageLabel = el("label", "feedback-label", start.ask ?? (start.about ? "What would you do, and why?" : "What works, what doesn't, what is missing?"));
    messageLabel.htmlFor = message.id;
    const room = el("p", "feedback-left");
    room.setAttribute("aria-live", "polite");
    const contact = el("input", "feedback-box");
    contact.id = "feedback-contact";
    contact.type = "text";
    contact.maxLength = MAX_CONTACT;
    contact.autocomplete = "off";
    contact.autocapitalize = "off";
    contact.spellcheck = false;
    contact.value = draft.contact;
    contact.placeholder = "Email or username, if you'd like an answer";
    const contactLabel = el("label", "feedback-label", "How to reach you ");
    contactLabel.htmlFor = contact.id;
    contactLabel.append(el("span", "feedback-optional", "(optional)"));
    const problem = el("p", "feedback-problem");
    problem.setAttribute("role", "alert");
    const send = el("button", "btn primary", "Send");
    send.type = "submit";
    const include = el("input");
    include.type = "checkbox";
    include.checked = draft.include;
    const withGame = el("label", "feedback-game");
    if (start.game) {
      const text = el("span");
      const move = start.screen.startsWith("review:h");
      text.append(el("strong", "", "Include this game, so we can look at the hand"), el("span", "feedback-game-what", `The cards and moves of this game, the bots' level${move ? " and which move you're on" : ""}. No names.`));
      withGame.append(include, text);
    }
    const attached = () => (start.game && include.checked ? start.game : null);
    const note = el("p", "feedback-note");
    const say = () => {
      note.textContent = `Sent with it: the screen (${start.place}), window size (${facts.viewport.replace("x", " × ")}), browser (${facts.browser})${facts.version ? ` and app version (${facts.version})` : ""}${attached() ? ". And this game. Not your name or account." : ". Not your name, account or games."}`;
    };
    say();
    const row = el("div", "prompt-buttons");
    row.append(send);
    form.append(messageLabel, message, room, contactLabel, contact, ...(start.game ? [withGame] : []), note, problem, row);
    card.append(head, form);

    let sending = false;
    let closed = false;
    const keep = () => {
      drafts.set(kept, { message: message.value, contact: contact.value, key: draft.key, include: include.checked });
      const more = MAX_MESSAGE - message.value.length;
      room.textContent = more <= 100 ? `${more} characters left` : "";
    };
    message.addEventListener("input", () => {
      problem.textContent = "";
      keep();
    });
    contact.addEventListener("input", keep);
    include.addEventListener("change", () => {
      say();
      keep();
    });
    keep();

    const thanks = () => {
      drafts.delete(kept);
      if (closed) return;
      heading.textContent = "Thank you";
      const done = button("btn primary", "Done", () => leave("done"));
      const ok = el("div", "prompt-buttons");
      ok.append(done);
      const text = el("p", "feedback-thanks", "Your message was sent. It helps make the game better.");
      text.setAttribute("role", "status");
      card.replaceChildren(head, text, ok);
      done.focus();
    };
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      if (sending) return;
      if (cleanText(message.value, MAX_MESSAGE) === "") {
        problem.textContent = "Write a few words first.";
        message.focus();
        return;
      }
      sending = true;
      problem.textContent = "";
      // Not `disabled`, which would drop the focus: the flag above is what stops a second send.
      send.setAttribute("aria-disabled", "true");
      send.textContent = "Sending";
      message.readOnly = contact.readOnly = include.disabled = true;
      void sendFeedback({ message: message.value, contact: contact.value, key: draft.key, game: attached() }, facts).then((result) => {
        sending = false;
        if (result === "sent") return thanks();
        send.removeAttribute("aria-disabled");
        send.textContent = "Try again";
        message.readOnly = contact.readOnly = include.disabled = false;
        problem.textContent = RESULT_TEXT[result];
        problem.scrollIntoView({ block: "nearest" });
      });
    });

    // Seen before the page's own keys (Settle it's arrows, the table's shortcuts), which are not for this sheet.
    const keys = (e: KeyboardEvent) => {
      e.stopPropagation();
      if (e.key === "Escape") {
        e.preventDefault();
        return leave("done");
      }
      if (e.key !== "Tab") return;
      const items = [...card.querySelectorAll<HTMLElement>("button, textarea, input")];
      const at = document.activeElement;
      const [first, last] = [items[0], items.at(-1)];
      if (e.shiftKey && (at === first || at === card)) {
        e.preventDefault();
        last?.focus();
      } else if (!e.shiftKey && at === last) {
        e.preventDefault();
        first?.focus();
      }
    };
    window.addEventListener("keydown", keys, true);

    // A phone's keyboard covers the bottom of the page without making it smaller: keep to what can be seen.
    const view = window.visualViewport;
    const fit = () => {
      if (!view || view.scale > 1.01) return;
      root.style.top = `${view.offsetTop}px`;
      root.style.height = `${view.height}px`;
      root.style.setProperty("--feedback-height", `${view.height}px`);
    };
    const touch = window.matchMedia("(pointer: coarse)").matches;
    if (touch) {
      view?.addEventListener("resize", fit);
      view?.addEventListener("scroll", fit);
    }

    const leave = (how: "done" | "back") => {
      if (closed) return;
      closed = true;
      window.removeEventListener("keydown", keys, true);
      view?.removeEventListener("resize", fit);
      view?.removeEventListener("scroll", fit);
      uncover();
      root.remove();
      if (focusBefore instanceof HTMLElement && focusBefore.isConnected) focusBefore.focus({ preventScroll: true });
      resolve(how);
    };

    document.body.append(root);
    const uncover = inertBehind(root);
    // On a phone the keyboard waits until the box is tapped, so the whole sheet can be read first.
    if (touch) card.focus();
    else message.focus();
  });
}
