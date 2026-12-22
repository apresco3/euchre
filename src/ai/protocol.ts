import type { Action } from "../engine/hand";
import type { PlayerView } from "../engine/view";
import type { BotOptions } from "./botMove";
import type { ActionValue } from "./search";

/** Messages between the page and the bot worker. */
export interface BotRequest {
  readonly id: number;
  readonly view: PlayerView;
  readonly options: BotOptions;
}

export type BotResponse =
  | { readonly id: number; readonly ok: true; readonly action: Action; readonly values: ActionValue[] }
  | { readonly id: number; readonly ok: false; readonly error: string };
