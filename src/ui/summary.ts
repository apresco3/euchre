import { type HandState, type Team, teamOf } from "../engine/hand";
import type { MatchState } from "../engine/match";
import { SEAT_NAMES, SUIT_NAMES, TEAM_NAMES, cardText, el, playerIsYou, suitSpan, trickView } from "./hud";

/** The write-ups shown when a hand or a match ends. */

/** How a hand came out for South's side: what the result panel's colour (and any celebration) goes by. */
export type HandTone = "good" | "bad" | "plain";

/**
 * The hand's result in a few plain words, from South's side of the table, with who it happened to in the
 * words themselves: "You were euchred" and "You euchred them" can't be mistaken for each other. "You" is
 * your side (you may not have been the one who called); in a shared game, or one being watched, South's
 * side goes by its names.
 */
export function handHeadline(hand: HandState): { headline: string; tone: HandTone } {
  const result = hand.result!;
  if (result.kind === "thrownIn") return { headline: "Thrown in", tone: "plain" };
  const ours = result.makers === 0;
  const us = playerIsYou() ? "You" : TEAM_NAMES[0]!;
  const euchred = result.scoringTeam !== result.makers;
  const headline = euchred
    ? ours ? `${us} were euchred` : `${us} euchred them`
    : result.points === 4 ? (ours ? "Lone hand made: 4 points" : "Their lone hand made")
    : result.points === 2 ? (ours ? "March: all five tricks" : "They took all five")
    : ours ? "Made it" : "They made it";
  return { headline, tone: result.scoringTeam === 0 ? "good" : "bad" };
}

/** The last hand of a match in one line, for the match's own result (which takes that hand's place on screen). */
export function lastHandLine(hand: HandState): string {
  const result = hand.result;
  if (!result || result.kind !== "played") return "";
  return `Last hand: ${handHeadline(hand).headline.replace(/: .*$/, "")} · ${TEAM_NAMES[result.scoringTeam]} +${result.points}`;
}

/** Headline, sentence and trick-by-trick recap for a played hand. */
export function handSummary(hand: HandState, scores: readonly number[]): { headline: string; lines: (string | Node)[]; tone: HandTone } {
  const result = hand.result!;
  const { headline, tone } = handHeadline(hand);
  if (result.kind === "thrownIn") {
    const box = el("div", "hand-summary-box");
    box.dataset.sheet = "bottom";
    box.append(el("p", "", "Everyone passed. The deal moves on."));
    return { headline, lines: [box], tone };
  }
  const maker = hand.maker!;
  const who = maker === 0 && playerIsYou() ? "You" : SEAT_NAMES[maker]!;

  const called = el("p");
  called.append(...madeTrump(hand, who), result.alone ? ", alone." : ".");
  const took = `${TEAM_NAMES[result.makers]} took ${result.makerTricks} of 5 tricks.`;

  // One box per trick; a box opens that trick's cards under the row.
  const recap = el("div", "recap");
  recap.setAttribute("role", "group");
  recap.setAttribute("aria-label", "Who took each trick. Choose one to see its cards.");
  const shown = el("div", "recap-shown");
  shown.setAttribute("aria-live", "polite");
  shown.hidden = true;
  const cells: HTMLButtonElement[] = [];
  let open = -1;
  const show = (i: number) => {
    open = open === i ? -1 : i;
    cells.forEach((c, k) => {
      c.classList.toggle("selected", k === open);
      c.setAttribute("aria-expanded", String(k === open));
    });
    shown.hidden = open < 0;
    const trick = hand.tricks[open];
    shown.replaceChildren(...(trick ? [el("div", "panel-title", `Trick ${open + 1}`), trickView(trick)] : []));
  };
  hand.tricks.forEach((trick, i) => {
    const winner = trick.winner!;
    const cell = el("button", `recap-trick team-${teamOf(winner)}`);
    cell.type = "button";
    cell.title = `Show trick ${i + 1}`;
    cell.setAttribute("aria-label", `Trick ${i + 1}, taken by ${SEAT_NAMES[winner]!}. Show its cards.`);
    cell.setAttribute("aria-expanded", "false");
    cell.append(el("span", "recap-number", String(i + 1)), el("span", "recap-name", SEAT_NAMES[winner]!));
    cell.addEventListener("click", () => show(i));
    cells.push(cell);
    recap.append(cell);
  });
  const hint = el("p", "recap-hint", "Tap a trick to see its cards");

  const points = el("p", "result-points");
  points.append(el("strong", "", `${TEAM_NAMES[result.scoringTeam]} +${result.points}`), `  ·  Score ${scores[0]}–${scores[1]}`);
  const box = el("div", "hand-summary-box");
  // Said to the dialog it is shown in (see Hud.showPanel): from the bottom edge on a phone, gold when it went your way.
  box.dataset.sheet = "bottom";
  box.dataset.tone = tone;
  box.append(called, el("p", "", took), recap, shown, hint, points);
  return { headline, lines: [box], tone };
}

