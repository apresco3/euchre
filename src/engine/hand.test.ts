import { describe, expect, it } from "vitest";
import { type Card, cardKey, createDeck, parseCard } from "./cards";
import {
  type Action,
  type HandState,
  applyAction,
  dealHand,
  legalActions,
  playableCards,
  scoreHand,
  trickWinner,
} from "./hand";
import { handWith } from "./testing";

const c = parseCard;
const play = (key: string): Action => ({ type: "play", card: c(key) });
const pass: Action = { type: "pass" };
const keysOf = (actions: Action[]) => actions.map((a) => (a.type === "play" ? cardKey(a.card) : a.type));

function run(state: HandState, actions: Action[]): HandState {
  return actions.reduce(applyAction, state);
}

// Dealer is East (3), so South (0) is first to bid and lead.
const sample = () =>
  handWith({
    dealer: 3,
    hands: [
      "JH JD AH KS 9C", // South
      "AS QS 10S 9S KD", // West
      "AC KC QC 10C AD", // North
      "QH 10H 9H KH QD", // East (dealer)
    ],
    upcard: "JS",
    kitty: "JC 10D 9D",
  });

describe("dealing", () => {
  it("gives five cards to each seat starting left of the dealer", () => {
    const deck = createDeck();
    const s = dealHand(deck, 1);
    expect(s.hands[2]!.map(cardKey)).toEqual(deck.slice(0, 5).map(cardKey));
    expect(s.hands[1]!.map(cardKey)).toEqual(deck.slice(15, 20).map(cardKey));
    expect(cardKey(s.upcard)).toBe(cardKey(deck[20]!));
    expect(s.kitty).toHaveLength(3);
    expect(s.phase).toBe("bid1");
    expect(s.turn).toBe(2);
  });
});

describe("bidding round 1", () => {
  it("offers pass, order up and order up alone", () => {
    expect(legalActions(sample())).toHaveLength(3);
  });

  it("gives the dealer the upcard to discard from when ordered up", () => {
    const s = run(sample(), [pass, { type: "orderUp", alone: false }]);
    expect(s.trump).toBe("spades");
    expect(s.maker).toBe(1);
    expect(s.phase).toBe("discard");
    expect(s.turn).toBe(3);
    expect(s.hands[3]!.map(cardKey)).toContain("JS");
    expect(legalActions(s)).toHaveLength(6);

    const after = applyAction(s, { type: "discard", card: c("QD") });
    expect(after.hands[3]).toHaveLength(5);
    expect(after.discarded).toEqual(c("QD"));
    expect(after.phase).toBe("play");
    expect(after.turn).toBe(0);
  });

  it("moves to round 2 when everyone passes, starting left of the dealer", () => {
    const s = run(sample(), [pass, pass, pass, pass]);
    expect(s.phase).toBe("bid2");
    expect(s.turn).toBe(0);
  });
});

describe("bidding round 2", () => {
  it("forbids calling the turned-down suit", () => {
    const s = run(sample(), [pass, pass, pass, pass]);
    const suits = legalActions(s).flatMap((a) => (a.type === "callTrump" ? [a.suit] : []));
    expect(suits).not.toContain("spades");
    expect(new Set(suits)).toEqual(new Set(["hearts", "clubs", "diamonds"]));
  });

  it("sticks the dealer: no pass after three passes", () => {
    const s = run(sample(), [pass, pass, pass, pass, pass, pass, pass]);
    expect(s.turn).toBe(3);
    expect(legalActions(s).some((a) => a.type === "pass")).toBe(false);
    expect(() => applyAction(s, pass)).toThrow();
  });

  it("throws the hand in when stick the dealer is off", () => {
    const s0 = handWith(
      { dealer: 3, hands: ["JH JD AH KS 9C", "AS QS 10S 9S KD", "AC KC QC 10C AD", "QH 10H 9H KH QD"], upcard: "JS", kitty: "JC 10D 9D" },
      { stickTheDealer: false, pointsToWin: 10 },
    );
    const s = run(s0, Array(8).fill(pass));
    expect(s.phase).toBe("done");
    expect(s.result).toEqual({ kind: "thrownIn" });
  });

  it("starts play right after a call, with no pickup", () => {
    const s = run(sample(), [pass, pass, pass, pass, { type: "callTrump", suit: "hearts", alone: false }]);
    expect(s.trump).toBe("hearts");
    expect(s.maker).toBe(0);
    expect(s.phase).toBe("play");
    expect(s.hands[3]).toHaveLength(5);
  });
});

