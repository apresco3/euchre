import type { BotLevel } from "../ai/search";
import type { Card } from "../engine/cards";
import { type Hud, choosePanel, el, miniCard } from "./hud";

/**
 * How to play: the rules this table uses and the controls, on one sheet. A new player gets a welcome
 * first (openWelcome): one screen with the one odd rule and one question, and a link to this sheet.
 */

const SEEN_KEY = "euchre.seenHelp";

function markSeen(): void {
  try {
    localStorage.setItem(SEEN_KEY, "1");
  } catch {
    // Storage unavailable: the welcome may show again next time.
  }
}

declare const __ONLINE__: boolean;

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

/** The trump suit in order, the two bowers marked: the one rule of euchre that no other card game prepares you for. */
function bowerStrip(): HTMLDivElement {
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
  return order;
}

function content(lab: boolean): HTMLDivElement {
  const order = bowerStrip();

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
        ["S1, S2, S3, S4", "The same places in short, beside each name at the table: S1 sits left of the dealer and leads the first trick, S4 is the dealer (marked Dealer). They move with the deal"],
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
        ["Take back", "For about a second after you play a card, and only until the next player has played: tap the card again, or press Backspace. In games against the bots; Settings turns it off"],
        [keys("F"), "On cards you have played before (Play these cards): Same as last time takes the rest of the hand from that game, while your moves in it are the same and the bots are the same level; otherwise Finish this hand for me has an Expert bot play your seat. The cards go by, a line says how it came out, and Play it instead on that line takes it back for a few seconds. Pick a hand, or Play these cards from a later hand under a result, starts further in. A game with a skipped hand is practice: not in Stats, nothing counted, and the review marks those hands Skipped. Not offered while the game is shared live"],
        [keys("R"), "On cards you have played before: Redo this hand goes back to its deal, with the score as it was. Before your first move in a hand it is Redo last hand, which goes back one. Such a game is practice too"],
        [keys("Esc"), "Close a dialog"],
      ]),
    ),
    section(
      "Getting around",
      "On a phone, Menu in the top corner lists Home, the Daily puzzle, Practice, Puzzle Rush, the Hand lab, Settle it, Stats, How to play and Settings, each with where you stand in it; New game is last. On a wider screen the same places are buttons in the header, and a gold dot marks a day's puzzle you haven't played. They stay in reach when a game ends.",
      "Every sheet and every puzzle is left the same way: Close in its top right corner goes back to the table, and where it was opened from somewhere else (the Menu, the Practice sheet, a Rush's results), the way back there is in its top left. The gold button at the bottom right is always the way forward. Home leaves a game in progress as it is: Continue there picks it up at the same card.",
    ),
    section(
      "After the game",
      "Nothing is hinted while you play. When the game ends, Review game grades every bid, discard and play you made, and Watch replay shows the whole game again with all hands face up. In the review's Moves tab, You, Partner, West and East switch whose moves are listed, and the table turns so that you sit in that player's seat, their hand in front of you: the bots are graded the same way, on what each could see. With another player picked, Retry this move lets you play their mistakes from their chair too. Retry mistakes puts each of your inaccuracies, mistakes and blunders back on the table to play again, and tells you at once how the new move rates.",
      "The review deals the cards you couldn't see many different ways and plays every option you had to the end on each, with the same bots you sat with. The number beside an option is your team's average score for the hand over those deals; the grade is how far your move fell short of the best one. The result of the hand is never used, so a sound play that lost still grades well.",
      "Play it out from here puts a finished hand back to a moment of it, with the same cards in every hand, and lets you play on: from any step of the replay, from any of your own moves in the review, and with the move you have just tried in a retry. You play your seat; the other three are bots of the level the game was played at, each seeing only its own cards, and they answer the same moves the same way every time, so what changes comes from what you changed. Undo takes back your last move as often as you like, and Try another way starts again from the moment. At the end the hand is set beside what happened in the game and your earlier tries of the spot. In a game of your own, Carry on the game then keeps that hand and deals the next one, so you can play the rest of the game from there (and skip hands you know): that game is practice. Otherwise a playout counts for nothing and is kept nowhere: not for your rating, your history, your badges or your streak. One playout is one way the cards could fall, not the grade: where the review has expected points for your move they are shown beside the result, and they are the measure. Today's deal can be played out once you have finished the day's four hands.",
      rows("help-rows help-keys", [
        [keys("←", "→"), "Review: previous or next move. Replay: one move back or forward"],
        [keys("↑", "↓"), "Previous or next hand"],
        [keys("M"), "Review: next inaccuracy, mistake or blunder"],
        [keys("H"), "Review: turn every hand face up, or back"],
        [keys("R"), "Review: retry your mistakes (in a retry: try again; B shows the best move, N goes to the next)"],
        [keys("P"), "Review and replay: play it out from here (in a playout: U or Backspace takes back your last move, R starts over, Esc goes back)"],
        [keys("Space"), "Replay: play or pause"],
        [keys("Esc"), "Close the review or the replay"],
      ]),
    ),
    ...(__ONLINE__
      ? [
          section(
            "At a friends' table",
            "Everyone can chat: in the lobby, during the game with the Chat button, and after it. Everyone sitting there reads it, your opponents too, and nobody watching does. Under Players in the chat you can mute someone, and the host can remove them for good; a bot then takes their seat.",
          ),
          section(
            "Share live",
            "Online has a switch that gives you a link; whoever has it can watch your game, and a label under the score says who is watching. You choose what they see. Your cards: your seat as you play, up to a minute behind if you like. Everyone's cards, one hand behind: all four hands face up, but only once a hand is over. Nothing about the hand being played leaves your browser, so nobody watching can tip a player off, however slow the hand is.",
            "At a friends' table only the host can show everyone's cards, and everybody sitting there is asked first. While it is on they see a label saying so, and any of them can stop it from there. Today's deal is never shown to people watching, and with everyone's cards neither is a game on cards you have played before.",
          ),
        ]
      : []),
    section(
      "Rating and badges",
      "Every game you finish against the bots moves your game rating. It starts at 1000; a Casual table is rated 1000, Strong 1300 and Expert 1600, so beating stronger bots is worth more and losing to them costs less. The first ten games move it faster. A game on cards you have already seen (Play these cards, after your own game or one someone shared) is not rated.",
      "Badges are earned at the table, in the review and in Practice. New ones come with the result of a game, or in a small notice after a review or a puzzle; nothing is shown during a hand. Stats has your game rating, this week's goals and every badge: tap one to see what earns it.",
    ),
    section(
      "Practice",
      "Practice (in the header, or in the Menu on a phone) is a set of puzzles: one decision each, a bid, a discard, a lead or a card to follow with, where one move is clearly best and it is not the usual one. They were found in games between the bots and checked on hundreds of deals of the unseen cards. Mistakes and blunders from your own finished games are added as puzzles too. The Daily puzzle (in the Menu, and at the top of the Practice sheet) is one puzzle a day, the same for everyone: it counts for your day streak whether you solve it or not, and the result is shared with a tap. Puzzle Rush, under it, is a run of puzzles for a score, the easy ones first: three misses end it, with a three-minute clock or, in Survival, none. A Rush doesn't change your puzzle rating. Lessons (on the home page, in the Menu and in Practice) are five short exercises in keeping track of the cards: you watch a hand a trick at a time, then answer from memory whether trump could still be out, which suits have gone around, what the highest card left is, or what became of the turned-up card. The Memory game asks all four about one hand.",
      "Make the move on the table as you would in the game; the box in the corner counts the tricks each side has taken (a puzzle from one of your own games shows the score it was played at). The first move is the one that counts: your puzzle rating goes up when it is the best one, by more on harder puzzles. A move that isn't the best is not called wrong: you are told how far short it falls and what to look at again. Stats shows how you are doing by kind of decision, and Reset practice progress on the Practice sheet starts the pack over.",
      rows("help-rows help-keys", [
        [keys("1", "–", "6"), "Play or discard the card in that place; the bid keys work as in the game"],
        [keys("R"), "Try the puzzle again"],
        [keys("B"), "Show the answer"],
        [keys("N"), "Next puzzle (skips one you haven't answered)"],
        [keys("Esc"), "Leave practice"],
      ]),
    ),
  );
  const labText =
    "The Hand lab (in the Menu, and the flask in the header on a wider screen) answers \"what should I have done with that hand?\". Tap in your five cards, the turned-up card, your seat (S1 is first to act, S4 the dealer) and the score, and it plays every option out on thousands of deals of the cards you couldn't see: the points each scores on average, how often each wins the game from that score, and a grid of every score showing where the better choice changes. A few of the deals can be stepped through on the table with every hand face up. In the review, Open in the Hand lab brings a decision of yours over, with only what you could see. It is a study tool for hands that are over: it never opens on the hand you are playing. Settle it, in the Menu and linked from the lab, has the answers to hands players argue about, already worked out.";
  const labSection = section("Hand lab", labText);
  if (lab) {
    const open = el("button", "link-btn", "Open the Hand lab");
    open.type = "button";
    open.addEventListener("click", () => choosePanel(open, "lab"));
    labSection.append(open);
  }
  scroll.append(labSection);
  const body = el("div", "sheet help-sheet");
  body.append(scroll);
  return body;
}

