import { describe, expect, it } from "vitest";
import type { Seat } from "../../engine/hand";
import { seatNames } from "../calls";
import { chairsFor } from "./chairs";

const sat = (...who: [Seat, string][]) => who.map(([seat, name]) => ({ seat, name, user_id: name }));
const look = (seats: ReturnType<typeof sat>, me: string, here = seats.map((s) => s.user_id)) => chairsFor(seats, me, "Ann", new Set(here), seatNames(seats));

describe("the chairs in the lobby", () => {
  it("puts the partner across, whoever is looking", () => {
    const seats = sat([0, "Ann"], [1, "Ben"], [2, "Cy"], [3, "Di"]);
    expect(look(seats, "Ann").around.map((c) => c.name)).toEqual(["You", "Ben", "Cy", "Di"]);
    expect(look(seats, "Di").around.map((c) => c.name)).toEqual(["You", "Ann", "Ben", "Cy"]);
    expect(look(seats, "Di").teams).toBe("You and Ben against Ann and Cy");
    expect(look(seats, "Ben").around.map((c) => c.role)).toEqual(["", "Opponent", "Your partner", "Opponent"]);
  });

  it("offers the chair across from an opponent, and it makes them the partner", () => {
    const seats = sat([0, "Ann"], [1, "Ben"]);
    const { around } = look(seats, "Ann");
    expect(around.map((c) => c.move)).toEqual([null, null, null, "Play with Ben"]);
    const after = sat([around[3].seat, "Ann"], [1, "Ben"]);
    expect(look(after, "Ann").around[2]).toMatchObject({ name: "Ben", role: "Your partner" });
    expect(look(after, "Ann").around.map((c) => c.move)).toEqual([null, "Play against Ben", null, "Play against Ben"]);
  });

  it("offers nothing to someone alone, and says who is host or away", () => {
    expect(look(sat([0, "Ann"]), "Ann").around.every((c) => c.move === null)).toBe(true);
    const seats = sat([0, "Ann"], [1, "Ben"]);
    expect(look(seats, "Ann", ["Ann"]).around.map((c) => c.note)).toEqual(["Host", "Away", "Open for a friend", "Open for a friend"]);
  });

  it("lets the host, and nobody else, take the others off the table", () => {
    const seats = sat([0, "Ann"], [1, "Ben"], [2, "Cy"]);
    expect(look(seats, "Ann", ["Ann", "Ben"]).around.map((c) => c.remove)).toEqual([null, { user: "Ben", name: "Ben", away: false }, { user: "Cy", name: "Cy", away: true }, null]);
    expect(look(seats, "Ben").around.every((c) => c.remove === null)).toBe(true);
  });
});
