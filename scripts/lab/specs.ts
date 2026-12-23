import { type BatchItem, ORDER, ORDER_ALONE, PASS, call, cards, passes, play } from "./batch";
import { parseCard } from "../../src/engine/cards";
import type { Action } from "../../src/engine/hand";
import type { BotLevel } from "../../src/ai/search";
import type { BidLooseness, SeatModel } from "../../src/lab/position";

/** The lists of positions the lab's published results come from (see batch.ts). */

/** The other three players all of one kind. */
export const tableOf = (level: BotLevel, bidding: BidLooseness = "standard"): SeatModel[] => [0, 1, 2, 3].map(() => ({ level, bidding }));

/**
 * Three first-seat hands a player's simulator was run on (the opponent on
 * the right deals, round 1): order the upcard to the dealer expecting to be
 * euchred, or pass. Each is run with stick the dealer on (this app's rule)
 * and off, against Expert, Strong and Casual tables, and with the bots
 * playing to the score at the score the hand was posted at and at 9–6.
 */
const DONATION_HANDS = [
  { id: "d1", hand: "KH QH 10H 9H 9C", up: "QS", score: [7, 2] },
  { id: "d2", hand: "AH KH JH 10S QD", up: "JC", score: [3, 1] },
  { id: "d3", hand: "AH 10H 9H KD JC", up: "JS", score: [1, 0] },
] as const;

export const donation: BatchItem[] = (["main", "rest"] as const).flatMap((part) =>
  DONATION_HANDS.flatMap(({ id, hand, up, score }) => {
    const position = { position: 1 as const, upcard: parseCard(up), hand: cards(hand), score: [score[0], score[1]] as const };
    const base = { options: { only: [PASS, ORDER] }, grid: [ORDER, PASS] as const };
    const fast = { options: { only: [PASS, ORDER], strength: "fast" as const }, grid: [ORDER, PASS] as const, deals: 2000 };
    const title = `S1 holds ${hand}, ${up} up, ${score[0]}-${score[1]}: order it up or pass`;
    if (part === "main") {
      return [
        { id: `${id}-stick-expert`, title, position, deals: 3000, ...base },
        { id: `${id}-nostick-expert`, title: `${title} (no stick the dealer)`, position: { ...position, stickTheDealer: false }, deals: 3000, ...base },
      ];
    }
    return [
      { id: `${id}-stick-expert-fast`, title: `${title} (lighter playouts, to set beside the next four)`, position, ...fast },
      { id: `${id}-stick-strong-fast`, title: `${title} (Strong table)`, position: { ...position, table: tableOf("strong") }, ...fast },
      { id: `${id}-stick-casual-fast`, title: `${title} (Casual table)`, position: { ...position, table: tableOf("casual") }, ...fast },
      { id: `${id}-stick-loose-fast`, title: `${title} (Experts who call on less)`, position: { ...position, table: tableOf("expert", "loose") }, ...fast },
      { id: `${id}-stick-tight-fast`, title: `${title} (Experts who call on more)`, position: { ...position, table: tableOf("expert", "tight") }, ...fast },
    ];
  }),
);

const leads = (hand: string) => hand.split(" ").map(play);

/**
 * Spots other people's simulators have published numbers for (points per
 * hand for the caller's side), run here with this app's rules and, where
 * the rule matters, as near to theirs as the lab's options go.
 */
