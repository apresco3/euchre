import { afterEach, describe, expect, it, vi } from "vitest";
import { BOT_LEVELS, type BotLevel, type SearchOptions, chooseAction } from "../ai/search";
import { cardKey } from "../engine/cards";
import { type Action, type HandState, type Seat, actionEquals, dealHand, legalActions } from "../engine/hand";
import { type MatchState, applyMatchAction, createMatch, deckFor, nextHand } from "../engine/match";
import { createRng } from "../engine/rng";
import { matchHands } from "../engine/timeline";
import { type PlayerView, observe } from "../engine/view";
import { botSeed } from "./botSeed";
import { type Chooser, WhatIfBranch, difference, faithOf, forgetTries, lastCard, playOut, playOutAllowed, playedOf, pointsFor, rememberTry, spotKey, tricksFor, triesOf, whatIfSpot } from "./whatIf";
import rulesSource from "./whatIf.ts?raw";
import screenSource from "../ui/whatIf.ts?raw";
import wordsSource from "../ui/whatIfText.ts?raw";

const YOU: Seat = 0;
const search: Chooser = (view: PlayerView, options: SearchOptions): Action => chooseAction(view, options).action;

/**
 * A game as the table plays it: the bots of `level` in the other three seats, each asked from its own
 * view with the seed the game's loop gives the move, and seat 0 moving by `you`. Stops after `hands` hands.
 */
function playGame(seed: number, level: BotLevel, hands: number, you: (hand: HandState) => Action): MatchState {
  let match = createMatch({ seed, rules: { stickTheDealer: true, pointsToWin: 63 } });
  for (;;) {
    if (match.hand.phase === "done") {
      if (match.handNumber >= hands) return match;
      match = nextHand(match);
      continue;
    }
    const hand = match.hand;
    const action = hand.turn === YOU ? you(hand) : chooseAction(observe(hand, hand.turn), { ...BOT_LEVELS[level], seed: botSeed(match.seed, match.handNumber, hand.log.length) }).action;
    match = applyMatchAction(match, action);
  }
}

/** A player who picks any legal move, the same ones every time for the same seed. */
function anyMove(seed: number): (hand: HandState) => Action {
  const rng = createRng(seed);
  return (hand) => {
    const legal = legalActions(hand);
    return legal[Math.floor(rng() * legal.length)]!;
  };
}

/** The player's moves of the game again, for as long as the hand is still the game's. */
function asPlayed(played: HandState): (hand: HandState) => Action {
  return (hand) => played.log[hand.log.length]!.action;
}

const logOf = (hand: HandState) => hand.log.map((e) => `${e.seat}:${JSON.stringify(e.action)}`);

afterEach(() => {
  forgetTries();
  vi.unstubAllGlobals();
});

describe("a moment of a finished hand to play on from", () => {
  const match = playGame(901, "casual", 3, anyMove(5));

  it("is the hand as it stood then, with the same cards in every hand", () => {
    const hands = matchHands(match);
    hands.forEach((finished, h) => {
      for (let step = 0; step < finished.log.length; step++) {
        const spot = whatIfSpot(match, h + 1, step, "casual")!;
        const start = spot.states[step]!;
        expect(start.log).toEqual(finished.log.slice(0, step));
        // Every card is where it was: the four hands, the upcard, the kitty.
        const dealt = dealHand(deckFor(match.seed, h + 1), finished.dealer, match.rules);
        expect(spot.states[0]!.hands.map((cards) => cards.map(cardKey))).toEqual(dealt.hands.map((cards) => cards.map(cardKey)));
        expect([cardKey(start.upcard), ...start.kitty.map(cardKey)]).toEqual([cardKey(dealt.upcard), ...dealt.kitty.map(cardKey)]);
        // Whoever still holds a card held it then, and has played the rest.
        start.hands.forEach((cards, seat) => {
          const gone = start.log.filter((e) => e.seat === seat && (e.action.type === "play" || e.action.type === "discard")).length;
          const took = start.dealer === seat && start.log.some((e) => e.action.type === "orderUp") && start.sittingOut !== seat ? 1 : 0;
          expect(cards).toHaveLength(5 + took - gone);
        });
        const branch = new WhatIfBranch(spot, search);
        expect(branch.start).toBe(start);
        expect(branch.moved).toBe(false);
        expect(playedOf(spot).log).toEqual(finished.log);
      }
    });
    // The score is the one the hand was dealt at.
    const third = whatIfSpot(match, 3, 0, "casual")!;
    const before: [number, number] = [0, 0];
    for (const hand of hands.slice(0, 2)) if (hand.result?.kind === "played") before[hand.result.scoringTeam] += hand.result.points;
    expect(third.scores).toEqual(before);
  });

  it("is not offered for a hand in progress, a hand that isn't there, or the hand's own end", () => {
    const finished = matchHands(match)[0]!;
    expect(whatIfSpot(match, 1, finished.log.length, "casual")).toBeNull();
    expect(whatIfSpot(match, 1, -1, "casual")).toBeNull();
    expect(whatIfSpot(match, 9, 0, "casual")).toBeNull();
    let live = nextHand(match);
    expect(whatIfSpot(live, 4, 0, "casual")).toBeNull();
    live = applyMatchAction(live, legalActions(live.hand)[0]!);
    expect(whatIfSpot(live, 4, 0, "casual")).toBeNull();
    expect(whatIfSpot(live, 4, 1, "casual")).toBeNull();
    // The hands before it are finished, and may be.
    expect(whatIfSpot(live, 3, 0, "casual")).not.toBeNull();
  });

  it("is kept from Today's deal until the day's counted attempt is finished", () => {
    expect(playOutAllowed(77, { seed: 77, done: false })).toBe(false);
    expect(playOutAllowed(77, { seed: 77, done: true })).toBe(true);
    expect(playOutAllowed(78, { seed: 77, done: false })).toBe(true);
  });
});

