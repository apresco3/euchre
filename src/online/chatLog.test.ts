import { describe, expect, it } from "vitest";
import { type ChatLine, ChatLog, MAX_LINE, cleanLine } from "./chatLog";

const said = (id: number, user: string, text = `${user} ${id}`): ChatLine => ({ id, user, name: user, text });
const ids = (log: ChatLog) => log.lines.map((l) => l.id);

describe("a line of the chat", () => {
  it("is one line, without control characters or marks that turn the text around", () => {
    expect(cleanLine("  nice\n\n hand\t! ")).toBe("nice hand !");
    expect(cleanLine("a\u202Eb\u2066c\u0007d")).toBe("abc d");
    expect(cleanLine(" \n ")).toBe("");
  });

  it("is cut by letters, so that no emoji is split", () => {
    const long = cleanLine("👍".repeat(MAX_LINE + 5));
    expect([...long]).toHaveLength(MAX_LINE);
    expect(long.endsWith("👍")).toBe(true);
    expect(cleanLine("👩‍👩‍👧 hi")).toBe("👩‍👩‍👧 hi");
  });
});

describe("what one browser keeps of the chat", () => {
  it("holds the lines in order, each once, however they arrive", () => {
    const log = new ChatLog("me");
    log.add([said(3, "ann"), said(1, "ben")]);
    log.add([said(2, "ann"), said(3, "ann")]);
    expect(ids(log)).toEqual([1, 2, 3]);
    expect([log.has(2), log.has(4)]).toEqual([true, false]);
  });

  it("counts as new what came after the first look, from others only", () => {
    const log = new ChatLog("me");
    expect(log.add([said(1, "ann"), said(2, "ben")], true)).toEqual([]);
    expect(log.unread).toBe(0);
    expect(log.add([said(4, "me"), said(3, "ann")]).map((l) => l.id)).toEqual([3]);
    expect(log.unread).toBe(1);
    log.look();
    expect(log.unread).toBe(0);
  });

  it("tells of a line that arrived while the first look was still on its way", () => {
    const log = new ChatLog("me");
    expect(log.add([said(5, "ann")]).map((l) => l.id)).toEqual([5]);
    expect(log.add([said(4, "ann"), said(5, "ann")], true)).toEqual([]);
    expect(ids(log)).toEqual([4, 5]);
  });

  it("shows this player's own line at once, and once", () => {
    const log = new ChatLog("me");
    // The answer first, then the live feed.
    const one = log.send("hi", "Me");
    expect(log.lines.at(-1)).toMatchObject({ text: "hi", state: "sending" });
    log.arrived(one, { id: 7, user: "me", name: "Me", text: "hi" });
    log.add([{ id: 7, user: "me", name: "Me", text: "hi" }]);
    expect(ids(log)).toEqual([7]);
    // The live feed first, then the answer.
    const two = log.send("hi", "Me");
    log.add([{ id: 8, user: "me", name: "Me", text: "hi" }]);
    expect(ids(log)).toEqual([7, 8]);
    log.arrived(two, { id: 8, user: "me", name: "Me", text: "hi" });
    expect(ids(log)).toEqual([7, 8]);
  });

  it("keeps a line that didn't get there, to be tried again", () => {
    const log = new ChatLog("me");
    const id = log.send("hi", "Me");
    log.failed(id);
    log.add([{ id: 9, user: "me", name: "Me", text: "another" }]);
    expect(log.lines.map((l) => l.state)).toEqual([undefined, "failed"]);
    expect(log.drop(id)).toBe("hi");
    expect(log.drop(id)).toBeNull();
    expect(ids(log)).toEqual([9]);
  });

  it("takes back the mark when such a line turns out to have got there", () => {
    const log = new ChatLog("me");
    log.failed(log.send("hi", "Me"));
    log.add([{ id: 9, user: "me", name: "Me", text: "hi" }]);
    expect(log.lines).toEqual([{ id: 9, user: "me", name: "Me", text: "hi" }]);
  });

  it("leaves out whoever is muted, until they aren't", () => {
    const log = new ChatLog("me");
    log.add([], true);
    log.mute("ann", true);
    expect(log.add([said(1, "ann"), said(2, "ben")]).map((l) => l.id)).toEqual([2]);
    expect(ids(log)).toEqual([2]);
    expect(log.unread).toBe(1);
    log.mute("ann", false);
    expect(ids(log)).toEqual([1, 2]);
  });
});
