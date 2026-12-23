import { type Card, type Suit, RANKS, SUITS, cardEquals, parseCard, sameColorSuit } from "../engine/cards";
import { type Action, type HandState, type Seat, dealHand, nextSeat } from "../engine/hand";
import type { Part, Shown } from "./lesson";

/**
 * Learning to play, from the very first card: what the lessons say and ask, step by step. Something is to be
 * done on nearly every screen. How it is shown is in learn.ts; every hand here is a real one, checked move by
 * move against the rules (course.test.ts). Cards are written as in parseCard: "10H", "JS".
 */

/** Something to answer: said again, with a pointer, until it is right. */
interface Asked {
  readonly right: string;
  readonly wrong: string;
}

export type Step =
  /** Lines and cards, and the button to go on. */
  | { readonly kind: "tell"; readonly title: string; readonly parts: readonly (Part | Small)[]; readonly button?: string }
  /** The four chairs and who plays with whom. */
  | { readonly kind: "seats"; readonly title: string; readonly text: string }
  /**
   * All 24 cards, a suit to a row, nine to ace. With `trump`, its row is lit; `jacks` is how many of the two have
   * moved to the top of it. `tap`: the card that is asked for.
   */
  | { readonly kind: "board"; readonly title: string; readonly text: string; readonly trump?: Suit; readonly jacks?: 0 | 1 | 2; readonly lit?: readonly string[]; readonly tap?: Asked & { readonly card: string; /** The right card is a jack, and goes to where this many have moved. */ readonly jacks?: 1 | 2 }; /** Said once the lit jack has moved to where `jacks` has it. It waits where it was until the player sets it off. */ readonly moved?: string }
  /** A question with cards or words to choose from; `answer` is the place of the right one. */
  | { readonly kind: "choose"; readonly title: string; readonly text: string; /** What the question is about, to be looked at. */ readonly shown?: readonly Shown[]; readonly cards?: readonly string[]; readonly words?: readonly string[]; readonly answer: number; readonly right: string; readonly wrong: string }
  /** Cards played on the table, some of them yours. */
  | { readonly kind: "table"; readonly title: string; readonly deal: Deal; readonly moves: readonly Move[]; /** Before trump has been told of: nothing on the table says what it is. */ readonly plain?: boolean };

/** Everyone's five cards, the card turned up, and who deals. Seats: you, Left, Partner, Right. */
export interface Deal {
  readonly dealer: Seat;
  readonly hands: readonly [string, string, string, string];
  readonly up: string;
  /** Moves made before anything is shown. */
  readonly before?: readonly Action[];
}

/** A row of cards that matter less than the ones above them. */
export interface Small {
  readonly small: readonly Shown[];
}

export interface Move {
  readonly do: Action;
  /** Said before the move, with a button to go on to it. The first move at a table always waits for one. */
  readonly first?: string;
  /** Said as somebody else does it, or asked for when it is yours. */
  readonly say?: string;
  /** When it is yours and something else is tapped: by card or bid, or for anything ("else"). */
  readonly not?: Readonly<Record<string, string>>;
  /** Said once the move is made, with Next to go on: at the end of a trick, or where there is something to see. */
  readonly then?: string;
}

export const cards = (text: string): Card[] => text.split(" ").map(parseCard);

/** The hand of a deal as it was dealt, by putting the pack in the order that deals it. */
export function dealt({ dealer, hands, up, before = [] }: Deal): { readonly start: HandState; readonly before: readonly Action[] } {
  const held = hands.map(cards);
  const upcard = parseCard(up);
  const rest = SUITS.flatMap((suit) => RANKS.map((rank): Card => ({ suit, rank }))).filter((c) => !cardEquals(c, upcard) && !held.some((h) => h.some((x) => cardEquals(x, c))));
  const deck: Card[] = [];
  let seat = nextSeat(dealer);
  for (let i = 0; i < 4; i++, seat = nextSeat(seat)) deck.push(...held[seat]!);
  return { start: dealHand([...deck, upcard, ...rest], dealer), before };
}

