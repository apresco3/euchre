import { describe as suite, expect, it } from "vitest";
import { parseCard } from "../engine/cards";
import { createRng } from "../engine/rng";
import { LabCodeError, decodePosition, encodePosition } from "./code";
import { type LabPosition, requirePosition } from "./position";
import { describe, randomSpot } from "./testing";

const cards = (s: string) => s.split(" ").map(parseCard);

suite("position codes", () => {
  it("round-trips positions from every stage of a hand, with their seed", () => {
    let longest = 0;
    for (let seed = 1; seed <= 80; seed++) {
      for (const stop of [0, 3, 6, 9, 14, 20]) {
        const state = randomSpot(seed, stop, seed % 4 !== 0);
        if (state.phase === "done") continue;
        const position = describe(state, { score: [seed % 10, (seed * 7) % 10] });
        const code = encodePosition(position, seed * 1000003);
        longest = Math.max(longest, code.length);
        const back = decodePosition(code);
        expect(back.seed).toBe(seed * 1000003);
        expect(encodePosition(back.position, back.seed)).toBe(code);
        expect(requirePosition(back.position).view).toEqual({ ...requirePosition(position).view, hand: requirePosition(back.position).view.hand });
        expect(new Set(back.position.hand.map((c) => c.rank + c.suit))).toEqual(new Set(position.hand.map((c) => c.rank + c.suit)));
      }
    }
    expect(longest).toBeLessThanOrEqual(50);
  });

  it("keeps known cards, voids and the table", () => {
    const position: LabPosition = {
      position: 2,
      upcard: parseCard("QS"),
      hand: cards("JS AS 9S AH 9D"),
      score: [9, 6],
      stickTheDealer: false,
      holds: [cards("JC"), null, cards("KS 10S"), null],
      voids: [null, null, ["hearts", "diamonds"], ["clubs"]],
      table: [{ level: "casual", bidding: "loose" }, null, { level: "strong" }, { bidding: "tight" }],
    };
    const code = encodePosition(position, 42);
    const back = decodePosition(code);
    const full = requirePosition(position).position;
    // Cards come back in deck order, so lists of them are compared through the code.
    expect(encodePosition(back.position, back.seed)).toBe(code);
    expect(back.position.voids).toEqual(full.voids);
    expect(back.position.table).toEqual(full.table);
    expect(back.position.score).toEqual([9, 6]);
    expect(back.position.stickTheDealer).toBe(false);
    expect(back.position.holds![2]).toHaveLength(2);
    expect(code.length).toBeLessThanOrEqual(45);
    expect(encodePosition({ position: 1, upcard: parseCard("9S"), hand: cards("JS AS 9H 9D 10C") }, 7).length).toBeLessThanOrEqual(25);
  });

  it("refuses anything that isn't a code, without throwing anything else", () => {
    const good = encodePosition({ position: 3, round: 2, upcard: parseCard("9H"), hand: cards("JD 10D AC 9S 10S"), score: [4, 4] }, 123456);
    for (const junk of ["", "hello", good.slice(0, -1), good + "A", good.slice(1), "é".repeat(30), "A".repeat(30), "_".repeat(121), null, 42, {}, good.toLowerCase()]) {
      expect(() => decodePosition(junk as never), String(junk)).toThrow(LabCodeError);
    }
    // Every single-character change is caught (by the check, the length or the rules), never read as some other position.
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    const rng = createRng(5);
    let changed = 0;
    let accepted = 0;
    for (let at = 0; at < good.length; at++) {
      for (let k = 0; k < 12; k++) {
        const char = alphabet[Math.floor(rng() * 64)]!;
        if (char === good[at]) continue;
        const bad = good.slice(0, at) + char + good.slice(at + 1);
        changed++;
        try {
          decodePosition(bad);
          accepted++;
        } catch (error) {
          expect(error).toBeInstanceOf(LabCodeError);
        }
      }
    }
    // The check is 12 bits: a change slips past it about once in 4,096 tries.
    expect(accepted).toBeLessThanOrEqual(1);
    expect(changed).toBeGreaterThan(250);
    // Random text of the right shape never gets through and never throws anything but a LabCodeError.
    for (let i = 0; i < 2000; i++) {
      const text = Array.from({ length: 20 + Math.floor(rng() * 30) }, () => alphabet[Math.floor(rng() * 64)]).join("");
      try {
        const back = decodePosition(text);
        expect(requirePosition(back.position).ok).toBe(true);
      } catch (error) {
        expect(error).toBeInstanceOf(LabCodeError);
      }
    }
  });
});
