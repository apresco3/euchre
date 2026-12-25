import { describe, expect, it, vi } from "vitest";
import { cardKey, parseCard } from "../engine/cards";
import { type Action, type HandState, type Seat, actionEquals, applyAction, dealHand, legalActions, partnerOf } from "../engine/hand";
import { deckFor } from "../engine/match";
import { handWith } from "../engine/testing";
import { observe } from "../engine/view";
import { THRESHOLDS, reviewDecision } from "../analysis/analyze";
import { insightFor } from "../analysis/reasons";
import { why } from "../simple/why";
import { botMove } from "./botMove";
import { heuristicAction } from "./heuristic";
import { leadOutcomes, ledToPartner, partnerLead } from "./partnerLead";
import { BOT_LEVELS, type BotLevel, chooseAction } from "./search";

vi.setConfig({ testTimeout: 60_000 });

const PASS: Action = { type: "pass" };
const ORDER: Action = { type: "orderUp", alone: false };
const play = (key: string): Action => ({ type: "play", card: parseCard(key) });
const moves = (s: HandState, ...actions: Action[]) => actions.reduce(applyAction, s);

/** West deals and turns up the king of clubs; North, on lead, holds the hand from a player's note, where the left bower is the one trump. */
const NOTE = "AS JS QH QS KS";
const deal = (north = NOTE, south = "JC AC 10C AH 9D", west = "9S 10H JD KD QC", east = "10S KH QD 10D AD", kitty = "9H JH 9C") => handWith({ dealer: 1, hands: [south, west, north, east], upcard: "KC", kitty });
/** South orders it up in third seat, West picks up and throws `thrown`, and it is North's lead. */
const ordered = (s: HandState, thrown = "9S") => moves(s, PASS, PASS, ORDER, { type: "discard", card: parseCard(thrown) });
const lead = (s: HandState, marchPays?: boolean) => {
  const card = partnerLead(observe(s, s.turn), marchPays);
  return card && cardKey(card);
};
/** The jack of clubs turned up and picked up by West: nobody but the dealer has the right bower. */
const jackUp = () => ordered(handWith({ dealer: 1, hands: ["KC QC 10C AH KS", "9S 10H JD KD 9C", "AC JS 9H AD 10S", "QS KH QD 10D QH"], upcard: "JC", kitty: "JH 9D AS" }));
/** The left bower alone, with no ace beside it and no diamond. */
const bareLeft = () => ordered(deal("9H JS QH QS KS", undefined, undefined, undefined, "AS JH 9C"));

