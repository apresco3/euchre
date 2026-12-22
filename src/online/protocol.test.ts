import { describe, expect, it } from "vitest";
import { type Card, cardKey, createDeck } from "../engine/cards";
import { type Action, type Seat, SEATS, legalActions, teamOf } from "../engine/hand";
import { deckFor } from "../engine/match";
import { createRng } from "../engine/rng";
import { decodeMatch, encodeMatch } from "../engine/record";
import { matchHands } from "../engine/timeline";
import { observe } from "../engine/view";
import { coveredIn } from "../game/covered";
import { type Frame, type Hidden, type PrivateHand, type PublicState, TableGame, afterOwnMove, buildFrame, imagine, imaginedState, localMatch, soundFrame, stepsIn, toLocal } from "./protocol";

const NAMES = ["Ann", "Bo", "Cy", "Di"];

/** A browser at the table: it only ever holds what the host sent it. */
class Client {
  pub: PublicState | null = null;
  mine: PrivateHand | null = null;
  hidden: Hidden | null = null;
  constructor(readonly seat: Seat) {}
  frame(): Frame | null {
    return this.pub ? buildFrame(this.pub, this.mine, this.seat, NAMES) : null;
  }
}

/** Everything the host sends goes through JSON, as it does on the wire. */
const wire = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

function publish(game: TableGame, clients: Client[]): void {
  for (const c of clients) {
    c.mine = wire(game.privateHand(c.seat));
    c.pub = wire(game.publicState());
  }
}

const cardsIn = (value: unknown): string[] => {
  const found: string[] = [];
  const walk = (v: unknown) => {
    if (!v || typeof v !== "object") return;
    const c = v as Partial<Card>;
    if (typeof c.suit === "string" && typeof c.rank === "string") found.push(cardKey(c as Card));
    else Object.values(v).forEach(walk);
  };
  walk(value);
  return found;
};

function playMatch(seed: number, each: (game: TableGame, clients: Client[]) => void, game = TableGame.create(seed)): { game: TableGame; clients: Client[] } {
  const rng = createRng(seed);
  const clients = SEATS.map((s) => new Client(s));
  publish(game, clients);
  each(game, clients);
  while (!game.over) {
    if (game.turn === null) game.deal();
    else {
      const seat = game.turn;
      const hand = game.match.hand;
      const legal = legalActions(hand);
      const action = legal[Math.floor(rng() * legal.length)]!;
      expect(game.submit(seat, { handNumber: game.match.handNumber, step: hand.log.length, action })).toBeNull();
    }
    publish(game, clients);
    each(game, clients);
  }
  return { game, clients };
}

