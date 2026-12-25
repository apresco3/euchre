import { describe, expect, it } from "vitest";
import { type Action, type HandState, actionEquals, applyAction, dealHand, legalActions, teamOf, trickWinner } from "../engine/hand";
import { deckFor } from "../engine/match";
import { createRng } from "../engine/rng";
import { handWith } from "../engine/testing";
import { observe } from "../engine/view";
import { cardKey, parseCard } from "../engine/cards";
import { dominated } from "../analysis/dominated";
import { bidStrength, casualStrength, heuristicAction } from "./heuristic";
import { type ActionValue, BOT_LEVELS, CALL_MARGIN, chooseAction, evaluateActions, pickIndex } from "./search";

const opts = { samples: 48, seed: 9 };

describe("search bot", () => {
  it("goes alone with the five best trumps", () => {
    const s = handWith({
      dealer: 3,
      hands: ["JH JD AH KH QH", "AS KS QS JS 10S", "AC KC QC JC 10C", "AD KD QD 10D 9D"],
      upcard: "9H",
      kitty: "9C 10H 9S",
    });
    expect(chooseAction(observe(s, 0), opts).action).toEqual({ type: "orderUp", alone: true });
    const values = evaluateActions(observe(s, 0), opts);
    expect(values.find((v) => v.action.type === "orderUp" && v.action.alone)!.value).toBeCloseTo(4);
  });

  it("decides from the player's view only, not the hidden cards", () => {
    // Two deals where South's cards, the upcard and the dealer are the same but everyone else's differ.
    const a = handWith({ dealer: 3, hands: ["JH JD AH KS 9C", "AS QS 10S 9S KD", "AC KC QC 10C AD", "QH 10H 9H KH QD"], upcard: "JS", kitty: "JC 10D 9D" });
    const b = handWith({ dealer: 3, hands: ["JH JD AH KS 9C", "AC KC QC 10C AD", "QH 10H 9H KH QD", "AS QS 10S 9S KD"], upcard: "JS", kitty: "9D 10D JC" });
    expect(evaluateActions(observe(a, 0), opts)).toEqual(evaluateActions(observe(b, 0), opts));
  });

  it("returns a value for every legal action, all within hand-point range", () => {
    for (let seed = 1; seed <= 30; seed++) {
      const rng = createRng(seed);
      let s: HandState = dealHand(deckFor(seed, 1), 2);
      const steps = Math.floor(rng() * 20);
      for (let i = 0; i < steps && s.phase !== "done"; i++) {
        const legal = legalActions(s);
        s = applyAction(s, legal[Math.floor(rng() * legal.length)]!);
      }
      if (s.phase === "done") continue;
      const values = evaluateActions(observe(s, s.turn), { samples: 8, seed });
      expect(values.map((v) => v.action)).toEqual(legalActions(s));
      for (const v of values) expect(Math.abs(v.value)).toBeLessThanOrEqual(4);
    }
  });

  it("passes unless calling beats it by the call margin", () => {
    const s = dealHand(deckFor(4, 1), 2);
    const view = observe(s, s.turn);
    const bids = (edge: number): ActionValue[] => [
      { action: { type: "pass" }, value: 0 },
      { action: { type: "orderUp", alone: false }, value: edge },
      { action: { type: "orderUp", alone: true }, value: edge - 1 },
    ];
    expect(pickIndex(bids(CALL_MARGIN - 0.05), view)).toBe(0);
    expect(pickIndex(bids(CALL_MARGIN + 0.05), view)).toBe(1);
    expect(pickIndex(bids(0.05), view, BOT_LEVELS.casual)).toBe(1);
  });

  it("gives up the cheapest card when several are worth the same", () => {
    let s = handWith({
      dealer: 0,
      hands: ["AS 9C KC 9D AD", "JH JD AH KH QH", "KS QS JS 10S 9S", "AC QC JC 10C 10D"],
      upcard: "9H",
      kitty: "10H KD QD",
    });
    s = applyAction(s, { type: "orderUp", alone: false });
    s = applyAction(s, { type: "discard", card: parseCard("9H") });
    // West leads the right bower; South, last to play, has no trump and can throw anything.
    s = applyAction(s, { type: "play", card: parseCard("JH") });
    s = applyAction(s, { type: "play", card: parseCard("9S") });
    s = applyAction(s, { type: "play", card: parseCard("10D") });
    const view = observe(s, 0);
    const values: ActionValue[] = legalActions(s).map((action) => ({ action, value: -1 }));
    const picked = values[pickIndex(values, view)]!.action;
    expect(picked.type === "play" && picked.card.rank).toBe("9");
  });

  it("has the Casual bots bid by a count of the hand, the same way from the same seed", () => {
    // South holds both bowers, the ace and the king of the upcard's suit: any counting player orders up.
    const strong = handWith({ dealer: 3, hands: ["JH JD AH KH 9C", "AS QS 10S 9S KD", "AC KC QC 10C AD", "QH 10H KS QD 9D"], upcard: "9H", kitty: "JC 10D JS" });
    // Here South has nothing.
    const weak = handWith({ dealer: 3, hands: ["9S 10S 9C 10C 9D", "AS QS JH JD KD", "AC KC QC AH AD", "QH 10H KS QD KH"], upcard: "9H", kitty: "JC 10D JS" });
    for (let seed = 1; seed <= 20; seed++) {
      const call = chooseAction(observe(strong, 0), { ...BOT_LEVELS.casual, seed });
      expect(call.action.type).toBe("orderUp");
      expect(call.values).toEqual([]);
      expect(chooseAction(observe(weak, 0), { ...BOT_LEVELS.casual, seed }).action).toEqual({ type: "pass" });
      expect(chooseAction(observe(strong, 0), { ...BOT_LEVELS.casual, seed })).toEqual(call);
    }
  });

  it("slips only onto legal cards, never when one card is clearly best, and the same way from the same seed", () => {
    let slips = 0;
    for (let seed = 1; seed <= 40; seed++) {
      let s: HandState = dealHand(deckFor(seed, 3), (seed % 4) as 0 | 1 | 2 | 3);
      while (s.phase !== "play") s = applyAction(s, chooseAction(observe(s, s.turn), { samples: 4, seed }).action);
      for (let i = 0; i < seed % 9; i++) s = applyAction(s, chooseAction(observe(s, s.turn), { samples: 4, seed }).action);
      if (s.phase !== "play") continue;
      const view = observe(s, s.turn);
      const sure = chooseAction(view, { samples: 24, seed });
      const loose = chooseAction(view, { samples: 24, seed, slip: 0.4 });
      expect(legalActions(s)).toContainEqual(loose.action);
      expect(chooseAction(view, { samples: 24, seed, slip: 0.4 })).toEqual(loose);
      const value = (a: typeof loose.action) => loose.values.find((v) => JSON.stringify(v.action) === JSON.stringify(a))!.value;
      // A slip gives up something, but not the earth.
      if (JSON.stringify(loose.action) !== JSON.stringify(sure.action)) {
        slips++;
        expect(value(sure.action) - value(loose.action)).toBeLessThan(2.5);
      }
    }
    expect(slips).toBeGreaterThan(0);
    expect(slips).toBeLessThan(20);
  });

  describe("a slip is never a card wasted for nothing", () => {
    const line = (s: HandState, ...cards: string[]) => cards.reduce((at, key) => applyAction(at, { type: "play", card: parseCard(key) }), s);
    /** South dealt, picked up `upcard` and threw the nine of diamonds; then the cards led and played to South. */
    const dealer = (hand: string, upcard: string, others: [string, string, string], kitty: string, ...cards: string[]) => {
      let s = handWith({ dealer: 0, hands: [`${hand} 9D`, ...others], upcard, kitty });
      for (let i = 0; i < 3; i++) s = applyAction(s, { type: "pass" });
      s = applyAction(s, { type: "orderUp", alone: false });
      return line(applyAction(s, { type: "discard", card: parseCard("9D") }), ...cards);
    };
    /** What a bot that slips plays there over many seeds: all its cards, and those of them that are slips (the same search with no slip plays another). */
    const plays = (s: HandState, level: "strong" | "casual" = "strong", seeds = 120) => {
      const [all, slips] = [new Set<string>(), new Set<string>()];
      const card = (seed: number, slip: number) => {
        const { action } = chooseAction(observe(s, s.turn), { ...BOT_LEVELS[level], habit: 0, slip, seed });
        return "card" in action ? cardKey(action.card) : action.type;
      };
      for (let seed = 1; seed <= seeds; seed++) {
        const played = card(seed, BOT_LEVELS[level].slip);
        all.add(played);
        if (played !== card(seed, 0)) slips.add(played);
      }
      return { all, slips };
    };

    it("trumps a side lead last to play with the ace of trump, and keeps the right", () => {
      // First trick: West's ace of clubs has it and South, out of clubs, takes it with the ace of hearts as surely as with the jack.
      const s = dealer("AH KS 10S QD", "JH", ["AC 9S QS 10D QH", "KC JC AS KD 9H", "9C 10C JS AD KH"], "QC 10H JD", "AC", "KC", "9C");
      const strong = plays(s);
      expect(strong.all).toContain("AH");
      expect(strong.all).not.toContain("JH");
      // It still slips: now and then it throws a card off and lets the trick go.
      expect(strong.slips.size).toBeGreaterThan(0);
      expect(plays(s, "casual").slips).not.toContain("JH");
    });

    it("plays the lowest of a suit when it can't win", () => {
      // West leads the right bower: South's ace of trump would fall under it, and South has the nine.
      const s = dealer("AH KS 10S QD", "9H", ["JH AC 9S QS 10D", "QH KC JC AS KD", "10H 9C 10C JS AD"], "QC KH JD", "JH", "QH", "10H");
      expect([...plays(s).all]).toEqual(["9H"]);
      // Then the ace of clubs: whatever South makes of it, no spade but the ten is thrown on it.
      const next = plays(line(s, "9H", "AC", "KC", "9C"));
      expect(next.all.size).toBeGreaterThan(1);
      expect(next.all).not.toContain("KS");
    });

    it("throws the lowest of a suit when it has picked up", () => {
      // The dealer holds two of each suit, the turned-up nine among them: whichever suit it misjudges, it keeps the better card of it.
      let s = handWith({ dealer: 0, hands: ["KH AS 10S KD 9D", "JH AC 9S QS 10D", "QH KC JC JD AD", "10H 9C 10C JS QD"], upcard: "9H", kitty: "QC KS AH" });
      for (let i = 0; i < 3; i++) s = applyAction(s, { type: "pass" });
      const { slips } = plays(applyAction(s, { type: "orderUp", alone: false }), "strong", 60);
      expect(slips.size).toBeGreaterThan(0);
      for (const kept of ["KH", "AS", "KD"]) expect(slips).not.toContain(kept);
    });

    it("leaves partner's trick alone last to play", () => {
      // North's ace of clubs has it. South, out of clubs, has two trump and three cards to throw off.
      const s = dealer("KH KS QS QD", "9H", ["10C 9S 10S 10D QH", "AC JC AS KD JH", "9C QC JS AD AH"], "KC 10H JD", "10C", "AC", "9C");
      const { all } = plays(s);
      expect(all.size).toBeGreaterThan(1);
      for (const trump of ["9H", "KH"]) expect(all).not.toContain(trump);
    });

    it("holds in any hand: a slip has no cheaper card that does the same, and takes no trick from partner", () => {
      let slips = 0;
      for (let seed = 1; seed <= 120; seed++) {
        let s: HandState = dealHand(deckFor(seed, 5), (seed % 4) as 0 | 1 | 2 | 3);
        while (s.phase !== "done") {
          const view = observe(s, s.turn);
          const legal = legalActions(s);
          if (s.phase === "play" && legal.length > 1 && s.trick!.plays.length > 0) {
            const search = { samples: 6, seed: seed * 100 + s.log.length };
            const sure = chooseAction(view, search).action;
            const loose = chooseAction(view, { ...search, slip: 0.6 }).action;
            const at = legal.findIndex((a) => actionEquals(a, loose));
            if (!actionEquals(loose, sure)) {
              slips++;
              expect(dominated(view, legal)[at]).toBe(-1);
              const { plays: down } = s.trick!;
              const takes = (a: Action) => trickWinner([...down, { seat: s.turn, card: (a as Extract<Action, { type: "play" }>).card }], s.trump!) === s.turn;
              const partners = down.length === (s.sittingOut === null ? 3 : 2) && teamOf(trickWinner(down, s.trump!)) === teamOf(s.turn);
              if (partners && takes(loose)) expect(takes(sure)).toBe(true);
            }
          }
          s = applyAction(s, heuristicAction(view));
        }
      }
      expect(slips).toBeGreaterThan(50);
    });
  });

  it("plays a share of a Casual bot's cards by habit: the rule-based card, with nothing compared", () => {
    let habits = 0;
    let thought = 0;
    for (let seed = 1; seed <= 40; seed++) {
      let s: HandState = dealHand(deckFor(seed, 3), (seed % 4) as 0 | 1 | 2 | 3);
      while (s.phase !== "play") s = applyAction(s, heuristicAction(observe(s, s.turn)));
      const view = observe(s, s.turn);
      const move = chooseAction(view, { ...BOT_LEVELS.casual, seed });
      expect(legalActions(s)).toContainEqual(move.action);
      expect(chooseAction(view, { ...BOT_LEVELS.casual, seed })).toEqual(move);
      if (move.values.length === 0) {
        habits++;
        expect(move.action).toEqual(heuristicAction(view));
      } else thought++;
      // Habit is for cards only, and only for the bots that have it.
      expect(chooseAction(view, { ...BOT_LEVELS.strong, seed }).values.length).toBeGreaterThan(0);
    }
    expect(habits).toBeGreaterThan(8);
    expect(thought).toBeGreaterThan(8);
  });

  it("has the Strong bots pass a hopeless hand without a search, and the Casual bots overrate side aces", () => {
    const weak = handWith({ dealer: 3, hands: ["9S 10S 9C 10C 9D", "AS QS JH JD KD", "AC KC QC AH AD", "QH 10H KS QD KH"], upcard: "9H", kitty: "JC 10D JS" });
    expect(chooseAction(observe(weak, 0), { ...BOT_LEVELS.strong, seed: 1 })).toEqual({ action: { type: "pass" }, values: [] });
    // Two small trumps and two aces, first to speak: the upcard goes to the opponents, which only the sound count minds.
    const hand = ["QH", "10H", "AS", "AC", "KD"].map(parseCard);
    const ctx = { seat: 0, dealer: 3, upcard: parseCard("JH"), round: 1 } as const;
    expect(casualStrength(hand, "hearts", ctx)).toBeGreaterThan(bidStrength(hand, "hearts", ctx) + 2);
    // The dealer counts the card it picks up either way.
    expect(casualStrength(hand, "hearts", { ...ctx, dealer: 0 })).toBeGreaterThan(casualStrength(hand, "hearts", ctx));
  });

  it("keeps the three levels the difficulty setting picks from", () => {
    expect(Object.keys(BOT_LEVELS)).toEqual(["casual", "strong", "expert"]);
    for (const level of Object.values(BOT_LEVELS)) expect(level.samples).toBeGreaterThan(0);
    expect(BOT_LEVELS.casual.samples).toBeLessThan(BOT_LEVELS.strong.samples);
    expect(BOT_LEVELS.strong.samples).toBeLessThan(BOT_LEVELS.expert.samples);
  });
});
