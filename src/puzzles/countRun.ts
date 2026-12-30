import { type Card, cardEquals, cardStrength, isLeftBower } from "../engine/cards";
import { type HandState, type Seat, applyAction } from "../engine/hand";
import { createMatch } from "../engine/match";
import type { CountPuzzle } from "./count";

/**
 * What the "Count trump" screen (ui/count.ts) shows of a question (count.ts), apart from the page: the
 * hand card by card, the answer in words, and the run of right answers with the best one kept.
 */

/** The hand as it was from before the first lead to the question: a position after every card. (A WatchedHand of src/lessons will do too.) */
export function countSteps(p: Pick<CountPuzzle, "seed" | "state">): HandState[] {
  let state = createMatch({ seed: p.seed }).hand;
  const steps: HandState[] = [];
  for (const { action } of p.state.log) {
    if (state.phase === "play") steps.push(state);
    state = applyAction(state, action);
  }
  return [...steps, state];
}

/** Text with cards in it, for the page to draw and to say aloud. */
export type Words = readonly (string | Card)[];

/** The dealer who took up the turned card, when that isn't you: everyone saw it go into their hand. */
export function pickedUpBy(s: HandState): Seat | null {
  return s.dealer !== 0 && s.log.some((e) => e.action.type === "orderUp") ? s.dealer : null;
}

/** The other jack of trump's colour, which counts as trump. */
export function leftBower(p: CountPuzzle): Card {
  const trump = p.state.trump!;
  return [...p.played, ...p.mine, ...p.out].find((c) => isLeftBower(c, trump))!;
}

/**
 * Where the trump you haven't seen may be: in someone's hand or out of play, which can't be known. Of
 * the turned card a dealer picked up, what everyone saw is said instead.
 */
export function whereText(p: CountPuzzle, names: readonly string[]): Words {
  if (!p.left) return ["All seven trump are accounted for."];
  const dealer = pickedUpBy(p.state);
  const taken = dealer === null ? undefined : p.out.find((c) => cardEquals(c, p.state.upcard));
  const rest = p.out.filter((c) => c !== taken);
  const words: (string | Card)[] = [];
  if (taken) words.push(`${names[dealer!]} picked up the `, taken, " and hasn't played it.");
  if (rest.length > 0) {
    if (taken) words.push(" ");
    if (rest.length === 1) words.push("The ", rest[0]!, " may be in someone's hand or out of play.");
    else words.push(taken ? "The others may be in someone's hand or out of play." : "These may be in someone's hand or out of play.");
  }
  return words;
}

/** What to do about it: the point of having counted. */
export function lessonText(p: CountPuzzle): Words {
  if (!p.left) return ["Nobody can trump your other cards now, and your own trump wins whenever you play it. Don't waste it: that is often the difference between three tricks and all five."];
  // One your partner was seen to pick up is no danger, and none of theirs to pull out.
  if (p.theirs.length === 0) return ["Only your partner could still have trump, so the other side can't trump your cards."];
  if (p.best) return ["Nothing still out beats your ", p.mine[0]!, ", so leading it can pull trump out."];
  if (beats(p, p.mine[0]!, p.theirs[0]!)) return ["The ", p.out[0]!, " beats your ", p.mine[0]!, ", but the other side can't have it, so leading trump can still pull theirs out."];
  return ["The ", p.theirs[0]!, " beats your best trump, so leading trump could lose the trick."];
}

/** Whether one trump beats another. */
const beats = (p: CountPuzzle, a: Card, b: Card): boolean => cardStrength(a, p.state.trump!, p.state.trump!) > cardStrength(b, p.state.trump!, p.state.trump!);

// The best run of right answers, kept on this device alone.

const KEY = "euchre.count";
const VERSION = 1;

/** Reads the stored text: the best run if it is well formed, else 0. */
export function parseBest(text: string | null): number {
  try {
    const raw = JSON.parse(text ?? "null") as { v?: unknown; best?: unknown } | null;
    const best = raw?.v === VERSION ? raw.best : 0;
    return typeof best === "number" && Number.isInteger(best) && best >= 0 && best < 10_000 ? best : 0;
  } catch {
    // Unreadable: nothing to beat.
    return 0;
  }
}

export function loadBestRun(): number {
  try {
    return parseBest(localStorage.getItem(KEY));
  } catch {
    return 0;
  }
}

/** Notes the run as it stands, and says the best one now. */
export function recordRun(run: number): number {
  const best = loadBestRun();
  if (run <= best) return best;
  try {
    localStorage.setItem(KEY, JSON.stringify({ v: VERSION, best: run }));
  } catch {
    // Storage unavailable: the run counts for this visit only.
  }
  return run;
}