export const benchmarks: BatchItem[] = [
  // A1: first to act called next (diamonds) after the K♥ was turned down, and is on lead.
  ...[
    ["a1", "JD 9D KS 9S 10C"],
    ["a1a-singleton-ace", "JD 9D KS 9S AC"],
    ["a1a-doubleton-ace", "JD 9D AS 9S 10C"],
  ].map(([id, hand]) => ({
    id: id!,
    title: `S1 named diamonds after the K♥ was turned down and leads from ${hand}`,
    position: { position: 1 as const, upcard: parseCard("KH"), hand: cards(hand!), bids: [...passes(4), call("diamonds")] },
    options: { only: leads(hand!) },
    deals: 1200,
  })),
  // B1: first to act in round 2 at 4–4 after the 10♥ was turned down.
  ...(["stick", "nostick"] as const).map((rule) => ({
    id: `b1-bid-${rule}`,
    title: `S1, round 2, 10♥ turned down, 4-4, holding JD 9D 9H KC 9C: name diamonds or pass (${rule === "stick" ? "stick the dealer" : "no stick the dealer"})`,
    position: { position: 1 as const, round: 2 as const, upcard: parseCard("10H"), hand: cards("JD 9D 9H KC 9C"), score: [4, 4] as const, stickTheDealer: rule === "stick" },
    options: { only: [PASS, call("diamonds"), call("clubs")] },
    grid: [call("diamonds"), PASS] as const,
    deals: 1500,
  })),
  {
    id: "b1-lead",
    title: "The same hand after naming diamonds: the opening lead",
    position: { position: 1 as const, upcard: parseCard("10H"), hand: cards("JD 9D 9H KC 9C"), bids: [...passes(4), call("diamonds")], score: [4, 4] as const },
    options: { only: leads("JD 9D 9H KC 9C") },
    deals: 1200,
  },
  // B2: the same hand with the J♥ turned down. Their dealer always picks up holding the right and one more trump,
  // so a dealer who turned the J♥ down holds no other heart: the third and fifth runs say so.
  ...(["stick", "nostick", "nostick-dealer-has-no-heart"] as const).map((rule) => ({
    id: `b2-bid-${rule}`,
    title: `S1, round 2, J♥ turned down, holding JD 9D 9H KC 9C: name diamonds or pass (${rule})`,
    position: { position: 1 as const, round: 2 as const, upcard: parseCard("JH"), hand: cards("JD 9D 9H KC 9C"), score: [4, 4] as const, stickTheDealer: rule === "stick", ...(rule.endsWith("heart") ? { voids: [null, null, null, ["hearts" as const]] } : {}) },
    options: { only: [PASS, call("diamonds"), call("clubs")] },
    grid: [call("diamonds"), PASS] as const,
    deals: 1500,
  })),
  ...(["", "-dealer-has-no-heart"] as const).map((rule) => ({
    id: `b2-lead${rule}`,
    title: `The same hand after naming diamonds with the J♥ turned down: the opening lead${rule ? " (the dealer holds no heart)" : ""}`,
    position: { position: 1 as const, upcard: parseCard("JH"), hand: cards("JD 9D 9H KC 9C"), bids: [...passes(4), call("diamonds")], score: [4, 4] as const, ...(rule ? { voids: [null, null, null, ["hearts" as const]] } : {}) },
    options: { only: leads("JD 9D 9H KC 9C") },
    deals: 1200,
  })),
  // C1: the dealer's partner with the 9♥ up.
  ...(["stick", "nostick"] as const).map((rule) => ({
    id: `c1-${rule}`,
    title: `S2, 9♥ up, holding 10H AS AD KD JD: order partner up or pass (${rule})`,
    position: { position: 2 as const, upcard: parseCard("9H"), hand: cards("10H AS AD KD JD"), stickTheDealer: rule === "stick" },
    options: { only: [PASS, ORDER, ORDER_ALONE] },
    grid: [ORDER, PASS] as const,
    deals: 1500,
  })),
];

/**
 * The fullest outside benchmark: one hand, two options, every outcome
 * counted over 10,000 deals by a player's simulator (no stick the dealer,
 * no score). The dealer's partner holds the left and nine of trump, both
 * red jacks and an ace whose suit reads as diamonds; the A♠ is up. Run
 * first without stick the dealer, as theirs was, then with it; then with
 * the ace in the other suits, since the screenshot was not clear.
 */
export const worked: BatchItem[] = [
  ...(["nostick", "stick"] as const).map((rule) => ({
    id: `g-ad-${rule}`,
    title: `S2, A♠ up, holding JC 9S JH JD AD: order partner up or pass (${rule === "stick" ? "stick the dealer" : "no stick the dealer"})`,
    position: { position: 2 as const, upcard: parseCard("AS"), hand: cards("JC 9S JH JD AD"), score: [4, 7] as const, stickTheDealer: rule === "stick" },
    options: { only: [PASS, ORDER] },
    grid: [ORDER, PASS] as const,
    deals: 2400,
  })),
  ...(["AH", "AC"] as const).map((ace) => ({
    id: `g-${ace.toLowerCase()}-nostick`,
    title: `S2, A♠ up, holding JC 9S JH JD ${ace}: order partner up or pass (no stick the dealer)`,
    position: { position: 2 as const, upcard: parseCard("AS"), hand: cards(`JC 9S JH JD ${ace}`), score: [4, 7] as const, stickTheDealer: false },
    options: { only: [PASS, ORDER] },
    grid: [ORDER, PASS] as const,
    deals: 1000,
  })),
];

/**
 * "Passing is undervalued if the passer then defends badly": first to act
 * holds JH KH AS QD 9D, the J♠ was turned down, they pass again and an
 * opponent names hearts. Is the A♠ a poor lead (the dealer turned spades
 * down), and what would the Expert lead?
 */
