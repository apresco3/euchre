import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { cardKey } from "../engine/cards";
import { applyAction, dealHand, legalActions } from "../engine/hand";
import { deckFor } from "../engine/match";
import { CARD_H, CARD_W, layoutTable, revealedHands, turnedState } from "./layout";

const frame = {
  center: new THREE.Vector3(0, 0.55, 4.05),
  quaternion: new THREE.Quaternion(),
  right: new THREE.Vector3(1, 0, 0),
  up: new THREE.Vector3(0, 1, 0),
  toward: new THREE.Vector3(0, 0, 1),
};

describe("turnedState", () => {
  // A hand played a few moves in: someone has called and a card or two is on the table.
  let s = dealHand(deckFor(7, 1), 2);
  for (let i = 0; i < 9 && s.phase !== "done"; i++) {
    const legal = legalActions(s);
    s = applyAction(s, legal.find((a) => a.type !== "pass") ?? legal[0]!);
  }

  it("leaves the player's own view alone", () => {
    expect(turnedState(s, 0)).toBe(s);
  });

  it("seats the chosen player at the bottom and the others round from there", () => {
    const t = turnedState(s, 1);
    expect(t.hands[0]).toBe(s.hands[1]);
    expect(t.hands[1]).toBe(s.hands[2]);
    expect(t.hands[3]).toBe(s.hands[0]);
    expect(t.dealer).toBe((s.dealer + 3) % 4);
    expect(t.maker).toBe(s.maker === null ? null : (s.maker + 3) % 4);
    const plays = [...s.tricks, ...(s.trick ? [s.trick] : [])].flatMap((x) => x.plays);
    const turned = [...t.tricks, ...(t.trick ? [t.trick] : [])].flatMap((x) => x.plays);
    expect(turned.map((p) => p.seat)).toEqual(plays.map((p) => (p.seat + 3) % 4));
    expect(turned.map((p) => cardKey(p.card))).toEqual(plays.map((p) => cardKey(p.card)));
  });

  it("puts that player's cards where the player's own would be", () => {
    const mine = layoutTable(s, 0);
    const theirs = layoutTable(turnedState(s, 2), 0);
    // Partner's hand, seen from partner's chair, lies as near the viewer as the player's own does from theirs.
    const z = (layout: typeof mine, seat: number) => Math.min(...s.hands[seat]!.map((c) => layout.get(cardKey(c))!.position.z));
    expect(z(theirs, 2)).toBeGreaterThan(3);
    expect(z(mine, 2)).toBeLessThan(-3);
    expect(theirs.size).toBe(mine.size);
  });
});

describe("hands laid face up", () => {
  const s = dealHand(deckFor(7, 1), 2);

  it("are larger than a hand card, West's and East's in columns that show every corner index", () => {
    for (const view of [{}, { small: 1 }, { tall: 1, small: 1 }]) {
      const r = revealedHands(view);
      const layout = layoutTable(s, 0, { revealAll: true, hand: { ...frame, ...view } });
      for (const seat of [1, 3]) {
        const at = s.hands[seat]!.map((c) => layout.get(cardKey(c))!);
        expect(at.every((p) => p.scale === r.sideScale && p.scale >= 1.4)).toBe(true);
        const zs = at.map((p) => p.position.z).sort((a, b) => a - b);
        // Each card shows its top 30% or more: the index (rank over suit) takes the top 27%.
        for (let i = 1; i < zs.length; i++) expect(zs[i]! - zs[i - 1]!).toBeGreaterThan(0.3 * CARD_H * r.sideScale);
        // On the felt (radius 5.2), and clear of the trick in the middle (which reaches 2 from the center at its largest).
        for (const p of at) {
          const x = Math.abs(p.position.x);
          const z = Math.abs(p.position.z);
          expect(Math.hypot(x + (CARD_W * r.sideScale) / 2, z + (CARD_H * r.sideScale) / 2)).toBeLessThan(5.2);
          expect(x - (CARD_W * r.sideScale) / 2).toBeGreaterThan(2);
        }
      }
      const across = s.hands[2]!.map((c) => layout.get(cardKey(c))!);
      expect(across.every((p) => p.scale === r.acrossScale)).toBe(true);
    }
  });

  it("leave a face-down hand as it was", () => {
    const layout = layoutTable(s, 0);
    expect(s.hands[1]!.every((c) => (layout.get(cardKey(c))!.scale ?? 1) === 1)).toBe(true);
  });
});

describe("the trick in the middle", () => {
  it("marks its cards, and no others, as lying in the trick", () => {
    let s = dealHand(deckFor(7, 1), 2);
    while (s.phase !== "play" || s.trick!.plays.length < 2) {
      const legal = legalActions(s);
      s = applyAction(s, legal.find((a) => a.type !== "pass") ?? legal[0]!);
    }
    const layout = layoutTable(s, 0, { hand: frame });
    const inTrick = [...layout].filter(([, p]) => p.inTrick).map(([key]) => key);
    expect(inTrick.sort()).toEqual(s.trick!.plays.map((p) => cardKey(p.card)).sort());
  });
});

describe("your hand", () => {
  it("lays every card in front of the one on its left, however the cards lean back from the view", () => {
    // The hand's own lean (Table3D.handFrame), and none; five cards and the dealer's six.
    for (const lean of [-0.22, 0]) {
      const quaternion = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), lean);
      const front = new THREE.Vector3(0, 0, 1).applyQuaternion(quaternion);
      const dealt = dealHand(deckFor(7, 1), 0);
      const picked = applyAction({ ...dealt, turn: 0 }, { type: "orderUp", alone: false });
      for (const s of [dealt, picked]) {
        const layout = layoutTable(s, 0, { hand: { ...frame, quaternion } });
        const cards = s.hands[0]!.map((c) => layout.get(cardKey(c))!.position).sort((a, b) => a.x - b.x);
        const depth = cards.map((p) => p.dot(front));
        for (let i = 1; i < depth.length; i++) expect(depth[i]! - depth[i - 1]!).toBeGreaterThan(0.005);
      }
    }
  });
});

describe("the upcard", () => {
  it("moves up clear of the bid buttons when you deal, and only as far as partner's cards allow", () => {
    const s = dealHand(deckFor(7, 1), 0);
    const near = (upcardEdge?: number) => {
      const at = layoutTable(s, 0, { upcardEdge }).get(cardKey(s.upcard))!;
      return at.position.z + (CARD_H * (at.scale ?? 1)) / 2;
    };
    const usual = near();
    expect(near(usual + 1)).toBeCloseTo(usual);
    expect(near(usual - 0.5)).toBeCloseTo(usual - 0.5);
    // However little room there is, its far edge stays on this side of partner's cards.
    const all = layoutTable(s, 0, { upcardEdge: -Infinity });
    const up = all.get(cardKey(s.upcard))!;
    const nearest = Math.max(...s.hands[2]!.map((c) => all.get(cardKey(c))!.position.z + CARD_H / 2));
    expect(up.position.z - (CARD_H * up.scale!) / 2).toBeGreaterThan(nearest);
  });
});
