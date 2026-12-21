import { afterEach, describe, expect, it } from "vitest";
import { placeNote, placeOf, placeSpoken, placeTag, placesSpoken, setSeatNumbers } from "./seatPlace";

afterEach(() => setSeatNumbers(true));

describe("seat numbers", () => {
  it("counts from the dealer's left, the dealer last", () => {
    // East (3) deals: you (0) are on the dealer's left.
    expect([0, 1, 2, 3].map((seat) => placeOf(3, seat))).toEqual([1, 2, 3, 4]);
    // You deal: West speaks first, Partner second, East third.
    expect([0, 1, 2, 3].map((seat) => placeOf(0, seat))).toEqual([4, 1, 2, 3]);
    expect([0, 1, 2, 3].map((seat) => placeOf(1, seat))).toEqual([3, 4, 1, 2]);
    expect([0, 1, 2, 3].map((seat) => placeOf(2, seat))).toEqual([2, 3, 4, 1]);
  });

  it("gives each seat a different place whoever deals, and S2 to the dealer's partner", () => {
    for (let dealer = 0; dealer < 4; dealer++) {
      expect([0, 1, 2, 3].map((seat) => placeOf(dealer, seat)).sort()).toEqual([1, 2, 3, 4]);
      expect(placeOf(dealer, dealer)).toBe(4);
      expect(placeOf(dealer, (dealer + 2) % 4)).toBe(2);
    }
  });

  it("moves one place down as the deal passes to the left", () => {
    for (let dealer = 0; dealer < 4; dealer++) {
      for (let seat = 0; seat < 4; seat++) {
        const next = placeOf((dealer + 1) % 4, seat);
        expect(next).toBe(placeOf(dealer, seat) === 1 ? 4 : placeOf(dealer, seat) - 1);
      }
    }
  });

  it("writes it short for the table and in full for a screen reader", () => {
    expect(placeTag(3, 0)).toBe("S1");
    expect(placeTag(3, 3)).toBe("S4");
    expect(placeSpoken(3, 0)).toBe("first seat");
    expect(placeSpoken(3, 2)).toBe("third seat");
    expect(placeSpoken(3, 3)).toBe("fourth seat, the dealer");
    expect(placesSpoken(3, ["You", "West", "Partner", "East"])).toBe("You first seat, West second, Partner third");
    expect(placesSpoken(0, ["You", "West", "Partner", "East"])).toBe("West first seat, Partner second, East third");
  });

  it("adds the number to a name in a sentence, but not for the dealer or with the setting off", () => {
    expect(`West${placeNote(0, 1)} leads`).toBe("West (S1) leads");
    expect(placeNote(1, 1)).toBe("");
    setSeatNumbers(false);
    expect(placeNote(0, 1)).toBe("");
  });
});