export const defence: BatchItem[] = [
  {
    id: "h-s2-calls-hearts",
    title: "S1 holds JH KH AS QD 9D; J♠ turned down; S1 passes and S2 names hearts: the opening lead",
    position: { position: 1, upcard: parseCard("JS"), hand: cards("JH KH AS QD 9D"), bids: [...passes(5), call("hearts")] },
    options: { only: leads("JH KH AS QD 9D") },
    deals: 1200,
  },
  {
    id: "h-s4-calls-hearts",
    title: "The same hand when everyone passes and the stuck dealer names hearts: the opening lead",
    position: { position: 1, upcard: parseCard("JS"), hand: cards("JH KH AS QD 9D"), bids: [...passes(7), call("hearts")] },
    options: { only: leads("JH KH AS QD 9D") },
    deals: 1200,
  },
  {
    id: "h-bid",
    title: "The same hand at its bid: name diamonds, name hearts, or pass",
    position: { position: 1, round: 2, upcard: parseCard("JS"), hand: cards("JH KH AS QD 9D") },
    options: { only: [PASS, call("diamonds"), call("hearts")] },
    grid: [call("diamonds"), PASS],
    deals: 1200,
  },
];

/**
 * Hands a player's simulator studied for donating and for lone hands, all
 * from first seat with the opponents dealing. "Danger" has a trump and no
 * stopper; "safer" holds the ace and nine of the turned suit.
 */
const DONORS = [
  { id: "danger", hand: "9C 10C 9H 9S 9D" },
  { id: "safer", hand: "9C 9H 9S 9D AD" },
] as const;

export const donors: BatchItem[] = (["stick", "nostick"] as const).flatMap((rule) =>
  DONORS.flatMap(({ id, hand }) =>
    (["JD", "QD"] as const).map((up) => ({
      id: `i2-${id}-${up.toLowerCase()}-${rule}`,
      title: `S1 holds ${hand}, ${up} up: order it up or pass (${rule === "stick" ? "stick the dealer" : "no stick the dealer"})`,
      position: { position: 1 as const, upcard: parseCard(up), hand: cards(hand), score: [9, 6] as const, stickTheDealer: rule === "stick" },
      options: { only: [PASS, ORDER] },
      grid: [ORDER, PASS] as const,
      deals: rule === "stick" ? 2400 : 1600,
    })),
  ),
);

/** The same four with other tables, on lighter playouts: how much the answer leans on who is being simulated. */
export const donorTables: BatchItem[] = DONORS.flatMap(({ id, hand }) =>
  (["JD", "QD"] as const).flatMap((up) =>
    (
      [
        ["expert", tableOf("expert")],
        ["strong", tableOf("strong")],
        ["casual", tableOf("casual")],
        ["loose", tableOf("expert", "loose")],
        ["tight", tableOf("expert", "tight")],
      ] as const
    ).map(([name, table]) => ({
      id: `i2-${id}-${up.toLowerCase()}-${name}-fast`,
      title: `S1 holds ${hand}, ${up} up: order it up or pass (${name} table, lighter playouts)`,
      position: { position: 1 as const, upcard: parseCard(up), hand: cards(hand), score: [9, 6] as const, table },
      options: { only: [PASS, ORDER], strength: "fast" as const },
      grid: [ORDER, PASS] as const,
      deals: 1000,
    })),
  ),
);

/**
 * How often a lone hand sweeps after first seat passes these weak hands
 * (the rest of each hand is nines and tens): only the pass is played out,
 * and the share of deals that end in a lone sweep for each side is read
 * off it.
 */
export const loners: BatchItem[] = [
  ["9-10", "9D 10D 9H 9S 9C", ["QD", "AD", "JD"]],
  ["9-only", "9D 9H 10H 9S 9C", ["QD", "JD"]],
  ["left-only", "JH 9H 10S 9S 9C", ["QD", "JD"]],
  ["9-a", "9D AD 9H 9S 9C", ["QD", "JD"]],
  ["none-one-heart", "9H 9S 10S 9C 10C", ["JD"]],
].flatMap(([name, hand, ups]) =>
  (ups as string[]).map((up) => ({
    id: `i1-${name}-${up.toLowerCase()}`,
    title: `S1 holds ${hand} and passes the ${up}: how the hand ends`,
    position: { position: 1 as const, upcard: parseCard(up), hand: cards(hand as string) },
    options: { only: [PASS] },
    deals: 1200,
  })),
);

/** One debated question: a position and the options argued over. */
interface Question {
  readonly id: string;
  readonly title: string;
  readonly position: BatchItem["position"];
  readonly only: readonly Action[];
  /** The pair whose gap is the question (first minus second). */
  readonly pair: readonly [Action, Action];
  readonly note?: string;
}