describe("playing it out", () => {
  // The Expert's search is the slow one: one hand, from every fourth step.
  for (const level of ["casual", "strong", "expert"] as const) {
    it(`from every step, the game's own moves give the game's hand again, card for card (${level} bots)`, async () => {
      const match = playGame(level === "casual" ? 4242 : 77, level, level === "casual" ? 3 : 1, anyMove(11));
      const hands = matchHands(match);
      let branches = 0;
      for (let h = 0; h < hands.length; h++) {
        const finished = hands[h]!;
        for (let step = 0; step < finished.log.length; step += level === "expert" ? 4 : 1) {
          const spot = whatIfSpot(match, h + 1, step, level)!;
          const end = await playOut(new WhatIfBranch(spot, search), asPlayed(finished));
          expect(logOf(end)).toEqual(logOf(finished));
          expect(end.result).toEqual(finished.result);
          const diff = difference(finished, end, spot.states);
          expect(diff).toBeNull();
          expect(faithOf(diff, YOU)).toBe("same");
          branches++;
        }
      }
      expect(branches).toBeGreaterThan(level === "expert" ? 4 : 15);
    });
  }

  it("with another move it is a legal hand to the end that leaves the game at that move, the same every time", async () => {
    const match = playGame(31337, "casual", 3, anyMove(3));
    const hands = matchHands(match);
    let tried = 0;
    for (let h = 0; h < hands.length; h++) {
      const finished = hands[h]!;
      for (let step = 0; step < finished.log.length; step++) {
        const spot = whatIfSpot(match, h + 1, step, "casual")!;
        // The first move of the player's from here on that had another choice: take the other.
        let changed = -1;
        const other = (hand: HandState): Action => {
          const same = hand.log.length < finished.log.length && logOf(hand).every((line, i) => line === logOf(finished)[i]);
          const was = same ? finished.log[hand.log.length]!.action : null;
          const legal = legalActions(hand);
          if (changed < 0 && was && legal.length > 1) {
            changed = hand.log.length;
            return legal.find((a) => !actionEquals(a, was))!;
          }
          return was && changed < 0 ? was : legal[0]!;
        };
        const end = await playOut(new WhatIfBranch(spot, search), other);
        expect(end.phase).toBe("done");
        expect(end.result).not.toBeNull();
        // The moves up to the spot are the game's, and nobody holds a card that wasn't theirs.
        expect(end.log.slice(0, step)).toEqual(finished.log.slice(0, step));
        const diff = difference(finished, end, spot.states);
        if (changed < 0) {
          expect(diff).toBeNull();
          continue;
        }
        tried++;
        expect(diff).not.toBeNull();
        expect(diff!.step).toBe(changed);
        expect(diff!.seat).toBe(YOU);
        expect(faithOf(diff, YOU)).toBe("yours");
        expect(diff!.before).toBe(spot.states[changed]);
        // Again from scratch: the same hand, move for move.
        changed = -1;
        const again = await playOut(new WhatIfBranch(spot, search), other);
        expect(logOf(again)).toEqual(logOf(end));
        expect(Math.abs(pointsFor(end, YOU))).toBeLessThanOrEqual(4);
        expect(tricksFor(end, YOU) + tricksFor(end, 1)).toBe(end.tricks.length);
      }
    }
    expect(tried).toBeGreaterThan(20);
  });

  it("asks each bot from its own seat's view, with the level's options and the seed that move has in the game, and nothing else", async () => {
    const match = playGame(606, "strong", 1, anyMove(8));
    const finished = matchHands(match)[0]!;
    const spot = whatIfSpot(match, 1, 0, "strong")!;
    const asked: { view: PlayerView; options: SearchOptions; hand: HandState }[] = [];
    const branch = new WhatIfBranch(spot, (view, options) => {
      asked.push({ view, options, hand: branch.state });
      return search(view, options);
    });
    await playOut(branch, asPlayed(finished));
    expect(asked.length).toBe(finished.log.filter((e) => e.seat !== YOU).length);
    for (const { view, options, hand } of asked) {
      expect(view.seat).toBe(hand.turn);
      expect(view.seat).not.toBe(YOU);
      // What a seat is shown is its own view: one hand, and no field that holds the others' cards or the kitty.
      expect(view).toEqual(observe(hand, hand.turn));
      expect(Object.keys(view)).not.toContain("hands");
      expect(Object.keys(view)).not.toContain("kitty");
      expect(options).toEqual({ ...BOT_LEVELS.strong, seed: botSeed(match.seed, 1, hand.log.length) });
    }
  });

  it("says so when a seat does not play as it did in the game, rather than laying the difference to the player", async () => {
    const match = playGame(808, "casual", 1, anyMove(2));
    const finished = matchHands(match)[0]!;
    const spot = whatIfSpot(match, 1, 0, "casual")!;
    // Bots that are not the game's: wherever the game's move had an alternative, they take it.
    const branch: WhatIfBranch = new WhatIfBranch(spot, () => {
      const hand = branch.state;
      const was = finished.log[hand.log.length]?.action;
      const legal = legalActions(hand);
      return legal.find((a) => !was || !actionEquals(a, was)) ?? legal[0]!;
    });
    // The player does what they did in the game for as long as that can still be done.
    const end = await playOut(branch, (hand) => {
      const was = finished.log[hand.log.length]?.action;
      const legal = legalActions(hand);
      return legal.find((a) => was !== undefined && actionEquals(a, was)) ?? legal[0]!;
    });
    const diff = difference(finished, end, spot.states);
    expect(diff).not.toBeNull();
    expect(diff!.seat).not.toBe(YOU);
    expect(faithOf(diff, YOU)).toBe("bots");
  });
});

