import { callForAnswer } from "../launch/rpc";
import type { Lesson, Move, Small, Step } from "./course";
import type { Part } from "./lesson";
import { button, el, header } from "./screens";

/**
 * Changing the lessons' words on the page itself, at /learn#edit, with a password. What is written goes to the
 * database as a suggestion (supabase/migrations/20261223020000_lesson_words.sql), and shows here only to whoever has
 * the password; it is everyone's once it has been put into course.ts (scripts/lesson-words.mjs lists what there is).
 */

export type Words = ReadonlyMap<string, string>;
export interface Field {
  readonly label: string;
  readonly text: string;
}

const MOST = 400;
const PASS_KEY = "euchre.simple.edit";

/* ---------- The words of a screen ---------- */

const some = (label: string, ...texts: (string | undefined)[]): Field[] => texts.flatMap((text) => (text ? [{ label, text }] : []));

const ofPart = (part: Part | Small): Field[] => {
  if (typeof part === "string") return some("Text", part);
  if ("small" in part) return some("Under a card", ...part.small.map((s) => s.caption));
  if ("text" in part) return some("Text", part.text);
  if ("aside" in part) return some("Text", part.aside);
  if ("point" in part) return some("In the box", part.point);
  return some("Under a card", ...part.map((s) => s.caption));
};
const ofMove = (m: Move): Field[] => [...some("Said before the start", m.first), ...some("Said", m.say), ...some("If they tap the wrong one", ...Object.values(m.not ?? {})), ...some("Said after", m.then)];

/** Everything a step says, in the order it is said, each sentence once. */
export function fieldsOf(step: Step): Field[] {
  const all = some("Title", step.title);
  if (step.kind === "tell") all.push(...step.parts.flatMap(ofPart), ...some("Button", step.button));
  else if (step.kind === "table") all.push(...step.moves.flatMap(ofMove));
  else {
    all.push(...some("Text", step.text));
    if (step.kind === "choose") all.push(...some("Under a card", ...(step.shown ?? []).map((s) => s.caption)), ...some("Answer", ...(step.words ?? [])), ...some("If they get it right", step.right), ...some("If they get it wrong", step.wrong));
    if (step.kind === "board") all.push(...some("After the Jack moves", step.moved), ...some("If they get it right", step.tap?.right), ...some("If they get it wrong", step.tap?.wrong));
  }
  return all.filter((f, i) => all.findIndex((g) => g.text === f.text) === i);
}
/** The number before a lesson's name, for those that have one: not part of the name to be changed. */
const numberOf = (name: string): string => /^\d+\. /.exec(name)?.[0] ?? "";
const bare = (name: string): string => name.slice(numberOf(name).length);
/** The words of a lesson outside its steps. */
export const lessonFields = (lesson: Lesson): Field[] => [...some("Name", bare(lesson.name)), ...some("Under the name", lesson.about), ...some("At the end", lesson.done)];

/** The lessons with the new words in place of the old. Only whole sentences, and only those that are said: nothing about a card or a move changes. */
export function reworded(lessons: readonly Lesson[], words: Words): Lesson[] {
  return lessons.map((lesson) => {
    const said = new Set([...lessonFields(lesson), ...lesson.steps.flatMap(fieldsOf)].map((f) => f.text));
    const swap = (value: unknown, key = ""): unknown => {
      if (typeof value === "string") return ["kind", "suit", "rank", "card", "trump", "up", "hands"].includes(key) || !said.has(value) ? value : (words.get(value) ?? value);
      if (Array.isArray(value)) return value.map((v) => swap(v, key));
      if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, swap(v, k)]));
      return value;
    };
    const { name, ...rest } = lesson;
    return { ...(swap(rest) as Omit<Lesson, "name">), name: numberOf(name) + (words.get(bare(name)) ?? bare(name)) };
  });
}

/* ---------- With the database ---------- */

type Answer = { readonly words: Words } | { readonly why: string };

async function ask(pass: string, was?: string, now?: string): Promise<Answer> {
  try {
    const got = (await callForAnswer("lesson_words", { p_pass: pass, p_was: was ?? null, p_now: now ?? null })) as { words?: { was: string; now: string }[]; why?: string } | null;
    if (Array.isArray(got?.words)) return { words: new Map(got.words.map((w) => [w.was, w.now])) };
    return { why: got?.why ?? "failed" };
  } catch {
    return { why: "failed" };
  }
}
const WHY: Record<string, string> = {
  password: "That's not the password.",
  wait: "Too many tries. Wait an hour and try again.",
  full: "There are too many changes waiting. Tell the owner.",
  failed: "That didn't go through. Check your connection and try again.",
};
const why = (a: { readonly why: string }): string => WHY[a.why] ?? WHY.failed!;

