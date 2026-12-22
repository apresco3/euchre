import { type Draft, type DraftCall, emptyDraft, parseLabText } from "../ui/labModel";
import figures from "./figures.json";
import type { SettleAnswer, SettleFigures } from "./types";

/**
 * Hands and rules euchre players argue about, and what the simulations say. The words are written by
 * hand and the figures come from figures.json (settleModel.test.ts checks that the two fit together).
 * Your score is always written first.
 */
export const FIGURES = figures as unknown as Readonly<Record<string, SettleFigures>>;

function draft(text: string, call: DraftCall | null = null): Draft {
  return { ...emptyDraft(), ...parseLabText(text).found, seed: 2026, call };
}

export const ANSWERS: readonly SettleAnswer[] = [
  {
    kind: "hand", id: "thin-order", group: "Ordering up",
    question: "Order on two trump from first seat?",
    draft: draft("AS QS KH 9D 10C, 10S up, S1, 0-0"),
    answer: "Pass.", sure: "clear",
    why: "You'd be giving the dealer a trump, and two trump with no side ace rarely make three tricks.",
    turns: ["A third trump makes it about even.", "A side ace isn't enough."],
  },
  {
    kind: "hand", id: "bower-to-dealer", group: "Ordering up",
    question: "Order the right bower into the other team's hand?",
    draft: draft("KS QS 10S AH 9D, JS up, S1, 0-0"),
    answer: "Pass.", sure: "lean",
    why: "They only get the bower if you let them have it, or if they pick it up themselves.",
    turns: ["With a second side ace, order it.", "When they have 9, order it.", "Without the ace, passing is clearly better."],
    see: "bower-to-partner",
  },
  {
    kind: "hand", id: "bower-to-partner", group: "Ordering up",
    question: "Order the right bower to your partner on two small trump?",
    draft: draft("9S 10S AH 9D 10C, JS up, S2, 0-0"),
    answer: "It depends on your partner.", sure: "close",
    why: "Pass if your partner always picks up with the right and one more trump: they'll take it anyway, and they can still go alone. Order if they sometimes turn it down. Our Expert bots do that too often, which is why ordering looks better below.",
    turns: ["With only one trump, or without the ace, pass.", "When they're close to winning and you're behind, pass."],
    see: "bower-to-dealer",
  },
  {
    kind: "hand", id: "third-order", group: "Ordering up",
    question: "Order from third seat on three small trump and an ace?",
    draft: draft("10S QS KS AH 9D, 9S up, S3, 0-0"),
    answer: "Either is fine.", sure: "close",
    why: "This is the break-even hand for third seat.",
    turns: ["With two trump, pass.", "When they have 9, order."],
  },
  {
    kind: "hand", id: "dealer-three", group: "Ordering up",
    question: "Pick it up as dealer on three small trump and nothing else?",
    draft: draft("10S QS 9H 10D 9C, 9S up, S4, 0-0"),
    answer: "Pick it up.", sure: "clear",
    why: "You're euchred about half the time, but turning it down is worse: they usually call, and usually make it.",
    turns: ["With only two trump and no ace, turn it down.", "Two trump and an ace is a coin toss."],
  },
  {
    kind: "hand", id: "next", group: "Round 2",
    question: "Call next from first seat on the jack and one more?",
    draft: draft("JD 10D AC 9S 10S, 9H turned down, S1, 0-0"),
    answer: "Yes, call diamonds.", sure: "clear",
    why: "The dealer's team just turned down red, so the strong red cards are more likely to be your partner's.",
    turns: ["Even with ace, king and nine of spades instead, diamonds is still right."],
    see: "thin-next",
  },
  {
    kind: "hand", id: "thin-next", group: "Round 2",
    question: "Call next on just two small trump?",
    draft: draft("9D 10D KC QS 9S, JH turned down, S1, 0-0"),
    answer: "Call it.", sure: "clear",
    why: "Both choices lose points on average, and this one loses less. If you pass, they usually name their own suit and make it.",
    turns: ["Against casual players it's about even.", "With only one trump, pass.", "At 8–8 or 9–8, pass: a euchre would lose the game."],
    see: "next",
  },
  {
    kind: "hand", id: "bag", group: "Round 2",
    question: "Pass a big hand to trap the dealer?",
    draft: draft("JD JH AD KC 9S, 9H turned down, S1, 0-0"),
    answer: "No, call it.", sure: "clear",
    why: "With the top three trump you can't be euchred. A sure point beats hoping they walk into it.",
    turns: ["Don't go alone: your two losing cards never swept."],
  },
  {
    kind: "hand", id: "cross", group: "Round 2",
    question: "Dealer's partner in round 2: next, or cross to the other color?",
    draft: draft("KS 10S KD 10D AC, 9H turned down, S2, 0-0"),
    answer: "Cross to spades.", sure: "lean",
    why: "First seat has just passed on next, and next is usually the other team's best suit, not yours.",
    turns: ["Without the ace, passing is about as good.", "With a third spade it's clear."],
  },
  {
    kind: "hand", id: "second-alone", group: "Going alone",
    question: "Go alone on three trump, an ace and a loser?",
    draft: draft("JS AS 9S AH 10D, QS up, S2, 0-0"),
    answer: "No, take your partner.", sure: "clear",
    why: "One losing card ends a lone hand, and your partner can often cover it. You take all five with a partner about 4 times in 10, and alone less than 1 time in 10.",
    turns: ["Swap the losing card for a second ace, or for a fourth trump, and going alone is right."],
  },
  {
    kind: "hand", id: "first-alone", group: "Going alone",
    question: "Both bowers, king and an ace: alone from first seat?",
    draft: draft("JS JC KS AH 9D, 9S up, S1, 0-0"),
    answer: "It's close, and alone is better against most players.", sure: "close",
    why: "Lead your three trump, then the ace. You take all five about 1 time in 6, when nobody saves a diamond. That's about even with taking your partner against experts, and a little better against everyone else. The figures below are too low for going alone, because our bots don't play it this way yet.",
    turns: ["With a second ace, or a fourth trump, it's clearly alone."],
    see: "dealer-alone",
  },
  {
    kind: "hand", id: "dealer-alone", group: "Going alone",
    question: "The same hand as dealer: alone?",
    draft: draft("JS JC KS AH 9D, 9S up, S4, 0-0"),
    answer: "Yes, go alone.", sure: "clear",
    why: "You pick up a fourth trump and throw away your only losing card.",
    turns: ["With three trump after picking up, take your partner."],
    see: "first-alone",
  },
  {
    kind: "hand", id: "lead-trump", group: "Leading",
    question: "Your partner ordered from third seat. Lead your trump?",
    draft: draft("QS AH KH 10D 9C, 9S up, S1, 0-0", { by: 3, suit: "up", alone: false }),
    answer: "Yes, lead the queen of spades.", sure: "lean",
    why: "It pulls the dealer's trump while your partner still has the high ones.",
    turns: ["Once you have 9, leading the ace is just as good.", "The edge is smaller against casual players."],
  },
  {
    kind: "hand", id: "donate", group: "Donating",
    question: "Donate a junk hand at 9–6 with a jack up?",
    draft: draft("10D 9S QS 9H 10C, JD up, S1, 9-6"),
    answer: "Yes, order it up.", sure: "clear",
    why: "You'll almost certainly be euchred and lose 2 points. But if you pass, they go alone and win the game about 1 time in 4.",
    turns: ["Also right at 9–7 and 8–6.", "Wrong at 7–7, and early in a game."],
    see: "donate-stopper",
  },
  {
    kind: "hand", id: "donate-stopper", group: "Donating",
    question: "Donate at 9–6 if you can stop a lone hand yourself?",
    draft: draft("AD 10D 9S QH 10C, JD up, S1, 9-6"),
    answer: "Yes, but it gains little.", sure: "lean",
    why: "The ace and another trump already stop most lone hands, so there's less left to stop.",
    turns: ["With just one small trump, it's worth far more."],
    see: "donate",
  },
  {
    kind: "hand", id: "donate-no-jack", group: "Donating",
    question: "Donate at 9–6 when it isn't a jack?",
    draft: draft("10D 9S QS 9H 10C, QD up, S1, 9-6"),
    answer: "Yes, but only with a hand this bad.", sure: "clear",
    why: "The dealer goes alone less often without a bower turned up, but often enough to matter here.",
    turns: ["With an average weak hand, it's close to even.", "With an ace, or anything you could call in round 2, pass."],
    see: "donate",
  },
  {
    kind: "rule", id: "rule-lead", group: "Leading",
    question: "Always lead trump when your partner called?",
    answer: "Often better, rarely worse.", sure: "lean",
    why: "It matters most when you also hold an ace: with their trump gone, your ace is more likely to win a trick.",
    turns: ["With one trump and no ace, it makes little difference."],
    hands: 2019, against: "than the best other lead",
    splits: [
      { label: "All hands", better: 46, same: 43, worse: 11 },
      { label: "Two or more trump and an ace", better: 76, same: 23, worse: 1 },
      { label: "One trump and an ace", better: 41, same: 44, worse: 15 },
      { label: "One trump, no ace", better: 32, same: 50, worse: 18 },
    ],
    see: "lead-trump",
  },
  {
    kind: "rule", id: "rule-next", group: "Round 2",
    question: "First seat with the jack of next: always call it?",
    answer: "Yes with another trump, not with the jack alone.", sure: "clear",
    why: "The jack and one more trump is enough most of the time. The jack alone is a coin toss, and without an ace it's usually wrong.",
    turns: ["If another suit is clearly stronger, call that instead."],
    hands: 1917, against: "than passing",
    splits: [
      { label: "The jack and two or more", better: 100, same: 0, worse: 0 },
      { label: "The jack, one more and an ace", better: 91, same: 0, worse: 9 },
      { label: "The jack and one more, no ace", better: 72, same: 1, worse: 27 },
      { label: "The jack alone", better: 46, same: 5, worse: 49 },
      { label: "The jack alone, no ace", better: 19, same: 19, worse: 62 },
    ],
    see: "next",
  },
  {
    kind: "rule", id: "rule-nine", group: "Playing the score",
    question: "They have 9. Call anything playable?",
    answer: "Only at 9–9.", sure: "clear",
    why: "At 9–9 a point for either team ends it, so a thin call beats letting them choose. When you're behind, being euchred ends the game just the same, and passing gives you more chances.",
    turns: ["This is about hands good players normally pass, not hopeless ones."],
    hands: 2722, against: "than passing",
    splits: [
      { label: "At 9–9", better: 60, same: 24, worse: 16 },
      { label: "At 8–9", better: 23, same: 6, worse: 71 },
      { label: "At 6–9", better: 10, same: 17, worse: 73 },
      { label: "At 3–9", better: 1, same: 76, worse: 23 },
    ],
  },
];

export const answerById = (id: string): SettleAnswer | undefined => ANSWERS.find((a) => a.id === id);