const QUESTIONS: Question[] = [
  {
    id: "q01-thin-first-seat-order",
    title: "First to act, J♠ A♠ 9♥ 9♦ 10♣, 9♠ up: order it to the dealer or pass",
    position: { position: 1, upcard: parseCard("9S"), hand: cards("JS AS 9H 9D 10C") },
    only: [PASS, ORDER],
    pair: [ORDER, PASS],
    note: "The worked example of the open-source calculator github.com/jamesterrell/Euchre_Calculator: ordering −0.668 ± 0.030, euchred 57.2%, over 10,000 deals (face-up play after the call, no stick the dealer).",
  },
  {
    id: "q02-order-bower-to-opponent",
    title: "First to act, K♠ Q♠ 10♠ A♥ 9♦, J♠ up: order the right bower into the dealer's hand or pass",
    position: { position: 1, upcard: parseCard("JS"), hand: cards("KS QS 10S AH 9D") },
    only: [PASS, ORDER],
    pair: [ORDER, PASS],
  },
  {
    id: "q03-order-bower-to-partner",
    title: "Dealer's partner, 9♠ 10♠ A♥ 9♦ 10♣, J♠ up: order the right bower to partner or pass",
    position: { position: 2, upcard: parseCard("JS"), hand: cards("9S 10S AH 9D 10C") },
    only: [PASS, ORDER],
    pair: [ORDER, PASS],
  },
  {
    id: "q04-next-or-cross-first-seat",
    title: "First to act in round 2, 9♥ turned down, J♦ 10♦ A♣ 9♠ 10♠: name diamonds (next), a black suit, or pass",
    position: { position: 1, round: 2, upcard: parseCard("9H"), hand: cards("JD 10D AC 9S 10S") },
    only: [PASS, call("diamonds"), call("spades"), call("clubs")],
    pair: [call("diamonds"), call("spades")],
  },
  {
    id: "q05-thin-next",
    title: "First to act in round 2, J♥ turned down, 9♦ 10♦ K♣ Q♠ 9♠: name diamonds on two small trump, or pass",
    position: { position: 1, round: 2, upcard: parseCard("JH"), hand: cards("9D 10D KC QS 9S") },
    only: [PASS, call("diamonds")],
    pair: [call("diamonds"), PASS],
  },
  {
    id: "q06-bag-a-next-hand",
    title: "First to act in round 2, 9♥ turned down, J♦ J♥ A♦ K♣ 9♠: name diamonds, or pass hoping to euchre a stuck dealer",
    position: { position: 1, round: 2, upcard: parseCard("9H"), hand: cards("JD JH AD KC 9S") },
    only: [PASS, call("diamonds"), call("diamonds", true)],
    pair: [call("diamonds"), PASS],
  },
  {
    id: "q07-reverse-next",
    title: "Dealer's partner in round 2, 9♥ turned down, K♠ 10♠ K♦ 10♦ A♣: spades (cross), diamonds (next), or pass",
    position: { position: 2, round: 2, upcard: parseCard("9H"), hand: cards("KS 10S KD 10D AC") },
    only: [PASS, call("spades"), call("diamonds")],
    pair: [call("spades"), call("diamonds")],
  },
  {
    id: "q08-second-seat-alone",
    title: "Dealer's partner, J♠ A♠ 9♠ A♥ 10♦, Q♠ up: order partner up, or order and go alone",
    position: { position: 2, upcard: parseCard("QS"), hand: cards("JS AS 9S AH 10D") },
    only: [PASS, ORDER, ORDER_ALONE],
    pair: [ORDER_ALONE, ORDER],
  },
  {
    id: "q09-alone-both-bowers-first-seat",
    title: "First to act, J♠ J♣ K♠ A♥ 9♦, 9♠ up: order with partner or go alone",
    position: { position: 1, upcard: parseCard("9S"), hand: cards("JS JC KS AH 9D") },
    only: [PASS, ORDER, ORDER_ALONE],
    pair: [ORDER_ALONE, ORDER],
  },
  {
    id: "q10-alone-both-bowers-dealer",
    title: "Dealer, J♠ J♣ K♠ A♥ 9♦, 9♠ up after three passes: pick up with partner or go alone",
    position: { position: 4, upcard: parseCard("9S"), hand: cards("JS JC KS AH 9D") },
    only: [PASS, ORDER, ORDER_ALONE],
    pair: [ORDER_ALONE, ORDER],
  },
  {
    id: "q11-third-seat-three-small-trump",
    title: "Third to act, 10♠ Q♠ K♠ A♥ 9♦, 9♠ up after two passes: order it to the dealer or pass",
    position: { position: 3, upcard: parseCard("9S"), hand: cards("10S QS KS AH 9D") },
    only: [PASS, ORDER],
    pair: [ORDER, PASS],
  },
  {
    id: "q12-dealer-pick-up-floor",
    title: "Dealer, 10♠ Q♠ 9♥ 10♦ 9♣, 9♠ up after three passes: pick up on three small trump and nothing else, or turn it down",
    position: { position: 4, upcard: parseCard("9S"), hand: cards("10S QS 9H 10D 9C") },
    only: [PASS, ORDER],
    pair: [ORDER, PASS],
  },
  {
    id: "q13-lead-trump-to-third-seat-call",
    title: "First to act after partner (third seat) ordered the 9♠ to the dealer, holding Q♠ A♥ K♥ 10♦ 9♣: lead the trump, the ace, or low",
    position: { position: 1, upcard: parseCard("9S"), bids: [PASS, PASS, ORDER], hand: cards("QS AH KH 10D 9C") },
    only: [play("QS"), play("AH"), play("10D"), play("9C")],
    pair: [play("QS"), play("AH")],
  },
];

