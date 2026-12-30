import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Action } from "../engine/hand";
import type { PlayerView } from "../engine/view";
import { type AskedBot, SteadyBot } from "./steadyBot";

const PASS: Action = { type: "pass" };
const view = {} as PlayerView;
const options = {} as Parameters<AskedBot["choose"]>[1];

/** A bot client as the page has it: `answers` false is one whose worker has gone, which never says a word. */
class Stub implements AskedBot {
  asked = 0;
  gone = false;
  private readonly waiting: ((e: Error) => void)[] = [];
  constructor(
    private readonly answers: boolean,
    private readonly fails = false,
  ) {}
  choose(): Promise<{ action: Action }> {
    this.asked++;
    if (this.fails) return Promise.reject(new Error("No legal move"));
    return this.answers ? Promise.resolve({ action: PASS }) : new Promise((_, reject) => this.waiting.push(reject));
  }
  dispose(): void {
    this.gone = true;
    for (const reject of this.waiting) reject(new Error("Bot stopped"));
  }
}

/** Starts the given bots, one after another, as they are needed. */
function line(...bots: Stub[]): SteadyBot {
  let next = 0;
  return new SteadyBot(() => bots[next++]!, 8000);
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("a bot that is asked for a move", () => {
  it("is started once, when it is first needed, and keeps answering", async () => {
    const bot = new Stub(true);
    const start = vi.fn(() => bot);
    const steady = new SteadyBot(start, 8000);
    expect(start).not.toHaveBeenCalled();
    for (let i = 0; i < 3; i++) expect((await steady.choose(view, options)).action).toEqual(PASS);
    expect(start).toHaveBeenCalledTimes(1);
    expect(bot).toMatchObject({ asked: 3, gone: false });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("is started again and asked once more when it never answers", async () => {
    const [dead, fresh] = [new Stub(false), new Stub(true)];
    const steady = line(dead, fresh);
    const move = steady.choose(view, options);
    await vi.advanceTimersByTimeAsync(7900);
    expect(fresh.asked).toBe(0);
    await vi.advanceTimersByTimeAsync(200);
    expect((await move).action).toEqual(PASS);
    expect(dead.gone).toBe(true);
    // The next move goes straight to the new one.
    expect((await steady.choose(view, options)).action).toEqual(PASS);
    expect(fresh).toMatchObject({ asked: 2, gone: false });
  });

  it("answers every question that was waiting on the one that has gone, from one new bot", async () => {
    const [dead, fresh] = [new Stub(false), new Stub(true)];
    const steady = line(dead, fresh);
    const first = steady.choose(view, options);
    await vi.advanceTimersByTimeAsync(3000);
    // "Start over" while it was still waiting: a second question.
    const second = steady.choose(view, options);
    await vi.advanceTimersByTimeAsync(5100);
    expect((await first).action).toEqual(PASS);
    expect((await second).action).toEqual(PASS);
    expect(fresh).toMatchObject({ asked: 2, gone: false });
  });

  it("gives up after the second silence, so that the screen can say so, and is started afresh for the next question", async () => {
    const [dead, dead2, fresh] = [new Stub(false), new Stub(false), new Stub(true)];
    const steady = line(dead, dead2, fresh);
    const said = expect(steady.choose(view, options)).rejects.toThrow("No answer");
    await vi.advanceTimersByTimeAsync(16_100);
    await said;
    expect((await steady.choose(view, options)).action).toEqual(PASS);
  });

  it("passes on what went wrong when a move can't be worked out", async () => {
    await expect(line(new Stub(true, true), new Stub(true, true)).choose(view, options)).rejects.toThrow("No legal move");
  });
});
