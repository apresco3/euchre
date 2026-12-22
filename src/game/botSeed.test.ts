import { describe, expect, it } from "vitest";
import { type BotOptions, botMove } from "../ai/botMove";
import { BOT_LEVELS, chooseAction } from "../ai/search";
import { type Action, type Rules, DEFAULT_RULES, NEW_GAME_RULES, actionEquals, legalActions } from "../engine/hand";
import { type MatchState, applyMatchAction, createMatch, nextHand } from "../engine/match";
import { decodeMatch, encodeMatch } from "../engine/record";
import { createRng } from "../engine/rng";
import { handWith } from "../engine/testing";
import { matchHands, scoresBefore } from "../engine/timeline";
import { type PlayerView, observe } from "../engine/view";
import { packHand, unpackHand } from "../online/openHands";
import { TableGame } from "../online/protocol";
import { packGame, unpackGame } from "../simple/save";
import { TODAY_RULES } from "../today/deal";
import { botSearch, botSeed, playsToScore } from "./botSeed";
import { deserializeMatch, serializeMatch } from "./save";
import { restAsBefore, sameCards } from "./skip";
import { WhatIfBranch, playOut, whatIfSpot } from "./whatIf";

const legal = (match: MatchState, rng: () => number): Action => {
  const all = legalActions(match.hand);
  return all[Math.floor(rng() * all.length)]!;
};

/** A game of random moves until a side has 8, then one hand with Expert bots, asked as the table asks them; seat 0 goes on at random. */
function lateHand(rules: Rules, seed: number): MatchState {
  const rng = createRng(seed);
  let match = createMatch({ seed, rules });
  while (match.hand.phase !== "done" || Math.max(...match.scores) < 8) {
    if (match.winner !== null) return lateHand(rules, seed + 1);
    match = match.hand.phase === "done" ? nextHand(match) : applyMatchAction(match, legal(match, rng));
  }
  if (match.winner !== null) return lateHand(rules, seed + 1);
  match = nextHand(match);
  while (match.hand.phase !== "done") {
    const { hand } = match;
    match = applyMatchAction(match, hand.turn === 0 ? legal(match, rng) : botMove(observe(hand, hand.turn), botSearch("expert", match, match.handNumber, hand.log.length, match.scores)).action);
  }
  return match;
}

/** Random moves to the end of the game. */
function finish(match: MatchState): MatchState {
  const rng = createRng(3);
  while (match.winner === null) match = match.hand.phase === "done" ? nextHand(match) : applyMatchAction(match, legal(match, rng));
  return match;
}

describe("which games' bots play to the match score", () => {
  it("Expert and Strong in new games to 10, and nobody in games from before they did or in Today's deal", () => {
    expect(playsToScore("expert", NEW_GAME_RULES)).toBe(true);
    expect(playsToScore("strong", NEW_GAME_RULES)).toBe(true);
    expect(playsToScore("casual", NEW_GAME_RULES)).toBe(false);
    expect(playsToScore("expert", DEFAULT_RULES)).toBe(false);
    expect(playsToScore("expert", TODAY_RULES)).toBe(false);
    expect(playsToScore("expert", { ...NEW_GAME_RULES, pointsToWin: 63 })).toBe(false);
    expect(botSearch("expert", { seed: 5, rules: DEFAULT_RULES }, 3, 2, [9, 6])).toEqual({ ...BOT_LEVELS.expert, seed: botSeed(5, 3, 2) });
    expect(botSearch("expert", { seed: 5, rules: NEW_GAME_RULES }, 3, 2, [9, 6])).toEqual({ ...BOT_LEVELS.expert, seed: botSeed(5, 3, 2), scores: [9, 6] });
    expect(TableGame.start().match.rules).toEqual(NEW_GAME_RULES);
  });

  it("is kept in every way a game is stored or sent, and old ones read as they were", () => {
    for (const rules of [NEW_GAME_RULES, DEFAULT_RULES, { ...NEW_GAME_RULES, stickTheDealer: false }]) {
      const late = lateHand(rules, 11);
      const whole = finish(late);
      expect(decodeMatch(encodeMatch(whole))).toEqual(whole);
      if (late.winner === null) expect(deserializeMatch(serializeMatch(late))).toEqual(late);
      if (rules.stickTheDealer) expect(unpackGame(packGame(whole))).toEqual(whole);
      expect(unpackHand(JSON.parse(JSON.stringify(packHand(whole, 1, "m", ["a", "b", "c", "d"]))))!.states[0]!.rules).toEqual(rules);
    }
    // The record of a game from before is written exactly as it was then.
    const old = encodeMatch(finish(createMatch({ seed: 9, firstDealer: 2 })));
    expect(old[7]).toBe("G");
  });
});