describe("stepping back", () => {
  it("undoes one of the player's moves at a time, as often as wanted, and the start is always there", async () => {
    const match = playGame(1212, "casual", 2, anyMove(21));
    const finished = matchHands(match)[1]!;
    const spot = whatIfSpot(match, 2, 0, "casual")!;
    const branch = new WhatIfBranch(spot, search);
    expect(branch.canUndo).toBe(false);
    expect(branch.undo()).toBeNull();

    /** Plays on with the game's moves until the player has made `n` more of their own, or the hand ends. */
    const advance = async (n: number) => {
      let made = 0;
      const before: HandState[] = [];
      while (!branch.over && made < n) {
        if (branch.yours) {
          before.push(branch.state);
          branch.apply(legalActions(branch.state)[0]!);
          made++;
        } else branch.apply(await branch.botMove());
      }
      return before;
    };

    const first = await advance(1);
    expect(first).toHaveLength(1);
    expect(branch.canUndo).toBe(true);
    expect(branch.yourMoves).toHaveLength(1);
    const later = await advance(2);
    // One step back: the hand as it stood when the last of those moves was the player's to make.
    expect(branch.undo()).toBe(later.at(-1));
    expect(branch.yours).toBe(true);
    expect(branch.yourMoves).toHaveLength(later.length);
    // And again, and again, down to the first; then there is nothing more to take back.
    for (const state of [...later.slice(0, -1).reverse(), first[0]!]) expect(branch.undo()).toBe(state);
    expect(branch.canUndo).toBe(false);
    expect(branch.yourMoves).toHaveLength(0);

    // Something else from there, to the end, and all the way back in one go.
    const end = await playOut(branch, (hand) => legalActions(hand).at(-1)!);
    expect(end.phase).toBe("done");
    expect(branch.over).toBe(true);
    expect(branch.restart()).toBe(spot.states[0]);
    expect(branch.moved).toBe(false);
    expect(branch.canUndo).toBe(false);

    // A step back changes nothing about what follows: the same moves again are the same hand again.
    const again = await playOut(branch, (hand) => legalActions(hand).at(-1)!);
    expect(logOf(again)).toEqual(logOf(end));
    const fresh = await playOut(new WhatIfBranch(spot, search), (hand) => legalActions(hand).at(-1)!);
    expect(logOf(fresh)).toEqual(logOf(end));
    expect(finished.phase).toBe("done");
  });

  it("from the end of the hand goes back past the last card, which was no choice", async () => {
    const match = playGame(5150, "casual", 1, anyMove(4));
    const finished = matchHands(match)[0]!;
    const spot = whatIfSpot(match, 1, 0, "casual")!;
    const branch = new WhatIfBranch(spot, search);
    await playOut(branch, asPlayed(finished));
    const moves = branch.yourMoves;
    const sat = finished.sittingOut === YOU;
    expect(moves.length).toBeGreaterThan(0);
    const played = moves.filter((m) => m.before.phase === "play");
    if (!sat && played.length === 5) {
      expect(lastCard(played[4]!.before, YOU)).toBe(true);
      // The step back lands on the fourth card, with two in hand: the last one is played for the player.
      const back = branch.undo()!;
      expect(back).toBe(played[3]!.before);
      expect(back.hands[YOU]).toHaveLength(2);
    }
    // A bot never asks for a move twice for the same line: what it answered once is what it answers.
    let asked = 0;
    const counting = new WhatIfBranch(spot, (view, options) => {
      asked++;
      return search(view, options);
    });
    await playOut(counting, asPlayed(finished));
    const once = asked;
    counting.restart();
    await playOut(counting, asPlayed(finished));
    expect(asked).toBe(once);
  });
});

