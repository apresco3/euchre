import { describe, expect, it } from "vitest";
import { heuristicAction } from "../ai/heuristic";
import { analyzeHand, summarize } from "../analysis/analyze";
import { cardKey, createDeck } from "../engine/cards";
import type { Seat } from "../engine/hand";
import { type MatchState, applyMatchAction, createMatch, nextHand } from "../engine/match";
import { RecordError, decodeMatch, encodeMatch } from "../engine/record";
import { buildTimeline, matchHands, scoresBefore } from "../engine/timeline";
import { observe } from "../engine/view";
import { EgnError } from "./notation";
import { readEgn, toMatch } from "./read";
import { unseenMoves, withoutUnseen } from "./unseen";
import { writeEgn } from "./write";

const NAMES = ["Ann", "Bo", "Cy", "Di"] as const;

function played(seed: number, rules?: MatchState["rules"]): MatchState {
  let m = createMatch({ seed, ...(rules ? { rules } : {}) });
  for (;;) {
    if (m.hand.phase === "done") {
      if (m.winner !== null) return m;
      m = nextHand(m);
    } else m = applyMatchAction(m, heuristicAction(observe(m.hand, m.hand.turn)));
  }
}
const logs = (m: MatchState) => matchHands(m).map((h) => h.log);
const file = (m: MatchState) => JSON.parse(writeEgn(m, { players: NAMES })) as any;
/** The file as most apps write it: nobody's cards but those played, and no discard. */
function bare(m: MatchState) {
  const f = file(m);
  for (const d of f.deals) {
    delete d.initialState.playerCards;
    delete d.phases[0].discard;
  }
  return f;
}
const read = (f: unknown, me: Seat = 0) => toMatch(readEgn(JSON.stringify(f)), me);