/** Asks for the password unless it is known here, and gives what the editing needs once it is right. */
export async function letIn(): Promise<Editor> {
  const known = localStorage.getItem(PASS_KEY);
  if (known) {
    const got = await ask(known);
    if ("words" in got) return new Editor(known, got.words);
    if (got.why === "password") localStorage.removeItem(PASS_KEY);
  }
  return new Promise((done) => {
    const box = el("dialog", "map words-in");
    const form = document.createElement("form");
    const field = document.createElement("input");
    field.type = "password";
    field.autocapitalize = "off";
    field.autocomplete = "off";
    field.maxLength = 72;
    const label = el("label", "", ["Password", field]);
    const line = el("p", "", "");
    line.setAttribute("role", "status");
    const open = document.createElement("button");
    open.className = "big";
    open.textContent = "Open";
    form.append(el("h2", "", "Edit the lessons"), label, line, open);
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      open.disabled = true;
      void ask(field.value).then((got) => {
        open.disabled = false;
        if ("why" in got) return void (line.textContent = why(got));
        localStorage.setItem(PASS_KEY, field.value);
        box.remove();
        done(new Editor(field.value, got.words));
      });
    });
    box.addEventListener("cancel", (e) => e.preventDefault());
    box.append(form);
    document.body.append(box);
    (box as HTMLDialogElement).showModal();
  });
}

/** What is asked of one screen. */
export interface Sheet {
  readonly name: string;
  readonly groups: readonly { readonly name: string; readonly fields: readonly Field[] }[];
}

export class Editor {
  constructor(
    private readonly pass: string,
    public words: Words,
  ) {}

  /** The button that opens the sheet, next to the others at the top; and a tap on a sentence opens it there. */
  put(sheet: Sheet, changed: () => void): void {
    const last = document.querySelector("#page header .map-button") ?? document.querySelector("#page header .back");
    document.querySelector(".edit-button")?.remove();
    if (!last) return;
    const node = document.createElement("button");
    node.type = "button";
    node.className = "back edit-button";
    node.textContent = "Edit";
    node.addEventListener("click", () => this.open(sheet, changed));
    last.after(node);
    const page = document.getElementById("page")!;
    page.onclick = (e) => {
      const at = (e.target as Element).closest("p, h1, h2, figcaption, .line");
      if (!at || (e.target as Element).closest("button")) return;
      const text = at.textContent!.trim();
      const hit = sheet.groups.flatMap((g) => g.fields).find((f) => (this.words.get(f.text) ?? f.text) === text);
      if (hit) this.open(sheet, changed, hit.text);
    };
  }

  private open(sheet: Sheet, changed: () => void, at?: string): void {
    document.querySelector("dialog.edit")?.remove();
    const box = el("dialog", "map edit") as HTMLDialogElement;
    box.setAttribute("aria-label", "Edit the words");
    const note = `Note: ${sheet.name}`;
    const boxes: { was: string; input: HTMLTextAreaElement }[] = [];
    const add = ({ label, text }: Field, hint = ""): HTMLElement => {
      const input = document.createElement("textarea");
      const isNote = text === note;
      input.maxLength = MOST;
      input.value = this.words.get(text) ?? (isNote ? "" : text);
      input.rows = isNote ? 3 : Math.max(1, Math.ceil(input.value.length / 30));
      input.dataset.was = text;
      boxes.push({ was: text, input });
      const changedAlready = !isNote && this.words.has(text);
      return el("label", changedAlready ? "changed" : "", [label, input, ...(changedAlready ? [el("small", "", `Before: ${text}`)] : hint ? [el("small", "", hint)] : [])]);
    };
    const line = el("p", "", "");
    line.setAttribute("role", "status");
    const save = button({ text: "Save", press: () => void this.save(boxes, note, save, line, box, changed) }, "big");
    box.append(
      header("", { text: "Close", press: () => box.close() }),
      ...sheet.groups.flatMap((g) => [el("h3", "", g.name), ...g.fields.map((f) => add(f))]),
      el("h3", "", "Anything else?"),
      add({ label: "A note about this screen", text: note }, "For things that aren't wording, like a picture or what moves."),
      el("div", "save", [line, save]),
    );
    box.addEventListener("close", () => box.remove());
    document.body.append(box);
    box.showModal();
    const first = at === undefined ? null : boxes.find((b) => b.was === at)?.input;
    if (first) {
      first.scrollIntoView({ block: "center" });
      first.focus();
    }
  }

  private async save(boxes: readonly { was: string; input: HTMLTextAreaElement }[], note: string, save: HTMLButtonElement, line: HTMLElement, box: HTMLDialogElement, changed: () => void): Promise<void> {
    save.disabled = true;
    line.textContent = "Saving…";
    let any = false;
    for (const { was, input } of boxes) {
      const text = input.value.replace(/\s+/g, " ").trim();
      // Emptied, or as it was in the game: nothing is suggested any more.
      const now = text === "" || (text === was && was !== note) ? "" : text;
      if (now === (this.words.get(was) ?? "")) continue;
      const got = await ask(this.pass, was, now);
      if ("why" in got) {
        save.disabled = false;
        line.textContent = why(got);
        return;
      }
      this.words = got.words;
      any = true;
    }
    box.close();
    if (any) changed();
  }
}
