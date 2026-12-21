import type { Card } from "../engine/cards";
import { type Hud, el, miniCard } from "./hud";

/** How to play: the rules this table uses and the controls, on one sheet. Shown once to a new player. */

const SEEN_KEY = "euchre.seenHelp";

function markSeen(): void {
  try {
    localStorage.setItem(SEEN_KEY, "1");
  } catch {
    // Storage unavailable: the welcome may show again next time.
  }
}

function section(title: string, ...content: (string | Node)[]): HTMLElement {
  const node = el("section", "help-section");
  node.append(el("h3", "", title));
  for (const item of content) node.append(typeof item === "string" ? el("p", "", item) : item);
  return node;
}

function keys(...names: string[]): HTMLSpanElement {
  const span = el("span", "keys");
  // A dash between two keys ("1 – 5") is a range, not a key of its own.
  for (const name of names) span.append(name === "–" ? el("span", "keys-to", name) : el("kbd", "", name));
  return span;
}

function rows(className: string, items: readonly (readonly [string | Node, string])[]): HTMLDListElement {
  const list = el("dl", className);
  for (const [term, text] of items) {
    const dt = el("dt");
    dt.append(term);
    list.append(dt, el("dd", "", text));
  }
  return list;
}

const TRUMP_EXAMPLE: readonly Card[] = [
  { suit: "spades", rank: "J" },
  { suit: "clubs", rank: "J" },
  { suit: "spades", rank: "A" },
  { suit: "spades", rank: "K" },
  { suit: "spades", rank: "Q" },
  { suit: "spades", rank: "10" },
  { suit: "spades", rank: "9" },
];