/**
 * The rules and controls; resolves when the sheet is closed: "back" when it was left by its way back to
 * the sheet it was opened from (`backLabel` names that one).
 */
export async function openHelp(hud: Hud, from: { backLabel?: string; only?: boolean; lab?: boolean } = {}): Promise<"done" | "back" | "lab"> {
  markSeen();
  // Opened from the welcome, the only way on is back to its question.
  const picked = await hud.showPanel("How to play", [content(from.lab === true && !from.only)], [from.only ? { id: "back", label: `Back to ${from.backLabel ?? "the game"}`, primary: true } : { id: "done", label: "Done", primary: true }], {
    escapeId: from.only ? "back" : "done",
    ...(from.only ? {} : { closeId: "done" }),
    ...(from.backLabel && !from.only ? { backId: "back", backLabel: from.backLabel } : {}),
    className: "sheet-panel",
  });
  return picked === "back" ? "back" : picked === "lab" ? "lab" : "done";
}

/** What the welcome asks, and the table each answer sits you at. */
const WELCOME_LEVELS: readonly (readonly [BotLevel, string, string])[] = [
  ["casual", "New to it", "Casual bots: they play by feel"],
  ["strong", "I play", "Strong bots: sound club players"],
  ["expert", "I play a lot", "Expert bots: they count every card"],
];