describe("a table shared by four browsers", () => {
  it("gives each player exactly their own seat's view, turned to their chair", () => {
    for (const seed of [1, 2, 3]) {
      playMatch(seed, (game, clients) => {
        for (const c of clients) {
          const frame = c.frame()!;
          expect(frame).not.toBeNull();
          const truth = observe(game.match.hand, c.seat);
          expect(frame.view.seat).toBe(0);
          expect(frame.view.hand.map(cardKey).sort()).toEqual(truth.hand.map(cardKey).sort());
          expect(frame.view.discarded).toEqual(truth.discarded);
          expect(frame.view.dealer).toBe(toLocal(truth.dealer, c.seat));
          expect(frame.view.turn).toBe(toLocal(truth.turn, c.seat));
          expect(frame.view.handSizes[0]).toBe(truth.hand.length);
          expect(frame.view.tricks.length).toBe(truth.tricks.length);
          expect(stepsIn(frame.view)).toBe(game.match.hand.log.length);
          expect(frame.scores[0]).toBe(game.match.scores[teamOf(c.seat)]);
          expect(frame.names[0]).toBe(NAMES[c.seat]);
          expect(soundFrame(wire(frame))).toBe(true);
        }
      });
    }
  });

  it("never publishes a card the table hasn't seen", () => {
    playMatch(3141592653, (game) => {
      const hand = game.match.hand;
      const pub = game.publicState();
      if (pub.final) return;
      const shown = new Set([cardKey(hand.upcard), ...[...hand.tricks, ...(hand.trick ? [hand.trick] : [])].flatMap((t) => t.plays.map((p) => cardKey(p.card)))]);
      for (const key of cardsIn(pub)) expect(shown.has(key)).toBe(true);
      expect(JSON.stringify(pub)).not.toContain(String(game.seed));
      // A player's own message holds their cards and nobody else's.
      for (const seat of SEATS) {
        const others = SEATS.filter((s) => s !== seat).flatMap((s) => hand.hands[s]!.map(cardKey));
        const mine = cardsIn(game.privateHand(seat));
        for (const key of mine) expect(others.includes(key) && !(seat === hand.dealer && key === cardKey(hand.upcard))).toBe(false);
        expect(game.privateHand(seat).cards.length).toBe(5);
      }
    });
  });

  it("refuses moves that are out of turn, stale or against the rules", () => {
    const game = TableGame.create(11);
    const hand = game.match.hand;
    const seat = game.turn!;
    const other = ((seat + 1) % 4) as Seat;
    const at = { handNumber: 1, step: 0 };
    expect(game.submit(other, { ...at, action: { type: "pass" } })).toBe("not-your-turn");
    expect(game.submit(seat, { ...at, step: 3, action: { type: "pass" } })).toBe("stale");
    expect(game.submit(seat, { ...at, handNumber: 2, action: { type: "pass" } })).toBe("stale");
    expect(game.submit(seat, { ...at, action: { type: "play", card: hand.hands[seat]![0]! } })).toBe("illegal");
    expect(game.submit(seat, { ...at, action: { type: "callTrump", suit: hand.upcard.suit, alone: false } })).toBe("illegal");
    expect(game.match.hand.log.length).toBe(0);
    expect(game.submit(seat, { ...at, action: { type: "pass" } })).toBeNull();
    // The same ask again (a double click, a resend) is stale now.
    expect(game.submit(seat, { ...at, action: { type: "pass" } })).toBe("stale");
    expect(game.match.hand.log.length).toBe(1);
  });

  it("picks a match back up from the seed and the moves", () => {
    const rng = createRng(5);
    const game = TableGame.create(99);
    for (let i = 0; i < 40 && !game.over; i++) {
      if (game.turn === null) game.deal();
      else {
        const legal = legalActions(game.match.hand);
        game.play(legal[Math.floor(rng() * legal.length)]!);
      }
    }
    const again = TableGame.restore(game.seed, game.firstDealer, game.actions)!;
    expect(again.match.scores).toEqual(game.match.scores);
    expect(again.match.handNumber).toBe(game.match.handNumber);
    expect(again.match.hand.log).toEqual(game.match.hand.log);
    expect(again.actions).toBe(game.actions);
    expect(TableGame.restore(game.seed, game.firstDealer, "zzz")).toBeNull();
  });

  it("deals every hand from a secret, so that cards already seen don't lead to the ones to come", () => {
    const { game, clients } = playMatch(21, (g, everyone) => {
      // Nothing sent before the end has the seed or the secret in it.
      if (!g.over) for (const c of everyone) expect(JSON.stringify([c.pub, c.mine])).not.toMatch(/"(seed|key|secret|final)"/);
    }, TableGame.start());
    const { seed, key } = game.match;
    expect(key!.from).toBe(1);
    // No hand is the one the 32-bit seed would give, the first included.
    for (let n = 1; n <= game.match.handNumber; n++) expect(deckFor(seed, n, key).map(cardKey)).not.toEqual(deckFor(seed, n).map(cardKey));
    // Two tables never share one, and a reload by the host brings the same game back.
    expect(TableGame.start().match.key!.secret).not.toBe(key!.secret);
    expect(TableGame.restore(seed, game.firstDealer, game.actions, undefined, key)!.match).toEqual(game.match);
    // Everyone can still replay it from their chair.
    for (const c of clients) {
      const match = localMatch(c.pub!.final!, c.seat)!;
      expect(match.scores[0]).toBe(game.match.scores[teamOf(c.seat)]);
      expect(decodeMatch(encodeMatch(match))).toEqual(match);
    }
  });

  it("gives a match begun without a secret one for the hands still to come", () => {
    const old = TableGame.restore(99, 2, "")!;
    const before = old.match.hand;
    old.seal();
    expect(old.match.hand).toBe(before);
    expect(old.match.key!.from).toBe(2);
  });

  it("lets everyone replay the finished match from their own chair", () => {
    const { game, clients } = playMatch(21, () => {});
    const final = clients[0]!.pub!.final!;
    expect(final.seed).toBe(game.seed);
    for (const c of clients) {
      const match = localMatch(final, c.seat)!;
      expect(match.winner).toBe(teamOf(c.seat) === game.match.winner ? 0 : 1);
      expect(match.scores[0]).toBe(game.match.scores[teamOf(c.seat)]);
      // Their first hand, in their chair, is the one they were dealt.
      const first = [...match.history, match.hand][0]!;
      const real = [...game.match.history, game.match.hand][0]!;
      expect(first.dealer).toBe(toLocal(real.dealer, c.seat));
      expect(first.log.map((e) => e.seat)).toEqual(real.log.map((e) => toLocal(e.seat, c.seat)));
    }
    expect(localMatch({ ...final, actions: final.actions.slice(0, -1) }, 0)).toBeNull();
  });

  it("waits for a player's cards rather than drawing a hand that doesn't add up", () => {
    const game = TableGame.create(4);
    const pub = game.publicState();
    expect(buildFrame(pub, null, 0, NAMES)).toBeNull();
    expect(buildFrame(pub, { ...game.privateHand(0), handNumber: 2 }, 0, NAMES)).toBeNull();
    expect(buildFrame(pub, { ...game.privateHand(0), cards: game.privateHand(0).cards.slice(1) }, 0, NAMES)).toBeNull();
  });
});