const TABLES = [
  ["strong", tableOf("strong")],
  ["casual", tableOf("casual")],
  ["loose", tableOf("expert", "loose")],
  ["tight", tableOf("expert", "tight")],
] as const;

/** The questions against Expert tables. */
export const questions: BatchItem[] = QUESTIONS.map((q) => ({ id: q.id, title: q.title, note: q.note, position: q.position, options: { only: q.only, strength: "fast" }, grid: q.pair, deals: 2000 }));

/** The same against other tables on fewer deals: does the answer hold, or does it depend on who you play? */
export const questionTables: BatchItem[] = QUESTIONS.flatMap((q) =>
  TABLES.map(([name, table]) => ({ id: `${q.id}--${name}`, title: `${q.title} (${name} table)`, position: { ...q.position, table }, options: { only: q.only, strength: "fast" as const }, grid: q.pair, deals: 600 })),
);

/** A few of them with the table's bots at full strength, to see what the lighter playouts cost. */
export const questionsFull: BatchItem[] = QUESTIONS.filter((q) => ["q01", "q04", "q08", "q12"].includes(q.id.slice(0, 3))).map((q) => ({ id: `${q.id}--full`, title: `${q.title} (full-strength playouts)`, position: q.position, options: { only: q.only }, grid: q.pair, deals: 800 }));

/**
 * Two hands close to each question's (a trump or an off ace more or less),
 * to show where its answer turns. `hands` replace the question's own.
 */
const CLOSE_HANDS: readonly { readonly q: string; readonly pair?: Question["pair"]; readonly only?: Question["only"]; readonly hands: readonly (readonly [string, string])[] }[] = [
  { q: "q01", hands: [["third-trump", "JS AS 10S 9D 10C"], ["off-ace", "JS AS 9H AD 10C"]] },
  { q: "q02", hands: [["no-ace", "KS QS 10S 9H 9D"], ["two-aces", "KS QS 10S AH AD"]] },
  { q: "q03", hands: [["one-trump", "9S 10H AH 9D 10C"], ["no-ace", "9S 10S 9H 9D 10C"]] },
  { q: "q04", hands: [["good-cross", "JD 10D AS KS 9S"], ["good-cross-thin-next", "9D 10D AS KS 9S"]] },
  { q: "q05", hands: [["one-trump", "9D 9C KC QS 9S"], ["off-ace", "9D 10D KC QS AS"]] },
  { q: "q06", hands: [["right-and-ten", "JD 10D KC 10C 9S"], ["right-alone", "JD 10H KC 10C 9S"]] },
  { q: "q07", hands: [["no-ace", "KS 10S KD 10D 9C"], ["third-spade", "KS 10S 9S KD AC"]] },
  { q: "q08", hands: [["fourth-trump", "JS AS KS 9S AH"], ["two-aces", "JS AS 9S AH AD"]] },
  { q: "q09", hands: [["two-aces", "JS JC KS AH AD"], ["fourth-trump", "JS JC KS 10S AH"]] },
  { q: "q10", hands: [["three-trump", "JS JC AH 9D 10C"], ["no-left-no-ace", "JS KS 10S AH 9D"]] },
  { q: "q11", hands: [["no-ace", "10S QS KS 9H 9D"], ["two-trump", "QS KS AH 9D 9C"]] },
  { q: "q12", hands: [["two-trump", "10S 9H QH 10D 9C"], ["two-trump-and-ace", "10S 9H AH 10D 9C"]] },
  { q: "q13", only: [play("10S"), play("AH"), play("10D")], pair: [play("10S"), play("AH")], hands: [["lower-trump", "10S AH KH 10D 9C"]] },
  { q: "q13", only: [play("QS"), play("KH"), play("10D")], pair: [play("QS"), play("KH")], hands: [["no-ace", "QS KH 10H 10D 9C"]] },
];

const question = (id: string): Question => QUESTIONS.find((q) => q.id.startsWith(id))!;

export const questionVariants: BatchItem[] = CLOSE_HANDS.flatMap(({ q: id, hands, only, pair }) => {
  const q = question(id);
  return hands.map(([name, hand]) => ({
    id: `${q.id}--${name}`,
    title: `${q.title} (${name}: ${hand})`,
    position: { ...q.position, hand: cards(hand) },
    options: { only: only ?? q.only, strength: "fast" as const },
    grid: pair ?? q.pair,
    deals: 4000,
  }));
});

