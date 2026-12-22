import { describe, expect, it } from "vitest";
import { type Card, cardEquals, createDeck } from "../engine/cards";
import { type Seat, dealHand } from "../engine/hand";
import { type LabChunk, type LabPosition, compare, decodePosition, encodePosition, prepare, runChunk, scoreGrid, summarize, validatePosition } from "../lab/index";
import { describe as describeSpot, randomSpot } from "../lab/testing";
import {
  EXAMPLES,
  WIN_HIDDEN,
  answer,
  answerByPoints,
  callGroups,
  compareView,
  draftBids,
  draftLine,
  draftOf,
  draftPosition,
  draftText,
  emptyDraft,
  gridView,
  optionRows,
  parseLabText,
  percent,
  points100,
  positionFromDecision,
  randomDraft,
  rivalByPoints,
  signed,
  whereIs,
  winChanceReady,
} from "./labModel";

const card = (text: string): Card => parseLabText(`${text} up`).found.upcard!;

describe("a hand typed in", () => {
  it("reads the form players write", () => {
    const { found, problems } = parseLabText("9C 10C 9H 9S 9D, JD up, S1, 9-6");
    expect(problems).toEqual([]);
    expect(found.hand).toEqual(["9C", "10C", "9H", "9S", "9D"].map(card));
    expect(found.upcard).toEqual({ rank: "J", suit: "diamonds" });
    expect(found.place).toBe(1);
    expect(found.score).toEqual([9, 6]);
    expect(found.round).toBe(1);
  });

  it("takes suit signs, lower case, T for ten, a turned-down card and the dealer by name", () => {
    const { found, problems } = parseLabText("j♦ 9♦ 9♥ k♣ Tc; 10h turned down; dealer; 4–4");
    expect(problems).toEqual([]);
    expect(found.hand).toEqual(["JD", "9D", "9H", "KC", "10C"].map(card));
    expect(found.upcard).toEqual({ rank: "10", suit: "hearts" });
    expect(found.round).toBe(2);
    expect(found.place).toBe(4);
    expect(found.score).toEqual([4, 4]);
  });

  it("does not take words or the score for cards", () => {
    const { found } = parseLabText("pass as S3 with AS KS QS JS 9S, upcard: AD, 9-9");
    expect(found.hand).toEqual(["AS", "KS", "QS", "JS", "9S"].map(card));
    expect(found.upcard).toEqual({ rank: "A", suit: "diamonds" });
    expect(found.place).toBe(3);
    expect(found.score).toEqual([9, 9]);
  });

  it("says what it could not read", () => {
    expect(parseLabText("hello").problems[0]).toMatch(/No cards found/);
    expect(parseLabText("9C 10C 9H 9S 9D").problems[0]).toMatch(/turned up/);
    expect(parseLabText("9C 9C 9H 9S 9D, JD up").problems[0]).toMatch(/twice/);
  });

  it("writes a draft back in the form it reads", () => {
    for (const example of EXAMPLES) {
      const { found, problems } = parseLabText(draftText(example.draft));
      expect(problems).toEqual([]);
      expect(found.hand).toEqual(example.draft.hand);
      expect(found.upcard).toEqual(example.draft.upcard);
      expect(found.place).toBe(example.draft.place);
      expect(found.score).toEqual(example.draft.score);
    }
  });
});

describe("a draft and the position it makes", () => {
  it("every ready example is a legal position that a link carries", () => {
    for (const example of EXAMPLES) {
      const position = draftPosition(example.draft)!;
      const check = validatePosition(position);
      expect(check.ok, example.name).toBe(true);
      const code = encodePosition(position, example.draft.seed);
      const back = decodePosition(code);
      const again = draftOf(back.position, back.seed);
      expect(encodePosition(draftPosition(again)!, again.seed)).toBe(code);
      expect(again.call).toEqual(example.draft.call);
      expect(again.round).toBe(example.draft.round);
    }
  });

  it("the donation example is the hand it says: S1, round 1, 9–6, a jack up, nobody has bid", () => {
    const donate = EXAMPLES.find((e) => e.id === "donate")!.draft;
    expect(draftLine(donate)).toBe("S1 · 10♦ 9♠ Q♠ 9♥ 10♣ · J♦ up · 9–6");
    expect(draftBids(donate)).toEqual([]);
    expect(donate.score).toEqual([9, 6]);
  });

  it("everyone before you has passed, in the round you say", () => {
    const draft = { ...emptyDraft(), place: 3 as const };
    expect(draftBids(draft)).toHaveLength(2);
    expect(draftBids({ ...draft, round: 2 })).toHaveLength(6);
    expect(draftBids({ ...draft, call: { by: 2, suit: "hearts", alone: true } })).toEqual([...new Array(5).fill({ type: "pass" }), { type: "callTrump", suit: "hearts", alone: true }]);
  });

  it("knows where each card is", () => {
    const donate = EXAMPLES.find((e) => e.id === "donate")!.draft;
    expect(whereIs(donate, card("9H"))).toBe("hand");
    expect(whereIs(donate, card("JD"))).toBe("up");
    expect(whereIs(donate, card("AS"))).toBeNull();
  });

  it("a random hand is a legal one", () => {
    for (let i = 0; i < 20; i++) expect(validatePosition(draftPosition(randomDraft())!).ok).toBe(true);
  });
});

