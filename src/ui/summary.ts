import { type HandState, type Team, teamOf } from "../engine/hand";
import type { MatchState } from "../engine/match";
import { SEAT_NAMES, SUIT_NAMES, TEAM_NAMES, cardText, el, playerIsYou, suitSpan, trickView } from "./hud";

/** The write-ups shown when a hand or a match ends. */

/** Headline, sentence and trick-by-trick recap for a played hand. */
export function handSummary(hand: HandState, scores: readonly number[]): { headline: string; lines: (string | Node)[] } {
  const result = hand.result!;
  if (result.kind === "thrownIn") return { headline: "Thrown in", lines: ["Everyone passed. The deal moves on."] };
  const euchred = result.scoringTeam !== result.makers;
  // The headline is from your side of the table: "Made it" is your team's, "They made it" the other's; "Euchre!" is one you inflicted.
  const ours = result.makers === 0;
  const headline = euchred
    ? ours ? "Euchred" : "Euchre!"
    : result.points === 4 ? (ours ? "Loner march!" : "Their loner march")
    : result.points === 2 ? (ours ? "March!" : "They march")
    : ours ? "Made it" : "They made it";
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
  box.append(called, el("p", "", took), recap, shown, hint, points);
  return { headline, lines: [box] };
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
