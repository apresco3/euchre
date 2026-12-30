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
  | { readonly kind: "board"; readonly title: string; readonly text: string; readonly trump?: Suit; readonly jacks?: 0 | 1 | 2; readonly lit?: readonly string[]; readonly tap?: Asked & { readonly card: string; /** The same card of any suit will do. */ readonly anySuit?: true; /** The right card is a jack, and goes to where this many have moved. */ readonly jacks?: 1 | 2 }; /** Said once the lit jack has moved to where `jacks` has it. It waits where it was until the player sets it off. */ readonly moved?: string }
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
/** A hand to be asked about, after the card that was turned up if there is one. */
const holding = (hand: string, up?: string, was = "Turned up"): Shown[] => [...(up ? [{ card: c(up), caption: was, mark: true }] : []), ...cards(hand).map((card) => ({ card }))];

export const COURSE: readonly Lesson[] = [
  {
    name: "1. Base Gameplay",
    about: "Fundamentals of Gameplay",
    done: "Nice!",
    minutes: 5,
    steps: [
      { kind: "tell", title: "Welcome to euchre", parts: ["Euchre is a 4 person card game, popular in the Midwest.", [{ card: c("JS") }, { card: c("JC") }, { card: c("AS") }], "It's said to come from German immigrants who played a version called Juckerspiel (“Yooker”), which went on to become the euchre we know today."], button: "Let's Go" },
      { kind: "seats", title: "You have a partner", text: "You are partners with the person across from you. The people on either side of you are the opposing team. The first team to 10 points wins." },
      { kind: "board", title: "The cards", text: "Euchre uses only 24 cards, in 4 suits: spades, clubs, hearts and diamonds. For now, no suit is better than another.", lit: [] },
      { kind: "board", title: "The cards", text: "In every suit, the 9 is the lowest and the Ace is the highest. Tap one of the highest cards.", tap: { card: "AH", anySuit: true, right: "Yes! The Ace is the highest.", wrong: "Not that one. The highest is the Ace, the card with an A on it." } },
      {
        kind: "table",
        title: "Your first trick",
        plain: true,
        deal: FIRST,
        moves: [
          { do: play("KH"), first: "Each player is dealt five cards. The player on the dealer's left, Seat 1 (S1), plays first.", say: "Let's say they play the King of hearts." },
          { do: play("10H"), say: "If you have that same suit in your hand, you must play it. Tap your heart.", not: { else: "Hearts were played first, and you have one. Tap the 10 of hearts." } },
          { do: play("QH"), say: "S3 has to play a heart too." },
          { do: play("AH"), say: "And your partner, S4.", then: "Your partner's Ace is the highest, so your team wins this go-around. Each go-around is called a “trick”." },
          { do: play("9D"), say: "Whoever wins a trick starts the next one, with any card of their choosing. Partner starts." },
          { do: play("QD"), say: "S1 plays a diamond." },
          { do: play("KD"), say: "Your turn. Diamonds this time.", not: { else: "Partner started with a diamond, so play a diamond." } },
          { do: play("AD"), say: "S3 goes last.", then: "S3 had the highest card, so they win this trick. Now S3 starts." },
          { do: play("KS"), say: "S3 starts with the King of spades." },
          { do: play("9S"), say: "Partner plays a spade." },
          { do: play("10S"), say: "So does S1." },
          { do: play("AS"), say: "You have two spades, the Queen and the Ace. Which one wins?", not: { QS: "The Queen is lower than S3's King. You have something better.", else: "You have to play a spade. Which of your two wins?" }, then: "Yes! The Ace beats the King. You won the trick." },
        ],
      },
      { kind: "tell", title: "But what if you can't?", parts: ["What if you don't have the suit that was played first?", "Then you can play anything! And one suit is special.", { point: "Every hand, one suit is picked to be trump. Trump beats every other suit." }] },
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
        title: "Trumping In",
        deal: TRUMPED,
        moves: [
          { do: play("10S"), first: "Hearts are trump. S4 dealt, so Partner is S1 and goes first.", say: "Partner starts with a spade." },
          { do: play("AS"), say: "S2 plays the Ace of spades. That's hard to beat." },
          { do: play("9H"), say: "You don't have a spade, so you can play anything. What wins this?", not: { else: "That would lose to the Ace. You have one trump. Which card is it?" } },
          { do: play("QS"), say: "S4 has to play a spade.", then: "Even your lowest trump beats an off-suit Ace! You win the trick." },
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
          { do: play("10H"), say: "You have no clubs and two trump cards. Which trump card should you play?", not: { JH: "That would win, but it's your best card. Can you win with a smaller one?", else: "That would lose to the Ace. Win it with a trump." }, then: "Perfect. Nobody plays after you, so any trump wins. Save the highest one for later." },
        ],
      },
      { kind: "choose", title: "Quick check", text: "Let’s say that diamonds are trump. Which is the highest card?", cards: ["AD", "JH", "JD"], answer: 2, right: "Yes, the Jack of diamonds, also known as the Right Bower.", wrong: "When a suit is trump, its Jack goes to the top." },
      { kind: "choose", title: "Quick check", text: "Diamonds are still trump. What is second highest?", cards: ["JH", "AD", "JC"], answer: 0, right: "Yes! The other red Jack, also known as the Left Bower.", wrong: "It's the other Jack of the same color. Diamonds are red." },
      { kind: "choose", title: "Quick check", text: "Someone starts with a club. What can you play?", shown: [{ card: c("QC"), caption: "Played first", mark: true }, { card: c("9C"), caption: "Yours" }, { card: c("AH"), caption: "Yours" }], words: ["Only the 9 of clubs", "Either one"], answer: 0, right: "Correct. If you have the suit that was placed first, you have to play it.", wrong: "You have a club, so you have to play it." },
    ],
  },
  {
    name: "2. Introducing Trump",
    about: "Scoring",
    done: "Great job!",
    minutes: 5,
    steps: [
      { kind: "tell", title: "Scoring", parts: ["At the beginning of each hand each player gets the opportunity to choose which suit will be trump.", "The team that chooses trump needs at least 3 out of the 5 tricks in order to score a point.", { point: "If they don’t win the majority, then they are “euchred” and the other team scores 2 points. If a team calls trump and gets all 5 tricks then they also score 2 points." }] },
      { kind: "tell", title: "Getting Euchred", parts: ["If your team picks trump and gets fewer than 3 tricks, you've been euchred.", { point: "Then the other team gets 2 points." }, "A good rule of thumb is to call trump when you think you can get at least 2 tricks, and you should rely on your partner for the 3rd."] },
      { kind: "choose", title: "Quick check", text: "Your team picked trump and only got 2 tricks. What happens?", words: ["You get 1 point", "The opponents get 2 points", "Nobody scores"], answer: 1, right: "Right. You were euchred, so they get 2.", wrong: "You needed 3 tricks, so you were euchred. Who scores then?" },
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
  // Every answer from here on is one the simulations are clear about: the best by more than their error, over 700 deals or more of each hand.
  {
    name: "3. Calling Trump",
    about: "Calling vs Passing",
    minutes: 3,
    done: "You know when to call it!",
    steps: [
      { kind: "tell", title: "When to call", parts: ["Your team needs 3 tricks, and Partner can usually get one. So look for 2 in your own hand.", { point: "Say yes with 3 trump, or with the right bower and one more trump." }, "An Ace of another suit makes it even better."] },
      { kind: "choose", title: "You're the dealer", text: "Everyone passed. What do you do?", shown: holding("KH 9H AS QC 9D", "10H"), words: ["Pick it up", "Pass"], answer: 0, right: "Yes! That makes 3 trump, and you have an Ace too.", wrong: "Count your hearts with the 10. That's 3 trump, and you have an Ace." },
      { kind: "choose", title: "You're the dealer", text: "Everyone passed again. What about this one?", shown: holding("9H KS 10S JC 9D", "QH"), words: ["Pick it up", "Pass"], answer: 1, right: "Right. Only 2 small trump and no Ace. Let it go.", wrong: "That's only 2 small trump, and no Ace. You'd get euchred most of the time." },
      { kind: "tell", title: "Who gets the card?", parts: ["When anyone says yes, the dealer takes the turned-up card.", { point: "If Partner deals, that helps your team. If an opponent deals, it helps them." }, "So you can be braver when Partner deals, and pickier when they do."] },
      { kind: "choose", title: "Partner deals", text: "S1 passed. What do you say?", shown: holding("JD KD AC 9C QS", "10D"), words: ["Yes, pick it up", "Pass"], answer: 0, right: "Yes! You have the right bower, the King and an Ace, and Partner gets a trump too.", wrong: "You have the right bower and the King, and Partner gets one more trump. That's plenty." },
      { kind: "choose", title: "An opponent deals", text: "S4 dealt, and you go first. What do you say?", shown: holding("AS 10S KH QD 9C", "JS"), words: ["Yes, pick it up", "Pass"], answer: 1, right: "Right. You'd be handing S4 the right bower.", wrong: "Think about who gets that Jack. S4 would have the right bower." },
      { kind: "tell", title: "The second time around", parts: ["If everyone passes, you can name any other suit. The same rule works.", { point: "If an opponent turned a card down, look at the other suit of the same color." }, "They probably don't have the Jacks of that color, or they would have picked it up."] },
      { kind: "choose", title: "Name a suit", text: "S4 dealt and turned down the 9 of hearts. You go first. What do you say?", shown: holding("JD AD 10D KS 9C", "9H", "Turned down"), words: ["Diamonds", "Spades", "Pass"], answer: 0, right: "Yes! 3 diamonds with the right bower, and it's the same color they turned down.", wrong: "Which suit do you have 3 of? One of them is the right bower." },
      { kind: "choose", title: "Name a suit", text: "S4 dealt and turned down the Ace of hearts. You go first. What do you say?", shown: holding("9C 10S KD QC 9S", "AH", "Turned down"), words: ["Spades", "Clubs", "Pass"], answer: 2, right: "Right. There's nothing here to win 3 tricks with. It's fine to pass.", wrong: "You'd have 2 small trump and no Ace. That gets euchred most of the time." },
    ],
  },
  {
    name: "4. Discards",
    about: "when you deal and pick it up",
    minutes: 2,
    done: "Your hand is in good shape!",
    steps: [
      { kind: "tell", title: "Six cards, keep five", parts: ["When the dealer picks up the card, they throw one away.", { point: "Keep your trump. Keep your Aces." }, "Then try to get rid of a suit completely. When someone starts with it, you can trump it."] },
      { kind: "choose", title: "Throw one away", text: "Hearts are trump. Tap the card to throw away.", cards: ["9H", "JH", "AH", "AS", "KS", "10C"], answer: 5, right: "Yes! It was your only club. Now you can trump clubs.", wrong: "Keep your trump and your Ace. Which card is all alone in its suit?" },
      { kind: "choose", title: "Throw one away", text: "Diamonds are trump. Two cards are alone in their suit. Which one goes?", cards: ["9D", "KD", "AH", "QC", "10C", "JS"], answer: 5, right: "Right. The Ace can win a trick, so the Jack goes.", wrong: "Keep your trump and your Ace. Which other card is alone in its suit?" },
      { kind: "choose", title: "Throw one away", text: "Spades are trump. This one is harder. Which card goes?", cards: ["10S", "JS", "KS", "QD", "9D", "KH"], answer: 5, right: "Yes! It's high, but it's your only heart. Without it you can trump hearts.", wrong: "A King alone doesn't win much. Is there a suit you could get rid of completely?" },
      { kind: "choose", title: "Throw one away", text: "Hearts are trump. Last one.", cards: ["KH", "JH", "9H", "AC", "9C", "10S"], answer: 5, right: "Right. Your only spade goes, and you keep the Ace of clubs.", wrong: "The 9 is lower, but you'd still have a club left. Which suit can you get rid of completely?" },
    ],
  },
  {
    name: "5. What to Lead",
    about: "starting a trick, and helping Partner",
    minutes: 3,
    done: "You know where to start!",
    steps: [
      { kind: "tell", title: "If you called trump", parts: ["Starting with trump makes everyone else use theirs up. Then your other cards are safer.", { point: "With the right bower, play it first. Nothing can beat it." }] },
      { kind: "choose", title: "You called hearts", text: "You go first. Which card do you play?", cards: ["JH", "AH", "10H", "AC", "9C"], answer: 0, right: "Yes! It wins for sure, and everyone has to play a trump if they have one.", wrong: "You have the best card in the game. Use it to pull out their trump." },
      { kind: "tell", title: "If you called with only the left bower", parts: ["The right bower can still beat your left bower. So don't start with it.", { point: "Start with a smaller trump. It can pull out the right bower and leave yours the highest." }] },
      { kind: "choose", title: "You called hearts", text: "Which of these do you play first?", cards: ["JD", "QH", "10C"], answer: 1, right: "Right. If the right bower comes out, your left bower is now the highest.", wrong: "Start with a trump, but save the left bower while the right one is still out there." },
      { kind: "tell", title: "If Partner called trump", parts: ["Partner has good trump. Help pull out everyone else's.", { point: "If you have a bower, start with it. Even the left one!" }] },
      { kind: "tell", title: "If they called trump", parts: ["Don't start with trump. That only helps them.", { point: "Start with an Ace of another suit. It wins if nobody can trump it." }] },
      { kind: "choose", title: "S4 called hearts", text: "You go first. Which card do you play?", cards: ["AS", "KH", "10C", "QC", "9D"], answer: 0, right: "Yes! An Ace is your best chance to win a trick.", wrong: "They called hearts, so leave hearts alone. Which other card is the highest of its suit?" },
      { kind: "tell", title: "When Partner is winning", parts: ["You're a team. If Partner is winning the trick, you don't have to.", { point: "Don't trump Partner's Ace. Save your trump for later." }] },
      { kind: "choose", title: "Partner is winning", text: "Hearts are trump. You go last, and you have no clubs. Which card do you play?", shown: [{ card: c("10C"), caption: "S1" }, { card: c("AC"), caption: "Partner", mark: true }, { card: c("9C"), caption: "S3" }], cards: ["9H", "AS", "9D"], answer: 2, right: "Right. Partner has it, so throw away your lowest card.", wrong: "Partner's Ace is already winning. Throw away a card you don't need." },
    ],
  },
  {
    name: "6. Going Alone",
    about: "4 points on your own",
    minutes: 2,
    done: "That's the whole course. Go win some!",
    steps: [
      { kind: "tell", title: "Going alone", parts: ["When you call trump, you can say you're going alone. Partner puts their cards down and sits out.", { point: "Win all 5 tricks alone and you get 4 points, instead of 2." }, "If you win 3 or 4, it's still just 1 point."] },
      { kind: "tell", title: "When to do it", parts: ["Go alone when you hardly need Partner: high trump, and no weak cards or just one.", { point: "If you'd probably win 3 anyway, going alone risks very little." }, "With two weak cards, keep Partner. They might cover one."] },
      { kind: "choose", title: "Alone or not?", text: "Hearts are trump. This is your hand.", shown: holding("JH JD AH KH AC"), words: ["Go alone", "Keep Partner"], answer: 0, right: "Yes! The 4 highest trump and an Ace. Nobody can beat this.", wrong: "Look again: the 4 highest trump and an Ace. What could you lose?" },
      { kind: "choose", title: "Alone or not?", text: "Hearts are trump, and you go first.", shown: holding("JH JD AH 10C 9C"), words: ["Go alone", "Keep Partner"], answer: 1, right: "Right. You have 3 sure tricks, but those clubs won't win. Partner might help.", wrong: "3 great trump, but how would a 10 and a 9 of clubs win? You'd need Partner's help." },
      { kind: "choose", title: "Alone or not?", text: "You're the dealer, and you'll throw away the 10 of spades.", shown: holding("JH JD AH KC 10S", "9H"), words: ["Go alone", "Keep Partner"], answer: 0, right: "Yes! 4 trump, and only the King of clubs to worry about.", wrong: "With the 9 you have 4 trump, and the 3 highest. Only one card could lose." },
      { kind: "choose", title: "Alone or not?", text: "You're the dealer, and you'll throw away the 10 of spades.", shown: holding("JH AH AC QC 10S", "9H"), words: ["Go alone", "Keep Partner"], answer: 0, right: "Yes, it's worth a try. You nearly always get at least 1 point, and often all 4.", wrong: "It's close to sure that you win 3 tricks here. So why not try for all 5?" },
      { kind: "choose", title: "Alone or not?", text: "You're the dealer, and you'd pick up the 9.", shown: holding("JH QH KC 9D 10S", "9H"), words: ["Go alone", "Keep Partner"], answer: 1, right: "Right. It's good enough to call, but you need Partner for this one.", wrong: "You have one sure trick, and the rest could lose. Call it, but keep Partner." },
    ],
  },
];

/**
 * "When to call", at the top of Level up: what makes a call, by who picks up the card, and next. The same hand is asked
 * about twice, with Partner dealing and with an opponent. Every answer is the best by three times its error or more, over
 * 1,000 deals of each hand at 0-0 with Expert bots around the table.
 */
export const CALLING: Lesson = {
  name: "When to call",
  // (Its box on the list has the name alone.)
  about: "",
  minutes: 3,
  done: "You know when to call it!",
  steps: [
    { kind: "tell", title: "A good hand to call", parts: ["Your team needs 3 tricks. Partner can usually get one, so look for 2 in your own hand.", { point: "Call with 3 trump, or with the right bower and 1 more." }, [{ card: c("JH"), caption: "Right bower", mark: true }, { card: c("10H"), caption: "1 more" }], "But it depends on who picks up the card."] },
    { kind: "tell", title: "Who picks it up?", parts: ["The dealer gets the card, and it's a trump.", { point: "You or Partner deals: it helps your team, so call." }, { point: "An opponent deals: it helps them. Wait for 3 trump, with the right bower or an Ace." }] },
    { kind: "choose", title: "You deal", text: "Everyone passed. What do you do?", shown: holding("JH KS QD 10C 9C", "10H"), words: ["Pick it up", "Pass"], answer: 0, right: "Yes! You have the right bower, and the 10 makes 1 more.", wrong: "You get to keep that 10. With it, you'd have the right bower and 1 more." },
    { kind: "choose", title: "Partner deals", text: "The first player passed. It's your turn.", shown: holding("JH 9H KS QD 10C", "10H"), words: ["Tell Partner to pick it up", "Pass"], answer: 0, right: "Yes! The right bower and 1 more, and Partner gets a trump too.", wrong: "You have the right bower and 1 more, and the 10 would go to Partner." },
    { kind: "choose", title: "An opponent deals", text: "The very same cards, and you go first. But now an opponent would get the 10.", shown: holding("JH 9H KS QD 10C", "10H"), words: ["Tell them to pick it up", "Pass"], answer: 1, right: "Right. The 10 would help them, and you only have 2 trump.", wrong: "Now the 10 goes to the other team. You'd want 3 trump of your own." },
    { kind: "choose", title: "An opponent deals", text: "You go first. What about this hand?", shown: holding("KC QC 9C AH 10D", "10C"), words: ["Tell them to pick it up", "Pass"], answer: 0, right: "Yes! 3 trump and an Ace is enough, even though they get the 10.", wrong: "Count your clubs. That's 3 trump, and you have an Ace too." },
    { kind: "tell", title: "If everyone passes", parts: ["The card is turned down, and you can name another suit. The best one is often “next”.", { point: "Next is the other suit of the same color." }, [{ card: c("9H"), caption: "Turned down", dim: true }, { card: c("JD"), caption: "Next: diamonds", mark: true }], "They turned down a heart, so they probably have no red Jack. Partner might!"] },
    { kind: "tell", title: "When to call next", parts: ["You go first, and an opponent turned the card down.", { point: "Call next with its Jack and 1 more. Often any 2 of it and an Ace will do." }, "Just the Jack alone isn't enough."] },
    { kind: "choose", title: "Call next?", text: "An opponent turned down the 9 of hearts. You go first.", shown: holding("JD 10D KC 9C QS", "9H", "Turned down"), words: ["Diamonds", "Clubs", "Pass"], answer: 0, right: "Yes! Diamonds are next, and you have the Jack and 1 more.", wrong: "Which suit is the same color as hearts? You have its Jack." },
    { kind: "choose", title: "Call next?", text: "An opponent turned down the 9 of hearts. You go first.", shown: holding("JD KC 10C QS 9S", "9H", "Turned down"), words: ["Diamonds", "Clubs", "Pass"], answer: 2, right: "Right. The Jack is all alone, and there's no Ace to help.", wrong: "You have no suit with enough in it. The Jack alone won't get 3 tricks." },
    { kind: "choose", title: "Call next?", text: "An opponent turned down the 10 of clubs. You go first.", shown: holding("KS 10S AH QD 9D", "10C", "Turned down"), words: ["Spades", "Diamonds", "Pass"], answer: 0, right: "Yes! Spades are next. 2 spades and an Ace are enough here.", wrong: "Clubs are black, so which suit is next? You have 2 of them, and an Ace." },
    { kind: "tell", title: "If Partner turned it down", parts: ["Then it's the other way around. Partner probably has nothing in that color.", { point: "Look at the other color instead." }] },
    { kind: "choose", title: "Partner turned it down", text: "Partner turned down the 9 of hearts. The first player passed again. It's your turn.", shown: holding("KS 10S 9S KD AC", "9H", "Turned down"), words: ["Spades", "Diamonds", "Pass"], answer: 0, right: "Yes! Partner didn't like red, and you have 3 spades and an Ace.", wrong: "Partner didn't like red. What do you have 3 of?" },
    { kind: "tell", title: "To remember", parts: [{ point: "You or Partner deals: 3 trump, or the right bower and 1 more." }, { point: "An opponent deals: 3 trump, with the right bower or an Ace." }, { point: "They turned it down: try next." }] },
  ],
};
