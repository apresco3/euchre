import { parseCard, cardKey } from "../../src/engine/cards";
import { BOT_LEVELS, chooseAction } from "../../src/ai/search";
import { requirePosition, type LabPosition } from "../../src/lab/position";
import { evaluatePosition } from "../../src/lab/evaluate";
import { ORDER, PASS, cards, passes } from "./batch";
const show = (a: any) => (a.card ? `${a.type} ${cardKey(a.card)}` : JSON.stringify(a));
export function go(): void {
  const spots: [string, LabPosition][] = [
    ["four jacks", { position: 1, upcard: parseCard("9S"), hand: cards("JS JC JH JD AS") }],
    ["four trump + ace, right up", { position: 1, upcard: parseCard("JS"), hand: cards("AS KS QS 10S AH") }],
    ["hopeless on lead, dealer picked up", { position: 1, upcard: parseCard("AS"), bids: [...passes(3), ORDER], hand: cards("9S 9H 10H 9D 10D") }],
    ["hopeless on lead, S2 ordered", { position: 1, upcard: parseCard("AS"), bids: [PASS, ORDER], hand: cards("10S 9H 10H 9D 9C") }],
    ["last, 9 or K of trump wins", { position: 4, upcard: parseCard("QS"), bids: [ORDER], discard: parseCard("9D"), hand: cards("9S KS QS AH KD"), tricks: [cards("AC 10C KC")] }],
    ["last, partner's ace winning, could trump", { position: 4, upcard: parseCard("QS"), bids: [ORDER], discard: parseCard("9D"), hand: cards("9S KS QS AH KD"), tricks: [cards("9C AC 10C")] }],
    ["follow with worthless", { position: 3, upcard: parseCard("QS"), bids: [ORDER], hand: cards("9H 10H QH 9D 10D"), tricks: [cards("AH KH")] }],
  ];
  for (const [name, p] of spots) {
    const v = requirePosition(p).view;
    const picks = [1, 2, 3, 4, 5, 6].map((seed) => show(chooseAction(v, { ...BOT_LEVELS.expert, seed }).action));
    const strong = [1, 2, 3, 4, 5, 6].map((seed) => show(chooseAction(v, { ...BOT_LEVELS.strong, seed }).action));
    const r = evaluatePosition(p, { seed: 3, deals: 24, strength: "fast" });
    console.log(name, "| expert:", [...new Set(picks)].join(", "), "| strong:", [...new Set(strong)].join(", "), "| lab:", show(r.options[r.bestByWin]!.action), r.options.map((o) => `${show(o.action)}=${o.points.mean.toFixed(2)}`).join(" "));
  }
}