describe("a decision brought over from a game", () => {
  it("turns the seats so the dealer is S4 and puts the mover's side first in the score", () => {
    const deck = createDeck();
    for (const dealer of [0, 1, 2, 3] as Seat[]) {
      const hand = dealHand(deck, dealer);
      const seat = hand.turn;
      const position = positionFromDecision(hand, seat, [3, 7], "strong")!;
      expect(position.position).toBe(1);
      expect(position.score).toEqual(seat % 2 === 0 ? [3, 7] : [7, 3]);
      expect(position.hand).toEqual(hand.hands[seat]);
      // Nothing of the other three hands or the kitty goes over.
      const hidden = [...hand.kitty, ...hand.hands.filter((_, s) => s !== seat).flat()];
      const text = JSON.stringify(position);
      for (const c of hidden) expect(text.includes(JSON.stringify(c)) && !cardEquals(c, hand.upcard)).toBe(false);
      expect(validatePosition(position).ok).toBe(true);
      expect(position.table?.[0]).toBeNull();
      expect(position.table?.[1]).toEqual({ level: "strong" });
    }
  });

  it("gives the same position the lab's own description does, anywhere in a hand", () => {
    let checked = 0;
    for (let seed = 1; seed <= 40; seed++) {
      const state = randomSpot(seed, 3 + (seed % 17));
      if (state.phase === "done") continue;
      const mine = positionFromDecision(state, state.turn, [0, 0], null)!;
      const theirs = describeSpot(state);
      expect(mine.position).toBe(theirs.position);
      expect(mine.bids).toEqual(theirs.bids);
      expect(mine.tricks).toEqual(theirs.tricks);
      expect(mine.discard).toEqual(theirs.discard);
      expect(validatePosition(mine).ok).toBe(true);
      checked++;
    }
    expect(checked).toBeGreaterThan(20);
  });

  it("is refused for a game the lab has no table for", () => {
    const hand = dealHand(createDeck(), 3, { stickTheDealer: true, pointsToWin: 5 });
    expect(positionFromDecision(hand, hand.turn, [0, 0], null)).toBeNull();
    const ten = dealHand(createDeck(), 3);
    expect(positionFromDecision(ten, ten.turn, [10, 4], null)).toBeNull();
  });
});

/** A position run in this thread, with the chunks kept for comparisons and the grid. */
function run(position: LabPosition, deals = 64) {
  const job = prepare(position, { seed: 7, strength: "fast" });
  const chunks: LabChunk[] = [];
  for (let i = 0; i * 8 < deals; i++) chunks.push(runChunk(job, i));
  return { job, chunks, result: summarize(job, chunks) };
}