/** The close ones on fresh deals and more of them, and the other pair that turned out to matter (pass or order with both bowers in first seat). */
export const questionsMore: BatchItem[] = (
  [["q02"], ["q03"], ["q05"], ["q07", [call("spades"), PASS]], ["q09", [PASS, ORDER]], ["q11"], ["q13"]] as readonly (readonly [string, Question["pair"]?])[]
).map(([id, pair]) => {
  const q = question(id);
  return { id: `${q.id}--more`, title: `${q.title} (10,000 fresh deals)`, position: q.position, options: { only: q.only, strength: "fast" as const }, grid: pair ?? q.pair, deals: 10000, seed: 20261222 };
});

/** The pair that is close in each of these questions. */
const CLOSE_PAIRS: readonly (readonly [string, Question["pair"]])[] = [
  ["q02", [ORDER, PASS]],
  ["q03", [ORDER, PASS]],
  ["q05", [call("diamonds"), PASS]],
  ["q07", [call("spades"), PASS]],
  ["q11", [ORDER, PASS]],
];

/** The close ones against each other table on enough fresh deals to tell. */
export const questionTablesMore: BatchItem[] = CLOSE_PAIRS.flatMap(([id, pair]) => {
  const q = question(id);
  return TABLES.map(([name, table]) => ({ id: `${q.id}--${name}-more`, title: `${q.title} (${name} table, 4,000 fresh deals)`, position: { ...q.position, table }, options: { only: q.only, strength: "fast" as const }, grid: pair, deals: 4000, seed: 20261222 }));
});

/** The questions `questionsFull` leaves out, at full strength: the close ones on more deals. */
export const questionsFullMore: BatchItem[] = QUESTIONS.filter((q) => !["q01", "q04", "q08", "q12"].includes(q.id.slice(0, 3))).map((q) => {
  const close = CLOSE_PAIRS.find(([id]) => q.id.startsWith(id));
  return { id: `${q.id}--full`, title: `${q.title} (full-strength playouts)`, position: q.position, options: { only: q.only }, grid: close ? close[1] : q.id.startsWith("q09") ? [PASS, ORDER] : q.pair, deals: close ? 3000 : 800, seed: 20261222 };
});

/** The published 10,000-deal spot, at 10,000 deals, with and without stick the dealer. */
export const spot: BatchItem[] = (["nostick", "stick"] as const).map((rule) => ({
  id: `j-${rule}`,
  title: `First to act, J♠ A♠ 9♥ 9♦ 10♣, 9♠ up: order or pass (${rule === "stick" ? "stick the dealer" : "no stick the dealer"}), 10,000 deals`,
  position: { position: 1 as const, upcard: parseCard("9S"), hand: cards("JS AS 9H 9D 10C"), stickTheDealer: rule === "stick" },
  options: { only: [PASS, ORDER], strength: "fast" as const },
  grid: [ORDER, PASS] as const,
  deals: 10000,
}));

/**
 * Donations again with everyone in the playouts playing to the score, each
 * at one score (such a run is for that score only), beside the same run
 * with plain play: what does a dealer who knows a lone sweep wins the game
 * do to the value of stopping it?
 */
export const toTheScore: BatchItem[] = (
  [
    ["danger-jd", "9C 10C 9H 9S 9D", "JD", [[9, 6], [9, 7], [8, 6], [7, 7]]],
    ["danger-qd", "9C 10C 9H 9S 9D", "QD", [[9, 6]]],
    ["safer-jd", "9C 9H 9S 9D AD", "JD", [[9, 6]]],
    ["d2", "AH KH JH 10S QD", "JC", [[9, 6], [3, 1]]],
  ] as const
).flatMap(([name, hand, up, scores]) =>
  scores.flatMap(([us, them]) =>
    ([true, false] as const).map((scoreAware) => ({
      id: `aware-${name}-${us}-${them}-${scoreAware ? "to-the-score" : "for-points"}`,
      title: `S1 holds ${hand}, ${up} up, ${us}-${them}: order it up or pass (playouts ${scoreAware ? "played to the score" : "played for points"})`,
      position: { position: 1 as const, upcard: parseCard(up), hand: cards(hand), score: [us, them] as const },
      options: { only: [PASS, ORDER], strength: "fast" as const, scoreAware },
      grid: [ORDER, PASS] as const,
      deals: 1600,
    })),
  ),
);

/** The donation that stayed too close to call (the ace and nine of the turned suit), on more fresh deals. */
export const toTheScoreMore: BatchItem[] = toTheScore.filter((i) => i.id.startsWith("aware-safer-jd")).map((i) => ({ ...i, id: `${i.id}-more`, deals: 10000, seed: 20261222 }));

/**
 * The spots that follow a passed-out round or an earlier pass, again with
 * the round-1 bids read by strength alone (LabOptions.reading), on the same seeds
 * and deals as before: what would the published figures move by?
 */