/** The rows of the board: nine to ace, and trump with its jacks where they have moved to. */
export function boardRows(trump?: Suit, jacks: 0 | 1 | 2 = 0): { readonly suit: Suit; readonly cards: readonly Card[] }[] {
  // (The two black suits together and the two red, so that a jack has not far to go.)
  const order: readonly Suit[] = ["spades", "clubs", "hearts", "diamonds"];
  return order.map((suit) => {
    let row = RANKS.map((rank): Card => ({ suit, rank }));
    if (trump === suit) {
      if (jacks > 0) row = [...row.filter((c) => c.rank !== "J"), ...(jacks > 1 ? [{ suit: sameColorSuit(suit), rank: "J" } as Card] : []), { suit, rank: "J" }];
    } else if (trump && jacks > 1 && suit === sameColorSuit(trump)) row = row.filter((c) => c.rank !== "J");
    return { suit, cards: row };
  });
}

const play = (card: string): Action => ({ type: "play", card: parseCard(card) });
const pass: Action = { type: "pass" };

/** Three tricks before there is any word of trump. (Clubs are trump to the rules, and nobody plays one.) */
const FIRST: Deal = {
  dealer: 2,
  hands: ["10H KD QS AS 9C", "QH AD KS JC KC", "AH 9D 9S JS AC", "KH QD 10S 10C QC"],
  up: "JH",
  before: [pass, pass, pass, pass, { type: "callTrump", suit: "clubs", alone: false }],
};

/** Hearts are trump: the nine of them against the ace of spades. */
const TRUMPED: Deal = {
  dealer: 1,
  hands: ["9H 10D QD KC 9C", "QS 9S KD JC 10C", "10S KS AD JS AH", "AS JD 9D AC QC"],
  up: "10H",
  before: [pass, pass, pass, { type: "orderUp", alone: false }, { type: "discard", card: parseCard("9S") }],
};

/** Hearts are trump, and you play last. */
const LAST: Deal = {
  dealer: 0,
  hands: ["10H JH 9D QD 9S", "AC 10S KD JS 9H", "KC AD QS JD 10D", "QC AS KS QH AH"],
  up: "KH",
  before: [{ type: "pass" }, { type: "pass" }, { type: "orderUp", alone: false }, { type: "discard", card: parseCard("KH") }],
};

/** Your first whole hand. */
const HAND: Deal = { dealer: 0, hands: ["JC QD 10D AH 10C", "KD AC 9S KH JH", "9D AD 9H 10H KS", "AS JS KC QS JD"], up: "9C" };

export interface Lesson {
  readonly name: string;
  /** What it is about, under its name on the list. */
  readonly about: string;
  readonly minutes: number;
  /** Said when it is done. */
  readonly done: string;
  readonly steps: readonly Step[];
}

const c = (text: string) => parseCard(text);