describe("earlier tries of a spot", () => {
  it("are listed in order for this session, the same line once, and told apart by spot", async () => {
    const match = playGame(2718, "casual", 1, anyMove(9));
    const finished = matchHands(match)[0]!;
    const spot = whatIfSpot(match, 1, 0, "casual")!;
    expect(triesOf(spot)).toHaveLength(0);
    const run = async (you: (hand: HandState) => Action) => {
      const branch = new WhatIfBranch(spot, search);
      const end = await playOut(branch, you);
      return rememberTry(spot, end, branch.yourMoves);
    };
    const a = await run(asPlayed(finished));
    const b = await run((hand) => legalActions(hand).at(-1)!);
    const again = await run(asPlayed(finished));
    expect(a.n).toBe(1);
    expect(again).toBe(a);
    expect(a.points).toBe(pointsFor(finished, YOU));
    const listed = triesOf(spot);
    expect(listed.map((t) => t.n)).toEqual(logOf(b.end).join() === logOf(a.end).join() ? [1] : [1, 2]);
    // Another moment of the same hand, another level, another seat: other spots.
    expect(spotKey(whatIfSpot(match, 1, 1, "casual")!)).not.toBe(spotKey(spot));
    expect(spotKey(whatIfSpot(match, 1, 0, "strong")!)).not.toBe(spotKey(spot));
    expect(triesOf(whatIfSpot(match, 1, 1, "casual")!)).toHaveLength(0);
    // No more than a short list is kept.
    const rng = createRng(1);
    for (let i = 0; i < 12; i++) await run((hand) => legalActions(hand)[Math.floor(rng() * legalActions(hand).length)]!);
    expect(triesOf(spot).length).toBeLessThanOrEqual(6);
    forgetTries();
    expect(triesOf(spot)).toHaveLength(0);
  });
});

describe("nothing is recorded", () => {
  it("touches no storage while a hand is played out, stepped back in and remembered", async () => {
    const calls: string[] = [];
    const storage = new Proxy(
      {},
      {
        get: (_target, name) => {
          calls.push(String(name));
          return () => null;
        },
      },
    );
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal("sessionStorage", storage);
    const match = playGame(99, "casual", 1, anyMove(6));
    const finished = matchHands(match)[0]!;
    const spot = whatIfSpot(match, 1, 2, "casual")!;
    const branch = new WhatIfBranch(spot, search);
    await playOut(branch, (hand) => legalActions(hand).at(-1)!);
    rememberTry(spot, branch.state, branch.yourMoves);
    branch.undo();
    branch.restart();
    await playOut(branch, asPlayed(finished));
    rememberTry(spot, branch.state, branch.yourMoves);
    expect(triesOf(spot).length).toBeGreaterThan(0);
    expect(calls).toEqual([]);
    // The game it was taken from is as it was.
    expect(matchHands(match)[0]).toBe(finished);
  });

  it("is built on nothing that keeps a rating, a history, a badge, a streak, a saved game, Today's deal or a table online", () => {
    const keeps = /from "[^"]*\/(save|history|progress|today|online|puzzles|habits|daily|store|share|shareSheet|settings)(\/[^"]*)?"/;
    for (const source of [rulesSource, screenSource, wordsSource]) {
      const imports = source.split("\n").filter((line) => line.startsWith("import "));
      expect(imports.length).toBeGreaterThan(0);
      for (const line of imports) expect(line).not.toMatch(keeps);
      expect(source).not.toMatch(/localStorage|sessionStorage|indexedDB|document\.cookie|fetch\(/);
    }
    // The screen marks no moment either: no celebration is called from it.
    expect(screenSource).not.toMatch(/\bcelebrate\(/);
  });
});