describe("going alone", () => {
  it("sits the caller's partner out and skips them in play", () => {
    const s = run(sample(), [pass, pass, pass, pass, { type: "callTrump", suit: "hearts", alone: true }]);
    expect(s.sittingOut).toBe(2);
    const afterTwo = run(s, [play("JH"), play("9S")]);
    expect(afterTwo.turn).toBe(3); // North skipped
    const done = applyAction(afterTwo, play("9H"));
    expect(done.tricks).toHaveLength(1);
    expect(done.tricks[0]!.plays).toHaveLength(3);
  });

  it("leaves the upcard if the dealer's partner orders it up alone", () => {
    // Dealer is East (3); West (1) orders up alone, so East sits out.
    const s = run(sample(), [pass, { type: "orderUp", alone: true }]);
    expect(s.sittingOut).toBe(3);
    expect(s.phase).toBe("play");
    expect(s.hands[3]).toHaveLength(5);
    expect(s.turn).toBe(0);
  });

  it("has the dealer pick up when ordering up alone themselves", () => {
    const s = run(sample(), [pass, pass, pass, { type: "orderUp", alone: true }]);
    expect(s.sittingOut).toBe(1);
    expect(s.phase).toBe("discard");
  });
});

describe("following suit", () => {
  const hearts = () => run(sample(), [pass, pass, pass, pass, { type: "callTrump", suit: "hearts", alone: false }]);

  it("lets the leader play anything", () => {
    expect(legalActions(hearts())).toHaveLength(5);
  });

  it("requires following the led suit", () => {
    expect(keysOf(legalActions(applyAction(hearts(), play("KS"))))).toEqual(["AS", "QS", "10S", "9S"]);
  });

  it("makes the left bower follow trump, not its printed suit", () => {
    // Diamonds trump (dealer stuck in round 2): JD is the right bower, JH the left.
    const diamonds = run(sample(), [...Array(7).fill(pass), { type: "callTrump", suit: "diamonds", alone: false }]);
    expect(keysOf(legalActions(applyAction(diamonds, play("JD"))))).toEqual(["KD"]);
    // West has no clubs, so a club lead lets them play anything.
    expect(keysOf(legalActions(applyAction(diamonds, play("9C"))))).toEqual(["AS", "QS", "10S", "9S", "KD"]);
  });
});

describe("playableCards with the left bower", () => {
  const lead = (key: string) => ({ leader: 1 as const, plays: [{ seat: 1 as const, card: c(key) }], winner: null });
  const cards = (s: string) => s.split(" ").map(c);
  const keys = (cs: Card[]) => cs.map(cardKey);

  it("doesn't let it follow its printed suit", () => {
    // Hearts trump: JD is trump, so a diamond lead finds this hand void in diamonds.
    expect(keys(playableCards(cards("JD AS KS QS 9C"), lead("9D"), "hearts"))).toEqual(["JD", "AS", "KS", "QS", "9C"]);
    expect(keys(playableCards(cards("JD 10D AS"), lead("9D"), "hearts"))).toEqual(["10D"]);
  });

  it("must be played to a trump lead if it's the only trump", () => {
    expect(keys(playableCards(cards("JD AS"), lead("9H"), "hearts"))).toEqual(["JD"]);
  });
});

describe("trickWinner", () => {
  const p = (seat: 0 | 1 | 2 | 3, key: string) => ({ seat, card: c(key) });
  it("picks the highest card of the led suit when no trump is played", () => {
    expect(trickWinner([p(0, "KC"), p(1, "AC"), p(2, "9C"), p(3, "AS")], "hearts")).toBe(1);
  });
  it("picks the highest trump", () => {
    expect(trickWinner([p(0, "AC"), p(1, "9H"), p(2, "JD"), p(3, "AH")], "hearts")).toBe(2);
  });
  it("ranks the right bower above the left", () => {
    expect(trickWinner([p(0, "JD"), p(1, "JH"), p(2, "AH"), p(3, "KH")], "hearts")).toBe(1);
  });
});

describe("scoreHand", () => {
  const tricks = (winners: (0 | 1 | 2 | 3)[]) => winners.map((winner) => ({ leader: 0 as const, plays: [], winner }));
  it("gives makers 1 for three or four tricks", () => {
    expect(scoreHand({ maker: 0, alone: false, tricks: tricks([0, 2, 0, 1, 3]) })).toMatchObject({ scoringTeam: 0, points: 1 });
    expect(scoreHand({ maker: 0, alone: true, tricks: tricks([0, 0, 0, 0, 3]) })).toMatchObject({ scoringTeam: 0, points: 1 });
  });
  it("gives a march 2, or 4 alone", () => {
    expect(scoreHand({ maker: 1, alone: false, tricks: tricks([1, 3, 1, 1, 3]) })).toMatchObject({ scoringTeam: 1, points: 2 });
    expect(scoreHand({ maker: 1, alone: true, tricks: tricks([1, 1, 1, 1, 1]) })).toMatchObject({ scoringTeam: 1, points: 4 });
  });
  it("gives defenders 2 for a euchre", () => {
    expect(scoreHand({ maker: 0, alone: false, tricks: tricks([0, 2, 1, 1, 3]) })).toMatchObject({ scoringTeam: 1, points: 2, makerTricks: 2 });
  });
});