export const reread: BatchItem[] = [
  ...[...benchmarks, ...worked, ...defence].filter((item) => ["a1", "b1-bid-stick", "b1-lead", "b2-bid-stick", "b2-lead", "c1-stick", "g-ad-stick", "h-s2-calls-hearts", "h-bid"].includes(item.id)),
  ...questions.filter((item) => /^q0[4567]|^q1[012]/.test(item.id)),
].map((item) => ({ ...item, id: `${item.id}--cutoffs`, title: `${item.title} (bids read by strength alone)`, options: { ...item.options, reading: "cutoffs" as const } }));

/**
 * A lead a player disputed with the review, and was right: first to act
 * holds JH 10D KC QC KH, the A♥ was turned down by everyone, they name
 * diamonds and lead. With the bids read by strength alone the K♥ looks a
 * trick to cash; the dealer who turned hearts down is in fact out of them
 * more than half the time. Each lead under both readings.
 */
export const turnedDown: BatchItem[] = (["cutoffs", "holding"] as const).map((reading) => ({
  id: `kh-lead-${reading}`,
  title: `S1 named diamonds after the A♥ was turned down and leads from JH 10D KC QC KH (${reading === "holding" ? "bids read by holding" : "bids read by strength alone"})`,
  position: { position: 1 as const, upcard: parseCard("AH"), hand: cards("JH 10D KC QC KH"), bids: [...passes(4), call("diamonds")] },
  options: { only: leads("JH 10D KC QC KH"), strength: "full" as const, reading },
  deals: 2400,
}));

/**
 * The published items of `reread` with bids read by holding, on the same
 * seeds and deals: what that reading alone moved. Both lists were run with
 * engine lab-1; benchmarks.json, worked.json and defence.json have since been
 * run again with lab-2, which reads bids by holding and the dealer's discard.
 */
export const rereadNow: BatchItem[] = reread.filter((i) => !/^q\d/.test(i.id)).map((i) => ({ ...i, id: i.id.replace("--cutoffs", "--holding"), title: i.title.replace("read by strength alone", "read by holding"), options: { ...i.options, reading: "holding" as const } }));

/**
 * Where two runs disagreed by more than their errors should allow: passing
 * with both bowers in first seat (ahead on lighter playouts, level at full
 * strength), and the donation with the ace and nine, each on a third seed.
 */
export const settle: BatchItem[] = [
  ...questionsFullMore.filter((i) => i.id.startsWith("q09")).map((i) => ({ ...i, id: `${i.id}-more`, deals: 6000, seed: 20261223 })),
  ...toTheScore.filter((i) => i.id.startsWith("aware-safer-jd")).map((i) => ({ ...i, id: `${i.id}-third-seed`, deals: 10000, seed: 20261223 })),
];

/**
 * The hands the app's "Settle it" page answers (src/settle/): every figure
 * shown there comes from these runs, all made by one engine. The hands are
 * this project's own.
 */
export interface SettleHand {
  readonly id: string;
  readonly position: BatchItem["position"];
  readonly only: readonly Action[];
  /** The two options the question is about (first minus second, at every score). */
  readonly pair: readonly [Action, Action];
  /** Scores (ours first) to run with everyone playing to that score: donations turn on it. */
  readonly scores?: readonly (readonly [number, number])[];
}
const fromQuestion = (id: string, pair?: Question["pair"]): Omit<SettleHand, "id"> => {
  const q = question(id);
  return { position: q.position, only: q.only, pair: pair ?? q.pair };
};
export const SETTLE_HANDS: readonly SettleHand[] = [
  { id: "thin-order", position: { position: 1, upcard: parseCard("10S"), hand: cards("AS QS KH 9D 10C") }, only: [PASS, ORDER], pair: [ORDER, PASS] },
  { id: "bower-to-dealer", ...fromQuestion("q02") },
  { id: "bower-to-partner", ...fromQuestion("q03") },
  { id: "next", ...fromQuestion("q04") },
  { id: "thin-next", ...fromQuestion("q05") },
  { id: "bag", ...fromQuestion("q06") },
  { id: "cross", ...fromQuestion("q07") },
  { id: "second-alone", ...fromQuestion("q08") },
  { id: "first-alone", ...fromQuestion("q09") },
  { id: "dealer-alone", ...fromQuestion("q10") },
  { id: "third-order", ...fromQuestion("q11") },
  { id: "dealer-three", ...fromQuestion("q12") },
  { id: "lead-trump", ...fromQuestion("q13") },
  { id: "lead-turned-down", position: { position: 1, upcard: parseCard("JH"), hand: cards("AH AC KD 10D 9D"), bids: [...passes(6), call("spades")] }, only: leads("AH AC KD 10D 9D"), pair: [play("AC"), play("AH")] },
  { id: "donate", position: { position: 1, upcard: parseCard("JD"), hand: cards("10D 9S QS 9H 10C") }, only: [PASS, ORDER], pair: [ORDER, PASS], scores: [[9, 6], [9, 7], [8, 6], [7, 7], [0, 0]] },
  { id: "donate-stopper", position: { position: 1, upcard: parseCard("JD"), hand: cards("AD 10D 9S QH 10C") }, only: [PASS, ORDER], pair: [ORDER, PASS], scores: [[9, 6], [9, 7]] },
  { id: "donate-no-jack", position: { position: 1, upcard: parseCard("QD"), hand: cards("10D 9S QS 9H 10C") }, only: [PASS, ORDER], pair: [ORDER, PASS], scores: [[9, 6]] },
];
const settleTitle = (h: SettleHand) => `Settle it: ${h.id}`;
const SETTLE_SEED = 20261224;
/** Each on lighter playouts and 10,000 deals; again against Strong and Casual tables, and at full strength. */
export const settleIt: BatchItem[] = SETTLE_HANDS.flatMap((h): BatchItem[] => [
  { id: h.id, title: settleTitle(h), position: h.position, options: { only: h.only, strength: "fast" }, grid: h.pair, deals: 10000, seed: SETTLE_SEED },
  ...TABLES.slice(0, 2).map(([name, table]) => ({ id: `${h.id}--${name}`, title: `${settleTitle(h)} (${name} table)`, position: { ...h.position, table }, options: { only: h.only, strength: "fast" as const }, grid: h.pair, deals: 4000, seed: SETTLE_SEED + 1 })),
  { id: `${h.id}--full`, title: `${settleTitle(h)} (full-strength playouts)`, position: h.position, options: { only: h.only }, grid: h.pair, deals: 1200, seed: SETTLE_SEED + 2 },
  ...(h.scores ?? []).map((score) => ({ id: `${h.id}--at-${score.join("-")}`, title: `${settleTitle(h)} (${score.join("-")}, played to the score)`, position: { ...h.position, score }, options: { only: h.only, strength: "fast" as const, scoreAware: true }, grid: h.pair, deals: 6000, seed: SETTLE_SEED + 3 })),
]);