function content(): HTMLDivElement {
  const order = el("div", "help-cards");
  order.setAttribute("role", "img");
  order.setAttribute("aria-label", "With spades as trump, highest first: jack of spades, jack of clubs, then ace, king, queen, ten and nine of spades");
  TRUMP_EXAMPLE.forEach((card, i) => {
    const mini = miniCard(card);
    mini.removeAttribute("aria-label");
    if (i < 2) {
      const slot = el("span", "help-bower");
      slot.append(mini, el("span", "", i === 0 ? "Right" : "Left"));
      order.append(slot);
    } else order.append(mini);
  });

  const scroll = el("div", "sheet-scroll");
  scroll.tabIndex = 0;
  scroll.setAttribute("aria-label", "Rules and controls");
  scroll.append(
    section(
      "The game",
      "You and your partner, who sits across the table, play against West and East. The deck is 24 cards, nine to ace, and everyone gets five. Each hand one team names trump and has to take at least three of the five tricks. First team to 10 points wins.",
    ),
    section(
      "Trump and the bowers",
      order,
      "With spades as trump: the jack of trump (the right bower) is the highest card, then the other jack of the same color (the left bower), then A, K, Q, 10, 9. The left bower is a trump in every way; it no longer belongs to the suit printed on it. In the other suits the ace is high.",
    ),
    section(
      "Bidding",
      "First round, starting left of the dealer: order the turned-up card to the dealer, which makes its suit trump (the dealer takes the card and discards one), or pass. If everyone passes, the card is turned down and each player may name any other suit.",
      "Stick the dealer: if that comes back around too, the dealer has to name trump.",
    ),
    section("Going alone", "Switch Go alone on as you bid and your partner sits the hand out. Take all five tricks alone for 4 points."),
    section("Play", "The player left of the dealer leads. Follow the suit that was led if you can; if you can't, play anything. The highest trump takes the trick, or with no trump in it the highest card of the suit led. The winner leads next."),
    section(
      "Scoring",
      rows("help-rows", [
        ["Makers take 3 or 4 tricks", "1"],
        ["Makers take all 5", "2"],
        ["All 5, alone", "4"],
        ["Euchre: makers take fewer than 3", "2 to the defenders"],
      ]),
    ),
    section(
      "Table talk",
      "Words euchre players use, and the review and the puzzles with them.",
      rows("help-rows help-terms", [
        ["First, second, third seat", "The player left of the dealer speaks first, the dealer's partner second, the player on the dealer's right third. The dealer speaks last"],
        ["Order up, pick up", "Making the turned-up card's suit trump. The dealer takes the card and discards one"],
        ["Turned down", "Everyone passed the turned-up card. Its suit can't be named in the second round"],
        ["Next", "The suit of the same color as the one turned down. A common call from first seat in the second round, since the dealer's side has just passed on that color"],
        ["Green", "The two suits of the other color from trump (or from the turned-down card). A green ace is an ace in one of them"],
        ["Lone hand, loner", "Going alone"],
        ["Euchred, set", "The makers took fewer than three tricks"],
        ["Void", "Holding no card of a suit, so you may trump it. The dealer's discard is the chance to make one"],
        ["Trump in, throw off", "Unable to follow suit, you play a trump to take the trick, or let it go with a card you don't need"],
        ["Boss", "The highest card still out in its suit: a king once the ace has gone"],
      ]),
    ),
    section(
      "Controls",
      rows("help-rows help-keys", [
        ["Click or tap", "Play a card, or pick your discard"],
        [keys("1", "–", "5"), "Play the card in that place, counting from the left"],
        [keys("P"), "Pass"],
        [keys("O"), "Order it up, or pick it up as dealer"],
        [keys("S", "H", "C", "D"), "Name spades, hearts, clubs or diamonds"],
        [keys("A"), "Go alone (press before you bid)"],
        [keys("L"), "Hold to see the last trick, or tap Last trick or a pile of won cards"],
        ["Ahead of your turn", "A card or key picked early waits and is played when your turn comes, if it is legal then. Pick the card again to take it back"],
        [keys("Esc"), "Close a dialog"],
      ]),
    ),
    section(
      "After the game",
      "Nothing is hinted while you play. When the game ends, Review game grades every bid, discard and play you made, and Watch replay shows the whole game again with all hands face up. In the review's Moves tab, You, Partner, West and East switch whose moves are listed, and the table turns so that you sit in that player's seat, their hand in front of you: the bots are graded the same way, on what each could see. With another player picked, Retry this move lets you play their mistakes from their chair too. Retry mistakes puts each of your inaccuracies, mistakes and blunders back on the table to play again, and tells you at once how the new move rates.",
      "The review deals the cards you couldn't see many different ways and plays every option you had to the end on each, with the same bots you sat with. The number beside an option is your team's average score for the hand over those deals; the grade is how far your move fell short of the best one. The result of the hand is never used, so a sound play that lost still grades well.",
      rows("help-rows help-keys", [
        [keys("←", "→"), "Review: previous or next move. Replay: one move back or forward"],
        [keys("↑", "↓"), "Previous or next hand"],
        [keys("M"), "Review: next inaccuracy, mistake or blunder"],
        [keys("H"), "Review: turn every hand face up, or back"],
        [keys("R"), "Review: retry your mistakes (in a retry: try again; B shows the best move, N goes to the next)"],
        [keys("Space"), "Replay: play or pause"],
        [keys("Esc"), "Close the review or the replay"],
      ]),
    ),
    section(
      "Rating and badges",
      "Every game you finish against the bots moves your game rating. It starts at 1000; a Casual table is rated 1000, Strong 1300 and Expert 1600, so beating stronger bots is worth more and losing to them costs less. The first ten games move it faster. A game on cards you have already seen (Play same cards, or the cards of a game someone shared) is not rated.",
      "Badges are earned at the table, in the review and in Practice. New ones come with the result of a game, or in a small notice after a review or a puzzle; nothing is shown during a hand. Stats has your rating, this week's goals and every badge: tap one to see what earns it.",
    ),
    section(
      "Practice",
      "Practice (the target in the menu, or in Settings on a phone) is a set of puzzles: one decision each, a bid, a discard, a lead or a card to follow with, where one move is clearly best and it is not the usual one. They were found in games between the bots and checked on hundreds of deals of the unseen cards. Mistakes and blunders from your own finished games are added as puzzles too. The Daily puzzle at the top of the Practice sheet is one puzzle a day, the same for everyone: it counts for your day streak whether you solve it or not, and the result is shared with a tap. Puzzle Rush, under it, is a run of puzzles for a score, the easy ones first: three misses end it, with a three-minute clock or, in Survival, none. A Rush doesn't change your puzzle rating.",
      "Make the move on the table as you would in the game; the box in the corner counts the tricks each side has taken (a puzzle from one of your own games shows the score it was played at). The first move is the one that counts: your rating goes up when it is the best one, by more on harder puzzles. A move that isn't the best is not called wrong: you are told how far short it falls and what to look at again. Stats shows how you are doing by kind of decision, and Reset practice progress on the Practice sheet starts the pack over.",
      rows("help-rows help-keys", [
        [keys("1", "–", "6"), "Play or discard the card in that place; the bid keys work as in the game"],
        [keys("R"), "Try the puzzle again"],
        [keys("B"), "Show the answer"],
        [keys("N"), "Next puzzle (skips one you haven't answered)"],
        [keys("Esc"), "Leave practice"],
      ]),
    ),
  );
  const body = el("div", "sheet help-sheet");
  body.append(scroll);
  return body;
}

/** The rules and controls; resolves when the sheet is closed. */
export async function openHelp(hud: Hud, welcome = false): Promise<void> {
  markSeen();
  const title = welcome ? "Welcome to Euchre Room" : "How to play";
  const button = { id: "done", label: welcome ? "Deal me in" : "Done", primary: true };
  await hud.showPanel(title, [content()], [button], { escapeId: "done", className: "sheet-panel" });
}
