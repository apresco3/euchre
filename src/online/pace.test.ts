import { describe, expect, it } from "vitest";
import { FASTEST, thinkMs } from "./calls";
import { NEXT_IN_LINE_MS, askAfter } from "./pace";
import { TableGame } from "./protocol";

const pub = (game = TableGame.create(7)) => game.publicState();
const seated = (...here: boolean[]) => here.map((h, seat) => ({ seat, here: h }));

describe("asking the server for the next step", () => {
  it("asks for a bot's move, the first player first and the others only after", () => {
    const p = pub();
    // Nobody but this player: every other chair is a bot's.
    const turn = p.view.turn;
    const me = (turn + 1) % 4;
    const alone = askAfter(p, { me, seated: [{ seat: me, here: true }], turnSeconds: 0, pace: 1 })!;
    expect(alone).toBeGreaterThan(2600);
    const two = [me, (turn + 2) % 4].sort((a, b) => a - b).map((seat) => ({ seat, here: true }));
    const times = two.map((s) => askAfter(p, { me: s.seat, seated: two, turnSeconds: 0, pace: 1 })!);
    expect(times).toEqual([alone, alone + NEXT_IN_LINE_MS]);
  });
  it("never asks sooner than the server lets a bot move", () => {
    const p = pub();
    const me = (p.view.turn + 1) % 4;
    for (const pace of [0, 0.5, 1]) expect(askAfter(p, { me, seated: [{ seat: me, here: true }], turnSeconds: 0, pace })!).toBeGreaterThanOrEqual((thinkMs(false) + 2600) * FASTEST);
  });
  it("leaves a player who is here alone, unless there is a limit; and steps in for one who has gone", () => {
    const p = pub();
    const me = (p.view.turn + 1) % 4;
    const all = (here: boolean) => seated(true, true, true, true).map((s) => (s.seat === p.view.turn ? { ...s, here } : s));
    expect(askAfter(p, { me, seated: all(true), turnSeconds: 0, pace: 1 })).toBeNull();
    expect(askAfter(p, { me, seated: all(true), turnSeconds: 30, pace: 1 })!).toBeGreaterThan(32_000);
    expect(askAfter(p, { me, seated: all(false), turnSeconds: 0, pace: 1 })).not.toBeNull();
  });
});
