import type { BotOptions } from "../ai/botMove";
import type { Action } from "../engine/hand";
import type { PlayerView } from "../engine/view";

/** What asks a bot for a move: the page's BotClient (ai/client.ts), whose search runs in a worker. */
export interface AskedBot {
  choose(view: PlayerView, options: BotOptions): Promise<{ readonly action: Action }>;
  dispose(): void;
}

/** How long an answer may take before the bot counts as gone. The slowest search takes a tenth of a second on a good computer. */
const SILENT_MS = 8000;

/**
 * The bot of a review and its playouts, started when it is first needed and looked after: a worker that
 * has stopped (the browser took it away, or its file never came) says nothing, and whoever asked it would
 * wait for ever. One that is silent for too long is put away and the question goes, once, to a new one,
 * which gives the same answer: a search depends on nothing but what it is asked. After a second silence
 * the asker is told, and the next question starts afresh.
 */
export class SteadyBot {
  private bot: AskedBot | null = null;

  constructor(
    private readonly start: () => AskedBot,
    private readonly silentMs = SILENT_MS,
  ) {}

  async choose(view: PlayerView, options: BotOptions): Promise<{ readonly action: Action }> {
    for (let again = false; ; again = true) {
      const bot = (this.bot ??= this.start());
      try {
        return await this.inTime(bot.choose(view, options));
      } catch (error) {
        // (Another question may have found it gone first: the new one is not to be put away too.)
        if (this.bot === bot) {
          this.bot = null;
          bot.dispose();
        }
        if (again) throw error;
      }
    }
  }

  private inTime<T>(answer: Promise<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("No answer from the bot")), this.silentMs);
      answer.then(resolve, reject).finally(() => clearTimeout(timer));
    });
  }
}
