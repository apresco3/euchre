import { describe, expect, it } from "vitest";
import type { HandResult, HandState } from "../engine/hand";
import { handMoment } from "./moments";

const hand = (result: HandResult | null): HandState => ({ result }) as HandState;
const played = (makers: 0 | 1, makerTricks: number, alone = false): HandResult => {
  const euchred = makerTricks < 3;
  const points = euchred ? 2 : makerTricks === 5 ? (alone ? 4 : 2) : 1;
  return { kind: "played", makers, makerTricks, alone, scoringTeam: euchred ? ((1 - makers) as 0 | 1) : makers, points };
};

describe("handMoment", () => {
  it("is nothing for a hand like any other", () => {
    expect(handMoment(hand(null))).toBeNull();
    expect(handMoment(hand({ kind: "thrownIn" }))).toBeNull();
    expect(handMoment(hand(played(0, 3)))).toBeNull();
    expect(handMoment(hand(played(1, 4)))).toBeNull();
    // A lone hand that takes three or four is one point: no moment.
    expect(handMoment(hand(played(0, 4, true)))).toBeNull();
  });

  it("names a euchre, a march and a loner made", () => {
    expect(handMoment(hand(played(1, 2)))).toEqual({ what: "euchre", ours: true, team: 0 });
    expect(handMoment(hand(played(0, 5)))).toEqual({ what: "march", ours: true, team: 0 });
    expect(handMoment(hand(played(0, 5, true)))).toEqual({ what: "loner", ours: true, team: 0 });
  });

  it("is from the viewer's side of the table", () => {
    // You were euchred: theirs. The same hand from West's chair: ours.
    expect(handMoment(hand(played(0, 1)), 0)).toEqual({ what: "euchre", ours: false, team: 1 });
    expect(handMoment(hand(played(0, 1)), 1)).toEqual({ what: "euchre", ours: true, team: 1 });
    expect(handMoment(hand(played(1, 5, true)), 2)?.ours).toBe(false);
    expect(handMoment(hand(played(1, 5, true)), 3)?.ours).toBe(true);
  });
});
