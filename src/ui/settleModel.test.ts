import { describe, expect, it } from "vitest";
import { cardKey } from "../engine/cards";
import { decodePosition, encodePosition, validatePosition } from "../lab/index";
import { ANSWERS, FIGURES } from "../settle/answers";
import type { SettleFigures, SettleGap, SettleHandAnswer } from "../settle/types";
import { type Draft, draftOf, draftPosition, emptyDraft, parseLabText } from "./labModel";
import { biddingText, foundText, inListOrder, labNote, optionLabel, optionLines, questionGroups, ruleFoundText, scoreLines, scoreText, seatText, settleGrid, settleHash, situation, splitText, tablesText, upcardLabel } from "./settleModel";

const draft = (text: string, more: Partial<Draft> = {}): Draft => ({ ...emptyDraft(), ...parseLabText(text).found, seed: 1, ...more });
const hand = (more: Partial<SettleHandAnswer> = {}): SettleHandAnswer => ({
  kind: "hand", id: "x", group: "Ordering up", question: "Order?", draft: draft("AS QS KH 9D 10C, 10S up, S1, 0-0"), answer: "Pass.", sure: "clear", why: "Why.", turns: [], ...more,
});
const gap = (points: number): SettleGap => ({ points, error: 0.02 });
const figures = (more: Partial<SettleFigures> = {}): SettleFigures => ({
  deals: 12345,
  options: [{ label: "Pass", points: -0.2, error: 0.034, win: 0.5031 }, { label: "Order it up", points: 0.41, error: 0.03, win: 0.5312 }],
  pair: ["Order it up", "Pass"],
  gap: gap(0.61),
  tables: { strong: gap(0.5), casual: gap(0.3), full: gap(0.6) },
  ...more,
});

describe("the list", () => {
  it("has every question once, each group in one piece", () => {
    const groups = questionGroups(ANSWERS);
    expect(new Set(groups.map((g) => g.name)).size).toBe(groups.length);
    expect(inListOrder(ANSWERS)).toHaveLength(ANSWERS.length);
    expect(new Set(inListOrder(ANSWERS))).toEqual(new Set(ANSWERS));
    for (const g of groups) expect(g.answers.every((a) => a.group === g.name)).toBe(true);
  });
  it("links to an answer and to the list", () => {
    expect(settleHash("next")).toBe("#settle=next");
    expect(settleHash(null)).toBe("#settle");
    expect(new URLSearchParams(settleHash(null).slice(1)).get("settle")).toBe("");
  });
});

describe("the hand in words", () => {
  const base = "AS QS KH 9D 10C, JH up, ";
  it("names the seat", () => {
    expect([1, 2, 3, 4].map((p) => seatText(p as 1 | 2 | 3 | 4))).toEqual(["You're S1, first to act.", "You're S2, the dealer's partner.", "You're S3, third to act.", "You're S4, the dealer."]);
  });
  it("says what has been bid", () => {
    expect(biddingText(draft(`${base}S1`))).toBe("Nobody has bid yet.");
    expect(biddingText(draft(`${base}S2`))).toBe("S1 passed.");
    expect(biddingText(draft(`${base}S3`))).toBe("S1 and S2 passed.");
    expect(biddingText(draft(`${base}S4`))).toBe("Everyone else passed.");
    expect(biddingText(draft(`${base}S1`, { round: 2 }))).toBe("Everyone passed and the J♥ was turned down. Round 2 starts with you.");
    expect(biddingText(draft(`${base}S4`, { round: 2 }))).toBe("Everyone passed and the J♥ was turned down. In round 2, S1, S2 and S3 passed again.");
  });
  it("says who called, and what they are to you", () => {
    const call = (by: 1 | 2 | 3 | 4, place: 1 | 2 | 3 | 4, suit: "up" | "spades" = "up", alone = false) => biddingText(draft(`${base}S${place}`, { call: { by, suit, alone } }));
    expect(call(3, 1)).toBe("S3, your partner, ordered up the J♥. You lead.");
    expect(call(2, 1, "up", true)).toBe("S2 ordered up the J♥, alone. You lead.");
    expect(call(4, 1)).toBe("S4, the dealer, picked up the J♥. You lead.");
    expect(call(4, 2)).toBe("S4, the dealer and your partner, picked up the J♥. It's your turn to play.");
    expect(call(3, 1, "spades")).toBe("Everyone passed and the J♥ was turned down. S3, your partner, called spades. You lead.");
    expect(call(1, 4)).toBe("S1 ordered up the J♥. You have a card to throw away.");
  });
  it("puts your score first", () => {
    expect(scoreText([9, 6])).toBe("You have 9, they have 6.");
    expect(scoreText([0, 0])).toBe("The score is 0–0.");
  });
  it("says where the turned-up card is", () => {
    expect(upcardLabel(draft(`${base}S1`))).toBe("Turned up");
    expect(upcardLabel(draft(`${base}S1`, { round: 2 }))).toBe("Turned down");
    expect(upcardLabel(draft(`${base}S1`, { call: { by: 3, suit: "up", alone: false } }))).toBe("Ordered up");
  });
});