export const COURSE: readonly Lesson[] = [
  {
    name: "1. The basics",
    about: "cards, tricks and trump",
    done: "Nice! Next, scoring and picking trump.",
    minutes: 5,
    steps: [
      { kind: "tell", title: "Welcome to euchre", parts: ["Euchre is a 4 person card game, popular in the Midwest.", [{ card: c("JS") }, { card: c("JC") }, { card: c("AS") }], "It's said to come from German immigrants who played a version called Juckerspiel (“Yooker”), which became the euchre we know today."], button: "Let's go" },
      { kind: "seats", title: "You have a partner", text: "The person across from you is on your team. The first team to 10 points wins." },
      { kind: "board", title: "The cards", text: "Euchre uses only 24 cards: the 9 up to the Ace, in four suits.", lit: [] },
      { kind: "board", title: "The cards", text: "The 9 is the lowest and the Ace is the highest. Tap the highest heart.", tap: { card: "AH", right: "Yes! The Ace is the highest.", wrong: "Not that one. Hearts have red hearts on them, and the highest is the A." } },
      {
        kind: "table",
        title: "Your first trick",
        plain: true,
        deal: FIRST,
        moves: [
          { do: play("KH"), first: "Each player is dealt 5 cards. The player on the dealer's left is S1, and goes first.", say: "Let's say they play the King of hearts." },
          { do: play("10H"), say: "You must play that same suit if you have it. Tap your heart.", not: { else: "Hearts were played first, and you have one. Tap the 10 of hearts." } },
          { do: play("QH"), say: "S3 has to play a heart too." },
          { do: play("AH"), say: "And Partner.", then: "Your partner's Ace is the highest, so your team wins. Each go-around is called a “trick”." },
          { do: play("9D"), say: "Whoever wins a trick starts the next one, with any card. Partner starts." },
          { do: play("QD"), say: "S1 plays a diamond." },
          { do: play("KD"), say: "Your turn. Diamonds this time.", not: { else: "Partner started with a diamond, so play a diamond." } },
          { do: play("AD"), say: "S3 goes last.", then: "S3 had the Ace, so they win this one. Now S3 starts." },
          { do: play("KS"), say: "S3 starts with the King of spades." },
          { do: play("9S"), say: "Partner plays a spade." },
          { do: play("10S"), say: "So does S1." },
          { do: play("AS"), say: "You have two spades, the Queen and the Ace. Which one wins?", not: { QS: "The Queen is lower than S3's King. You have something better.", else: "You have to play a spade. Which of your two wins?" }, then: "Yes! The Ace beats the King. You won the trick." },
        ],
      },
      { kind: "tell", title: "But what if you can't?", parts: ["What if you don't have the suit that was played first?", "Then you can play anything. And one suit is special.", { point: "Every hand, one suit is picked to be trump. Trump beats every other suit." }] },
      { kind: "board", title: "Trump", text: "Let's say spades are trump. Now even the lowest spade beats every heart, club and diamond.", trump: "spades" },
      { kind: "choose", title: "Trump", text: "Spades are trump. Which card wins?", cards: ["AH", "9S"], answer: 1, right: "Right! The 9 of spades is trump, so it beats the Ace of hearts.", wrong: "The Ace is high, but spades are trump. Any spade beats it." },
      { kind: "board", title: "The Jacks move", text: "Here's the catch. The Jack of trump beats even the Ace.", trump: "spades", jacks: 1, lit: ["JS"], moved: "Now it's the highest card in the game. It's called the right bower, or the right for short." },
      { kind: "board", title: "The Jacks move", text: "The other Jack of the same color becomes the second highest card in the game.", trump: "spades", jacks: 2, lit: ["JC"], moved: "It's called the left bower, or the left for short. It's a spade now, not a club." },
      { kind: "tell", title: "The top three", parts: ["So when spades are trump, these become the three highest cards in the game.", [{ card: c("JS"), caption: "Highest", mark: true }, { card: c("JC"), caption: "Second" }, { card: c("AS"), caption: "Third" }], "Followed by the King, Queen, 10 and 9 of spades.", { small: [{ card: c("KS") }, { card: c("QS") }, { card: c("10S") }, { card: c("9S") }] }] },
      { kind: "board", title: "Your turn", text: "Now hearts are trump. Tap the highest card in the whole game.", trump: "hearts", tap: { card: "JH", jacks: 1, right: "Yes! The Jack of hearts is the right bower.", wrong: "Not quite. Remember which card jumps to the top when its suit is trump." } },
      { kind: "board", title: "Your turn", text: "And the second highest?", trump: "hearts", jacks: 1, tap: { card: "JD", jacks: 2, right: "Yes! The Jack of diamonds, because it's the other red Jack.", wrong: "Think of the other Jack that is the same color as hearts." } },
      { kind: "board", title: "Hearts are trump", text: "So the order is: Jack of hearts, Jack of diamonds, Ace, King, Queen, 10, 9.", trump: "hearts", jacks: 2, lit: ["JH", "JD"] },
      {
        kind: "table",
        title: "Trumping in",
        deal: TRUMPED,
        moves: [
          { do: play("10S"), first: "Hearts are trump. S4 dealt, so Partner is S1 and goes first.", say: "Partner starts with a spade." },
          { do: play("AS"), say: "S2 plays the Ace of spades. That's hard to beat." },
          { do: play("9H"), say: "You don't have a spade, so you can play anything. What wins this?", not: { else: "That would lose to the Ace. You have one trump. Which card is it?" } },
          { do: play("QS"), say: "S4 has to play a spade.", then: "Even your lowest trump beats an Ace! You win the trick." },
        ],
      },
      {
        kind: "table",
        title: "Which trump?",
        deal: LAST,
        moves: [
          { do: play("AC"), first: "Hearts are trump again. You dealt, so S1 is on your left and goes first.", say: "S1 starts with the Ace of clubs." },
          { do: play("KC"), say: "Partner has to play a club." },
          { do: play("QC"), say: "S3 too. You're last." },
          { do: play("10H"), say: "You have no clubs, but you have two trump. Which one should you play?", not: { JH: "That would win, but it's your best card. Can you win with a smaller one?", else: "That would lose to the Ace. Win it with a trump." }, then: "Perfect. Nobody plays after you, so any trump wins. Save your best one for later." },
        ],
      },
      { kind: "choose", title: "Quick check", text: "Diamonds are trump. What is the highest card?", cards: ["AD", "JH", "JD"], answer: 2, right: "Yes, the Jack of diamonds: the right bower.", wrong: "When a suit is trump, its Jack goes to the top." },
      { kind: "choose", title: "Quick check", text: "Diamonds are still trump. What is second highest?", cards: ["JH", "AD", "JC"], answer: 0, right: "Yes! The other red Jack: the left bower.", wrong: "It's the other Jack of the same color. Diamonds are red." },
      { kind: "choose", title: "Quick check", text: "Someone starts with a club. What can you play?", shown: [{ card: c("QC"), caption: "Played first", mark: true }, { card: c("9C"), caption: "Yours" }, { card: c("AH"), caption: "Yours" }], words: ["Only the 9 of clubs", "Either one"], answer: 0, right: "Right. If you have the suit, you have to play it.", wrong: "You have a club, so you have to play it." },
    ],
  },
  {
    name: "2. Your first hand",
    about: "scoring, picking trump, and a whole hand",
    done: "You're ready to play!",
    minutes: 5,
    steps: [
      { kind: "tell", title: "Winning a hand", parts: ["Everyone has 5 cards, so there are 5 tricks in a hand.", "One team picks trump. That team needs at least 3 of the 5.", { point: "3 or 4 tricks is 1 point. All 5 is 2 points." }] },
      { kind: "tell", title: "Getting euchred", parts: ["If your team picks trump and gets fewer than 3 tricks, you've been euchred.", { point: "Then the other team gets 2 points." }, "So only pick trump when you think you can get 3."] },
      { kind: "choose", title: "Quick check", text: "Your team picked trump and got 2 tricks. What happens?", words: ["You get 1 point", "They get 2 points", "Nobody scores"], answer: 1, right: "Right. You were euchred, so they get 2.", wrong: "You needed 3 tricks, so you were euchred. Who scores then?" },
      { kind: "tell", title: "How trump is picked", parts: ["After the deal, one card is turned face up. Its suit could be trump.", [{ card: c("9C"), caption: "Turned up", mark: true }], "One at a time, each player says pass, or says yes to that suit. The player left of the dealer goes first.", "On a yes, the dealer takes that card and throws one away."] },
      { kind: "tell", title: "If everyone passes", parts: ["If all four pass, the card is turned down.", "Everyone gets one more chance, to name a different suit.", { point: "If it gets all the way back to the dealer, the dealer has to pick." }] },
      { kind: "tell", title: "When to say yes", parts: ["A good rule to start with: say yes if you'd have 3 trump, or the right bower and one more.", [{ card: c("JC"), caption: "Right bower" }, { card: c("10C") }, { card: c("9C"), caption: "Turned up" }], "An Ace of another suit helps too.", "Now let's play a whole hand."], button: "Deal the cards" },
      {
        kind: "table",
        title: "Your first hand",
        deal: HAND,
        moves: [
          { do: pass, first: "You're the dealer, and the 9 of clubs is turned up. S1 goes first.", say: "S1 passes." },
          { do: pass, say: "Partner passes." },
          { do: pass, say: "S3 passes. It's up to you." },
          { do: { type: "orderUp", alone: false }, say: "You have the Jack and 10 of clubs. With the 9 that makes 3 trump, and one is the right bower. What do you say?", not: { else: "You could, but this is a good hand: 3 trump with the right bower, and an Ace. Pick it up." } },
          { do: { type: "discard", card: c("10D") }, say: "You took the 9, so you have 6 cards. Throw one away: tap your lowest diamond.", not: { else: "Keep your trump and your Ace. The 10 of diamonds is the card that helps you least." } },
          { do: play("9S"), say: "S1 starts with a spade." },
          { do: play("KS"), say: "Partner plays the King." },
          { do: play("AS"), say: "S3 plays the Ace." },
          { do: play("9C"), say: "You have no spades, and you're last. How do you win this cheaply?", not: { else: "Win it with a trump, and use the lowest one that works: the 9 of clubs." }, then: "That's 1 trick. You need 3." },
          { do: play("JC"), say: "You start this one. Lead your right bower: nothing can beat it, and everyone has to play a trump if they have one.", not: { else: "That would work sometimes, but start with the Jack of clubs. It pulls out their trump." } },
          { do: play("AC"), say: "S1 had to give up the Ace of clubs." },
          { do: play("9H"), say: "Partner has no trump, so any card will do." },
          { do: play("KC"), say: "S3 had to give up the King.", then: "That's 2 tricks, and two of their trump are gone." },
          { do: play("AH"), say: "Your Ace of hearts is the highest heart. Try it.", not: { else: "Your Ace of hearts could win a trick by itself. Try that." } },
          { do: play("KH"), say: "S1 plays a heart." },
          { do: play("10H"), say: "So does Partner." },
          { do: play("JS"), say: "S3 plays the Jack of spades!", then: "Ouch. The Jack of spades is the left bower, so it's a club today, and it's trump. It happens to everyone." },
          { do: play("QS"), say: "S3 won, so S3 starts with a spade." },
          { do: play("10C"), say: "No spades again. You know what to do.", not: { else: "You can win this one. You still have a trump." } },
          { do: play("KD"), say: "S1 has nothing that beats it." },
          { do: play("9D"), say: "Partner throws away a diamond.", then: "That's 3 tricks. You've made it! One card left each." },
          { do: play("QD"), say: "Play your last card." },
          { do: play("JH"), say: "S1 has no diamonds left." },
          { do: play("AD"), say: "Partner had the Ace of diamonds all along!" },
          { do: play("JD"), say: "S3 plays the last card.", then: "Partner wins it. Your team got 4 tricks, so you get 1 point." },
        ],
      },
      { kind: "choose", title: "Quick check", text: "Clubs are trump. Someone starts with a club, and you have the Jack of spades. Do you have to play it?", shown: [{ card: c("QC"), caption: "Played first", mark: true }, { card: c("JS"), caption: "Yours" }], words: ["Yes, it's a club now", "No, it's a spade"], answer: 0, right: "Right. The left bower counts as trump in every way.", wrong: "When clubs are trump, the Jack of spades is a club too." },
      { kind: "choose", title: "Quick check", text: "All four pass on the turned-up card, and again the next time around. What happens?", words: ["New cards are dealt", "The dealer has to pick"], answer: 1, right: "Right. The dealer is stuck with it.", wrong: "Somebody has to pick. It's whoever dealt." },
    ],
  },
];
