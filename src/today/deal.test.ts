import { describe, expect, it } from "vitest";
import { BOT_LEVELS, type SearchOptions, chooseAction } from "../ai/search";
import { type Action, legalActions } from "../engine/hand";
import type { MatchState } from "../engine/match";
import { mixSeed } from "../engine/rng";
import type { PlayerView } from "../engine/view";
import { botSeed } from "../game/botSeed";
import { type Mover, SQUARES, TODAY_HANDS, YOU, botMover, botSet, handPoints, playSet, rebuildSet, sealed, setMatch, setMoves, setOver, shareLines, signed, todayMatch, todaySeed, total, verdict, versus } from "./deal";

const search = (view: PlayerView, options: SearchOptions): Action => chooseAction(view, options).action;
const allHands = (match: MatchState) => [...match.history, match.hand];

describe("the day's four hands", () => {
  it("come from the date alone", () => {
    const day = { y: 2026, m: 12, d: 21 };
    expect(todaySeed(day)).toBe(todaySeed({ ...day }));
    expect(todaySeed(day)).not.toBe(todaySeed({ y: 2026, m: 12, d: 22 }));
    // Pinned: a change here would give players on an older build different cards from everyone else.
    expect(todaySeed(day)).toBe(mixSeed(0x70da7dea, 354));
    expect(todaySeed({ y: 2025, m: 12, d: 31 })).toBe(mixSeed(0x70da7dea, -1));
    const seeds = new Set(Array.from({ length: 800 }, (_, i) => todaySeed({ y: 2026, m: 1, d: 1 + i })));
    expect(seeds.size).toBe(800);
  });

  it("deals the same cards to everyone and lets each seat deal once", async () => {
    const day = { y: 2026, m: 12, d: 21 };
    const lazy = (match: MatchState) => legalActions(match.hand)[0]!;
    const a = (await playSet(todayMatch(day), lazy))!;
    const b = (await playSet(todayMatch(day), lazy))!;
    expect(setOver(a)).toBe(true);
    expect(allHands(a)).toHaveLength(TODAY_HANDS);
    expect(new Set(allHands(a).map((h) => h.dealer)).size).toBe(4);
    expect(allHands(a).map((h) => h.upcard)).toEqual(allHands(b).map((h) => h.upcard));
    expect(a.winner).toBeNull();
    expect(handPoints(a)).toHaveLength(4);
    for (const points of handPoints(a)) expect([-4, -2, -1, 1, 2, 4]).toContain(points);
    expect(a.scores[0] - a.scores[1]).toBe(total(handPoints(a)));
  });

  it("packs its moves and reads them back, refusing anything that isn't the set", async () => {
    const seed = 4242;
    const done = (await playSet(setMatch(seed), (match) => legalActions(match.hand).at(-1)!))!;
    const moves = setMoves(done);
    const back = rebuildSet(seed, moves)!;
    expect(setOver(back)).toBe(true);
    expect(back.scores).toEqual(done.scores);
    expect(setMoves(back)).toBe(moves);
    const half = rebuildSet(seed, moves.slice(0, 30))!;
    expect(setOver(half)).toBe(false);
    expect(setMoves(half)).toBe(moves.slice(0, 30));
    expect(rebuildSet(seed, moves + moves[0])).toBeNull();
    expect(rebuildSet(seed + 1, moves)).toBeNull();
    expect(rebuildSet(seed, "!")).toBeNull();
    expect(sealed(done).winner).toBe(done.scores[0] >= done.scores[1] ? 0 : 1);
  });
});

describe("the bots at the day's table", () => {
  it("are asked with the Expert's options and a seed made from the match, the hand and the moves so far, and nothing else", async () => {
    const asked: { hand: number; step: number; options: SearchOptions }[] = [];
    let at = { hand: 0, step: 0 };
    const bots = botMover((view, options) => {
      asked.push({ ...at, options });
      return search(view, options);
    });
    const done = (await playSet(setMatch(77), (match, seat) => {
      at = { hand: match.handNumber, step: match.hand.log.length };
      return bots(match, seat);
    }))!;
    expect(asked).toHaveLength(setMoves(done).length);
    for (const { hand, step, options } of asked) expect(options).toEqual({ ...BOT_LEVELS.expert, seed: botSeed(77, hand, step) });
    expect(botSeed(77, 1, 0)).toBe(mixSeed(77, 1000));
    expect(botSeed(77, 3, 14)).toBe(mixSeed(77, 3014));
  }, 120_000);

  it("play the same set move for move every time: the bot's score is the same for everyone", async () => {
    const seed = todaySeed({ y: 2026, m: 12, d: 21 });
    const first = (await botSet(seed, search))!;
    // Asked out of step with the clock, as a slow phone would: the answers are the same.
    const second = (await botSet(seed, async (view, options) => {
      if (view.seat % 2) await new Promise((r) => setTimeout(r, 1));
      else await null;
      return search(view, options);
    }))!;
    expect(setMoves(second)).toBe(setMoves(first));
    expect(handPoints(second)).toEqual(handPoints(first));
  }, 120_000);

  it("answer a player's moves the same way every time", async () => {
    const seed = todaySeed({ y: 2027, m: 2, d: 3 });
    const bots = botMover(search);
    // A player who always takes the last legal move; the other three seats are the table's bots.
    const table: Mover = (match, seat) => (seat === YOU ? legalActions(match.hand).at(-1)! : bots(match, seat));
    const first = (await playSet(setMatch(seed), table))!;
    const second = (await playSet(setMatch(seed), table))!;
    expect(setMoves(second)).toBe(setMoves(first));
    // Picked up half way (a reload), the rest goes the same way.
    const moves = setMoves(first);
    const resumed = (await playSet(rebuildSet(seed, moves.slice(0, 41))!, table))!;
    expect(setMoves(resumed)).toBe(moves);
  }, 120_000);
});

describe("how a result reads", () => {
  it("in plain words", () => {
    expect(verdict(3, 1)).toBe("2 better than the bot");
    expect(verdict(1, 1)).toBe("Level with the bot");
    expect(verdict(-2, 1)).toBe("3 behind the bot");
    expect(signed(2)).toBe("+2");
    expect(signed(-2)).toBe("\u22122");
    expect(signed(0)).toBe("0");
    expect(versus(1, -1)).toBe("better");
  });

  it("as a row of squares to send, with the link on its own line if at all", () => {
    const text = shareLines({ y: 2026, m: 12, d: 21 }, [1, -1, 2, 1], [1, 1, -2, 1]);
    expect(text.split("\n")).toEqual(["Euchre Room · Today's deal · Dec 21", `${SQUARES.level}${SQUARES.worse}${SQUARES.better}${SQUARES.level} 2 better than the bot`]);
    const linked = shareLines({ y: 2026, m: 12, d: 21 }, [1, -1, 2, 1], [1, 1, -2, 1], "https://example.test/").split("\n");
    expect(linked).toHaveLength(3);
    expect(linked[1]).not.toContain("http");
    expect(linked[2]).toBe("https://example.test/");
  });
});
