import { describe, expect, it } from "vitest";
import { BOT_LEVELS, type BotLevel, chooseAction } from "../ai/search";
import { type DecisionReview, type HandReview, summarize } from "../analysis/analyze";
import { cardKey } from "../engine/cards";
import { type Action, type Seat, actionEquals, legalActions } from "../engine/hand";
import { type MatchState, applyMatchAction, createMatch, deckFor, nextHand } from "../engine/match";
import { matchHands, replayHand } from "../engine/timeline";
import { observe } from "../engine/view";
import { emptyProgressState, unratedReason, withUnrated } from "../progress/store";
import { skipLine } from "../ui/skipText";
import { botSeed } from "./botSeed";
import { deserializeMatch, serializeMatch } from "./save";
import { type Earlier, deserializeSameCards, earlierHands, handRestart, playedOn, redoFrom, redoHand, restAsBefore, sameCards, sameMatch, serializeSameCards, skipKind, startFrom, withSkip, withoutSkipped, worstGrades } from "./skip";

const YOU: Seat = 0;
const SEED = 20261221;

/** What a table bot of `level` does at the move the match is on: the same call the game loop makes (controller.ts). */
function botMove(match: MatchState, level: BotLevel): Action {
  const hand = match.hand;
  return chooseAction(observe(hand, hand.turn), { ...BOT_LEVELS[level], seed: botSeed(match.seed, match.handNumber, hand.log.length) }).action;
}

/** Plays on from `match` to the end of the hand on the table: the bots at `level`, your seat by `you`. */
function playHand(match: MatchState, level: BotLevel, you: (match: MatchState) => Action): MatchState {
  while (match.hand.phase !== "done") match = applyMatchAction(match, match.hand.turn === YOU ? you(match) : botMove(match, level));
  return match;
}

/** A whole game: the bots at `level`, your seat by `you`. */
function playGame(level: BotLevel, you: (match: MatchState) => Action, seed = SEED): MatchState {
  let match = createMatch({ seed });
  for (;;) {
    match = playHand(match, level, you);
    if (match.winner !== null) return match;
    match = nextHand(match);
  }
}

/** Your seat played by a bot of its own: a stand-in for a person, the same every time. */
const steady = (match: MatchState) => botMove(match, "strong");
/** Your seat played badly: the first legal move, whatever it is. */
const first = (match: MatchState) => legalActions(match.hand)[0]!;
/** Your moves in a hand of an earlier game, played again one by one. */
const asBefore = (earlier: MatchState) => (match: MatchState) => {
  const before = matchHands(earlier)[match.handNumber - 1]!.log[match.hand.log.length]!;
  expect(before.seat).toBe(YOU);
  return before.action;
};

const EARLIER: Earlier = { level: "casual", match: playGame("casual", steady) };
const log = (match: MatchState) => match.hand.log.map((e) => e.action);

