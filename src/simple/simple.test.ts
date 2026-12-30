import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { heuristicAction } from "../ai/heuristic";
import type { Outcomes } from "../ai/search";
import type { AnalysisMessage, AnalysisRequest } from "../analysis/analysis.worker";
import { type DecisionReview, type OptionValue, reviewDecision } from "../analysis/analyze";
import { createDeck, effectiveSuit, isLeftBower, isRightBower, parseCard, sameColorSuit } from "../engine/cards";
import { type Action, type HandResult, type HandState, type Seat, applyAction, dealHand, trickWinner, NEW_GAME_RULES, legalActions, scoreHand } from "../engine/hand";
import { type MatchState, applyMatchAction, createMatch, nextHand } from "../engine/match";
import { observe } from "../engine/view";
import type { PuzzleData } from "../puzzles/types";
import { goodMove, mistakeIn, worstMistake } from "./mistake";
import { PUZZLES, inOrder, mark, openPuzzle, plain, puzzleAt } from "./puzzles";
import { OPTIONS, Reviewer } from "./review";
import { CALLED, GLIDE, waitOrTap } from "./pace";
import { LESSONS } from "../lessons/types";
import { lessonQuestion, memoryRound } from "../lessons/lessons";
import { EXPLAINERS, type MemoryPlace, type Part, type Shown, TAUGHT, answerLesson, answerMemory, fateText, givenAway, memoryText, newLesson, newMemory, nextRound, openingSteps, partsText, proofCards, stepLevel, turnedUpText } from "./lesson";
import { RESULT_TEXT, sendFeedback } from "../launch/feedback";
import { answered, attachedText, newNote, pressedSend, roomFor, sendText, written } from "./note";
import { ASK_KEY, COUNT_KEY, GAME_KEY, HERE_KEY, KEPT_KEY, LEARNED_KEY, PLAYED_KEY, PUZZLE_KEY, SEVEN_KEY, TELL_KEY, firstVisit, packGame, read, unpackGame, unpackLesson, unpackMemory, write } from "./save";
import { WORDS, greenSuits } from "./glossary";
import { checkStock, stockOf } from "./stock";
import { reason, why } from "./why";
import { countPuzzle, nextCount } from "../puzzles/count";
import { againText, bidText, calledText, countText, finalText, list, questionText, refusal, resultText, SEVEN, seatMarks, sevenTrump, sortHand, tricksText } from "./words";

const cards = (text: string) => text.split(" ").map(parseCard);

/** A deal with these hands, by seat (South, West, North, East); the rest of the pack goes in the kitty. */
function deal(dealer: Seat, up: string, hands: readonly [string, string, string, string]): HandState {
  const held = hands.map(cards);
  const order = [1, 2, 3, 4].map((i) => held[(dealer + i) % 4]!).flat();
  const used = [...order, parseCard(up)];
  const rest = createDeck().filter((c) => !used.some((u) => u.suit === c.suit && u.rank === c.rank));
  return dealHand([...used, ...rest], dealer);
}
const play = (state: HandState, ...actions: Action[]) => actions.reduce(applyAction, state);
const card = (key: string): Action => ({ type: "play", card: parseCard(key) });
const pass: Action = { type: "pass" };

const HANDS = ["9H 10H KS AS 9S", "AH QH 9D 10D 9C", "KH JH QD 10C QC", "JS QS KC AC KD"] as const;

/** A match played by the rules to its `hands`th hand's end, or to its own. */
function played(seed: number, hands = 99): MatchState {
  let match = createMatch({ seed });
  for (;;) {
    while (match.hand.phase !== "done") match = applyMatchAction(match, heuristicAction(observe(match.hand, match.hand.turn)));
    if (match.winner !== null || match.handNumber >= hands) return match;
    match = nextHand(match);
  }
}

describe("saying it plainly", () => {
  it("tells how a hand came out from the player's side", () => {
    const result = (r: Partial<HandResult>) => ({ kind: "played", makers: 0, makerTricks: 3, alone: false, scoringTeam: 0, points: 1, ...r }) as HandResult;
    expect(resultText(result({}))).toBe("You got three tricks. 1 point for you.");
    expect(resultText(result({ makerTricks: 5, points: 2 }))).toBe("You got all five tricks. 2 points for you.");
    expect(resultText(result({ makerTricks: 2, scoringTeam: 1, points: 2 }))).toBe("You got two tricks, so you were euchred. 2 points for them.");
    expect(resultText(result({ makers: 1, makerTricks: 2, points: 2 }))).toBe("You got three tricks and euchred them. 2 points for you.");
    expect(resultText(result({ makers: 1, makerTricks: 4, scoringTeam: 1 }))).toBe("You got one trick. 1 point for them.");
    expect(resultText(result({ makers: 1, makerTricks: 5, scoringTeam: 1, points: 2 }))).toBe("You got no tricks. 2 points for them.");
    expect(againText(result({ makerTricks: 4 }), result({ makerTricks: 2 }))).toBe("This time you got four tricks. The first time you got two.");
    expect(againText(result({}), result({}))).toBe("This time you got three tricks. The same as before.");
    expect(finalText([10, 6])).toBe("You won 10 to 6");
    expect(finalText([8, 11])).toBe("They won 11 to 8");
  });

  it("asks one question at a time", () => {
    const start = deal(3, "9C", ["9H 10H KS AS 9S", "AH QH 9D 10D JD", "KH JH QD 10C QC", "JS QS KC AC KD"]);
    expect(questionText(start)).toBe("Clubs is turned up. Do you want it as trump?");
    expect(questionText(play(start, pass, pass, pass, pass))).toBe("Clubs is out. Do you want to pick trump?");
    expect(bidText(1, { type: "orderUp", alone: false }, { ...start, dealer: 0 })).toBe("Left calls clubs. You pick it up.");
    expect(list(["a", "b", "c"], "or")).toBe("a, b or c");
  });

  it("tells who called trump, going alone included, and how the tricks stand from then on", () => {
    const start = deal(3, "9C", ["9H 10H KS AS 9S", "AH QH 9D 10D JD", "KH JH QD 10C QC", "JS QS KC AC KD"]);
    expect(tricksText(start)).toBe("");
    const called = play(start, pass, { type: "orderUp", alone: false });
    expect(calledText(called)).toBe("Left called clubs");
    expect(tricksText(called)).toBe("Tricks: You 0, Them 0");
    expect(calledText(play(start, pass, { type: "orderUp", alone: true }))).toBe("Left called clubs, alone");
    const { hand } = played(5, 1);
    const ours = hand.tricks.filter((t) => t.winner === 0 || t.winner === 2).length;
    expect(tricksText(hand)).toBe(`Tricks: You ${ours}, Them ${hand.tricks.length - ours}`);
  });

  it("says why a card can't be played, the left bower included", () => {
    // Clubs are trump, so the jack of spades is one.
    const start = deal(3, "9C", ["9S JS AH KH QH", "10S AS 9D 10D JD", "KS QS QD KD AD", "10C QC KC AC 10H"]);
    const called = play(start, { type: "orderUp", alone: false }, { type: "discard", card: parseCard("10H") });
    const spades: HandState = { ...called, trick: { leader: 1, plays: [{ seat: 1, card: parseCard("10S") }], winner: null } };
    expect(refusal(spades, parseCard("AH"))).toBe("You have to follow spades.");
    expect(refusal(spades, parseCard("JS"))).toBe("That jack is trump. You have to follow spades.");
    expect(refusal(spades, parseCard("9S"))).toBeNull();
    const clubs: HandState = { ...called, trick: { leader: 1, plays: [{ seat: 1, card: parseCard("9C") }], winner: null } };
    expect(refusal(clubs, parseCard("9S"))).toBe("You have to follow clubs. Your jack of spades is a trump.");
    expect(refusal(called, parseCard("AH"))).toBeNull();
  });

  it("holds the hand with trump first and the colours apart", () => {
    const keys = (hand: readonly { rank: string; suit: string }[]) => hand.map((c) => c.rank + c.suit[0]!.toUpperCase()).join(" ");
    expect(keys(sortHand(cards("9H JD AS KC AH"), "hearts"))).toBe("JD AH 9H AS KC");
    expect(keys(sortHand(cards("9H 9D AS KC AH"), null))).toMatch(/^(AS|KC) (AH 9H|9D) (AS|KC) (AH 9H|9D)$/);
  });
});