describe("the figures", () => {
  it("names options as the lab does", () => {
    expect(optionLabel("Order it up alone", 4)).toBe("Pick it up alone");
    expect(optionLabel("Order it up", 2)).toBe("Order it up");
    expect(optionLabel("Diamonds alone", 1)).toBe("Call diamonds alone");
    expect(optionLabel("Lead the Q♠", 1)).toBe("Lead the Q♠");
  });
  it("lists the best option first and marks only it", () => {
    expect(optionLines(hand(), figures())).toEqual([
      { name: "Order it up", points: "+0.41", error: "±0.03", win: "53.1%", tag: "best" },
      { name: "Pass", points: "−0.20", error: "±0.03", win: "50.3%", tag: "" },
    ]);
  });
  it("doesn't call a lead of nothing best", () => {
    expect(optionLines(hand({ sure: "close" }), figures())[0]!.tag).toBe("just ahead");
    const near = figures({ options: [{ label: "Pass", points: 0.1, error: 0.03, win: 0.5 }, { label: "Order it up", points: 0.12, error: 0.03, win: 0.5 }] });
    expect(optionLines(hand(), near).map((l) => l.tag)).toEqual(["just ahead", ""]);
  });
  it("reads the scores for whichever option wins more", () => {
    const at = [{ score: [9, 6], win: 13.4, error: 0.9 }, { score: [7, 7], win: -3.7, error: 0.9 }, { score: [8, 6], win: 1.5, error: 0.9 }, { score: [0, 0], win: 0.8, error: 0.1 }] as const;
    const lines = scoreLines(hand({ draft: draft("10D 9S QS 9H 10C, JD up, S1, 9-6") }), figures({ at }));
    expect(lines.map((l) => l.spoken)).toEqual(["At 9–6: order it up wins 13.4 more games in 100", "At 7–7: pass wins 3.7 more games in 100", "At 8–6: too close to call", "At 0–0: too close to call"]);
    expect(lines.map((l) => l.here)).toEqual([true, false, false, false]);
    expect(lines.map((l) => l.tone)).toEqual(["first", "second", "close", "close"]);
  });
  it("draws the grid with your score down the side", () => {
    const zero = () => Array.from({ length: 10 }, () => new Array<number>(10).fill(0));
    const gaps = zero();
    gaps[9]![6] = 13.4;
    gaps[0]![1] = -0.4;
    const verdict = Array.from({ length: 10 }, (_, us) => Array.from({ length: 10 }, (_, them) => (us === 9 && them === 6 ? "F" : us === 0 && them === 1 ? "S" : ".")).join(""));
    const grid = settleGrid(hand(), figures({ grid: { gap: gaps, verdict } }))!;
    expect(grid.cells[9]![6]).toMatchObject({ us: 9, them: 6, tone: "first", text: "+13", spoken: "You 9, they 6: order it up wins 13.4 more games in 100" });
    expect(grid.cells[0]![1]).toMatchObject({ us: 0, them: 1, tone: "second", text: "−.4", spoken: "You 0, they 1: pass wins 0.4 more games in 100" });
    expect(grid.cells[4]![4]).toMatchObject({ tone: "close", text: "≈", spoken: "You 4, they 4: too close to call" });
    expect(settleGrid(hand(), figures())).toBeNull();
  });
  it("says whether other tables agree", () => {
    const says = (mine: number, strong: number, casual: number) => tablesText(hand(), figures({ gap: gap(mine), tables: { strong: gap(strong), casual: gap(casual), full: gap(mine) } }));
    expect(says(0.6, 0.2, 0.05)).toBe("Tables of Strong and of Casual bots agree.");
    expect(says(-0.6, -0.2, -0.3)).toBe("Tables of Strong and of Casual bots agree.");
    expect(says(0.02, -0.04, 0)).toBe("With Strong or Casual bots it's about even too.");
    expect(says(0.6, 0.2, -0.049)).toBe("With Casual bots, order it up and pass come out about even. A table of Strong bots agrees.");
    expect(says(0.6, -0.2, 0.3)).toBe("With Strong bots, pass comes out ahead by 0.20 points a hand. A table of Casual bots agrees.");
    expect(says(0.01, 0.2, -0.3)).toBe("With Strong bots, order it up comes out ahead by 0.20 points a hand. With Casual bots, pass comes out ahead by 0.30 points a hand.");
  });
  it("says how it was found, and that a hand decided by the score is compared on points only at 0–0", () => {
    expect(foundText(hand(), figures())).toContain("12,345 deals");
    expect(foundText(hand(), figures({ at: [] }))).toContain("On points at 0–0: tables of Strong");
    expect(labNote(figures({ at: [] }))).toContain("Everyone plays to the score");
  });
  it("puts a rule's shares in words", () => {
    expect(splitText({ label: "", better: 46, same: 43, worse: 11 })).toBe("Better on 46%, about the same on 43%, worse on 11%");
    expect(splitText({ label: "", better: 0, same: 24, worse: 76 })).toBe("About the same on 24%, worse on 76%");
  });
});