describe("EGN", () => {
  it("writes a game that reads back move for move", () => {
    for (let seed = 1; seed <= 40; seed++) {
      const m = played(seed);
      const { match, stopped } = read(file(m));
      expect(stopped).toBeNull();
      expect(logs(match)).toEqual(logs(m));
      expect(match.scores).toEqual(m.scores);
      expect(match.winner).toBe(m.winner);
      expect(match.outside!.deals.every((d) => d.guessed.length === 0)).toBe(true);
    }
  });

  it("fills in what nobody saw, and says whose it was", () => {
    let guesses = 0;
    let alone = 0;
    for (let seed = 1; seed <= 60; seed++) {
      const m = played(seed);
      const { match, stopped } = read(bare(m));
      expect(stopped).toBeNull();
      const hands = matchHands(m);
      matchHands(match).forEach((hand, i) => {
        const deal = match.outside!.deals[i]!;
        expect([...deal.deck].map(cardKey).sort()).toEqual(createDeck().map(cardKey).sort());
        // Every card played, and every bid, is as it was.
        const seen = (h: typeof hand) => h.log.filter((e) => e.action.type !== "discard");
        expect(seen(hand)).toEqual(seen(hands[i]!));
        expect(hand.result).toEqual(hands[i]!.result);
        const thrown = hands[i]!.discarded;
        // The dealer's cards are all known but for a discard that wasn't the turned-up card.
        const open = thrown !== null && cardKey(thrown) !== cardKey(hand.upcard);
        expect(deal.guessed.includes(hand.dealer)).toBe(open || hand.sittingOut === hand.dealer);
        if (hand.sittingOut !== null) {
          alone++;
          expect(deal.guessed).toContain(hand.sittingOut);
        }
        guesses += open ? 1 : 0;
      });
    }
    expect(guesses).toBeGreaterThan(50);
    expect(alone).toBeGreaterThan(5);
  });

  it("puts any of the players in South's seat", () => {
    const m = played(7);
    for (const me of [1, 2, 3] as const) {
      const { match } = read(file(m), me);
      const turned = matchHands(m).map((h) => h.log.map((e) => ({ ...e, seat: (e.seat - me + 4) % 4 })));
      expect(logs(match)).toEqual(turned);
      expect(match.scores).toEqual(me % 2 ? [m.scores[1], m.scores[0]] : m.scores);
    }
  });

  it("starts at the file's score and may stop short", () => {
    const f = file(played(3));
    f.metadata.initialScore = [2, 5];
    f.deals = f.deals.slice(0, 2);
    const { match } = read(f);
    expect(match.winner).toBeNull();
    expect(scoresBefore(match, 1)).toEqual([2, 5]);
    expect(buildTimeline(match).hands[0]!.startScores).toEqual([2, 5]);
    expect(read(f, 1).match.outside!.start).toEqual([5, 2]);
    expect(buildTimeline(match).frames.at(-1)!.scores).toEqual(match.scores);
  });

  it("travels in a link, finished or not", () => {
    for (let seed = 1; seed <= 20; seed++) {
      const f = bare(played(seed));
      f.metadata.initialScore = [1, 0];
      if (seed % 2) f.deals = f.deals.slice(0, 3);
      f.metadata.ruleset.loner_lead = "LEFT_OF_DEALER";
      const { match } = read(f);
      const code = encodeMatch(match);
      expect(decodeMatch(code)).toEqual(match);
      expect(() => decodeMatch(code.slice(0, -1))).toThrow(RecordError);
    }
    // Links to our own games are what they were.
    const own = played(5);
    expect(encodeMatch(own)[0]).toBe("A");
    expect(decodeMatch(encodeMatch(own))).toEqual(own);
  });

  it("lets the player on the lone caller's left lead where the file says so", () => {
    const rules = { stickTheDealer: true, pointsToWin: 10, leadLeftOfLoner: true } as const;
    let lone = 0;
    for (let seed = 1; seed <= 40; seed++) {
      const m = played(seed, rules);
      const { match } = read(file(m));
      expect(match.rules).toEqual(rules);
      expect(logs(match)).toEqual(logs(m));
      expect(decodeMatch(encodeMatch(match))).toEqual(match);
      for (const h of matchHands(match)) if (h.alone && ++lone) expect(h.tricks[0]!.leader).toBe((h.maker! + 1) % 4);
    }
    expect(lone).toBeGreaterThan(5);
  });

  it("reads the format's other spellings", () => {
    const f = bare(played(2));
    const trumpJack = { spades: ["Js", "Jc"], clubs: ["Jc", "Js"], hearts: ["Jh", "Jd"], diamonds: ["Jd", "Jh"] };
    const hands = matchHands(played(2));
    f.deals.forEach((d: any, i: number) => {
      d.phases[0].calls = d.phases[0].calls.map((c: string) => (c === "Pass" ? "p" : c === "Order" ? "o" : c));
      const [right, left] = trumpJack[hands[i]!.trump!];
      d.phases[1].tricks = d.phases[1].tricks.map((t: string[]) => t.map((c) => (c === right ? "R" : c === left ? "L" : c.replace("9", "N"))));
    });
    f.metadata.players = [{ name: "Ann" }, "Bo"];
    f.version = "1.5";
    expect(matchHands(read(f).match).map((h) => h.result)).toEqual(hands.map((h) => h.result));
    expect(readEgn(JSON.stringify(f)).players).toEqual(["Ann", "Bo", "Player 3", "Player 4"]);
  });

  it("stops at a hand that can't have been played, and says so", () => {
    const f = file(played(4));
    f.deals[2].phases[1].tricks.pop();
    const { match, stopped } = read(f);
    expect(match.handNumber).toBe(2);
    expect(stopped).toBe("The review stops after hand 2. Hand 3 can't be used: it isn't finished.");
    const g = file(played(4));
    g.deals[0].phases[1].tricks[0][1] = g.deals[0].phases[1].tricks[0][0];
    expect(() => read(g)).toThrow(/The first hand can't be used: the .* was played twice/);
    const more = file(played(4));
    more.deals.push(...file(played(9)).deals.slice(0, 1));
    expect(read(more).stopped).toMatch(/won in hand \d+/);
  });

  it("says no in words", () => {
    const base = file(played(1));
    const says = (change: (f: any) => void) => {
      const f = structuredClone(base);
      change(f);
      try {
        read(f);
      } catch (e) {
        expect(e).toBeInstanceOf(EgnError);
        return (e as Error).message;
      }
      return null;
    };
    expect(says((f) => (f.metadata.ruleset.joker = true))).toContain("a joker in the deck");
    expect(says((f) => (f.metadata.ruleset.num_players = 6))).toContain("a different number of players");
    expect(says((f) => (f.deals = ["AAEC"]))).toContain("packed");
    expect(says((f) => (f.deals = []))).toContain("no hands");
    expect(says((f) => (f.fileType = "Euchre Match Notation"))).toContain("several games");
    expect(says((f) => (f.metadata.initialScore = [12, 0]))).toContain("doesn't make sense");
    expect(() => readEgn("not json")).toThrow(EgnError);
    expect(() => readEgn("[]")).toThrow(EgnError);
  });

  it("never fails in any other way, whatever is in the file", () => {
    const junk = [null, 1, "x", [], {}, -1, 99, "Xx", [[]], true];
    const base = file(played(6));
    let n = 0;
    for (let seed = 0; seed < 1500; seed++) {
      const f = structuredClone(base);
      // Walk to a random place in the file and put something there that doesn't belong.
      let at: any = f;
      let x = seed * 7919 + 13;
      for (;;) {
        const keys = Object.keys(at);
        const key = keys[(x = (x * 48271) % 2147483647) % keys.length]!;
        if (typeof at[key] !== "object" || at[key] === null || x % 5 === 0) {
          at[key] = junk[x % junk.length];
          break;
        }
        if (Object.keys(at[key]).length === 0) break;
        at = at[key];
      }
      try {
        const { match } = read(f, (seed % 4) as Seat);
        expect(decodeMatch(encodeMatch(match))).toEqual(match);
        n++;
      } catch (e) {
        if (!(e instanceof EgnError)) throw e;
      }
    }
    expect(n).toBeGreaterThan(100);
  });

  it("leaves out of the review what turns on cards nobody saw", () => {
    const { match } = read(bare(played(12)));
    const quick = { samples: 2, playerSamples: 2, bidSamples: 2, exactTricks: 3, bidder: "rules", allSeats: true } as const;
    const hands = matchHands(match).map((h, i) => analyzeHand(match, i + 1, h, 0, quick, undefined, scoresBefore(match, i + 1)));
    const whole = summarize(0, hands);
    const seen = withoutUnseen(whole, match, summarize);
    expect(whole.hands.flatMap((h) => h.decisions).length - seen.hands.flatMap((h) => h.decisions).length).toBe(unseenMoves(match));
    seen.hands.forEach((h, i) => {
      for (const d of [...h.decisions, ...h.others!]) if (match.outside!.deals[i]!.guessed.includes(d.seat)) expect(d.before.phase).toBe("play");
    });
    // The notes that go out with it are on the moves they are about, and none is about a card nobody saw.
    const out = JSON.parse(writeEgn(match, { players: NAMES, review: whole })) as any;
    const notes = out.deals.flatMap((d: any) => d.phases.flatMap((p: any) => Object.values(p.callAnnotations ?? {}).concat(Object.values(p.playAnnotations ?? {})))).flat();
    expect(notes.length).toBeGreaterThan(3);
    for (const n of notes) expect(n).toMatch(/^\[(\?\?|\?|\?!|!)\](Better: .+\. Gave up \d\.\d\d points on average\.|Great move\.)$/);
    out.deals.forEach((d: any, i: number) => {
      if (match.outside!.deals[i]!.guessed.length) expect(d.initialState.playerCards).toBeUndefined();
    });
  });
});