describe("who called what", () => {
  it("stays up for a good two seconds, and is at the name before anything else happens", () => {
    expect(CALLED.up).toBeGreaterThanOrEqual(2200);
    expect(CALLED.up).toBeLessThanOrEqual(2400);
    expect(GLIDE).toBeLessThan(CALLED.away);
  });

  it("goes on by itself, or at a tap that counts", async () => {
    vi.useFakeTimers();
    try {
      const table = new EventTarget();
      const over = vi.fn();
      void waitOrTap(CALLED.up, table, () => true).then(over);
      await vi.advanceTimersByTimeAsync(CALLED.up - 1);
      expect(over).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(over).toHaveBeenCalledTimes(1);

      let counts = false;
      const heard = vi.fn(() => counts);
      const tapped = vi.fn();
      void waitOrTap(CALLED.up, table, heard).then(tapped);
      table.dispatchEvent(new Event("pointerdown"));
      await vi.advanceTimersByTimeAsync(100);
      expect(tapped).not.toHaveBeenCalled();
      counts = true;
      table.dispatchEvent(new Event("pointerdown"));
      await vi.advanceTimersByTimeAsync(0);
      expect(tapped).toHaveBeenCalledTimes(1);
      // Nothing is left listening.
      table.dispatchEvent(new Event("pointerdown"));
      expect(heard).toHaveBeenCalledTimes(2);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("the dealer's mark", () => {
  const start = (dealer: Seat) => deal(dealer, "9C", ["9H 10H KS AS 9S", "AH QH 9D 10D JD", "KH JH QD 10C QC", "JS QS KC AC KD"]);
  const seats = [0, 1, 2, 3] as const;

  it("is at the dealer's seat alone, whoever deals, and your name is there for it", () => {
    for (const dealer of seats) {
      const marks = seats.map((s) => seatMarks(start(dealer), s));
      expect(marks.map((m) => m.dealer)).toEqual(seats.map((s) => s === dealer));
      expect(marks.map((m) => m.named)).toEqual([dealer === 0, true, true, true]);
      expect(marks.some((m) => m.called)).toBe(false);
    }
  });

  it("stays beside what the dealer called, and when they sit out", () => {
    const own = play(start(3), pass, pass, pass, { type: "orderUp", alone: false });
    expect(seatMarks(own, 3)).toEqual({ dealer: true, called: true, named: true });
    expect(seatMarks(own, 0).named).toBe(false);
    // Left goes alone, and Right, who dealt, sits out.
    const lone = play(start(3), pass, { type: "orderUp", alone: true });
    expect(lone.sittingOut).toBe(3);
    expect(seatMarks(lone, 3)).toEqual({ dealer: true, called: false, named: true });
    expect(seatMarks(lone, 1)).toEqual({ dealer: false, called: true, named: true });
  });

  it("can be read on everything it stands on", () => {
    const css = readFileSync("src/simple/simple.css", "utf8");
    const light = (hex: string) => {
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)) as [number, number, number];
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const color = (name: string) => light(new RegExp(`--${name}: (#[0-9a-f]{6})`).exec(css)![1]!);
    const contrast = (a: number, b: number) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    expect(contrast(color("dealer"), color("green"))).toBeGreaterThan(4.5);
    expect(contrast(color("dealer"), color("ink"))).toBeGreaterThan(4.5);
    expect(contrast(color("dealer-deep"), color("yellow"))).toBeGreaterThan(4.5);
    expect(contrast(color("dealer-deep"), color("cream"))).toBeGreaterThan(4.5);
  });
});

const none: Outcomes = { euchred: 0, makerOne: 0, march: 0, loner: 0, oppEuchred: 0, oppOne: 0, oppMarch: 0, oppLoner: 0 };

/** A reviewed decision with these figures. */
function decision(before: HandState, chosen: Action, best: Action, values: OptionValue[], more: Partial<DecisionReview> = {}): DecisionReview {
  const value = (a: Action) => values.find((v) => JSON.stringify(v.action) === JSON.stringify(a))!.value;
  return { step: 0, seat: 0, before, chosen, best, chosenValue: value(chosen), bestValue: value(best), values, loss: value(best) - value(chosen), grade: "mistake", lossError: 0.05, ...more };
}

describe("choosing the one thing to say", () => {
  const start = deal(3, "9C", ["9H 10H KS AS 9S", "AH QH 9D 10D JD", "KH JH QD 10C QC", "JS QS KC AC KD"]);
  const lead = play(start, { type: "orderUp", alone: false }, { type: "discard", card: parseCard("KD") });
  const two = (loss: number, more: Partial<DecisionReview> = {}) => decision(lead, card("9H"), card("AS"), [{ action: card("9H"), value: -loss }, { action: card("AS"), value: 0 }], more);

  it("speaks up only about what is costly and sure", () => {
    expect(mistakeIn(two(0.5))).toMatchObject({ chosen: card("9H"), better: card("AS") });
    expect(mistakeIn(two(0.2))).toBeNull();
    expect(mistakeIn(two(0.5, { lossError: 0.25 }))).toBeNull();
    expect(mistakeIn(two(0.5, { provisional: true }))).toBeNull();
    expect(mistakeIn(two(0.5, { grade: "forced" }))).toBeNull();
  });

  it("says nothing where only the score makes it wrong", () => {
    const scored = decision(lead, card("9H"), card("AS"), [{ action: card("9H"), value: -0.5, points: 0.1 }, { action: card("AS"), value: 0, points: 0 }]);
    expect(mistakeIn(scored)).toBeNull();
  });

  it("takes the costliest, and the earlier of two alike", () => {
    expect(worstMistake([two(0.4, { step: 2 }), two(0.9, { step: 4 }), two(0.9, { step: 6 }), two(0.1)])?.step).toBe(4);
    expect(worstMistake([two(0.1)])).toBeNull();
    expect(worstMistake([])).toBeNull();
  });

  it("speaks of going alone, and says why", () => {
    const up = (alone: boolean): Action => ({ type: "orderUp", alone });
    const strong = deal(3, "9C", ["JC JS AC KC AH", "9H 10H QH KH 9D", "10D JD QD KD AD", "9S 10S QS KS AS"]);
    const values = [
      { action: pass, value: -1, outcomes: none },
      { action: up(false), value: 1.5, outcomes: { ...none, makerOne: 0.4, march: 0.6 } },
      { action: up(true), value: 3.5, outcomes: { ...none, loner: 0.9, makerOne: 0.1 } },
    ];
    expect(mistakeIn(decision(strong, up(false), up(true), values))?.better).toEqual(up(true));
    expect(why(observe(strong, 0), up(false), up(true), values)).toMatch(/go alone/);
    expect(why(observe(strong, 0), pass, up(true), values)).toMatch(/strong enough to go alone/);
  });

  it("praises only the best move, and only where it mattered", () => {
    const lone = (best: number, other: number, chosen = "AS") =>
      goodMove(decision(lead, card(chosen), card("AS"), [{ action: card("AS"), value: best }, { action: card("9H"), value: other }], { grade: chosen === "AS" ? "best" : "good" }));
    expect(lone(0.5, 0)).toBe(true);
    expect(lone(0.1, 0)).toBe(false);
    expect(lone(0.1, 0, "9H")).toBe(false);
    // The queen of hearts of Shan's hand: level with the nine, a little better than a trump.
    const values = [["QD", 0.93], ["10D", 0.93], ["QH", 1.105], ["9H", 1.097]].map(([c, value]) => ({ action: card(c as string), value: value as number }));
    expect(goodMove(decision(lead, card("QH"), card("QH"), values, { grade: "best" }))).toBe(false);
  });

  it("gives a reason for keeping the last two trump, and falls back on how it came out", () => {
    // You called diamonds and lead from both bowers and three others.
    const start2 = deal(3, "9S", ["JD JH 9C KC 10C", "AH QH 9D 10D 9H", "KH KD QD AS QC", "JS QS AC KS 10S"]);
    const lead2 = play(start2, pass, pass, pass, pass, { type: "callTrump", suit: "diamonds", alone: false });
    const values = (a: number, b: number) => [
      { action: card("JD"), value: 0, outcomes: { ...none, makerOne: a, euchred: 1 - a } },
      { action: card("10C"), value: 0.4, outcomes: { ...none, makerOne: b, euchred: 1 - b } },
      { action: card("9C"), value: 0.4, outcomes: { ...none, makerOne: b, euchred: 1 - b } },
    ];
    expect(why(observe(lead2, 0), card("JD"), card("10C"), values(0.6, 0.8))).toMatch(/only two trump left/);
    expect(why(observe(lead2, 0), card("9C"), card("10C"), values(0.6, 0.8).map((v, i) => (i === 2 ? { ...v, outcomes: { ...none, makerOne: 0.6 } } : v)))).not.toMatch(/looks close/);
  });

  it("never makes a danger of a trump Partner is known to have", () => {
    // From a player's note: you called hearts, Partner dealt and picked up the right bower, and you lead the left to the third trick.
    const order: Action = { type: "orderUp", alone: false };
    const throwQC: Action = { type: "discard", card: parseCard("QC") };
    const cardsOf = (keys: string) => keys.split(" ").map(card);
    const [you, them, partner, right] = ["QD JC 10H 9C JD", "10D AC JS KD KS", "10S QH 9H QC KH", "AD KC 10C QS AS"];
    const withPartner = observe(play(deal(2, "JH", [you, them, partner, right]), pass, order, throwQC, ...cardsOf("AD QD 10D 9H 10S QS 10H JS")), 0);
    const values = [
      { action: card("9C"), value: 1.72, outcomes: { ...none, makerOne: 0.28, march: 0.72 } },
      { action: card("JD"), value: 1.32, outcomes: { ...none, makerOne: 0.68, march: 0.32 } },
    ];
    expect(why(withPartner, card("JD"), card("9C"), values)).toBe("Your side gets the point either way. Lead the nine of clubs instead of the left bower, and you take all five tricks more often.");
    expect(why(withPartner, card("JD"), card("9C"), [])).toBe("The left bower is your last trump, and they have nothing that beats it. Save it to stop their good cards.");
    // The same cards with an opponent the dealer: the danger is real, and said as ever.
    const withThem = observe(play(deal(1, "JH", [you, partner, them, right]), pass, pass, order, throwQC, ...cardsOf("10D AD QD 9H 10S KS QS 10H")), 0);
    for (const v of [values, []]) expect(why(withThem, card("JD"), card("9C"), v)).toBe("The right bower is still out and beats your left bower. Leading it could lose the trick and a trump too.");
    // Partner has the last trump there is: there is none of theirs to pull out before the ace.
    const last = play(deal(2, "QC", ["QD 9C KC AC AS", "JD JS 10H QH KS", "KD JC 9D 9S 9H", "10D 10C JH AH KH"]), pass, order, { type: "discard", card: parseCard("9S") }, ...cardsOf("10D QD JD KD JC 10C 9C JS 9D JH KC 10H"));
    expect(why(observe(last, 0), card("AS"), card("AC"), [])).not.toMatch(/pull out|can't be trumped|before they/);
    // Partner's ace, picked up, can't come down from the player after you.
    const ace = play(deal(2, "AH", ["9H KH JD AS JS", "QC 10C 10D 9D 10S", "KC JC KD QS 9S", "AC 9C AD KS QD"]), pass, order, { type: "discard", card: parseCard("9S") }, card("AC"));
    expect(why(observe(ace, 0), card("9H"), card("KH"), [])).toBe("Left still has to play and could beat the nine of hearts. Now they can only beat the king of hearts with the right bower.");
    // Nor is one that Right picked up gone, though Right has played to this trick and can't use it here.
    const up: readonly Action[] = [pass, pass, pass, order];
    const led = play(deal(3, "JS", ["KS JC KD 9H QD", "AC QS JD KC JH", "9C KH QC 9S 10D", "9D AS QH 10C 10H"]), ...up, { type: "discard", card: parseCard("9D") }, ...cardsOf("9H JH KH 10H 9C 10C"));
    expect(why(observe(led, 0), card("KS"), card("JC"), [])).toBe("Left still has to play and could beat the king of spades. They can't beat the left bower now.");
    const trumped = play(deal(3, "JS", ["KC 10S 10D AS QS", "JD AD QD 10H 9C", "KH 9H 10C JC KD", "AC 9S KS QH 9D"]), ...up, { type: "discard", card: parseCard("QH") }, ...cardsOf("10D JD KD 9D 9H 9S"));
    expect(why(observe(trumped, 0), card("10S"), card("AS"), [])).toBe("Left still has to play and could beat the ten of spades. Now they can only beat the ace of spades with the left bower.");
  });

  it("never calls a suit safer that the other side is known to be out of, nor blames them for your own ace", () => {
    // Right has shown out of clubs: a club led will be trumped, however few are left to beat it.
    const order: Action = { type: "orderUp", alone: false };
    const s = play(deal(3, "JD", ["KH JC AD KC QC", "10S 9S 10D 10H KD", "AC 10C 9C 9D JS", "QH KS QD AH QS"]), pass, pass, pass, order, { type: "discard", card: parseCard("QH") }, ..."JC 10D 9C QS 9S JS KS AD".split(" ").map(card));
    expect(reason(observe(s, 0), card("KH"), card("KC"), [])).toBeNull();
    // Left trumped a diamond and Right a heart: more diamonds than hearts are still out, but Left has none of them.
    const trumped = play(deal(2, "JS", ["KH QD AH JC AD", "9C AC QH 10S 9S", "10H QC KS JH 9H", "JD QS KD 10D 10C"]), order, { type: "discard", card: parseCard("QC") }, ..."10D QD 9S KS 9H QS KH QH 10C JC 9C 10H".split(" ").map(card));
    expect(reason(observe(trumped, 0), card("AH"), card("AD"), [])).toBeNull();
    // Right turned the ten of spades down, and the only spade above your king is your ace.
    const diamonds: Action = { type: "callTrump", suit: "diamonds", alone: false };
    const down = play(deal(3, "10S", ["JS 10C KS 9D AS", "JC QC 10H QD 9H", "9C KC AD JD 10D", "QH AH JH 9S KD"]), pass, pass, pass, pass, pass, pass, diamonds);
    expect(reason(observe(down, 0), card("KS"), card("AS"), [])).toBe("Your ace of spades wins unless someone trumps it.");
  });

  it("doesn't recommend a pass that is only a wait to go alone, nor talk down a call that nearly always makes", () => {
    const up: Action = { type: "orderUp", alone: false };
    const values = (loner: number, euchred: number) => [
      { action: pass, value: 1, outcomes: { ...none, loner } },
      { action: up, value: 0, outcomes: { ...none, euchred } },
    ];
    expect(mistakeIn(decision(start, up, pass, values(0.5, 0.6)))).toBeNull();
    expect(mistakeIn(decision(start, up, pass, values(0, 0.1)))).toBeNull();
    expect(mistakeIn(decision(start, up, pass, values(0, 0.6)))?.better).toEqual(pass);
  });

  it("judges on what the player could see: the hidden cards make no difference", () => {
    const spots = [HANDS, [HANDS[0], "KH JH QD 10C QC", "AH QH 9D 10D 9C", HANDS[3]] as const].map((hands) => deal(2, "JD", hands));
    const review = (s: HandState) => {
      const mine = play(s, pass);
      expect(mine.turn).toBe(0);
      return reviewDecision(mine, pass, 1, { ...OPTIONS, samples: 20, maxSamples: 20, maxBidSamples: 20 }, 7).values.map((v) => v.value);
    };
    expect(review(spots[0]!)).toEqual(review(spots[1]!));
  });
});

describe("trying again from a moment", () => {
  it("plays out from there with the same cards and leaves the game as it was", () => {
    const match = played(11, 1);
    const kept = packGame(match);
    let state = createMatch({ seed: 11 }).hand;
    const states = [state, ...match.hand.log.map(({ action }) => (state = applyAction(state, action)))];
    const at = match.hand.log.findIndex((e) => e.seat === 0 && e.action.type === "play");
    let again = states[at]!;
    expect(again.turn).toBe(0);
    while (again.phase !== "done") again = applyAction(again, heuristicAction(observe(again, again.turn)));
    // The same moves, the same end; and the game itself has not moved.
    expect(again.result).toEqual(match.hand.result);
    expect(packGame(match)).toBe(kept);
  });
});

describe("keeping the game", () => {
  it("comes back at any point, finished or not", () => {
    const whole = played(5);
    expect(whole.winner).not.toBeNull();
    expect(unpackGame(packGame(whole))).toEqual(whole);
    const saved = JSON.parse(packGame(whole)) as { moves: string };
    for (let n = 0; n <= saved.moves.length; n += 7) {
      const part = JSON.stringify({ ...saved, moves: saved.moves.slice(0, n) });
      const back = unpackGame(part)!;
      expect(packGame(back)).toBe(part);
    }
  });

  it("starts afresh from anything else", () => {
    const good = JSON.parse(packGame(played(5, 2))) as Record<string, unknown>;
    for (const text of [null, "", "{", "null", "[]", "7", '"x"', "{}", ...[{ v: 2 }, { seed: "1" }, { dealer: 9 }, { moves: 5 }, { moves: "AAAA" }, { moves: "é" }, { moves: "w".repeat(9000) }].map((bad) => JSON.stringify({ ...good, ...bad }))]) {
      expect(unpackGame(text)).toBeNull();
    }
  });

  it("keeps its names apart, so that no setting writes over another", () => {
    const names = [ASK_KEY, PLAYED_KEY, TELL_KEY, GAME_KEY, PUZZLE_KEY, HERE_KEY, KEPT_KEY, COUNT_KEY, LEARNED_KEY, SEVEN_KEY];
    expect(new Set(names).size).toBe(names.length);
    for (const name of names) expect(name).toMatch(/^euchre\.simple\./);
  });

  it("knows a first visit from the page's own names alone", () => {
    const holding = (...keys: string[]) => () => ({ length: keys.length, key: (i: number) => keys[i] ?? null }) as unknown as Storage;
    expect(firstVisit(holding())).toBe(true);
    // The app's own storage, and the counts, say nothing of this page.
    expect(firstVisit(holding("euchre.settings", "euchre.launch.visits"))).toBe(true);
    for (const key of [PLAYED_KEY, GAME_KEY, LEARNED_KEY]) expect(firstVisit(holding("euchre.settings", key))).toBe(false);
    // Where nothing can be kept they would be asked every time.
    expect(firstVisit(() => { throw new Error("blocked"); })).toBe(false);
  });

  it("carries on when storage is blocked or full", () => {
    const blocked = (): Storage => {
      throw new Error("blocked");
    };
    const full = () => ({ setItem: () => { throw new Error("full"); } }) as unknown as Storage;
    expect(read("euchre.simple.game", blocked)).toBeNull();
    expect(() => write("euchre.simple.game", "x", blocked)).not.toThrow();
    expect(() => write("euchre.simple.game", "x", full)).not.toThrow();
  });
});

describe("puzzles", () => {
  it("keeps to the kinds that explain themselves, easy to hard", () => {
    expect(PUZZLES.length).toBeGreaterThan(80);
    expect(PUZZLES.every(plain)).toBe(true);
    expect(PUZZLES.some((p) => p.cat === "loners" || p.best.includes("!"))).toBe(false);
    expect(PUZZLES.map((p) => p.level)).toEqual(PUZZLES.map((p) => p.level).sort());
    expect(inOrder(PUZZLES)).toHaveLength(PUZZLES.length);
  });

  it("goes round, and past any that can't be read", () => {
    const ids = PUZZLES.map((p) => p.id);
    expect(puzzleAt(null)).toBe(0);
    expect(puzzleAt("gone")).toBe(0);
    // One taken out of the pack leaves its place to the one put in for it.
    const heir = PUZZLES.findIndex((p) => p.was !== undefined);
    expect(heir).toBeGreaterThan(0);
    expect(puzzleAt(PUZZLES[heir]!.was!)).toBe(heir);
    expect(puzzleAt(ids[3]!)).toBe(3);
    expect(puzzleAt(ids.at(-1)!, 1)).toBe(0);
    const bad = [{ ...PUZZLES[0]!, acts: "XX" }, {} as PuzzleData, PUZZLES[1]!];
    expect(openPuzzle(0, bad)?.index).toBe(2);
    expect(openPuzzle(0, bad.slice(0, 2))).toBeNull();
  });

  it("marks answers, and gives every wrong one a plain reason", () => {
    PUZZLES.forEach((p, i) => {
      const open = openPuzzle(i)!;
      if (open.index !== i) return;
      const d = open.decision;
      expect(mark(d, d.best).right).toBe(true);
      expect(mark(d, d.chosen).right, p.id).toBe(false);
      for (const { action } of d.values) {
        if (("alone" in action && action.alone) || mark(d, action).right) continue;
        // How often a side scores, "6 times in 10", is the one figure told: where nothing on the table gives a reason.
        const text = why(observe(d.before, 0), action, d.best, d.values).replace(/ about \d+ times in 10 with (.*), and \d+ in 10 with /, " more often with $1 than with ");
        // No other figures, no symbols, no words of the trade beyond what a kitchen table uses; short enough to read.
        expect(text, p.id).not.toMatch(/[%\d♠♥♣♦]|undefined|null|South|West|North|East|march|loner|void|ruff|boss|green|next\b.*suit/);
        expect(text.length, text).toBeLessThan(190);
        expect(text.split(/\. /).length, text).toBeLessThanOrEqual(3);
      }
    });
  });
});

describe("the background review", () => {
  class FakeWorker {
    static made: FakeWorker[] = [];
    onmessage: ((e: { data: AnalysisMessage }) => void) | null = null;
    onerror: (() => void) | null = null;
    asked: AnalysisRequest[] = [];
    constructor() {
      FakeWorker.made.push(this);
    }
    postMessage(request: AnalysisRequest): void {
      this.asked.push(request);
    }
    terminate(): void {}
    answer(review: unknown): void {
      this.onmessage!({ data: { type: "decision", id: this.asked.at(-1)!.id, review } as AnalysisMessage });
    }
  }
  const question = { before: deal(3, "9C", ["9H 10H KS AS 9S", "AH QH 9D 10D JD", "KH JH QD 10C QC", "JS QS KC AC KD"]), chosen: pass, step: 0, seed: 1 };

  it("asks once for each move, and shares the work out", async () => {
    FakeWorker.made = [];
    const reviewer = new Reviewer(() => new FakeWorker() as unknown as Worker, 1);
    const [a, b] = [reviewer.look("a", question), reviewer.look("b", question)];
    expect(reviewer.look("a", question)).toBe(a);
    const worker = FakeWorker.made[0]!;
    expect(worker.asked).toHaveLength(1);
    worker.answer("first");
    expect(await a).toBe("first");
    worker.answer("second");
    expect(await b).toBe("second");
    expect(FakeWorker.made).toHaveLength(1);
  });

  it("deals a position once before the move, and looks at each move on those deals", async () => {
    FakeWorker.made = [];
    const reviewer = new Reviewer(() => new FakeWorker() as unknown as Worker, 1);
    const tick = () => new Promise((r) => setTimeout(r, 0));
    const reply = (worker: FakeWorker, review: unknown, progress: unknown) => worker.onmessage!({ data: { type: "decision", id: worker.asked.at(-1)!.id, review, progress } as AnalysisMessage });
    reviewer.prepare("here", [
      { key: "here>a", question },
      { key: "here>b", question },
    ]);
    const worker = FakeWorker.made[0]!;
    // First the deals, stopped short and handed back whatever they show.
    expect(worker.asked[0]!.options).toMatchObject({ firstLook: true, keepProgress: true });
    reply(worker, { deals: 40 }, "forty");
    await tick();
    // Then the likeliest move, on those deals.
    expect(worker.asked[1]).toMatchObject({ progress: "forty", options: { keepProgress: true } });
    expect(worker.asked[1]!.options.firstLook).toBeUndefined();
    reply(worker, { deals: 160, grade: "best" }, "all");
    await tick();
    // The move made was the one already looked at: nothing more is asked, and the other move is left alone.
    const asked = worker.asked.length;
    expect(await reviewer.look("here>a", question, "here")).toMatchObject({ grade: "best" });
    // A move not reached yet is looked at on everything dealt so far.
    reply(worker, { deals: 160 }, "all");
    const other = reviewer.look("here>c", question, "here");
    await tick();
    expect(worker.asked.at(-1)).toMatchObject({ progress: "all" });
    expect(worker.asked.length).toBeLessThanOrEqual(asked + 1);
    reply(worker, { deals: 200, grade: "mistake" }, "more");
    expect(await other).toMatchObject({ grade: "mistake" });
  });

  it("answers null, and never hangs, when workers fail or a hand is left behind", async () => {
    const broken = new Reviewer(() => {
      throw new Error("no workers here");
    }, 1);
    expect(await broken.look("a", question)).toBeNull();
    FakeWorker.made = [];
    const reviewer = new Reviewer(() => new FakeWorker() as unknown as Worker, 1);
    const [a, b] = [reviewer.look("a", question), reviewer.look("b", question)];
    reviewer.clear();
    expect(await b).toBeNull();
    FakeWorker.made[0]!.onerror!();
    expect(await a).toBeNull();
  });
});

describe("the seven trump", () => {
  it("are shown strongest first, the other jack of the same color second", () => {
    const keys = (suit: Parameters<typeof sevenTrump>[0]) => sevenTrump(suit).map((c) => c.rank + c.suit[0]!.toUpperCase()).join(" ");
    expect(keys(SEVEN.suit)).toBe("JS JC AS KS QS 10S 9S");
    expect(keys("clubs")).toBe("JC JS AC KC QC 10C 9C");
    expect(keys("hearts")).toBe("JH JD AH KH QH 10H 9H");
    expect(keys("diamonds")).toBe("JD JH AD KD QD 10D 9D");
    expect(SEVEN.example).toContain(SEVEN.suit);
    expect(Object.values(SEVEN).flat().join(" ")).not.toMatch(/[!\u2013\u2014]/);
  });

  it("come up the first time only, and with storage blocked once a visit", async () => {
    const fresh = async () => {
      vi.resetModules();
      return import("./save");
    };
    const kept = new Map<string, string>();
    const storage = () => ({ getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) }) as unknown as Storage;
    const first = await fresh();
    expect(first.seen("count", storage)).toBe(false);
    first.sawIt("count", storage);
    expect(first.seen("count", storage)).toBe(true);
    expect([...kept.keys()]).toEqual([SEVEN_KEY]);
    // Another day.
    expect((await fresh()).seen("count", storage)).toBe(true);

    const blocked = (): Storage => {
      throw new Error("blocked");
    };
    const shut = await fresh();
    expect(shut.seen("count", blocked)).toBe(false);
    expect(() => shut.sawIt("count", blocked)).not.toThrow();
    expect(shut.seen("count", blocked)).toBe(true);
  });
});

describe("lessons", () => {
  const some = (n: number) => TAUGHT.flatMap((lesson) => ([1, 2, 3] as const).flatMap((level) => Array.from({ length: n }, (_, seed) => lessonQuestion({ lesson, level, seed }))));
  const key = (c: { rank: string; suit: string }) => c.rank + c.suit[0]!.toUpperCase();

  const rowsOf = (parts: readonly Part[]) => parts.flatMap((p) => (Array.isArray(p) ? [p as readonly Shown[]] : []));

  it("explain themselves in a few plain lines, with the right cards", () => {
    for (const { title, steps } of Object.values(EXPLAINERS)) {
      for (const parts of steps) {
        const words = `${title} ${partsText(parts)}`;
        expect(words).not.toMatch(/[!\u2013\u2014]|colour|undefined/);
        expect(words.split(" ").length, title).toBeLessThan(62);
      }
    }
    const boss = rowsOf(EXPLAINERS.boss.steps[0]!)[0]!;
    expect(boss.map((s) => [s.card.rank, !!s.dim, !!s.mark])).toEqual([["A", true, false], ["K", false, true], ["Q", false, false], ["J", false, false]]);
  });

  it("track an off-suit through two tricks that could be played", () => {
    const [one, two, three, four] = EXPLAINERS.suits.steps.map(rowsOf);
    expect(one![0]!.map((s) => key(s.card))).toEqual(["AH", "KH", "QH", "JH", "10H", "9H"]);
    const seat = (s: Shown) => ["You", "Left", "Partner", "Right"].indexOf(s.caption!) as Seat;
    const plays = (row: readonly Shown[]) => row.map((s) => ({ seat: seat(s), card: s.card }));
    const [trick, after] = two!;
    // Round the table from Left, and in every trick the one marked wins.
    expect(plays(trick!).map((p) => p.seat)).toEqual([1, 2, 3, 0]);
    for (const row of [trick!, three![0]!, four![0]!]) expect(trickWinner(plays(row), "spades")).toBe(seat(row.find((s) => s.mark)!));
    const left = after!.filter((s) => !s.dim).map((s) => key(s.card));
    expect(left).toEqual(["AH", "9H"]);
    expect([...left, ...trick!.map((s) => key(s.card))].sort()).toEqual(one![0]!.map((s) => key(s.card)).sort());
    // The winner leads one of the two that are left, both theirs; the others have no hearts to play, and in the last no trump.
    expect(seat(trick!.find((s) => s.mark)!)).toBe(0);
    expect([three!, four!].map((r) => key(r[0]![0]!.card))).toEqual(left);
    expect(plays(three![0]!).map((p) => p.seat)).toEqual([0, 1]);
    expect(plays(four![0]!).map((p) => p.seat)).toEqual([0, 1, 2, 3]);
    expect(three![0]!.slice(1).map((s) => effectiveSuit(s.card, "spades"))).toEqual(["spades"]);
    for (const s of four![0]!.slice(1)) expect(["hearts", "spades"]).not.toContain(effectiveSuit(s.card, "spades"));
  });

  it("show the whole of what came before the first trick", () => {
    for (const { hand } of some(25)) {
      const { opening, state } = hand;
      const { dealt, passed, called } = openingSteps(hand);
      expect(dealt.phase).toBe("bid1");
      expect(dealt.upcard).toEqual(opening.upcard);
      expect(turnedUpText(opening)).toContain(opening.upcard.suit);
      expect(called.trump).toBe(state.trump);
      expect(called.maker).toBe(state.maker);
      expect(called.tricks).toHaveLength(0);
      expect(passed !== null).toBe(opening.pickedUpBy === null && !opening.leftLying);
      const text = fateText(opening);
      if (passed) expect(text).toMatch(/turned down/);
      else if (opening.pickedUpBy !== null) expect(text).toMatch(/picked it up/);
      if (opening.yourDiscard) {
        // The six cards, the one to go among them.
        expect(called.hands[0]!.map(key)).toContain(key(opening.yourDiscard));
        expect(text).toMatch(/threw/);
      }
    }
  });

  it("show cards that were seen, and mark the one that answers", () => {
    for (const q of [...some(25), ...Array.from({ length: 25 }, (_, n) => memoryRound({ level: 2, run: 3, n }).questions).flat()]) {
      const shown = proofCards(q);
      const answer = q.options[q.right]!;
      const played = q.hand.state.tricks.flatMap((t) => t.plays.map((p) => key(p.card)));
      expect(shown.length).toBeGreaterThan(0);
      if (q.ask.type === "highest") {
        expect(shown.filter((s) => s.mark).map((s) => key(s.card))).toEqual([answer.type === "card" ? key(answer.card) : ""]);
        // Everything above the one that is left is gone, and it is not.
        expect(shown.findIndex((s) => !s.dim)).toBe(shown.findIndex((s) => s.mark));
      } else if (q.ask.type === "trumpLeft") {
        expect(shown).toHaveLength(7);
        expect(shown.some((s) => !s.dim && !s.mark)).toBe(answer.type === "yes");
      } else if (givenAway(q)) expect(shown.map((s) => key(s.card))).toEqual([key(q.hand.opening.upcard)]);
      else for (const s of shown) expect(played).toContain(key(s.card));
    }
  });

  it("get harder after three right, easier after two wrong, and never past the ends", () => {
    const go = (from: Parameters<typeof stepLevel>[0], marks: string, least: 1 | 2 = 1) => [...marks].reduce((p, m) => stepLevel(p, m === "+", least), from);
    expect(go({ level: 1, row: 0 }, "++")).toEqual({ level: 1, row: 2 });
    expect(go({ level: 1, row: 0 }, "+++")).toEqual({ level: 2, row: 0 });
    expect(go({ level: 1, row: 0 }, "++-++")).toEqual({ level: 1, row: 2 });
    expect(go({ level: 3, row: 0 }, "--")).toEqual({ level: 2, row: 0 });
    expect(go({ level: 3, row: 0 }, "+++").level).toBe(3);
    expect(go({ level: 1, row: 0 }, "----").level).toBe(1);
    expect(go({ level: 2, row: 0 }, "--", 2).level).toBe(2);
    // A question seen again is practice.
    const once = answerLesson(newLesson(5), false);
    expect(once).toMatchObject({ row: -1, answered: true, seed: 5 });
    expect(answerLesson(once, true)).toBe(once);
  });

  it("count a run over the hands of the memory game, and say how it went", () => {
    const hand = (from: MemoryPlace, marks: string) => [...marks].reduce((p, m) => answerMemory(p, m === "+"), from);
    const first = hand(newMemory(1), "++-+");
    expect(first).toMatchObject({ right: 1, best: 2, marks: [true, true, false, true] });
    expect(memoryText(first)).toEqual({ title: "You got 3 of 4", text: "Your best yet: 2 right in a row.", fine: false });
    const second = hand(nextRound(first), "++++");
    expect(second).toMatchObject({ n: 1, right: 5, best: 5, before: 2 });
    expect(memoryText(second)).toEqual({ title: "You got 4 of 4", text: "Your best yet: 5 right in a row.", fine: true });
    const third = hand(nextRound(second), "--++");
    expect(memoryText(third)).toEqual({ title: "You got 2 of 4", text: "2 right in a row. Your best is 5.", fine: false });
    expect(memoryText(hand(newMemory(1), "----"))).toEqual({ title: "You got 0 of 4", text: "", fine: false });
    expect([2, 2, 3]).toEqual([1, 2, 3].map((n) => Array.from({ length: n }).reduce<MemoryPlace>((p) => nextRound(hand(p, "++++")), newMemory(1)).level));
  });

  it("come back where they were, or afresh from rubbish", () => {
    const lesson = answerLesson(newLesson(7), true);
    expect(unpackLesson(JSON.stringify(lesson))).toEqual(lesson);
    const memory = answerMemory(newMemory(9), true);
    expect(unpackMemory(JSON.stringify(memory))).toEqual(memory);
    for (const bad of [null, "", "{", "null", "7", "[]", "{}"]) {
      expect(unpackLesson(bad)).toBeNull();
      expect(unpackMemory(bad)).toBeNull();
    }
    for (const bad of [{ level: 4 }, { level: "2" }, { row: null }, { seed: -1 }, { asked: 0 }, { answered: 1 }]) expect(unpackLesson(JSON.stringify({ ...lesson, ...bad }))).toBeNull();
    for (const bad of [{ level: 4 }, { row: null }, { run: -1 }, { n: 0.5 }, { marks: [1] }, { marks: "x" }, { best: -1 }, { before: 2 }]) expect(unpackMemory(JSON.stringify({ ...memory, ...bad }))).toBeNull();
    expect(unpackMemory(JSON.stringify({ ...memory, level: 1 }))).toBeNull();
    expect(unpackMemory(JSON.stringify({ ...memory, right: 9 }))).toBeNull();
    expect(LESSONS).toEqual(["count", ...TAUGHT]);
  });
});

describe("a note to whoever makes the game", () => {
  const facts = { screen: "simple:start", version: "2026-12-22 abc1234", viewport: "375x553", browser: "Safari" };

  it("is sent once however often Send is pressed, and not when there is nothing in it", () => {
    const empty = pressedSend(written(newNote(), { message: "  \n" }))!;
    expect(empty).toMatchObject({ sending: false, problem: "Write a few words first." });
    const going = pressedSend(written(empty, { message: "Nice" }))!;
    expect(going).toMatchObject({ sending: true, problem: "" });
    expect(sendText(going)).toBe("Sending");
    expect(pressedSend(going)).toBeNull();
    expect(written(going, { message: "Other" })).toBe(going);
  });

  it("keeps its words and its key when it does not go through, and begins anew once it has", async () => {
    let note = written(newNote(), { message: "Nice", contact: "me" });
    const { key } = note.draft;
    const asked: Record<string, unknown>[] = [];
    for (const status of [500, 429, 0, 204]) {
      note = pressedSend(note)!;
      const to = {
        url: "https://stub.test",
        key: "public",
        fetch: ((_: string, init: RequestInit) => {
          asked.push(JSON.parse(init.body as string) as Record<string, unknown>);
          return status ? Promise.resolve(new Response(null, { status })) : Promise.reject(new TypeError("no answer"));
        }) as typeof fetch,
      };
      const result = await sendFeedback(note.draft, facts, to);
      note = answered(note, result);
      if (result === "sent") break;
      expect(note).toMatchObject({ sending: false, problem: RESULT_TEXT[result], draft: { message: "Nice", contact: "me", key } });
      expect(sendText(note)).toBe("Try again");
    }
    expect(asked).toHaveLength(4);
    expect(new Set(asked.map((a) => a.p_key))).toEqual(new Set([key]));
    expect(asked[0]).toMatchObject({ p_message: "Nice", p_contact: "me", p_screen: "simple:start", p_viewport: "375x553", p_browser: "Safari" });
    expect(note.draft).toMatchObject({ message: "", contact: "" });
    expect(note.draft.key).not.toBe(key);
  });

  it("says what goes with it, and makes do with the room over a keyboard", () => {
    expect(attachedText(facts)).toBe("Sent with it: this page, window size (375 × 553), browser (Safari), app version (2026-12-22 abc1234). Not your name.");
    expect(attachedText({ ...facts, version: "" })).not.toMatch(/version/);
    expect([[553, 553], [390, 390], [288, 553], [160, 390], [600, 1024]].map(([seen, whole]) => roomFor(seen!, whole!))).toEqual(["", "", "tight", "tiny", ""]);
  });
});

describe("euchre words", () => {
  const word = (name: string) => WORDS.find((w) => w.word === name)!;
  const at = (name: string, i = 0) => word(name).cards[i]!.card;
  const winner = (name: string) => trickWinner(word(name).cards.map((s, seat) => ({ seat: seat as Seat, card: s.card })), "spades");

  it("are each said once, plainly and shortly", () => {
    expect(new Set(WORDS.map((w) => w.word)).size).toBe(WORDS.length);
    for (const w of WORDS) {
      expect(`${w.means} ${w.example}`).not.toMatch(/[!\u2013\u2014]|undefined/);
      expect(w.means.split(" ").length, w.word).toBeLessThan(22);
      expect(w.example.split(" ").length, w.word).toBeLessThan(22);
      expect(w.cards.filter((c) => c.mark).length).toBeLessThan(2);
    }
  });

  it("show cards that are what they say", () => {
    // The card marked as the winner wins.
    expect(winner("Trick")).toBe(word("Trick").cards.findIndex((c) => c.mark));
    expect([winner("Trump"), winner("Void")]).toEqual([1, 1]);
    expect(isRightBower(at("Right bower"), "spades")).toBe(true);
    expect(isLeftBower(at("Left bower", 1), "spades")).toBe(true);
    expect(sevenTrump("spades").slice(0, 3)).toEqual(word("Left bower").cards.map((c) => c.card));
    expect(word("Off-suit").cards.map((c) => effectiveSuit(c.card, "spades"))).toEqual(["hearts", "diamonds", "clubs"]);
    expect(word("Follow suit").cards.map((c) => c.card.suit)).toEqual(["hearts", "hearts"]);
    expect(at("Next", 1).suit).toBe(sameColorSuit(at("Next").suit));
    expect(word("Next").example).toBe("If hearts are turned down, diamonds is next.");
    expect(word("Green").example).toBe("If hearts are trump, spades and clubs are green.");
    for (const suit of ["hearts", "diamonds", "spades", "clubs"] as const) {
      expect(greenSuits(suit)).toHaveLength(2);
      for (const g of greenSuits(suit)) expect([suit, sameColorSuit(suit)]).not.toContain(g);
    }
  });

  it("count points as the game does", () => {
    const score = (won: number, alone = false) => {
      const tricks = Array.from({ length: 5 }, (_, i) => ({ leader: 0 as Seat, plays: [], winner: (i < won ? 0 : 1) as Seat }));
      const r = scoreHand({ maker: 0, alone, tricks });
      return r.kind === "played" ? [r.scoringTeam, r.points] : [];
    };
    expect([score(3), score(4)]).toEqual([[0, 1], [0, 1]]);
    expect(word("Call trump").example).toMatch(/3 or 4 tricks, your side gets 1 point/);
    expect([score(5), score(5, true)]).toEqual([[0, 2], [0, 4]]);
    expect(word("March").example).toMatch(/2 points, or 4 if the caller went alone/);
    expect(word("Go alone").example).toMatch(/all 5 tricks alone.* 4 points/);
    expect([score(2), score(0), score(2, true)]).toEqual([[1, 2], [1, 2], [1, 2]]);
    expect(word("Euchred").example).toMatch(/other side gets 2 points/);
  });

  it("bid as the game does", () => {
    const start = dealHand(createDeck(), 0, NEW_GAME_RULES);
    const up = start.upcard.suit;
    // Ordered up: its suit is trump, and the dealer has it and has to throw one away.
    const ordered = applyAction(start, { type: "orderUp", alone: false });
    expect([ordered.trump, ordered.phase, ordered.turn, ordered.hands[0]!.length]).toEqual([up, "discard", 0, 6]);
    // Turned down: nobody can call it, and when the others have all passed the dealer has to call something.
    const down = play(start, pass, pass, pass, pass);
    expect(legalActions(down).some((a) => a.type === "callTrump" && a.suit === up)).toBe(false);
    expect(legalActions(down)).toContainEqual(pass);
    const stuck = play(down, pass, pass, pass);
    expect(stuck.turn).toBe(0);
    expect(legalActions(stuck).every((a) => a.type === "callTrump")).toBe(true);
  });
});

describe("taking stock before the first trick", () => {
  /** Hands just called, by the rules, with the first card still to be led. */
  const called = (n: number): HandState[] =>
    Array.from({ length: n }, (_, seed) => {
      let state = createMatch({ seed }).hand;
      while (state.phase !== "play" && state.phase !== "done") state = applyAction(state, heuristicAction(observe(state, state.turn)));
      return state;
    }).filter((s) => s.phase === "play");
  const same = (a: { rank: string; suit: string }, b: { rank: string; suit: string }) => a.rank === b.rank && a.suit === b.suit;

  it("counts as out what is not in your hand and not known to be out of play, over many hands", () => {
    const seen = { ownDiscard: 0, upcardTaken: 0, secondRound: 0, jackDown: 0, none: 0 };
    for (const state of called(3000)) {
      const trump = state.trump!;
      const stock = stockOf(state);
      const mate = { hearts: "diamonds", diamonds: "hearts", spades: "clubs", clubs: "spades" }[trump];
      const all = createDeck().filter((c) => c.suit === trump || (c.rank === "J" && c.suit === mate));
      const ordered = state.log.some((e) => e.action.type === "orderUp");
      // Told by hand: yours, what you threw away, and a turned-up card that nobody has: ordered up with the dealer
      // sitting out, or turned down, which can be a trump all the same (the jack of the other suit of the color).
      const lying = !ordered || state.sittingOut === state.dealer;
      const out = all.filter((c) => !state.hands[0]!.some((h) => same(h, c)) && !(state.dealer === 0 && state.discarded && same(state.discarded, c)) && !(lying && same(state.upcard, c)));
      expect(stock.seven).toHaveLength(7);
      expect(stock.out.map((c) => c.rank + c.suit).sort()).toEqual(out.map((c) => c.rank + c.suit).sort());
      expect(stock.out.length + stock.mine.length + stock.gone.length).toBe(7);
      expect(checkStock(stock, stock.out).right).toBe(true);
      if (state.dealer === 0 && state.discarded && all.some((c) => same(c, state.discarded!))) seen.ownDiscard++;
      if (ordered && state.dealer !== 0 && !lying) {
        seen.upcardTaken++;
        expect(stock.out.some((c) => same(c, state.upcard))).toBe(true);
      }
      if (!ordered) {
        seen.secondRound++;
        if (stock.gone.length > 0) seen.jackDown++;
      }
      if (stock.mine.length === 0) seen.none++;
    }
    expect(Math.min(seen.upcardTaken, seen.secondRound, seen.none)).toBeGreaterThan(50);
    expect(seen.jackDown).toBeGreaterThan(5);

  });

  it("knows a trump the dealer threw away for gone", () => {
    // Six trump for you with the one turned up: one has to go.
    const start = deal(0, "9C", ["JC JS AC KC QC", "AH QH 9D 10D 9H", "KH JH QD 10H QS", "9S 10S KS AS KD"]);
    const state = play(start, pass, pass, pass, { type: "orderUp", alone: false }, { type: "discard", card: parseCard("9C") });
    const stock = stockOf(state);
    expect(stock.out.map((c) => c.rank)).toEqual(["10"]);
    expect(stock.gone.map((c) => c.rank)).toEqual(["9"]);
    expect(checkStock(stock, stock.out).text).toBe("One is out there: 10.");
    expect(checkStock(stock, cards("10C 9C")).text).toBe("The 9 is out of play.");
  });

  it("does not depend on where the hidden cards lie", () => {
    for (const state of called(200)) {
      const moved = { ...state, hands: [state.hands[0]!, state.hands[2]!, state.hands[3]!, state.hands[1]!] };
      expect(stockOf(moved).out).toEqual(stockOf(state).out);
    }
  });

  it("says it in one plain line, and shows every card where it is", () => {
    const start = deal(3, "9H", ["JH JD AH KS 9S", "KH QH 9D 10D 9C", "KC JC QD 10C QC", "JS QS AC KD AS"]);
    const stock = stockOf(play(start, { type: "pass" }, { type: "orderUp", alone: false }, { type: "discard", card: parseCard("AS") }));
    expect(stock.out.map((c) => c.rank)).toEqual(["K", "Q", "10", "9"]);
    const right = checkStock(stock, stock.out);
    expect(right).toMatchObject({ right: true, text: "Four are out there: king, queen, 10 and 9." });
    expect(right.shown.map((s) => [s.caption, 1 + s.beside!.length])).toEqual([["Out there", 4], ["Yours", 3]]);
    const wrong = checkStock(stock, cards("KH 10H 9H AH"));
    expect(wrong).toMatchObject({ right: false, text: "You missed the queen. The ace is in your own hand." });
    expect(wrong.shown.map((s) => [s.caption, 1 + s.beside!.length, !!s.mark])).toEqual([["Missed", 1, true], ["Out there", 3, false], ["Yours", 3, false]]);
    expect(checkStock(stock, cards("JH JD AH")).text).toBe("You missed four of them. The right bower, the left bower and the ace are in your own hand.");
    const none = stockOf({ ...start, phase: "play", trump: "clubs", maker: 1, hands: [cards("KS 9S AH KH QH"), ...start.hands.slice(1)] });
    expect(checkStock(none, none.seven).text).toBe("You have none, so all seven are out there.");
  });
});

describe("count trump", () => {
  it("accounts for all seven, plainly", () => {
    for (let i = 0; i < 80; i++) {
      const puzzle = nextCount(i * 104729);
      const text = countText(puzzle);
      expect(text).toMatch(puzzle.left ? /Someone could still have/ : /Don't waste (it|them)/);
      expect(text).not.toMatch(/\d|undefined|no have|one have/);
      expect(text.length).toBeLessThan(200);
    }
    expect(countPuzzle(nextCount(3).seed)).not.toBeNull();
    // The one trump left is the ace Partner was seen to pick up: nothing to pull out.
    expect(countText(countPuzzle(673121)!)).toMatch(/Someone could still have the ace of diamonds\. Only Partner can, so the other side can't trump your cards\.$/);
  });
});