/**
 * The first screen a new player sees: what this is, the bowers, and one question that picks the bots to
 * start against. Resolves with the level chosen; the cards are dealt when it does. The full rules are a
 * link away, in How to play, and come back here.
 */
export async function openWelcome(hud: Hud): Promise<BotLevel> {
  markSeen();
  for (;;) {
    const body = el("div", "welcome");
    const strip = el("div", "welcome-bowers");
    strip.append(bowerStrip(), el("p", "welcome-note", "Spades are trump here. The jack of trump is the highest card; the other jack of its color is next, and counts as a trump."));
    const ask = el("div", "welcome-ask");
    ask.setAttribute("role", "group");
    const question = el("h3", "welcome-question", "How well do you know euchre?");
    question.id = "welcome-question";
    ask.setAttribute("aria-labelledby", question.id);
    ask.append(question);
    // (A page of its own; coming back from it, the home page is up.)
    const never = el("a", "btn secondary welcome-choice");
    never.href = "/learn";
    never.append(el("span", "welcome-choice-name", "I've never played"), el("span", "welcome-choice-table", "Short lessons: learn it by playing"));
    ask.append(never);
    for (const [level, name, table] of WELCOME_LEVELS) {
      const b = el("button", "btn secondary welcome-choice");
      b.type = "button";
      b.append(el("span", "welcome-choice-name", name), el("span", "welcome-choice-table", table));
      b.addEventListener("click", () => choosePanel(b, level));
      ask.append(b);
    }
    const foot = el("p", "welcome-foot", "Your answer picks the bots, and deals. Settings changes them at any time. ");
    const rules = el("button", "link-btn", "Read the rules first");
    rules.type = "button";
    rules.addEventListener("click", () => choosePanel(rules, "rules"));
    const links = el("div", "welcome-links");
    links.append(rules);
    body.append(el("p", "welcome-intro", "Four-player euchre against bots. Each move is marked once you make it, with a full review after."), strip, ask, foot, links);
    const picked = await hud.showPanel("Welcome to Euchre Room", [body], [], { className: "welcome-panel" });
    if (picked === "casual" || picked === "strong" || picked === "expert") return picked;
    await openHelp(hud, { backLabel: "the welcome", only: true });
  }
}