/** How trump was made: "West ordered up the J♠ to East: ♠ Spades", "You picked up the 9♥: ♥ Hearts", "Partner called ♦ Diamonds". */
export function madeTrump(hand: HandState, who: string): (string | Node)[] {
  const trump = hand.trump!;
  const suit = [suitSpan(trump), ` ${SUIT_NAMES[trump]}`];
  if (!hand.log.some((e) => e.action.type === "orderUp")) return [`${who} called `, ...suit];
  const dealer = hand.dealer;
  if (hand.maker === dealer) return [`${who} picked up the `, cardText(hand.upcard), ": ", ...suit];
  const to = dealer === 0 && playerIsYou() ? "you" : dealer === 2 && hand.maker === 0 && playerIsYou() ? "your partner" : SEAT_NAMES[dealer]!;
  return [`${who} ordered the `, cardText(hand.upcard), ` up to ${to}: `, ...suit];
}

/** Hands played, euchres, marches and loners for each team: a small table for the end of a match. */
export function matchStats(match: MatchState): HTMLDivElement {
  const hands = [...match.history, match.hand];
  const count = (test: (hand: HandState, team: Team) => boolean) =>
    ([0, 1] as const).map((team) => hands.filter((h) => h.result?.kind === "played" && test(h, team)).length);
  const played = (h: HandState) => h.result as Extract<HandState["result"], { kind: "played" }>;
  const rows: [string, number[]][] = [
    ["Hands called", count((h, t) => played(h).makers === t)],
    ["Euchres", count((h, t) => played(h).scoringTeam === t && played(h).makers !== t)],
    // A lone hand that takes all five is counted in the row under this one, not in both.
    ["Marches", count((h, t) => played(h).scoringTeam === t && played(h).makers === t && played(h).makerTricks === 5 && !played(h).alone)],
    ["Loners made", count((h, t) => played(h).makers === t && played(h).alone && played(h).points === 4)],
  ];
  const table = el("div", "stats");
  table.append(el("span", "stats-head", `${hands.length} ${hands.length === 1 ? "hand" : "hands"}`));
  for (const name of TEAM_NAMES) table.append(el("span", "stats-head stats-team", name));
  for (const [name, values] of rows) {
    table.append(el("span", "stats-name", name));
    for (const v of values) table.append(el("span", "stats-value", String(v)));
  }
  return table;
}

const TIMES = ["", "once", "twice", "three times", "four times", "five times"];
const times = (n: number) => TIMES[n] ?? `${n} times`;

/**
 * One line about something you did well in a finished match, or null when the record has nothing of the
 * kind. Counted from the hands as they were played, never judged: a call that made, a lone hand that took
 * all five, a euchre. `said` is a line already on screen (the coach's): what it covers isn't said twice.
 */
export function didWell(match: MatchState, said = ""): string | null {
  // "You" is the person at the screen: a shared game's player is someone else.
  if (!playerIsYou()) return null;
  const hands = [...match.history, match.hand].flatMap((h) => (h.result?.kind === "played" ? [{ hand: h, result: h.result }] : []));
  const mine = hands.filter((h) => h.hand.maker === 0);
  const made = mine.filter((h) => h.result.scoringTeam === 0);
  const loners = mine.filter((h) => h.result.alone && h.result.points === 4).length;
  const euchres = hands.filter((h) => h.result.makers === 1 && h.result.scoringTeam === 0);
  const stopped = euchres.filter((h) => h.result.alone).length;
  const marches = hands.filter((h) => h.result.makers === 0 && !h.result.alone && h.result.makerTricks === 5).length;
  // What the line already on screen is about. Each of these is one subject; nothing below repeats a subject
  // it has taken (a lone hand stopped is a euchre, so that line has taken euchres too).
  const about = { loner: /\blone\b|\balone\b/i.test(said), euchre: /\beuchres?\b|stopped/i.test(said), march: /\bmarch|all five tricks/i.test(said) };
  if (loners > 0 && !about.loner) return loners === 1 ? "Your lone hand took all five tricks." : `Your lone hands took all five tricks ${times(loners)}.`;
  if (mine.length >= 2 && made.length === mine.length) return `You called trump ${times(mine.length)} and made it every time.`;
  if (stopped > 0 && !about.euchre && !about.loner) return stopped === 1 ? "Your side stopped a lone hand." : `Your side stopped ${stopped} lone hands.`;
  if (euchres.length > 0 && !about.euchre) return `Your side euchred them ${times(euchres.length)}.`;
  if (marches > 0 && !about.march) return marches === 1 ? "Your side took all five tricks in one hand." : `Your side took all five tricks ${times(marches)}.`;
  if (mine.length === 1 && made.length === 1) return "You called trump once and made it.";
  return null;
}
