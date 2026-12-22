import { type Card, cardEquals, createDeck, parseCard } from "../../src/engine/cards";
import { type Action, type HandState, type Seat, applyAction, dealHand, legalActions, nextSeat } from "../../src/engine/hand";
import { createRng, shuffle } from "../../src/engine/rng";
import { DEFAULT_ANALYSIS, type DecisionReview, reviewDecision } from "../../src/analysis/analyze";

/**
 * Single positions put through the review at a match score, for looking at
 * what the score does to a grade:
 *
 *   node scripts/lab/run.mjs scripts/score/spots.ts spot hand="9C 10C 9H 9S 9D" up=JD us=9 them=6 chose=pass
 *
 * `hand` is South's, first to speak, with East dealing (`dealer=0` makes
 * South the dealer; `passes` bids already passed). `us`/`them` is the score
 * of South's side and the other side. `deals` caps the bid sampling.
 */
const cards = (s: string) => s.replaceAll(",", " ").split(" ").filter(Boolean).map(parseCard);

/** A hand as dealt with South holding `hand` and `up` turned; the other cards lie anywhere. */
export function dealt(hand: readonly Card[], up: Card, dealer: Seat, seed = 1, stickTheDealer = true): HandState {
  const rest = shuffle(
    createDeck().filter((c) => !cardEquals(c, up) && !hand.some((h) => cardEquals(h, c))),
    createRng(seed),
  );
  const deck: Card[] = [];
  let seat = nextSeat(dealer);
  for (let i = 0; i < 4; i++) {
    deck.push(...(seat === 0 ? hand : rest.splice(0, 5)));
    seat = nextSeat(seat);
  }
  deck.push(up, ...rest);
  return dealHand(deck, dealer, { stickTheDealer, pointsToWin: 10 });
}

const name = (a: Action) => (a.type === "pass" ? "pass" : a.type === "orderUp" ? `order${a.alone ? " alone" : ""}` : a.type === "callTrump" ? `${a.suit}${a.alone ? " alone" : ""}` : `${a.type} ${a.card.rank}${a.card.suit[0]}`);

export function show(d: DecisionReview): string {
  const m = d.match;
  const lines = [
    `  ${d.grade}: gave up ${d.loss.toFixed(3)} ±${(d.lossError ?? 0).toFixed(3)} on ${d.deals} deals; best ${name(d.best)}` +
      (m ? `; win ${(100 * m.winLoss).toFixed(1)}% ±${(100 * m.winLossError).toFixed(1)}, a point ${(100 * m.point).toFixed(1)}% (rate ${(100 * m.rate).toFixed(1)}%), points say ${name(m.pointsBest)} (gave up ${m.pointsLoss.toFixed(3)})${m.matters ? `, score changes the ${m.matters}` : ""}` : ""),
  ];
  for (const v of d.values) lines.push(`    ${name(v.action).padEnd(16)} value ${v.value.toFixed(3)}${v.points === undefined ? "" : `  points ${v.points.toFixed(3)}  win ${(100 * v.win!).toFixed(1)}%`}`);
  return lines.join("\n");
}

export function spot({ hand = "9C 10C 9H 9S 9D", up = "JD", us = 9, them = 6, chose = "pass", dealer = 3, seed = 1, deals = 400, points = 0 }: { hand?: string; up?: string; us?: number; them?: number; chose?: string; dealer?: number; seed?: number; deals?: number; points?: number }): DecisionReview {
  const before = dealt(cards(hand), parseCard(up), dealer as Seat, seed);
  let s = before;
  while (s.turn !== 0) s = applyAction(s, { type: "pass" });
  const legal = legalActions(s);
  const chosen = legal.find((a) => name(a) === chose);
  if (!chosen) throw new Error(`No such move: ${chose} (${legal.map(name).join(", ")})`);
  const t = performance.now();
  const review = reviewDecision(s, chosen, s.log.length, { ...DEFAULT_ANALYSIS, maxBidSamples: deals }, seed * 7919 + 13, points ? undefined : [us, them]);
  console.log(`${hand} | ${up} up, ${us}-${them}, chose ${chose}${points ? " (no score)" : ""}: ${((performance.now() - t) / 1000).toFixed(1)} s`);
  console.log(show(review));
  return review;
}

/** The donation spots of the tests, each at a few scores. */
export function donations({ deals = 400, seed = 1 }: { deals?: number; seed?: number }): void {
  for (const [us, them] of [[9, 6], [9, 7], [0, 0], [7, 7]] as const) spot({ us, them, deals, seed });
  spot({ hand: "9C 9H 9S 9D AD", us: 7, them: 7, chose: "order", deals, seed });
}
