import { type HandState, type Team, teamOf } from "../engine/hand";
import type { MatchState } from "../engine/match";
import { SEAT_NAMES, SUIT_NAMES, TEAM_NAMES, el, playerIsYou, suitSpan } from "./hud";

/** The write-ups shown when a hand or a match ends. */

/** Headline, sentence and trick-by-trick recap for a played hand. */
export function handSummary(hand: HandState, scores: readonly number[]): { headline: string; lines: (string | Node)[] } {
  const result = hand.result!;
  if (result.kind === "thrownIn") return { headline: "Thrown in", lines: ["Everyone passed. The deal moves on."] };
  const euchred = result.scoringTeam !== result.makers;
  const headline = euchred ? "Euchred!" : result.points === 4 ? "Loner march!" : result.points === 2 ? "March!" : "Made it";
  const maker = hand.maker!;
  const who = maker === 0 && playerIsYou() ? "You" : SEAT_NAMES[maker]!;

  const called = el("p");
  called.append(`${who} called `, suitSpan(hand.trump!), ` ${SUIT_NAMES[hand.trump!]}${result.alone ? " alone" : ""}.`);
  const took = `${TEAM_NAMES[result.makers]} took ${result.makerTricks} of 5 tricks.`;

  const recap = el("div", "recap");
  recap.setAttribute("aria-label", "Who took each trick");
  hand.tricks.forEach((trick, i) => {
    const winner = trick.winner!;
    const cell = el("div", `recap-trick team-${teamOf(winner)}`);
    cell.append(el("span", "recap-number", String(i + 1)), el("span", "recap-name", SEAT_NAMES[winner]!));
    recap.append(cell);
  });

  const points = el("p", "result-points");
  points.append(el("strong", "", `${TEAM_NAMES[result.scoringTeam]} +${result.points}`), `  ·  Score ${scores[0]}–${scores[1]}`);
  const box = el("div", "hand-summary-box");
  box.append(called, el("p", "", took), recap, points);
  return { headline, lines: [box] };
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
    ["Marches", count((h, t) => played(h).scoringTeam === t && played(h).makers === t && played(h).makerTricks === 5)],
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