describe("drawing the cards a player can't see", () => {
  it("always lays out 24 different cards with the right number in every hand", () => {
    for (const seed of [31, 32]) {
      playMatch(seed, (_game, clients) => {
        for (const c of clients) {
          const frame = c.frame()!;
          const { hidden, before } = imagine(frame, c.hidden);
          const state = imaginedState(frame, hidden);
          const all = [...state.hands.flat(), ...state.kitty, ...state.tricks.flatMap((t) => t.plays.map((p) => p.card)), ...(state.trick?.plays.map((p) => p.card) ?? [])];
          const loose = !all.some((x) => cardKey(x) === cardKey(state.upcard)) && !(state.discarded && cardKey(state.discarded) === cardKey(state.upcard));
          if (state.discarded) all.push(state.discarded);
          if (loose) all.push(state.upcard);
          expect(new Set(all.map(cardKey)).size).toBe(24);
          expect(all.length).toBe(24);
          expect(state.hands.map((h) => h.length)).toEqual([...frame.view.handSizes]);
          expect(state.hands[0]).toEqual(frame.view.hand);
          expect(state.log.length).toBe(stepsIn(frame.view));
          if (before && c.hidden) {
            // The swap changes no hand's size, and every card now shown was in the hand it is played from.
            expect(before.hands.map((h) => h.length)).toEqual(c.hidden.hands.map((h) => h.length));
            const last = [...frame.view.tricks, ...(frame.view.trick ? [frame.view.trick] : [])].flatMap((t) => t.plays).at(-1);
            const wasHidden = last && [...c.hidden.hands.flat(), ...c.hidden.kitty, ...c.hidden.discard].some((x) => cardKey(x) === cardKey(last.card));
            if (last && wasHidden && last.seat !== 0) expect(before.hands[last.seat]!.map(cardKey)).toContain(cardKey(last.card));
          }
          c.hidden = hidden;
        }
      });
    }
  });

  it("works out the player's own move the way the host will", () => {
    const rng = createRng(77);
    const game = TableGame.create(77);
    let checked = 0;
    while (!game.over && checked < 60) {
      if (game.turn === null) {
        game.deal();
        continue;
      }
      const seat = game.turn;
      const frame = buildFrame(game.publicState(), game.privateHand(seat), seat, NAMES)!;
      const state = imaginedState(frame, imagine(frame, null).hidden);
      const mine = legalActions(state);
      const real = legalActions(game.match.hand);
      expect(mine.map((a: Action) => JSON.stringify(a)).sort()).toEqual(real.map((a) => JSON.stringify(a)).sort());
      const action = real[Math.floor(rng() * real.length)]!;
      const guess = afterOwnMove(frame, state, action);
      game.play(action);
      const told = buildFrame(game.publicState(), game.privateHand(seat), seat, NAMES)!;
      expect(guess.view.hand.map(cardKey).sort()).toEqual(told.view.hand.map(cardKey).sort());
      expect({ ...guess.view, hand: [] }).toEqual({ ...told.view, hand: [] });
      expect(guess.scores).toEqual(told.scores);
      expect(guess.winner).toBe(told.winner);
      expect(guess.result).toEqual(told.result);
      checked++;
    }
    expect(checked).toBe(60);
  });

  it("turns away frames that aren't a position", () => {
    const game = TableGame.create(3);
    const frame = buildFrame(game.publicState(), game.privateHand(0), 0, NAMES)!;
    expect(soundFrame(frame)).toBe(true);
    expect(soundFrame(null)).toBe(false);
    expect(soundFrame({ ...frame, names: ["a"] })).toBe(false);
    expect(soundFrame({ ...frame, view: { ...frame.view, hand: [frame.view.hand[0], frame.view.hand[0]] } })).toBe(false);
    expect(soundFrame({ ...frame, view: { ...frame.view, upcard: { suit: "stars", rank: "9" } } })).toBe(false);
    expect(createDeck().length).toBe(24);
  });
});

describe("moves a bot makes for a player", () => {
  it("are told apart after the match, from every chair and across a reload of the host", () => {
    let game = TableGame.create(77);
    const by: { seat: Seat; n: number }[] = [];
    for (let n = 0; !game.over; ) {
      if (game.turn === null) {
        game.deal();
        continue;
      }
      const seat = game.turn;
      const cover = n % 7 === 3;
      if (cover) by.push({ seat, n });
      game.play(legalActions(game.match.hand)[0]!, cover);
      n++;
      if (n === 40) game = TableGame.restore(game.seed, game.firstDealer, game.actions, undefined, undefined, wire(game.publicState()).covered)!;
    }
    const pub = wire(game.publicState());
    expect(pub.covered).toEqual(by.map((b) => b.n));
    for (const seat of SEATS) {
      const match = localMatch(pub.final!, seat)!;
      const mine = coveredIn(match, pub.covered!);
      expect(mine.length).toBe(by.filter((b) => b.seat === seat).length);
      const hands = matchHands(match);
      for (const m of mine) expect(hands[m.hand - 1]!.log[m.step]!.seat).toBe(0);
    }
  });

  it("are not in the public state when there are none", () => {
    expect("covered" in TableGame.create(5).publicState()).toBe(false);
  });
});
