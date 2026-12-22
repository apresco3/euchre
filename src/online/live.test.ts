import { describe, expect, it, vi } from "vitest";

vi.mock("./client", () => ({ supabase: {} }));

const { watcherList, watcherNames } = await import("./live");

describe("who is watching", () => {
  it("leaves the player out, cleans names and puts people without one last", () => {
    const names = watcherNames({ player: [{ player: true }], a: [{ watching: true }], b: [{ name: "  Shan \n  P " }], c: [{ name: "Ash" }], d: [{ name: "Player" }], e: [{ name: 7 }], f: [] });
    expect(names).toEqual(["Ash", "Shan P", null, null, null, null]);
  });

  it("cuts a name someone made far too long", () => {
    expect(watcherNames({ a: [{ name: "x".repeat(500) }] })[0]!.length).toBeLessThanOrEqual(20);
  });

  it("says them as a sentence would", () => {
    expect(watcherList([])).toBe("");
    expect(watcherList([null])).toBe("1 guest");
    expect(watcherList(["Shan"])).toBe("Shan");
    expect(watcherList(["Ash", "Shan"])).toBe("Ash and Shan");
    expect(watcherList(["Ash", "Shan", null, null])).toBe("Ash, Shan and 2 guests");
  });
});
