import { type Action, type Seat, legalActions } from "../../src/engine/hand";
import { type MatchState, applyMatchAction, createMatch, deckFor, firstDealerFor, nextHand } from "../../src/engine/match";
import { dealHand } from "../../src/engine/hand";
import { encodeMatch } from "../../src/engine/record";
import { createRng } from "../../src/engine/rng";
import { observe } from "../../src/engine/view";
import { heuristicAction } from "../../src/ai/heuristic";

/**
 * Finds games to look at the score-aware review with: one in which South,
 * first to speak at 9–6 with a jack turned up to an opponent and nothing
 * to stop a lone hand, passes (a donation missed), and the same game with
 * South ordering it up instead (a donation made).
 *
 *   node scripts/lab/run.mjs scripts/score/scripted.ts find seeds=4000
 *
 * Prints each game as the code a link carries (#g=<code>). The hands before
 * are played by the rule-based player, the other three seats straying now
 * and then so that the score can come out at 9–6.
 */
function playTo(seed: number, hand: number, salt: number): MatchState | null {
  const rng = createRng(seed * 977 + salt);
  let match = createMatch({ seed });
  while (match.handNumber < hand || match.hand.phase === "done") {
    if (match.hand.phase === "done") {
      if (match.winner !== null) return null;
      match = nextHand(match);
      continue;
    }
    const s = match.hand;
    const legal = legalActions(s);
    const stray = s.turn !== 0 && rng() < 0.15;
    match = applyMatchAction(match, stray ? legal[Math.floor(rng() * legal.length)]! : heuristicAction(observe(s, s.turn)));
  }
  return match;
}

function finish(match: MatchState, first: Action): MatchState {
  let m = applyMatchAction(match, first);
  while (m.winner === null) {
    if (m.hand.phase === "done") m = nextHand(m);
    else m = applyMatchAction(m, heuristicAction(observe(m.hand, m.hand.turn)));
  }
  return m;
}

export function find({ seeds = 3000, first = 1, us = 9, them = 6, tries = 300, most = 3 }: { seeds?: number; first?: number; us?: number; them?: number; tries?: number; most?: number }): void {
  let found = 0;
  for (let seed = first; seed < first + seeds && found < most; seed++) {
    for (let hand = 7; hand <= 14; hand++) {
      const dealer = ((firstDealerFor(seed) + hand - 1) % 4) as Seat;
      if (dealer !== 3) continue;
      const deal = dealHand(deckFor(seed, hand), dealer);
      const mine = deal.hands[0]!;
      const up = deal.upcard;
      // Nothing that stops a lone hand: no jack, no ace, no king, at most one small trump.
      if (up.rank !== "J" || mine.some((c) => c.rank === "J" || c.rank === "A" || c.rank === "K") || mine.filter((c) => c.suit === up.suit).length > 1) continue;
      for (let salt = 0; salt < tries; salt++) {
        const at = playTo(seed, hand, salt);
        if (!at || at.scores[0] !== us || at.scores[1] !== them) continue;
        const missed = finish(at, { type: "pass" });
        const made = finish(at, { type: "orderUp", alone: false });
        console.log(`seed ${seed} hand ${hand}: South holds ${mine.map((c) => c.rank + c.suit[0]).join(" ")}, ${up.rank}${up.suit[0]} up, ${us}-${them}`);
        console.log(`  missed (${missed.scores.join("-")}): ${encodeMatch(missed)}`);
        console.log(`  made   (${made.scores.join("-")}): ${encodeMatch(made)}`);
        found++;
        break;
      }
    }
  }
}
