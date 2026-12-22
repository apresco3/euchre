import { writeFileSync } from "node:fs";
import { type Card, cardKey, cardStrength, createDeck, effectiveSuit } from "../../src/engine/cards";
import { type Action, type HandState, type Seat, applyAction, dealHand, legalActions, teamOf } from "../../src/engine/hand";
import { deckFor } from "../../src/engine/match";
import { mixSeed } from "../../src/engine/rng";
import { observe } from "../../src/engine/view";
import { DEFAULT_ANALYSIS, reviewDecision } from "../../src/analysis/analyze";
import { BOT_LEVELS, type BotLevel, chooseAction } from "../../src/ai/search";
import { evaluatePosition } from "../../src/lab/evaluate";
import { LAB_DEALER } from "../../src/lab/position";
import { describe } from "../../src/lab/testing";

/**
 * Plays nobody should get wrong, checked over many random hands: the bots'
 * own cards, the card the review names as best, and the card the lab names.
 *
 *   node scripts/lab/run.mjs scripts/lab/obvious.ts scan hands=1500 out=<file>
 *
 * The rules, each a matter of one card being at least as good as another
 * whatever the hidden cards are:
 *   cheapest winner   last to play and taking the trick: with the lowest card that takes it (the 9 of trump, not the king)
 *   lowest loser      playing a card that can't beat what is winning: the lowest of its suit
 *   leave partner's   last to play with partner winning: not overtaking or trumping it (counted and listed: there can be a reason)
 *   take it           last to play, able to win a trick the other side holds: taking it (counted and listed: holding off can be right)
 * Two cards with nothing between them still out (K♠ and Q♠ in one hand) are the same card and never count against anyone.
 */

export interface Spot {
  readonly state: HandState;
  readonly legal: Card[];
  readonly winning: Card;
  readonly partnerWinning: boolean;
  readonly last: boolean;
}

const SALT = 8123;

/** What a play breaks, if anything. */
export function broken(spot: Spot, card: Card): "cheapest winner" | "lowest loser" | "leave partner's" | "take it" | null {
  const { state, legal, winning, partnerWinning, last } = spot;
  const trump = state.trump!;
  const led = effectiveSuit(state.trick!.plays[0]!.card, trump);
  const power = (c: Card) => cardStrength(c, trump, led);
  const beats = (c: Card) => power(c) > power(winning);
  const mine = state.hands[state.turn]!;
  const gone = new Set([...state.tricks.flatMap((t) => t.plays.map((p) => cardKey(p.card))), ...state.trick!.plays.map((p) => cardKey(p.card)), ...mine.map(cardKey)]);
  /** Lower cards of the same suit that are not the same card in all but name (something still out sits between). */
  const lowerOf = (c: Card, among: Card[]) =>
    among.filter((o) => {
      if (effectiveSuit(o, trump) !== effectiveSuit(c, trump)) return false;
      const rank = (x: Card) => cardStrength(x, trump, effectiveSuit(x, trump));
      if (rank(o) >= rank(c)) return false;
      return createDeck().some((x) => effectiveSuit(x, trump) === effectiveSuit(c, trump) && rank(x) > rank(o) && rank(x) < rank(c) && !gone.has(cardKey(x)));
    });
  if (beats(card)) {
    if (last && partnerWinning && legal.some((c) => !beats(c))) return "leave partner's";
    if (last && lowerOf(card, legal.filter(beats)).length > 0) return "cheapest winner";
    return null;
  }
  if (lowerOf(card, legal.filter((c) => !beats(c))).length > 0) return "lowest loser";
  if (last && !partnerWinning && legal.some(beats)) return "take it";
  return null;
}

export function spotOf(state: HandState): Spot | null {
  if (state.phase !== "play" || state.trick!.plays.length === 0) return null;
  const legal = legalActions(state).map((a) => (a as Extract<Action, { type: "play" }>).card);
  if (legal.length < 2) return null;
  const trump = state.trump!;
  const plays = state.trick!.plays;
  const led = effectiveSuit(plays[0]!.card, trump);
  const top = plays.reduce((a, b) => (cardStrength(b.card, trump, led) > cardStrength(a.card, trump, led) ? b : a));
  const players = state.sittingOut === null ? 4 : 3;
  return { state, legal, winning: top.card, partnerWinning: teamOf(top.seat) === teamOf(state.turn), last: plays.length === players - 1 };
}