describe("trump led to a partner who ordered up", () => {
  it("is the bower, whatever goes with it", () => {
    expect(lead(ordered(deal()))).toBe("JS");
    // With the right as well, or lower trump, the highest.
    expect(lead(ordered(deal("AC JC 9C AH 9D", NOTE, "9S 10H JD KD QC", "10S KH QD 10D AD", "9H JH 10C")))).toBe("JC");
    expect(lead(ordered(deal("AS JS 9C QS KS", undefined, undefined, undefined, "9H JH QH")))).toBe("JS");
  });

  it("is a lone lower trump only with a card in every other suit", () => {
    expect(lead(ordered(deal("AS 9C QH QS JH", undefined, undefined, undefined, "9H KS JS")))).toBeNull();
    expect(lead(ordered(deal("AS 9C QH QS AD", undefined, undefined, "10S KH QD 10D KS", "9H JH JS")))).toBe("9C");
  });

  it("is a lone bower with a suit missing only beside a side ace, or for the left where a march still pays", () => {
    const right = (north: string, south: string, kitty: string) => lead(ordered(deal(north, south, undefined, undefined, kitty)));
    expect(right("JC AS QH QS KS", "JS AC 10C AH 9D", "9H JH 9C")).toBe("JC");
    expect(right("JC 9D QH QS KS", "JS AC 10C AH 9H", "AS JH 9C")).toBe("JC");
    expect(right("JC 9H QH QS KS", "JS AC 10C AH 9D", "AS JH 9C")).toBeNull();
    expect([lead(bareLeft()), lead(bareLeft(), false)]).toEqual(["JS", null]);
    expect(lead(ordered(deal()), false)).toBe("JS");
    // The bots know it by the score: North's side is the first of the two.
    const view = observe(bareLeft(), 2);
    for (const level of ["strong", "expert"] as const) {
      for (const scores of [[0, 0], [8, 9], [2, 9]] as const) expect(botMove(view, { ...BOT_LEVELS[level], seed: 3, scores })).toEqual({ action: play("JS"), values: [] });
      for (const scores of [[9, 9], [9, 4]] as const) {
        const thought = botMove(view, { ...BOT_LEVELS[level], seed: 3, scores });
        expect(thought.values.length).toBeGreaterThan(1);
        expect(thought).toEqual(botMove(view, { ...BOT_LEVELS[level], leadsToPartner: false, seed: 3, scores }));
      }
    }
  });

  it("has no say when a jack was turned up, as the dealer has the right bower", () => {
    expect(lead(jackUp())).toBeNull();
    const view = observe(jackUp(), 2);
    for (const level of ["strong", "expert"] as const) expect(chooseAction(view, { ...BOT_LEVELS[level], seed: 1 })).toEqual(chooseAction(view, { ...BOT_LEVELS[level], leadsToPartner: false, seed: 1 }));
  });

  it("is left to the hand with two lower trump, or none", () => {
    expect(lead(ordered(deal("AS 9C QH AC AD", "JC JS 10C AH 9D", undefined, "10S KH QD 10D KS", "9H JH QS")))).toBeNull();
    expect(lead(ordered(deal("AS 9H QH QS KS", undefined, undefined, undefined, "JS JH 9C")))).toBeNull();
  });

  it("has no say when somebody else called, in round 2, or once a trick is over", () => {
    const s = deal();
    // The dealer's own side: East orders it up, or West picks it up.
    expect(lead(moves(s, PASS, ORDER, { type: "discard", card: parseCard("9S") }))).toBeNull();
    expect(lead(moves(s, PASS, PASS, PASS, ORDER, { type: "discard", card: parseCard("9S") }))).toBeNull();
    // North's own call.
    expect(lead(moves(s, ORDER, { type: "discard", card: parseCard("9S") }))).toBeNull();
    // South names spades after it is turned down.
    expect(lead(moves(s, PASS, PASS, PASS, PASS, PASS, PASS, { type: "callTrump", suit: "spades", alone: false }))).toBeNull();
    // North leads the ace of spades first instead, wins, and leads again.
    const later = moves(ordered(s), play("AS"), play("10S"), play("9D"), play("10H"));
    expect(later.turn).toBe(2);
    expect(lead(later)).toBeNull();
    // With South alone North sits out; were it ever asked, it would say nothing.
    expect(partnerLead({ ...observe(ordered(s), 2), alone: true })).toBeNull();
    // Nor to anyone following, South among them.
    const led = moves(ordered(s), play("JS"));
    expect([1, 3, 0, 2].map((seat) => partnerLead(observe(led, seat as Seat)))).toEqual([null, null, null, null]);
  });

  it("is what the Strong and Expert bots lead, on any deals and at any score, and a slip can't undo it", () => {
    const s = ordered(deal());
    const view = observe(s, 2);
    for (const level of ["strong", "expert"] as const) {
      for (let seed = 1; seed <= 40; seed++) expect(chooseAction(view, { ...BOT_LEVELS[level], seed }).action).toEqual(play("JS"));
      for (const scores of [[0, 0], [9, 8], [9, 9], [6, 9], [2, 7]] as const) expect(botMove(view, { ...BOT_LEVELS[level], seed: 3, scores }).action).toEqual(play("JS"));
    }
    // Casual plays by feel, and leads the ace often enough.
    const casual = Array.from({ length: 40 }, (_, seed) => chooseAction(view, { ...BOT_LEVELS.casual, seed }).action);
    expect(casual.some((a) => actionEquals(a, play("AS")))).toBe(true);
  });

  it("changes nothing the bots do anywhere else", () => {
    let spots = 0;
    for (let seed = 1; seed <= 60; seed++) {
      let s: HandState = dealHand(deckFor(seed, 11), (seed % 4) as Seat);
      while (s.phase !== "done") {
        const view = observe(s, s.turn);
        const card = partnerLead(view);
        if (card) {
          spots++;
          expect([s.maker, s.tricks.length, s.trick!.plays.length]).toEqual([partnerOf(s.turn), 0, 0]);
          expect(legalActions(s).some((a) => actionEquals(a, { type: "play", card }))).toBe(true);
        } else {
          const search = { ...BOT_LEVELS.strong, samples: 3, bidSamples: 3, seed: seed * 100 + s.log.length };
          expect(chooseAction(view, search)).toEqual(chooseAction(view, { ...search, leadsToPartner: false }));
        }
        // In every other hand the third to speak orders it up, which the rule-based player seldom does.
        s = applyAction(s, seed % 2 === 1 && s.phase === "bid1" ? (s.log.length === 2 ? ORDER : PASS) : heuristicAction(view));
      }
    }
    expect(spots).toBeGreaterThan(5);
  });
});