/** The close hands behind "When it changes" on the "Settle it" page, by the same engine as its figures. */
export const settleTurns: BatchItem[] = [
  ...(
    [
      ["third-trump", "AS QS 9S 9D 10C"],
      ["off-ace", "AS QS AH 9D 10C"],
    ] as const
  ).map(([name, hand]): BatchItem => ({ id: `thin-order--${name}`, title: `Settle it: thin-order (${name}: ${hand})`, position: { position: 1, upcard: parseCard("10S"), hand: cards(hand) }, options: { only: [PASS, ORDER], strength: "fast" }, grid: [ORDER, PASS], deals: 4000, seed: SETTLE_SEED + 4 })),
  ...questionVariants.filter((i) => !i.id.startsWith("q01")).map((i) => ({ ...i, seed: SETTLE_SEED + 4 })),
];

/**
 * Leading the suit the dealer turned down (scripts/lab/turnedDown.ts): S1 holds
 * two lone aces and no trump after S3 names spades, the ace of the
 * turned-down hearts against the ace of clubs. Chosen as a clear case, not an
 * average one; with the Q♥ turned down instead the gap is much smaller.
 */
const TURNED_DOWN_HAND = "AH AC KD 10D 9D";
const turnedDownSpot = (up: string) => ({ position: 1 as const, upcard: parseCard(up), hand: cards(TURNED_DOWN_HAND), bids: [...passes(6), call("spades")] });
const TURNED_DOWN_PAIR = [play("AH"), play("AC")] as const;
export const turnedDownLead: BatchItem[] = [
  { id: "turned-down-lead", title: `S3 named spades after the J♥ was turned down; S1 leads from ${TURNED_DOWN_HAND}`, position: turnedDownSpot("JH"), options: { only: leads(TURNED_DOWN_HAND), strength: "fast" }, grid: TURNED_DOWN_PAIR, deals: 10000, seed: 20261225 },
  ...TABLES.slice(0, 2).map(([name, table]): BatchItem => ({ id: `turned-down-lead--${name}`, title: `The same (${name} table)`, position: { ...turnedDownSpot("JH"), table }, options: { only: leads(TURNED_DOWN_HAND), strength: "fast" }, grid: TURNED_DOWN_PAIR, deals: 4000, seed: 20261226 })),
  { id: "turned-down-lead--full", title: "The same (full-strength playouts)", position: turnedDownSpot("JH"), options: { only: leads(TURNED_DOWN_HAND) }, grid: TURNED_DOWN_PAIR, deals: 1200, seed: 20261227 },
  { id: "turned-down-lead--queen", title: "The same hand with the Q♥ turned down", position: turnedDownSpot("QH"), options: { only: leads(TURNED_DOWN_HAND), strength: "fast" }, grid: TURNED_DOWN_PAIR, deals: 10000, seed: 20261228 },
];
