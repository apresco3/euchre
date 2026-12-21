import { parseCard } from "../../src/engine/cards";
import type { Action } from "../../src/engine/hand";
import { evaluatePosition } from "../../src/lab/evaluate";
import type { LabPosition } from "../../src/lab/position";

/**
 * Does it matter that the review's playouts are played for points? The same
 * positions near the end of a game in the Hand lab, once with everyone in
 * the playouts playing each hand for its points (what the review does: only
 * the reading of the result knows the score) and once with everyone playing
 * to the score (the lab's experimental `scoreAware`):
 *
 *   node scripts/lab/run.mjs scripts/score/aware.ts check deals=400
 *
 * Prints each option's chance of winning both ways and whether the best
 * option, or its lead, moves.
 */
const cards = (s: string) => s.split(" ").map(parseCard);
const name = (a: Action) => (a.type === "pass" ? "pass" : a.type === "orderUp" ? `order${a.alone ? " alone" : ""}` : a.type === "callTrump" ? `${a.suit}${a.alone ? " alone" : ""}` : `${a.type} ${a.card.rank}${a.card.suit[0]}`);

const SPOTS: { label: string; position: LabPosition }[] = [
  { label: "9-6, first seat, nothing, JD up (the donation)", position: { position: 1, hand: cards("9C 10C 9H 9S 9D"), upcard: parseCard("JD"), score: [9, 6] } },
  { label: "9-7, the same", position: { position: 1, hand: cards("9C 10C 9H 9S 9D"), upcard: parseCard("JD"), score: [9, 7] } },
  { label: "9-8, first seat, right bower and two trump, KC up", position: { position: 1, hand: cards("10C JC KH 10S 9C"), upcard: parseCard("KC"), score: [9, 8] } },
  { label: "9-9, the same", position: { position: 1, hand: cards("10C JC KH 10S 9C"), upcard: parseCard("KC"), score: [9, 9] } },
  { label: "6-9, dealer with both bowers and the ace: alone or not", position: { position: 4, hand: cards("JH JD AH KS QS"), upcard: parseCard("10H"), score: [6, 9], bids: [{ type: "pass" }, { type: "pass" }, { type: "pass" }] } },
  { label: "9-5, dealer's partner, three small trump and an ace", position: { position: 2, hand: cards("10S 9S QS AD 10H"), upcard: parseCard("KS"), score: [9, 5], bids: [{ type: "pass" }] } },
];

export function check({ deals = 400, seed = 7, strength = "fast" }: { deals?: number; seed?: number; strength?: "fast" | "full" }): void {
  for (const { label, position } of SPOTS) {
    const plain = evaluatePosition(position, { seed, deals, strength });
    const aware = evaluatePosition(position, { seed, deals, strength, scoreAware: true });
    console.log(`${label} (${plain.deals} deals, ${strength})`);
    plain.options.forEach((o, i) => {
      if (!o.scored) return;
      const a = aware.options[i]!;
      console.log(`  ${name(o.action).padEnd(16)} for points: ${(100 * o.win.mean).toFixed(1)}% ±${(100 * o.win.error).toFixed(1)}   to the score: ${(100 * a.win.mean).toFixed(1)}% ±${(100 * a.win.error).toFixed(1)}`);
    });
    const lead = (r: typeof plain) => {
      const sorted = r.options.filter((o) => o.scored).map((o) => o.win.mean).sort((x, y) => y - x);
      return 100 * (sorted[0]! - (sorted[1] ?? sorted[0]!));
    };
    console.log(`  best: ${name(plain.options[plain.bestByWin]!.action)} by ${lead(plain).toFixed(1)}% for points, ${name(aware.options[aware.bestByWin]!.action)} by ${lead(aware).toFixed(1)}% to the score${plain.bestByWin === aware.bestByWin ? "" : "   <-- the best move differs"}`);
  }
}
