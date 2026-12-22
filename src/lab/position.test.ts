import { describe as suite, expect, it } from "vitest";
import { parseCard } from "../engine/cards";
import { observe } from "../engine/view";
import { type LabPosition, PositionError, requirePosition, validatePosition } from "./position";
import { describe, randomSpot } from "./testing";

const cards = (s: string) => s.split(" ").map(parseCard);
const base: LabPosition = { position: 1, upcard: parseCard("9S"), hand: cards("JS AS 9H 9D 10C") };
const messages = (p: LabPosition) => {
  const check = validatePosition(p);
  return check.ok ? [] : check.issues.map((i) => i.message);
};

suite("lab positions", () => {
  it("builds exactly the view the engine gives the player to move, at every stage of a hand", () => {
    let checked = 0;
    for (let seed = 1; seed <= 120; seed++) {
      for (const stop of [0, 2, 5, 7, 9, 12, 16, 21]) {
        const state = randomSpot(seed, stop, seed % 3 !== 0);
        if (state.phase === "done") continue;
        const check = validatePosition(describe(state));
        expect(check.ok, check.ok ? "" : `${seed}/${stop}: ${check.issues.map((i) => i.message).join(" ")}`).toBe(true);
        if (check.ok) expect(check.view).toEqual(observe(state, state.turn));
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(600);
  });

  it("fills in passes when only the round is given", () => {
    const first = requirePosition(base);
    expect(first.view.phase).toBe("bid1");
    expect(first.view.bids).toHaveLength(0);
    const third = requirePosition({ ...base, position: 3, round: 2 });
    expect(third.view.phase).toBe("bid2");
    expect(third.view.bids).toHaveLength(6);
    expect(third.round).toBe(2);
    expect(requirePosition({ ...base, position: 4 }).view.dealer).toBe(3);
  });

  it("says what is wrong in words a player can act on", () => {
    expect(messages({ ...base, hand: cards("JS AS 9H 9D") })[0]).toMatch(/five cards while bidding, not 4/);
    expect(messages({ ...base, hand: cards("JS AS 9H 9D 9S") })[0]).toMatch(/9♠ is the turned-up card/);
    expect(messages({ ...base, hand: cards("JS AS 9H 9D 9D") })[0]).toMatch(/9♦ is in your hand, but it is also in your hand/);
    expect(messages({ ...base, position: 2 as never, bids: [] })[0]).toMatch(/S1's turn to bid, not yours \(S2\)/);
    expect(messages({ ...base, position: 5 as never })[0]).toMatch(/place has to be 1/);
    expect(messages({ ...base, score: [10, 3] })[0]).toMatch(/0 to 9/);
    expect(messages({ ...base, bids: [{ type: "callTrump", suit: "hearts", alone: false }] })[0]).toMatch(/in round 1 the only call is to order up the 9♠/);
    const pass = { type: "pass" } as const;
    expect(messages({ ...base, position: 4, bids: [pass, pass, pass, pass, pass, pass, pass, pass] })[0]).toMatch(/dealer can't pass in round 2/);
    expect(messages({ ...base, position: 1, stickTheDealer: false, bids: [pass, pass, pass, pass, pass, pass, pass, pass] })[0]).toMatch(/thrown in/);
    expect(messages({ ...base, position: 2, bids: [pass, pass, pass, pass, pass], hand: cards("JS AS 9H 9D 10C"), tricks: [[parseCard("AH")]] })[0]).toMatch(/before trump is named/);
    expect(messages({ ...base, holds: [null, cards("JS"), null, null] })[0]).toMatch(/J♠ is said to be in S2 \(the dealer's partner\)'s hand, but it is also in your hand/);
    expect(messages({ ...base, table: [null, { level: "grandmaster" as never }, null, null] })[0]).toMatch(/casual, strong or expert/);
    expect(() => requirePosition({ ...base, hand: [] })).toThrow(PositionError);
    expect(validatePosition(null as never).ok).toBe(false);
    expect(validatePosition({ position: 1 } as never).ok).toBe(false);
  });

  it("checks the cards played against the rules", () => {
    // S1 ordered the 9♠ up; S1 leads.
    const order = [{ type: "orderUp", alone: false }] as const;
    const playing: LabPosition = { position: 1, upcard: parseCard("9S"), bids: order, hand: cards("JS AS 9H 9D 10C") };
    expect(requirePosition(playing).view.phase).toBe("play");
    // S2 to play after S1's lead.
    const second: LabPosition = { position: 2, upcard: parseCard("9S"), bids: order, hand: cards("KS QH 10H KD QC"), tricks: [cards("JS")] };
    expect(requirePosition(second).view.trick!.plays).toHaveLength(1);
    expect(messages({ ...second, tricks: [cards("JS KS")] })[0]).toMatch(/K♠ is played to trick 1, but it is also in your hand/);
    expect(messages({ ...second, hand: cards("KS QH 10H KD"), tricks: [cards("JS")] })[0]).toMatch(/you hold 5, not 4/);
    expect(messages({ ...second, tricks: [cards("9S")] })[0]).toMatch(/9♠ went to the dealer, yet it is played by S1/);
    // You revoked: threw a heart on a spade lead while holding the king of spades.
    const revoke: LabPosition = { position: 2, upcard: parseCard("9S"), bids: order, hand: cards("KS 10H KD QC"), tricks: [cards("JS QH AD QS"), cards("AS")] };
    expect(messages(revoke).join(" ")).toMatch(/held the K♠ and had to follow suit/);
    // Somebody else's revoke shows up as a void they later break.
    const theirs: LabPosition = { position: 1, upcard: parseCard("9S"), bids: order, hand: cards("9H 9D 10C"), tricks: [cards("JS QH 10S KS"), cards("AS QS 10H QD")] };
    expect(messages(theirs)[0]).toMatch(/S2 \(the dealer's partner\) did not follow spades earlier/);
    // The dealer has to say what they threw away.
    const dealer: LabPosition = { position: 4, upcard: parseCard("9S"), bids: order, hand: cards("9S KS QH 10H KD"), tricks: [cards("JS 10S QS")] };
    expect(messages(dealer).join(" ")).toMatch(/say which card you discarded/);
    expect(requirePosition({ ...dealer, discard: parseCard("9C") }).view.discarded).toEqual(parseCard("9C"));
    expect(requirePosition({ position: 4, upcard: parseCard("9S"), bids: order, hand: cards("9S KS QH 10H KD 9C") }).view.phase).toBe("discard");
  });

  it("takes known cards and voids, and refuses ones that can't be", () => {
    const known = requirePosition({ ...base, holds: [null, cards("JC"), null, null], voids: [null, null, ["hearts"], null] });
    expect(known.known.holds![1]).toEqual(cards("JC"));
    expect(known.known.voids![2]).toEqual(["hearts"]);
    expect(messages({ ...base, holds: [null, cards("9S"), null, null] })[0]).toMatch(/turned-up card/);
    expect(messages({ ...base, holds: [null, cards("AH"), null, null], voids: [null, ["hearts"], null, null] })[0]).toMatch(/out of hearts and to hold the A♥/);
    expect(messages({ ...base, holds: [null, cards("AH KH QH 10H JH JD"), null, null] })[0]).toMatch(/holds 5 cards now; 6 are listed/);
    // Everyone else out of every suit but one leaves no place for the cards.
    expect(messages({ ...base, voids: [null, ["hearts", "clubs", "diamonds"], ["hearts", "clubs", "diamonds"], ["hearts", "clubs", "diamonds"]] })[0]).toMatch(/No deal of the hidden cards fits/);
  });
});