describe("every question there is", () => {
  for (const answer of ANSWERS) {
    it(answer.id, () => {
      if (answer.see) expect(ANSWERS.some((a) => a.id === answer.see && a.id !== answer.id)).toBe(true);
      const said: string[] = [];
      if (answer.kind === "rule") said.push(ruleFoundText(answer), ...answer.splits.map(splitText));
      else {
        // The hand opens in the lab, and is the same hand there.
        const position = draftPosition(answer.draft)!;
        expect(validatePosition(position).ok).toBe(true);
        const read = decodePosition(encodePosition(position, answer.draft.seed));
        const inOrder = (d: Draft) => ({ ...d, hand: [...d.hand].sort((a, b) => cardKey(a).localeCompare(cardKey(b))) });
        expect(inOrder(draftOf(read.position, read.seed))).toEqual(inOrder(answer.draft));
        const f = FIGURES[answer.id]!;
        for (const label of f.pair) expect(f.options.map((o) => o.label)).toContain(label);
        // Decided by its grid, or score by score with its own score among them.
        expect((f.grid === undefined) !== (f.at === undefined)).toBe(true);
        if (f.at) expect(scoreLines(answer, f).filter((l) => l.here)).toHaveLength(1);
        const grid = settleGrid(answer, f);
        if (grid) expect(grid.cells.map((row) => row.length)).toEqual(new Array(10).fill(10));
        said.push(situation(answer.draft), foundText(answer, f), ...optionLines(answer, f).map((l) => `${l.name} ${l.points} ${l.win}`), ...scoreLines(answer, f).map((l) => l.spoken), ...(grid?.cells.flat().map((c) => c.spoken) ?? []));
      }
      for (const text of said) expect(text).not.toMatch(/undefined|NaN|—|!/);
    });
  }
});
