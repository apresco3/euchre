import type { Action } from "../engine/hand";
import type { PlayerView } from "../engine/view";
import type { BotRequest, BotResponse } from "./protocol";
import type { BotOptions } from "./botMove";
import type { ActionValue } from "./search";

/** Asks the bot worker for moves. One worker handles requests in order. */
export class BotClient {
  private readonly worker = new Worker(new URL("./bot.worker.ts", import.meta.url), { type: "module" });
  private readonly pending = new Map<number, { resolve: (r: { action: Action; values: ActionValue[] }) => void; reject: (e: Error) => void }>();
  private nextId = 1;

  constructor() {
    this.worker.onmessage = ({ data }: MessageEvent<BotResponse>) => {
      const waiter = this.pending.get(data.id);
      if (!waiter) return;
      this.pending.delete(data.id);
      if (data.ok) waiter.resolve({ action: data.action, values: data.values });
      else waiter.reject(new Error(data.error));
    };
  }

  choose(view: PlayerView, options: BotOptions): Promise<{ action: Action; values: ActionValue[] }> {
    const id = this.nextId++;
    const request: BotRequest = { id, view, options };
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.worker.postMessage(request);
    });
  }

  dispose(): void {
    this.worker.terminate();
    for (const { reject } of this.pending.values()) reject(new Error("Bot stopped"));
    this.pending.clear();
  }
}