const show = (spot: Spot, card: Card) =>
  `trump ${spot.state.trump}, trick ${spot.state.trick!.plays.map((p) => cardKey(p.card)).join(" ")}, hand ${spot.state.hands[spot.state.turn]!.map(cardKey).join(" ")}, played ${cardKey(card)}`;

export function scan({ hands = 300, first = 1, out, lab = 40, review = 40 }: { hands?: number; first?: number; out?: string; lab?: number; review?: number }): void {
  const report: Record<string, unknown> = {};
  const spots: Spot[] = [];
  for (const level of ["expert", "strong", "casual"] as BotLevel[]) {
    const counts: Record<string, number> = { decisions: 0, "cheapest winner": 0, "lowest loser": 0, "leave partner's": 0, "take it": 0 };
    const examples: Record<string, string[]> = {};
    for (let seed = first; seed < first + hands; seed++) {
      let s = dealHand(deckFor(seed, SALT), LAB_DEALER as Seat);
      for (let k = 0; s.phase !== "done"; k++) {
        const { action, values } = chooseAction(observe(s, s.turn), { ...BOT_LEVELS[level], seed: mixSeed(mixSeed(seed, SALT), k) });
        const spot = spotOf(s);
        if (spot && action.type === "play") {
          counts.decisions!++;
          if (level === "expert" && spot.last) spots.push(spot);
          const rule = broken(spot, action.card);
          if (rule) {
            counts[rule]!++;
            // With the bot's own figures for each card (expected points over its sampled deals), where it searched: a card it rated strictly higher was a choice, not a slip.
            const rated = values.map((v) => `${v.action.type === "play" ? cardKey(v.action.card) : "?"} ${v.value.toFixed(2)}`).join(", ");
            if ((examples[rule] ??= []).length < 12) examples[rule]!.push(`hand ${seed}: ${show(spot, action.card)}${rated ? ` [its figures: ${rated}]` : " [played by habit, no search]"}`);
          }
        }
        s = applyAction(s, action);
      }
    }
    report[level] = { hands, counts, examples };
    console.log(level, JSON.stringify(counts));
  }

  // The card the review calls best and the card the lab calls best, last to play, on a spread of those spots.
  const pick = (n: number) => spots.filter((_, i) => i % Math.max(1, Math.floor(spots.length / Math.max(1, n))) === 0).slice(0, n);
  const reviewCounts: Record<string, number> = { decisions: 0 };
  const reviewExamples: string[] = [];
  for (const [i, spot] of pick(review).entries()) {
    const r = reviewDecision(spot.state, legalActions(spot.state)[0]!, spot.state.log.length, { ...DEFAULT_ANALYSIS, allSeats: false }, 500 + i);
    reviewCounts.decisions!++;
    const rule = r.best.type === "play" ? broken(spot, r.best.card) : null;
    if (rule) {
      reviewCounts[rule] = (reviewCounts[rule] ?? 0) + 1;
      reviewExamples.push(show(spot, (r.best as Extract<Action, { type: "play" }>).card));
    }
  }
  report.review = { counts: reviewCounts, examples: reviewExamples };
  console.log("review", JSON.stringify(reviewCounts));
  const labCounts: Record<string, number> = { decisions: 0 };
  const labExamples: string[] = [];
  for (const [i, spot] of pick(lab).entries()) {
    const r = evaluatePosition(describe(spot.state), { seed: 900 + i, deals: 24, strength: "fast" });
    labCounts.decisions!++;
    for (const best of new Set([r.bestByPoints, r.bestByWin])) {
      const action = r.options[best]!.action;
      const rule = action.type === "play" ? broken(spot, action.card) : null;
      if (rule) {
        labCounts[rule] = (labCounts[rule] ?? 0) + 1;
        labExamples.push(show(spot, (action as Extract<Action, { type: "play" }>).card));
      }
    }
  }
  report.lab = { counts: labCounts, examples: labExamples };
  console.log("lab", JSON.stringify(labCounts));
  if (out) writeFileSync(out, JSON.stringify(report, null, 1) + "\n");
}
