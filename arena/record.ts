import type { Action } from "../src/engine/hand";
import { type Decision, cardCode } from "./protocol";

/**
 * Keeps what the bot sees and does, one line of JSON each, for going over its games afterwards: `move` lines are a
 * decision (cards as "Jh") with the move made, the others what the arena announced. Lines wait in memory and are
 * written in between, so that no answer waits for the disk, and a disk that fails only ends the recording.
 */
export class Recorder {
  private waiting: object[] = [];
  private failed = false;
  constructor(
    /** Adds text to the file for that day. */
    private readonly append: (day: string, text: string) => void,
    private readonly problem: (error: unknown) => void = () => {},
  ) {}

  moves(decisions: readonly Decision[], actions: readonly Action[]): void {
    const at = new Date().toISOString();
    decisions.forEach((d, i) => this.add({ at, what: "move", game: d.game, hand: d.handNumber, scores: d.scores, view: d.view, move: actions[i]! }));
  }

  said(what: string, payload: unknown): void {
    this.add({ at: new Date().toISOString(), what, payload });
  }

  private add(line: object): void {
    if (!this.failed) this.waiting.push(line);
  }

  flush(): void {
    if (!this.waiting.length) return;
    const lines = this.waiting;
    this.waiting = [];
    try {
      this.append(new Date().toISOString().slice(0, 10), lines.map((l) => JSON.stringify(l, short) + "\n").join(""));
    } catch (error) {
      this.failed = true;
      this.problem(error);
    }
  }
}

const short = (_: string, x: any) => (x && typeof x === "object" && "rank" in x && "suit" in x ? cardCode(x) : x);
