import { describe, expect, it } from "vitest";
import { type Card, cardKey } from "../engine/cards";
import { type HandState, type Seat, legalActions } from "../engine/hand";
import { applyMatchAction, createMatch } from "../engine/match";
import { cardName, moveText, resultText, tableFacts } from "./tableText";

/** Plays a hand with the first legal move each time (passes, so the dealer is stuck), keeping every position. */
function positions(seed: number): HandState[] {
  let match = createMatch({ seed });
  const out = [match.hand];
  while (match.hand.phase !== "done") {
    const legal = legalActions(match.hand);
    match = applyMatchAction(match, legal.find((a) => a.type === "pass") ?? legal[0]!);
    out.push(match.hand);
  }
  return out;
}

describe("the table in words", () => {
  it("names cards in full", () => {
    expect(cardName({ rank: "J", suit: "spades" })).toBe("Jack of spades");
    expect(cardName({ rank: "10", suit: "hearts" })).toBe("Ten of hearts");
  });

  it("never names a card the viewer can't see", () => {
    for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
      for (const hand of positions(seed)) {
        for (const viewer of [0, 1, 2, 3] as Seat[]) {
          const seen = new Set<string>([cardKey(hand.upcard)]);
          for (const trick of [...hand.tricks, ...(hand.trick ? [hand.trick] : [])]) for (const p of trick.plays) seen.add(cardKey(p.card));
          const hidden: Card[] = [...hand.kitty, ...hand.hands.flatMap((cards, seat) => (seat === viewer ? [] : cards))].filter((c) => !seen.has(cardKey(c)));
          // The dealer's discard is theirs alone to know.
          if (hand.discarded && hand.dealer !== viewer && !seen.has(cardKey(hand.discarded))) hidden.push(hand.discarded);
          const said = [...tableFacts(hand, viewer, { scores: [0, 0] }), ...hand.log.map((_, i) => moveText(hand, i, viewer)), resultText(hand)].join(" ").toLowerCase();
          for (const card of hidden) expect(said, `seed ${seed}, seat ${viewer}`).not.toContain(cardName(card).toLowerCase());
        }
      }
    }
  });

  it("says who deals, the upcard, the trick by player and the tricks taken", () => {
    const all = positions(3);
    const first = all[0]!;
    const facts = tableFacts(first, 0);
    expect(facts[0]).toMatch(/deals?\.$/);
    expect(facts).toContain(`Upcard: ${cardName(first.upcard).toLowerCase()}.`);
    const mid = all.find((h) => h.phase === "play" && h.trick!.plays.length === 2)!;
    const trick = tableFacts(mid, 0).find((f) => f.startsWith("Trick "))!;
    expect(trick).toContain(" led the ");
    expect(trick).toContain(" played the ");
    const end = all.at(-1)!;
    expect(tableFacts(end, 0).some((f) => f.startsWith("Tricks taken: You & Partner "))).toBe(true);
    expect(resultText(end, [1, 0])).toMatch(/^Hand over\. .* Score 1 to 0\.$/);
  });

  it("holds the last trick and the result back until the trick is gathered", () => {
    const end = positions(3).at(-1)!;
    const waiting = tableFacts(end, 0, { counted: 4 });
    expect(waiting.some((f) => f.startsWith("Trick 5: ") && / takes? it\.$/.test(f))).toBe(true);
    const tricks = waiting.find((f) => f.startsWith("Tricks taken: "))!;
    const total = [...tricks.matchAll(/\d+/g)].reduce((n, m) => n + Number(m[0]), 0);
    expect(total).toBe(4);
  });

  it("says a discard without the card to everyone but the dealer", () => {
    let match = createMatch({ seed: 11 });
    match = applyMatchAction(match, legalActions(match.hand).find((a) => a.type === "orderUp")!);
    if (match.hand.phase !== "discard") return;
    const dealer = match.hand.dealer;
    match = applyMatchAction(match, legalActions(match.hand)[0]!);
    const index = match.hand.log.length - 1;
    const other = ((dealer + 1) % 4) as Seat;
    expect(moveText(match.hand, index, other)).toMatch(/discards?$/);
    expect(moveText(match.hand, index, dealer)).toContain(cardName(match.hand.discarded!).toLowerCase());
  });
});