describe("asking a game's bots again", () => {
  it.each([["to the score", NEW_GAME_RULES], ["for points, as old games' did", DEFAULT_RULES]] as const)("a late hand played %s goes card for card as it went", async (_, rules) => {
    const match = lateHand(rules, 40);
    const played = match.hand;
    const asked: BotOptions[] = [];
    const branch = new WhatIfBranch(whatIfSpot(match, match.handNumber, 0, "expert")!, (view: PlayerView, options) => {
      asked.push(options);
      return botMove(view, options).action;
    });
    const end = await playOut(branch, (hand) => played.log[hand.log.length]!.action);
    expect(end.log).toEqual(played.log);
    const scores = scoresBefore(match, match.handNumber);
    expect(asked.length).toBeGreaterThan(0);
    for (const o of asked) expect(o.scores).toEqual(rules.toScore ? scores : undefined);
  });

  it("the rest of a hand is 'as last time' at another score only if the bots don't play to it", () => {
    for (const rules of [NEW_GAME_RULES, DEFAULT_RULES]) {
      const match = finish(createMatch({ seed: 21, rules }));
      const n = 3;
      const before = matchHands(match);
      const at = { ...match, winner: null, handNumber: n, history: before.slice(0, n - 1), hand: createMatch({ seed: 21, rules }).hand };
      const again: MatchState = { ...at, scores: scoresBefore(match, n), hand: { ...at.hand, dealer: before[n - 1]!.dealer } };
      const other: MatchState = { ...again, scores: [again.scores[0] + 1, again.scores[1]] };
      const same = sameCards(match, before[0]!.dealer, { level: "expert", match });
      const casual = sameCards(match, before[0]!.dealer, { level: "casual", match });
      expect(restAsBefore(same, again, "expert")).toHaveLength(before[n - 1]!.log.length);
      expect(restAsBefore(same, other, "expert") === null).toBe(rules.toScore === true);
      expect(restAsBefore(casual, other, "casual")).not.toBeNull();
    }
  });
});

describe("playing to the score", () => {
  const kitty = "9H 10H QC";
  // Both bowers, the ace and two side aces: a lone hand at any ordinary score.
  const hand = handWith({ dealer: 3, upcard: "9D", kitty, hands: ["JD JH AD AC AS", "9C 10C 9S 10S JC", "AH QH KH QS JS", "KD QD 10D KC KS"] });
  const ask = (seed: number, scores?: [number, number]) => botMove(observe(hand, 0), { ...BOT_LEVELS.expert, seed, ...(scores ? { scores } : {}) }).action;

  it("takes partner along when four points win no more than one, and goes alone when they are the game", () => {
    for (const seed of [1, 2, 3]) {
      expect(ask(seed)).toEqual({ type: "orderUp", alone: true });
      expect(ask(seed, [6, 9])).toEqual({ type: "orderUp", alone: true });
      const ahead = ask(seed, [9, 6]);
      expect(actionEquals(ahead, { type: "orderUp", alone: true })).toBe(false);
    }
  });

  it("is the ordinary search where no score is given", () => {
    const options = { ...BOT_LEVELS.expert, seed: 8 };
    expect(botMove(observe(hand, 0), options)).toEqual(chooseAction(observe(hand, 0), options));
  });
});