describe("what the screen says against the engine's own numbers", () => {
  const donate = EXAMPLES.find((e) => e.id === "donate")!.draft;
  const position = draftPosition(donate)!;
  const { job, chunks, result } = run(position);
  const context = { place: donate.place };
  const pass = result.options.findIndex((o) => o.action.type === "pass");
  const order = result.options.findIndex((o) => o.action.type === "orderUp" && !o.action.alone);
  const rows = optionRows(result, context);
  const row = (name: string) => rows.find((r) => r.name === name)!;

  it("each option's row carries that option's figures", () => {
    expect(row("Pass").index).toBe(pass);
    expect(row("Order up").index).toBe(order);
    expect(row("Pass").points).toBe(signed(result.options[pass]!.points.mean));
    expect(row("Pass").win).toBe(percent(result.options[pass]!.win.mean));
    expect(row("Order up").points).toBe(signed(result.options[order]!.points.mean));
    expect(row("Order up").win).toBe(percent(result.options[order]!.win.mean));
    expect(row("Order up").winError).toBe(`±${(100 * result.options[order]!.win.error).toFixed(1)}`);
    // Both lose points with this hand, and the minus sign says so.
    expect(row("Pass").points.startsWith("\u2212")).toBe(true);
    expect(row("Order up").points.startsWith("\u2212")).toBe(true);
    expect(rows[0]!.index).toBe(result.bestByWin);
    expect(rows.filter((r) => r.bestByWin).map((r) => r.index)).toEqual([result.bestByWin]);
    expect(rows.filter((r) => r.bestByPoints).map((r) => r.index)).toEqual([result.bestByPoints]);
  });

  it("the outcome groups are the right side's: ordering makes you the caller, passing mostly them", () => {
    const ordered = callGroups(result.options[order]!);
    expect(ordered.groups[0]!.side).toBe("us");
    expect(ordered.groups[0]!.share).toBe(1);
    expect(ordered.groups[1]!.share).toBe(0);
    const euchred = ordered.groups[0]!.lines.find((l) => l.label === "Euchred")!;
    expect(euchred.points).toBe(-2);
    expect(euchred.share).toBe(result.options[order]!.outcomes.euchred);
    expect(euchred.share).toBeGreaterThan(0.7);

    const passed = callGroups(result.options[pass]!);
    const them = passed.groups[1]!;
    expect(them.title).toBe("They call");
    expect(them.share).toBe(result.options[pass]!.theyCall);
    expect(them.share).toBeGreaterThan(0.7);
    expect(them.lines.find((l) => l.label === "Their lone march")!.share).toBe(result.options[pass]!.outcomes.oppLoner);
    expect(them.lines.find((l) => l.label === "Their lone march")!.points).toBe(-4);
    expect(them.lines.find((l) => l.label === "You euchre them")!.points).toBe(2);
    for (const { groups, thrownIn } of [ordered, passed]) {
      for (const g of groups) expect(g.lines.reduce((sum, l) => sum + l.share, 0)).toBeCloseTo(g.share, 10);
      expect(groups[0]!.share + groups[1]!.share + thrownIn).toBeCloseTo(1, 10);
      // The points on each line, weighted by how often it happens, are the option's expected points.
    }
    const expected = (o: ReturnType<typeof callGroups>) => o.groups.flatMap((g) => g.lines).reduce((sum, l) => sum + l.points * l.share, 0);
    expect(expected(ordered)).toBeCloseTo(result.options[order]!.points.mean, 10);
    expect(expected(passed)).toBeCloseTo(result.options[pass]!.points.mean, 10);
  });

  it("the answer comes down for the donation at 9–6, and says which way the points go", () => {
    expect(result.options[order]!.win.mean).toBeGreaterThan(result.options[pass]!.win.mean);
    const said = answer(result, context);
    expect(said.pick).toBe(order);
    expect(said.pair).toEqual([order, pass]);
    expect(said.headline.startsWith("Order up: ")).toBe(true);
    expect(said.headline).toMatch(/more games (than pass )?from 9–6/);
    const c = compare(job, chunks, order, pass);
    expect(said.detail).toContain(`${points100(c.win.mean)} ±`);
    expect(said.detail).toContain(`${signed(c.points.mean)} ±`);
  });

  it("a comparison is the first option minus the second, whichever way round it is asked", () => {
    const gap = result.options[order]!.win.mean - result.options[pass]!.win.mean;
    const forward = compareView(compare(job, chunks, order, pass), result, context);
    expect(forward.first).toBe("Order up");
    expect(forward.second).toBe("Pass");
    expect(forward.win.startsWith(`${points100(gap)} ±`)).toBe(true);
    expect(forward.win.startsWith("+")).toBe(true);
    expect(forward.winVerdict).toBe("Order up is better");
    const back = compareView(compare(job, chunks, pass, order), result, context);
    expect(back.win.startsWith(`${points100(-gap)} ±`)).toBe(true);
    expect(back.win.startsWith("\u2212")).toBe(true);
    expect(back.winVerdict).toBe("Order up is better");
    const points = result.options[order]!.points.mean - result.options[pass]!.points.mean;
    expect(forward.points.startsWith(`${signed(points)} ±`)).toBe(true);
    // The bars are named for whichever option did better on those deals.
    for (const bar of forward.bars) expect(bar.label).toBe(bar.points === 0 ? "Same result" : bar.points > 0 ? `Order up +${bar.points}` : `Pass +${-bar.points}`);
    expect(forward.bars.reduce((sum, b) => sum + b.share, 0)).toBeCloseTo(1, 10);
  });

  it("the grid's rows are your score and its columns theirs, and plus means the first option", () => {
    const cells = gridView(scoreGrid(job, chunks, order, pass), "Order up", "Pass");
    const here = cells[9]![6]!;
    expect(here.us).toBe(9);
    expect(here.them).toBe(6);
    expect(here.mean).toBeCloseTo(result.options[order]!.win.mean - result.options[pass]!.win.mean, 10);
    expect(here.tone).toBe("first");
    expect(here.text.startsWith("+")).toBe(true);
    expect(here.spoken).toContain("You 9, they 6: Order up wins more games");
    // Each cell is what a run at that score gives: the same deals, another score.
    for (const [us, them] of [[6, 9], [0, 0], [9, 8]] as const) {
      const there = run({ ...position, score: [us, them] }).result;
      const direct = there.options[order]!.win.mean - there.options[pass]!.win.mean;
      expect(cells[us]![them]!.mean).toBeCloseTo(direct, 10);
      const cell = cells[us]![them]!;
      if (cell.tone !== "close") expect(cell.text.startsWith(direct > 0 ? "+" : "\u2212")).toBe(true);
      if (cell.tone === "second") expect(cell.spoken).toContain("Pass wins more games");
    }
    // At 9–8 a euchre ends the game: ordering has to be the worse choice there.
    expect(cells[9]![8]!.tone).toBe("second");
    expect(cells[9]![8]!.text.startsWith("\u2212")).toBe(true);
    // The other way round the signs turn over and the tones swap.
    const swapped = gridView(scoreGrid(job, chunks, pass, order), "Pass", "Order up");
    expect(swapped[9]![6]!.mean).toBeCloseTo(-here.mean, 10);
    expect(swapped[9]![6]!.tone).toBe("second");
    expect(swapped[9]![6]!.spoken).toContain("Order up wins more games");
    expect(cells.flat().filter((c) => c.tone === "close").every((c) => c.text === "≈")).toBe(true);
  });

  it("every figure is from the side of the player to act, on the dealer's side too", () => {
    const assist = EXAMPLES.find((e) => e.id === "assist")!.draft;
    const sided = run(draftPosition(assist)!, 32).result;
    expect(sided.pointOfView).toBe(2);
    const shown = optionRows(sided, { place: 2 });
    for (const r of shown) {
      if (!r.scored) continue;
      expect(r.win).toBe(percent(sided.options[r.index]!.win.mean));
      expect(r.points).toBe(signed(sided.options[r.index]!.points.mean));
    }
    // With the left, a small trump and an ace beside a partner who picks up an ace, ordering scores for S2's own side.
    const ordered = sided.options.findIndex((o) => o.action.type === "orderUp" && !o.action.alone);
    expect(sided.options[ordered]!.points.mean).toBeGreaterThan(0);
    expect(shown.find((r) => r.index === ordered)!.points.startsWith("+")).toBe(true);
    expect(callGroups(sided.options[ordered]!).groups[0]!.share).toBe(1);
  });

  it("without a finished win table the answer and the rows are in points alone", () => {
    expect(winChanceReady(result)).toBe(true);
    const rough = { ...result, equityProvisional: true };
    expect(winChanceReady(rough)).toBe(false);
    const plain = optionRows(rough, context, false);
    expect(plain.every((r) => r.win === "" && r.winError === "" && !r.bestByWin)).toBe(true);
    expect(plain[0]!.index).toBe(result.bestByPoints);
    const other = rivalByPoints(result);
    const said = answerByPoints(rough, context, compare(job, chunks, result.bestByPoints, other));
    expect(said.headline).not.toMatch(/games|win/i);
    expect(said.detail).not.toMatch(/win chance/);
    expect(WIN_HIDDEN).toMatch(/stick the dealer/);
  });
});
