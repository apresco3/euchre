import type { BotRequest, BotResponse } from "./protocol";
import { chooseAction } from "./search";

/** Runs bot searches off the page's main thread so the table never freezes. */
const scope = self as unknown as {
  onmessage: ((event: MessageEvent<BotRequest>) => void) | null;
  postMessage(message: BotResponse): void;
};

scope.onmessage = ({ data }) => {
  try {
    const { action, values } = chooseAction(data.view, data.options);
    scope.postMessage({ id: data.id, ok: true, action, values });
  } catch (error) {
    scope.postMessage({ id: data.id, ok: false, error: error instanceof Error ? error.message : String(error) });
  }
};