describe("the review of a lead to a partner who ordered up", () => {
  const options = { samples: 24, maxSamples: 48, maxDoubtSamples: 48, playerSamples: 6, human: 2 as Seat };
  const review = (s: HandState, card: string, seed: number, scores?: readonly [number, number], level: BotLevel = "expert") => reviewDecision(s, play(card), s.log.length, { ...options, level }, seed, scores);
  const at = (d: ReturnType<typeof review>, card: string) => d.values.find((v) => actionEquals(v.action, play(card)))!;

  it("never marks the left bower down, and names it best whatever was led", () => {
    const s = ordered(deal());
    for (let seed = 1; seed <= 3; seed++) {
      for (const scores of [undefined, [0, 0], [9, 7], [6, 9]] as const) {
        const right = review(s, "JS", seed, scores);
        expect(["best", "great"]).toContain(right.grade);
        expect(right.loss).toBeLessThan(THRESHOLDS.best);
        expect(right.best).toEqual(play("JS"));
        const top = Math.max(...right.values.map((v) => v.value));
        expect(at(right, "JS").value).toBeCloseTo(top, 9);
      }
      const other = review(s, "QH", seed);
      // (A lead that came out just as good is shown as good as best, as ever.)
      expect(other.best).toEqual(play(other.loss < THRESHOLDS.best ? "QH" : "JS"));
      expect(insightFor(observe(s, 2), play("QH"), play("JS"), other.values)).toMatch(/Your side called trump/);
    }
  });

  it("leaves the trump where the deals put it when a jack was turned up, or for the left alone at 9", () => {
    // The dealer has the right bower: a side ace led there is no mistake, and the left is not lifted level with it.
    const jack = review(jackUp(), "AD", 1);
    expect(["best", "great", "good"]).toContain(jack.grade);
    expect(at(jack, "JS").value).toBeLessThan(at(jack, "AD").value);
    const behind = [1, 2, 3, 4].map((seed) => {
      const d = review(bareLeft(), "JS", seed, [9, 9]);
      return at(d, "JS").value < Math.max(...d.values.map((v) => v.value)) - 1e-9;
    });
    expect(behind).toContain(true);
  });

  it("reads the playouts up at a Strong or Expert table and not at a Casual one", () => {
    // Read as they are, a value is a whole number of points over the deals.
    const whole = (level: BotLevel) => {
      const d = review(ordered(deal()), "JS", 1, undefined, level);
      const points = at(d, "JS").value * d.deals!;
      return Math.abs(points - Math.round(points)) < 1e-6;
    };
    expect([whole("casual"), whole("strong"), whole("expert")]).toEqual([true, false, false]);
    const casual = review(ordered(deal()), "JS", 1, undefined, "casual");
    expect(casual.best).toEqual(play("JS"));
    expect(["best", "great"]).toContain(casual.grade);
  });

  it("shows how the hand ends so that it adds up to the value shown", () => {
    const d = review(ordered(deal()), "JS", 5);
    for (const { value, outcomes: o } of d.values) {
      expect(-2 * o!.euchred + o!.makerOne + 2 * o!.march + 4 * o!.loner).toBeCloseTo(value, 1);
      expect(o!.euchred + o!.makerOne + o!.march + o!.loner).toBeCloseTo(1, 9);
    }
  });

  it("reads some euchres after a trump lead as made and some points as a march, at what each is worth", () => {
    const plain = (points: number) => points;
    const outcomes = { euchred: 0.3, makerOne: 0.5, march: 0.2, loner: 0, oppEuchred: 0, oppOne: 0, oppMarch: 0, oppLoner: 0 };
    const seen = leadOutcomes(outcomes);
    expect(seen.euchred).toBeLessThan(outcomes.euchred);
    expect(seen.march).toBeGreaterThan(outcomes.march);
    expect(seen.euchred + seen.makerOne + seen.march).toBeCloseTo(1, 12);
    const value = 0.3 * ledToPartner(-2, plain) + 0.5 * ledToPartner(1, plain) + 0.2 * ledToPartner(2, plain);
    expect(-2 * seen.euchred + seen.makerOne + 2 * seen.march).toBeCloseTo(value, 12);
    expect(value - (0.3 * -2 + 0.5 + 0.4)).toBeCloseTo(0.123, 3);
    // Five tricks are never better than five tricks, and at 9 a march wins no more than a point does.
    expect(ledToPartner(2, plain)).toBe(2);
    expect(ledToPartner(1, (points) => Math.min(points, 1))).toBeCloseTo(1, 12);
  });

  it("says nothing against a trump led to partner where another card came out ahead", () => {
    // The nine of clubs with no diamond: not one the rule covers.
    const s = ordered(deal("AS 9C QH QS JH", undefined, undefined, undefined, "9H KS JS"));
    const view = observe(s, 2);
    for (const better of ["AS", "QH"]) {
      const values = [play("9C"), play(better)].map((action) => ({ action, value: 0 }));
      for (const text of [insightFor(view, play("9C"), play(better), values), why(view, play("9C"), play(better), values)]) expect(text).not.toMatch(/could lose the trick|last trump/);
    }
    expect(insightFor(view, play("9C"), play("QH"), [])).toBe("Leading trump to a partner who called is a sound idea. Here the Q♥ came out ahead.");
    // Two lower trump: no telling the player to keep them, either.
    const two = observe(ordered(deal("AS 9C QH AC AD", "JC JS 10C AH 9D", undefined, "10S KH QD 10D KS", "9H JH QS")), 2);
    for (const worse of ["9C", "AC"]) expect(why(two, play(worse), play("QH"), [])).not.toMatch(/only two trump|could lose the trick/);
  });

  it("still warns against the left bower led when the right was turned up, for the dealer has it", () => {
    const view = observe(jackUp(), 2);
    expect(insightFor(view, play("JS"), play("AD"), [])).toMatch(/^The right bower \(J♣\) was still out and beats the J♠/);
    expect(why(view, play("JS"), play("AD"), [])).toMatch(/right bower is still out and beats your left bower/);
  });
});
