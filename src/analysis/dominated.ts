import { type Card, cardStrength, effectiveSuit } from "../engine/cards";
import type { Action } from "../engine/hand";
import type { PlayerView } from "../engine/view";

/**
 * Cards that can never do better than a cheaper one of the same suit: for
 * each option, the index of that cheaper card, or −1.
 *
 * Following to a trick with the jack when the nine loses just the same, or
 * taking it last to play with the king of trump when the nine takes it too,
 * gains nothing whatever the hidden cards are: the trick ends the same way
 * and the better card is gone. The playouts score the two on the same deals,
 * and their figures still drift apart by more than the review's tie line,
 * which is sampling noise between cards that cannot really differ in the
 * dearer one's favour. So the review never names such a card as best and
 * never rates it above the cheaper one (analyze.ts).
 *
 * The same rule as the Hand lab's (`dominated` in src/lab/evaluate.ts),
 * kept here so that the review does not load the lab.
 */
export function dominated(view: PlayerView, actions: readonly Action[]): number[] {
  const out = actions.map(() => -1);
  const trump = view.trump;
  const trick = view.trick;
  if (view.phase !== "play" || !trump || !trick || trick.plays.length === 0) return out;
  const led = effectiveSuit(trick.plays[0]!.card, trump);
  const power = (c: Card) => cardStrength(c, trump, led);
  const winning = Math.max(...trick.plays.map((p) => power(p.card)));
  const last = trick.plays.length === (view.sittingOut === null ? 4 : 3) - 1;
  const rank = (c: Card) => cardStrength(c, trump, effectiveSuit(c, trump));
  actions.forEach((a, i) => {
    if (a.type !== "play") return;
    actions.forEach((b, j) => {
      if (b.type !== "play" || j === i || effectiveSuit(a.card, trump) !== effectiveSuit(b.card, trump) || rank(b.card) >= rank(a.card)) return;
      const bothLose = power(a.card) <= winning && power(b.card) <= winning;
      const bothWin = last && power(a.card) > winning && power(b.card) > winning;
      if ((bothLose || bothWin) && (out[i] === -1 || rank(b.card) < rank((actions[out[i]!] as typeof b).card))) out[i] = j;
    });
  });
  return out;
}