describe("skipping hands on cards played before", () => {
  it("a hand played with your earlier moves goes exactly as it went: the bots add nothing new", () => {
    // The whole earlier game again, your moves repeated and every bot asked afresh: the same record.
    const again = playGame("casual", asBefore(EARLIER.match));
    expect(matchHands(again).map((h) => h.log)).toEqual(matchHands(EARLIER.match).map((h) => h.log));

    // So what "Same as last time" takes from the record is what playing it out would give, from any point of a hand.
    const hands = matchHands(EARLIER.match);
    for (const cut of [0, 3, 9]) {
      let match = createMatch({ seed: SEED });
      const same = sameCards(match, match.hand.dealer, EARLIER);
      for (const { action } of hands[0]!.log.slice(0, cut)) match = applyMatchAction(match, action);
      const rest = restAsBefore(same, match, "casual")!;
      expect(rest).not.toBeNull();
      expect(skipKind(same, match, "casual")).toBe("same");
      const played = playHand(match, "casual", asBefore(EARLIER.match));
      expect(log(played).slice(cut)).toEqual(rest);
      let skipped = match;
      for (const action of rest) skipped = applyMatchAction(skipped, action);
      expect(skipped).toEqual(played);
    }
  });

  it("the game can branch: a later hand has the same cards and dealer whatever the score, and the bots never see the score", () => {
    // Hand 1 played differently (your seat plays its first legal move), so the score going into hand 2 differs.
    let match = playHand(createMatch({ seed: SEED }), "casual", first);
    const same = sameCards(match, matchHands(match)[0]!.dealer, EARLIER);
    expect(log(match)).not.toEqual(matchHands(EARLIER.match)[0]!.log.map((e) => e.action));
    let scoresDiffer = false;
    const before = earlierHands(EARLIER);
    for (let n = 2; n <= Math.min(4, before.length) && match.winner === null; n++) {
      match = nextHand(match);
      const then = replayHand(EARLIER.match, n, matchHands(EARLIER.match)[n - 1]!)[0]!;
      // The cards come from the seed and the hand's number, the dealer from the hand's number.
      expect(match.hand).toEqual(then);
      expect(match.hand.hands.flat().map(cardKey).sort()).toEqual(deckFor(SEED, n).slice(0, 20).map(cardKey).sort());
      scoresDiffer ||= match.scores[0] !== before[n - 1]!.scores[0] || match.scores[1] !== before[n - 1]!.scores[1];
      // What a bot is shown has no score in it: only the hand.
      for (const seat of [0, 1, 2, 3] as const) {
        expect(observe(match.hand, seat)).toEqual(observe(then, seat));
        expect(Object.keys(observe(match.hand, seat)).some((key) => /score|point/i.test(key))).toBe(false);
      }
      // So the hand is offered "as last time", and playing it out with your earlier moves gives the earlier hand.
      expect(skipKind(same, match, "casual")).toBe("same");
      match = playHand(match, "casual", asBefore(EARLIER.match));
      expect(match.hand.log).toEqual(matchHands(EARLIER.match)[n - 1]!.log);
    }
    expect(scoresDiffer).toBe(true);
  });

  it("offers the bot instead once you have played differently, at another level, or past the earlier game's end", () => {
    const fresh = createMatch({ seed: SEED });
    const same = sameCards(fresh, fresh.hand.dealer, EARLIER);
    // Up to your first move of hand 1 that had another choice, then a different one.
    let match = fresh;
    const hand = matchHands(EARLIER.match)[0]!;
    for (const { seat, action } of hand.log) {
      const other = seat === YOU ? legalActions(match.hand).find((a) => !actionEquals(a, action)) : undefined;
      if (other) {
        expect(skipKind(same, match, "casual")).toBe("same");
        match = applyMatchAction(match, other);
        break;
      }
      match = applyMatchAction(match, action);
    }
    expect(match.hand.phase).not.toBe("done");
    expect(restAsBefore(same, match, "casual")).toBeNull();
    expect(skipKind(same, match, "casual")).toBe("bot");
    // Other bots would not play the earlier game's moves.
    expect(skipKind(same, fresh, "expert")).toBe("bot");
    // A game that wasn't yours to repeat (shared, or played with friends) has only its cards.
    expect(skipKind(sameCards(fresh, fresh.hand.dealer, null), fresh, "casual")).toBe("bot");
    // A hand the earlier game never reached.
    const beyond = { ...fresh, handNumber: matchHands(EARLIER.match).length + 1 };
    expect(skipKind(same, beyond, "casual")).toBe("bot");
    // Nothing between hands or after the game.
    expect(skipKind(same, playHand(fresh, "casual", steady), "casual")).toBeNull();
    expect(skipKind(same, EARLIER.match, "casual")).toBeNull();
  });

  it("is never offered in a game that wasn't started on the same cards, and such a game is unrated", () => {
    const rated = createMatch({ seed: 99 });
    expect(skipKind(null, rated, "casual")).toBeNull();
    // A record about other cards (or the same cards from another first dealer) is not about this game.
    const fresh = createMatch({ seed: SEED });
    const same = sameCards(fresh, fresh.hand.dealer, EARLIER);
    expect(sameMatch(same, rated)).toBe(false);
    expect(skipKind(same, rated, "casual")).toBeNull();
    expect(skipKind(same, createMatch({ seed: SEED, firstDealer: ((fresh.hand.dealer + 1) % 4) as Seat }), "casual")).toBeNull();
    // "Play these cards" marks the seed before the cards are dealt (main.ts), so the game it starts never moves the rating.
    const state = withUnrated(emptyProgressState(), SEED);
    expect(unratedReason(state, "any-game-on-these-cards", SEED)).toBe("replay");
  });

  it("starts from a later hand with the ones before it as they went", () => {
    const before = earlierHands(EARLIER);
    expect(before.length).toBe(matchHands(EARLIER.match).length);
    expect(before[0]!.scores).toEqual([0, 0]);
    const from = Math.min(3, before.length);
    const start = startFrom(EARLIER, from)!;
    expect(start.match.handNumber).toBe(from);
    expect(start.match.hand.log).toEqual([]);
    expect(start.match.scores).toEqual(before[from - 1]!.scores);
    expect(start.match.history).toEqual(matchHands(EARLIER.match).slice(0, from - 1));
    expect(start.same.skipped).toEqual(Array.from({ length: from - 1 }, (_, i) => ({ hand: i + 1, from: 0, how: "same" })));
    expect(skipKind(start.same, start.match, "casual")).toBe("same");
    expect(startFrom(EARLIER, 1)!.match).toEqual(createMatch({ seed: SEED }));
    expect(startFrom(EARLIER, 0)).toBeNull();
    expect(startFrom(EARLIER, before.length + 1)).toBeNull();
    expect(startFrom(EARLIER, 1.5)).toBeNull();
  });

  it("carries on from a hand played out another way: its result stands, and the next hand can be skipped as before", () => {
    const hands = matchHands(EARLIER.match);
    // Hand 2 from its deal, your seat played by someone else.
    const from = startFrom(EARLIER, 2)!.match;
    const tried = playHand(from, "casual", first);
    const on = playedOn(EARLIER, 2, 0, tried.hand)!;
    expect(on.match.handNumber).toBe(3);
    expect(on.match.scores).toEqual(tried.scores);
    expect(on.match.history).toEqual([hands[0], tried.hand]);
    expect(on.match.hand.hands).toEqual(startFrom(EARLIER, 3)!.match.hand.hands);
    expect(on.same.skipped).toEqual([{ hand: 1, from: 0, how: "same" }, { hand: 2, from: 0, how: "retry" }]);
    expect(skipKind(on.same, on.match, "casual")).toBe("same");
    expect(deserializeSameCards(serializeSameCards(on.same))).toEqual(on.same);
    // From the first hand too: nothing was skipped, but it is still no game to count.
    const opening = playHand(createMatch({ seed: SEED }), "casual", first);
    expect(playedOn(EARLIER, 1, 0, opening.hand)!.same.skipped).toHaveLength(1);
  });

  it("has nothing to carry on to from an unfinished hand, another hand's cards or the hand that ends the game", () => {
    const hands = matchHands(EARLIER.match);
    expect(playedOn(EARLIER, 2, 0, startFrom(EARLIER, 2)!.match.hand)).toBeNull();
    expect(playedOn(EARLIER, 2, 0, hands[2]!)).toBeNull();
    expect(playedOn(EARLIER, hands.length, 0, hands.at(-1)!)).toBeNull();
    expect(playedOn(EARLIER, hands.length + 1, 0, hands.at(-1)!)).toBeNull();
  });

  it("goes back to the deal of this hand once you have moved in it, else of the one before, as often as you like", () => {
    const start = startFrom(EARLIER, 3)!;
    // Hand 3 just dealt, the bots perhaps moved, you not: back to hand 2, the score as it was.
    const two = redoFrom(start.same, start.match)!;
    expect(two.match).toEqual(startFrom(EARLIER, 2)!.match);
    expect(two.same.skipped).toEqual([{ hand: 1, from: 0, how: "same" }, { hand: 2, from: 0, how: "redo" }]);
    expect(skipKind(two.same, two.match, "casual")).toBe("same");
    // Played on to your first move and past it: this hand again.
    let at = two.match;
    while (!at.hand.log.some((e) => e.seat === YOU)) at = applyMatchAction(at, at.hand.turn === YOU ? steady(at) : botMove(at, "casual"));
    expect(redoHand(at)).toBe(2);
    expect(redoFrom(two.same, at)).toEqual(two);
    // And from there to the first hand, before which there is nothing.
    const one = redoFrom(two.same, two.match)!;
    expect(one.match).toEqual(createMatch({ seed: SEED }));
    expect(one.same.skipped).toEqual([{ hand: 1, from: 0, how: "redo" }]);
    expect(redoFrom(one.same, one.match)).toBeNull();
    expect(deserializeSameCards(serializeSameCards(one.same))).toEqual(one.same);
  });

  it("survives a reload part-way: the earlier game and the skipped hands are kept beside the saved match", () => {
    // Hand 1 skipped whole, hand 2 played to its fourth move, then the page closes.
    let { match, same } = startFrom(EARLIER, 2)!;
    for (const { action } of matchHands(EARLIER.match)[1]!.log.slice(0, 4)) match = applyMatchAction(match, action);
    same = withSkip(same, { hand: 1, from: 0, how: "same" });
    const kept = { ...same, earlier: { ...EARLIER, grades: worstGrades(null, matchHands(EARLIER.match).length) } };
    const back = deserializeSameCards(serializeSameCards(kept))!;
    const saved = deserializeMatch(serializeMatch(match, "casual"))!;
    expect(saved).toEqual(match);
    expect(back).toEqual(kept);
    expect(sameMatch(back, saved)).toBe(true);
    expect(restAsBefore(back, saved, "casual")).toEqual(matchHands(EARLIER.match)[1]!.log.slice(4).map((e) => e.action));
    // "Play it instead" goes back to the hand as it was dealt, at the score it was dealt at.
    expect(handRestart(saved, saved.scores)).toEqual(startFrom(EARLIER, 2)!.match);
    // Junk, and a record whose game doesn't read back, are no record.
    expect(deserializeSameCards(null)).toBeNull();
    expect(deserializeSameCards("{")).toBeNull();
    const text = JSON.parse(serializeSameCards(kept)) as { earlier: { code: string }; skipped: unknown[] };
    expect(deserializeSameCards(JSON.stringify({ ...text, earlier: { ...text.earlier, code: "A" } }))).toBeNull();
    expect(deserializeSameCards(JSON.stringify({ ...text, skipped: [{ hand: 0, from: 0, how: "same" }] }))).toBeNull();
    expect(deserializeSameCards(JSON.stringify({ ...text, seed: 5 }))).toBeNull();
  });

  it("leaves the moves made for you out of the review: they are not graded as yours or counted", () => {
    const hands = matchHands(EARLIER.match);
    const decision = (step: number, grade: DecisionReview["grade"], loss: number) => ({ seat: YOU, step, grade, loss, before: { phase: "play" } }) as unknown as DecisionReview;
    const review = summarize(
      YOU,
      hands.slice(0, 3).map((end, i): HandReview => {
        const states = replayHand(EARLIER.match, i + 1, end);
        return { handNumber: i + 1, start: states[0]!, end, states, decisions: [decision(2, "good", 0.1), decision(9, i === 1 ? "blunder" : "best", i === 1 ? 1 : 0)] };
      }),
    );
    expect(review.counts.blunder).toBe(1);
    expect(worstGrades(review, 4)).toEqual([null, "blunder", null, null]);
    // Hand 1 skipped whole, hand 2 from its fifth move: the blunder at step 9 was not yours.
    const own = withoutSkipped(review, [{ hand: 1, from: 0, how: "same" }, { hand: 2, from: 5, how: "bot" }], summarize);
    expect(own.hands.map((h) => h.decisions.map((d) => d.step))).toEqual([[], [2], [2, 9]]);
    expect(own.hands.map((h) => h.skipped)).toEqual([{ from: 0, how: "same" }, { from: 5, how: "bot" }, undefined]);
    expect(own.counts).toMatchObject({ blunder: 0, good: 2, best: 1 });
    expect(own.pointsLost.total).toBeCloseTo(0.2);
    expect(own.accuracy).toBeGreaterThan(review.accuracy);
    expect(withoutSkipped(review, [], summarize)).toBe(review);
    // A hand carried on from its fifth move: what came before is the earlier game's, what follows is yours.
    expect(withoutSkipped(review, [{ hand: 2, from: 5, how: "retry" }], summarize).hands.map((h) => h.decisions.map((d) => d.step))).toEqual([[2, 9], [9], [2, 9]]);
  });

  it("says how a skipped hand came out in one line", () => {
    const hand = matchHands(EARLIER.match)[0]!;
    const line = skipLine(1, hand, [0, 2], "same");
    expect(line).toMatch(/^Hand 1, as last time: (You|West|Partner|East)( alone| called), (euchred|[124] points?) · 0–2$/);
    expect(skipLine(4, hand, [3, 2], "bot")).toMatch(/^Hand 4, finished for you: .* · 3–2$/);
  });
});
