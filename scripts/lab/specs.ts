import { type BatchItem, ORDER, ORDER_ALONE, PASS, call, cards, passes, play } from "./batch";
import { parseCard } from "../../src/engine/cards";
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
    deals: 2000,
  })),
  // B1: first to act in round 2 at 4–4 after the 10♥ was turned down.
  ...(["stick", "nostick"] as const).map((rule) => ({
    id: `b1-bid-${rule}`,
    title: `S1, round 2, 10♥ turned down, 4-4, holding JD 9D 9H KC 9C: name diamonds or pass (${rule === "stick" ? "stick the dealer" : "no stick the dealer"})`,
    position: { position: 1 as const, round: 2 as const, upcard: parseCard("10H"), hand: cards("JD 9D 9H KC 9C"), score: [4, 4] as const, stickTheDealer: rule === "stick" },
    options: { only: [PASS, call("diamonds"), call("clubs")] },
    grid: [call("diamonds"), PASS] as const,
    deals: 2000,
  })),
  {
    id: "b1-lead",
    title: "The same hand after naming diamonds: the opening lead",
    position: { position: 1 as const, upcard: parseCard("10H"), hand: cards("JD 9D 9H KC 9C"), bids: [...passes(4), call("diamonds")], score: [4, 4] as const },
    options: { only: leads("JD 9D 9H KC 9C") },
    deals: 2000,
  },
  // B2: the same hand with the J♥ turned down. Their dealer always picks up holding the right and one more trump,
  // so a dealer who turned the J♥ down holds no other heart: the third and fifth runs say so.
  ...(["stick", "nostick", "nostick-dealer-has-no-heart"] as const).map((rule) => ({
    id: `b2-bid-${rule}`,
    title: `S1, round 2, J♥ turned down, holding JD 9D 9H KC 9C: name diamonds or pass (${rule})`,
    position: { position: 1 as const, round: 2 as const, upcard: parseCard("JH"), hand: cards("JD 9D 9H KC 9C"), score: [4, 4] as const, stickTheDealer: rule === "stick", ...(rule.endsWith("heart") ? { voids: [null, null, null, ["hearts" as const]] } : {}) },
    options: { only: [PASS, call("diamonds"), call("clubs")] },
    grid: [call("diamonds"), PASS] as const,
    deals: 2000,
  })),
  ...(["", "-dealer-has-no-heart"] as const).map((rule) => ({
    id: `b2-lead${rule}`,
    title: `The same hand after naming diamonds with the J♥ turned down: the opening lead${rule ? " (the dealer holds no heart)" : ""}`,
    position: { position: 1 as const, upcard: parseCard("JH"), hand: cards("JD 9D 9H KC 9C"), bids: [...passes(4), call("diamonds")], score: [4, 4] as const, ...(rule ? { voids: [null, null, null, ["hearts" as const]] } : {}) },
    options: { only: leads("JD 9D 9H KC 9C") },
    deals: 2000,
  })),
  // C1: the dealer's partner with the 9♥ up.
  ...(["stick", "nostick"] as const).map((rule) => ({
    id: `c1-${rule}`,
    title: `S2, 9♥ up, holding 10H AS AD KD JD: order partner up or pass (${rule})`,
    position: { position: 2 as const, upcard: parseCard("9H"), hand: cards("10H AS AD KD JD"), stickTheDealer: rule === "stick" },
    options: { only: [PASS, ORDER, ORDER_ALONE] },
    grid: [ORDER, PASS] as const,
    deals: 2000,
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
    deals: 3000,
  })),
  ...(["AH", "AC"] as const).map((ace) => ({
    id: `g-${ace.toLowerCase()}-nostick`,
    title: `S2, A♠ up, holding JC 9S JH JD ${ace}: order partner up or pass (no stick the dealer)`,
    position: { position: 2 as const, upcard: parseCard("AS"), hand: cards(`JC 9S JH JD ${ace}`), score: [4, 7] as const, stickTheDealer: false },
    options: { only: [PASS, ORDER] },
    grid: [ORDER, PASS] as const,
    deals: 1600,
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
    deals: 2000,
  },
  {
    id: "h-s4-calls-hearts",
    title: "The same hand when everyone passes and the stuck dealer names hearts: the opening lead",
    position: { position: 1, upcard: parseCard("JS"), hand: cards("JH KH AS QD 9D"), bids: [...passes(7), call("hearts")] },
    options: { only: leads("JH KH AS QD 9D") },
    deals: 2000,
  },
  {
    id: "h-bid",
    title: "The same hand at its bid: name diamonds, name hearts, or pass",
    position: { position: 1, round: 2, upcard: parseCard("JS"), hand: cards("JH KH AS QD 9D") },
    options: { only: [PASS, call("diamonds"), call("hearts")] },
    grid: [call("diamonds"), PASS],
    deals: 2000,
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
      deals: rule === "stick" ? 3000 : 2000,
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
      deals: 1600,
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
    deals: 1600,
  })),
);
