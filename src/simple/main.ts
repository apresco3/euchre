import { BotClient } from "../ai/client";
import { heuristicAction } from "../ai/heuristic";
import { BOT_LEVELS } from "../ai/search";
import { type DecisionReview, decisionSeed } from "../analysis/analyze";
import { scoresBefore } from "../analysis/scoreScale";
import { type Card, type Suit, SUITS, cardEquals } from "../engine/cards";
import { type Action, type HandState, type Seat, actionEquals, applyAction, legalActions, teamOf } from "../engine/hand";
import { type MatchState, applyMatchAction, createMatch, nextHand } from "../engine/match";
import { actionChar } from "../engine/record";
import { replayHand } from "../engine/timeline";
import { observe } from "../engine/view";
import { botSeed } from "../game/botSeed";
import { askAlone, mistakeIn, offered, worstMistake } from "./mistake";
import { PUZZLES, mark, openPuzzle, puzzleAt } from "./puzzles";
import { LEVEL, Reviewer } from "./review";
import { GAME_KEY, HERE_KEY, KEPT_KEY, PUZZLE_KEY, packGame, read, unpackGame, write } from "./save";
import { type Button, type LookBack, type Table, type View, drawnTable, fit, showEnd, showStart } from "./screens";
import { ALONE_QUESTION, YOU, againText, bidText, calledText, capital, dealsText, finalText, playText, questionText, refusal, resultText, scoreText, seatName, sortHand, takesText } from "./words";
import { reason, why } from "./why";

/** The simple page: a game or a puzzle, one thing to do at a time. */

/** How long things stay up, in milliseconds: slow enough to follow without hurrying. */
const PACE = { bid: 1300, call: 2000, card: 1000, trick: 2300, earlier: 350, good: 1100 } as const;
/** A move is looked at as it is made. This long with nothing said, then "Checking your move", then the game goes on without a word (a bid takes longer to work out than a card). */
const CHECK = { quiet: 300, limit: 1500, bidLimit: 3000 } as const;
const BETTER_MOVE = "There was a better move.";
const GOOD_MOVE = "Good move";
/** How long to say that the hand is being looked back at before giving it up. */
const REVIEW_LIMIT = 15000;
/** A second tap this soon after a first is a nervous finger, not an answer to what has just come up. */
const DOUBLE_TAP = 450;

const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

let game: MatchState | null = unpackGame(read(GAME_KEY));
/** The puzzle that is up, by its place in PUZZLES. */
let puzzle = puzzleAt(read(PUZZLE_KEY));

/** Changes whenever the player goes somewhere else, so that what was still running there stops. */
let visit = 0;

/* ---------- Small helpers ---------- */

let lastTap = 0;
/** Wraps what a tap does so that a double tap counts once. */
const once =
  (act: () => void) =>
  (): void => {
    if (Date.now() - lastTap < DOUBLE_TAP) return;
    lastTap = Date.now();
    act();
  };
const press = (text: string, act: () => void, more: Partial<Button> = {}): Button => ({ text, press: once(act), ...more });

/** Says something to a screen reader. */
function say(text: string): void {
  const log = document.getElementById("said")!;
  const line = document.createElement("span");
  line.textContent = `${text} `;
  log.append(line);
  while (log.children.length > 8) log.firstChild!.remove();
}

let byKeyboard = false;
addEventListener("keydown", () => (byKeyboard = true), true);
addEventListener("pointerdown", () => (byKeyboard = false), true);
/** Someone playing from the keyboard goes straight to the first thing there is to choose. */
function focusFirst(): void {
  if (!byKeyboard) return;
  const page = document.getElementById("page")!;
  const first = page.querySelector<HTMLElement>(".buttons button:not(.quiet), .hand button:not([aria-disabled])") ?? page.querySelector<HTMLElement>("button.big");
  first?.focus();
}

/* ---------- The table that is played on ---------- */

/** The game's own table where the browser can show it; until that is known, nothing. */
let view: View | null = null;
/** Fetched while the start screen is up: it is most of what this page has to load. */
const viewReady: Promise<View> = import("./real")
  .then(({ RealTable }) => new RealTable(drawInstead))
  .catch(() => drawnTable)
  .then((ready) => (view = ready));

/** The real table is gone for good (the phone has taken its picture memory back): the drawn one takes over where things stand. */
function drawInstead(): void {
  view = drawnTable;
  if (!document.querySelector(".start, .end")) resume();
}

const showTable = (table: Table): void => view!.showTable(table, back);
const showLookBack = (look: LookBack): void => view!.showLookBack(look, back);

/* ---------- Bots ---------- */

let bots: BotClient | null = null;

async function botMove(state: HandState, seed: number): Promise<Action> {
  const view = observe(state, state.turn);
  try {
    bots ??= new BotClient();
    const answer = await Promise.race([bots.choose(view, { ...BOT_LEVELS[LEVEL], seed }), wait(8000).then(() => null)]);
    if (answer) return answer.action;
  } catch {
    // The plain rules below will do.
  }
  bots?.dispose();
  bots = null;
  return heuristicAction(view);
}

/* ---------- The table ---------- */

const tricksOf = (state: HandState): [number, number] => {
  const ours = state.tricks.filter((t) => t.winner !== null && teamOf(t.winner) === teamOf(YOU)).length;
  return [ours, state.tricks.length - ours];
};

/** Who has passed in the round of bidding that is on. */
function passedIn(state: HandState): Seat[] {
  if (state.phase !== "bid1" && state.phase !== "bid2") return [];
  const before = state.phase === "bid2" ? 4 : 0;
  return state.log.slice(before).filter((e) => e.action.type === "pass").map((e) => e.seat);
}

/** The table as it stands in `state`, with whatever is different at the moment in `more`. */
function tableOf(id: string, state: HandState, top: string, line: string, more: Partial<Table> = {}): Table {
  const [us, them] = tricksOf(state);
  const bidding = state.phase === "bid1" || state.phase === "bid2" || state.phase === "discard";
  return {
    id,
    state,
    top,
    called: state.trump ? { suit: state.trump, text: calledText(state) } : dealsText(state.dealer),
    tricks: state.trump ? `Tricks: You ${us}, Them ${them}` : "",
    line,
    turn: null,
    plays: state.trick?.plays ?? [],
    upcard: state.phase === "bid1" ? state.upcard : null,
    passed: passedIn(state),
    out: state.sittingOut,
    hand: sortHand(state.hands[YOU]!, state.trump),
    asking: bidding,
    ...more,
  };
}

/** Puts a question to the player and waits for the answer. `top` is the corner of the table; `line` replaces the usual question. */
function ask(id: string, state: HandState, top: string, now: number, alone: boolean, line = questionText(state)): Promise<Action> {
  return new Promise((answer) => {
    const put = (text: string, more: Partial<Table>) => {
      if (now !== visit) return;
      showTable(tableOf(id, state, top, text, { turn: YOU, ...more }));
      say(text);
      focusFirst();
    };
    if (state.phase === "play" || state.phase === "discard") {
      const type = state.phase;
      const tap = (card: Card) => {
        const no = refusal(state, card);
        if (no) put(no, { tap, dim });
        else once(() => answer({ type, card }))();
      };
      const dim = (card: Card) => refusal(state, card) !== null;
      return put(line, { tap, dim });
    }
    const call = (suit: Suit) => {
      const make = (lone: boolean) => answer(state.phase === "bid1" ? { type: "orderUp", alone: lone } : { type: "callTrump", suit, alone: lone });
      if (!alone || !askAlone(state, suit)) return make(false);
      put(ALONE_QUESTION, { buttons: [press("Yes, go alone", () => make(true)), press("No, play with Partner", () => make(false))] });
    };
    const pass = press("No, pass", () => answer({ type: "pass" }));
    const { suit } = state.upcard;
    if (state.phase === "bid1") return put(line, { buttons: [press(state.dealer === YOU ? "Yes, pick it up" : `Yes, ${suit}`, () => call(suit), { suit }), pass] });
    const suits = SUITS.filter((s) => s !== suit).map((s) => press(capital(s), () => call(s), { suit: s }));
    put(line, { buttons: state.dealer === YOU && state.rules.stickTheDealer ? suits : [...suits, pass] });
  });
}

/**
 * Plays a hand from wherever it is to its end: the game's own, or one tried again. `apply` makes a
 * move and gives the hand after it; it is not called again once the player has gone elsewhere.
 */
async function playHand(id: string, state: HandState, now: number, top: () => string, seed: (state: HandState) => number, apply: (action: Action) => HandState, deal: Deal): Promise<void> {
  while (state.phase !== "done") {
    const seat = state.turn;
    let action: Action;
    if (seat === YOU) {
      // With one thing that can be done there is nothing to say about doing it.
      const choice = legalActions(state).length > 1;
      if (choice) prepare(deal, state);
      for (;;) {
        action = await ask(id, state, top(), now, true);
        if (now !== visit) return;
        if (!choice || !(await goesBack(id, state, action, top(), now, deal))) break;
        if (now !== visit) return;
      }
    } else {
      showTable(tableOf(id, state, top(), waitingLine(state), { turn: seat }));
      [action] = await Promise.all([botMove(state, seed(state)), wait(state.phase === "play" ? PACE.card : PACE.bid)]);
    }
    if (now !== visit) return;
    const before = state;
    state = apply(action);
    // While the move before the player's is being shown, the look at what the player can do has already begun.
    if (state.phase !== "done" && state.turn === YOU && legalActions(state).length > 1) prepare(deal, state);
    await showMove(id, before, action, state, top());
    if (now !== visit) return;
  }
}

/* ---------- How a move was, as it is made ---------- */

/** The deal a hand is from, and the score it was dealt at: what a look at one of its moves goes by. */
interface Deal {
  readonly seed: number;
  readonly handNumber: number;
  readonly scores: readonly [number, number];
  /** The mistakes the player was shown and let stand, by the name of the move. */
  readonly kept: Set<string>;
}

/** A position's name: the deal and every move made in it so far. */
const place = (deal: Deal, state: HandState): string => `${deal.seed}:${deal.handNumber}:${state.log.map((e) => actionChar(e.action)).join("")}`;
const moveName = (deal: Deal, state: HandState, action: Action): string => `${place(deal, state)}>${actionChar(action)}`;
const question = (deal: Deal, before: HandState, chosen: Action) => ({ before, chosen, step: before.log.length, seed: decisionSeed(deal.seed, deal.handNumber, before.log.length), scores: deal.scores });
const lookAtMove = (deal: Deal, before: HandState, chosen: Action): Promise<DecisionReview | null> => reviewer.look(moveName(deal, before, chosen), question(deal, before, chosen), place(deal, before));

/** Sets the look at every move that can be made in `state` going, the likeliest first, before one is made. */
function prepare(deal: Deal, state: HandState): void {
  const likely = heuristicAction(observe(state, YOU));
  const moves = legalActions(state).filter((a) => offered(state, a));
  reviewer.prepare(
    place(deal, state),
    [likely, ...moves.filter((a) => !actionEquals(a, likely))].map((a) => ({ key: moveName(deal, state, a), question: question(deal, state, a) })),
  );
}

const dealOf = (match: MatchState, kept = new Set<string>()): Deal => ({ seed: match.seed, handNumber: match.handNumber, scores: scoresBefore(match, match.handNumber), kept });

/** The grades that are a good move; anything between these and a mistake has nothing said about it. */
const GOOD: readonly DecisionReview["grade"][] = ["great", "best", "good"];

/**
 * Says how the move just chosen was, before anyone else moves: nothing where that is not known in time, "Good move"
 * for a moment, or the better move and why, with the choice of taking the move back. True if it is taken back; the
 * move has not been made yet, so there is nothing to undo.
 */
async function goesBack(id: string, before: HandState, action: Action, top: string, now: number, deal: Deal): Promise<boolean> {
  const after = applyAction(before, action);
  // A card is shown played; a bid or a card thrown away shows in what is said next.
  const done = after.tricks.length > before.tricks.length ? after.tricks.at(-1)! : null;
  const put = (line: string, good = false) => {
    if (action.type !== "play") return showTable(tableOf(id, before, top, line, { good }));
    showTable(tableOf(id, after, top, line, { good, asking: false, ...(done ? { plays: done.plays, center: done } : {}) }));
  };
  const looking = lookAtMove(deal, before, action);
  // (A space, for the line to keep its room.)
  put("\u00a0");
  let review = await Promise.race([looking, wait(CHECK.quiet).then(() => undefined)]);
  if (now !== visit) return false;
  if (review === undefined) {
    put("Checking your move…");
    review = await Promise.race([looking, wait((before.phase === "bid1" || before.phase === "bid2" ? CHECK.bidLimit : CHECK.limit) - CHECK.quiet).then(() => null)]);
    if (now !== visit) return false;
  }
  if (!review || review.provisional) return false;
  const mistake = mistakeIn(review);
  if (!mistake) {
    if (!GOOD.includes(review.grade)) return false;
    put(GOOD_MOVE, true);
    say(GOOD_MOVE);
    await wait(PACE.good);
    return false;
  }
  // The game is only stopped for something that can be said plainly; "it did better when played out" is no reason to stop it.
  const because = reason(observe(before, YOU), mistake.chosen, mistake.better, mistake.values);
  if (!because) return false;
  const back = await new Promise<boolean>((choose) => {
    const buttons = [press("Go back", () => choose(true)), press("Keep going", () => choose(false), { quiet: true })];
    showLookBack({ id, state: before, top, title: BETTER_MOVE, moment: { heading: "", mistake, why: because, right: false }, buttons });
    say(`${BETTER_MOVE} ${because}`);
    focusFirst();
  });
  if (!back && now === visit) {
    deal.kept.add(moveName(deal, before, action));
    saveKept(deal);
  }
  return back;
}

/** The mistakes let stand in the hand being played, kept over a reload. */
function saveKept(deal: Deal): void {
  write(KEPT_KEY, JSON.stringify({ deal: `${deal.seed}:${deal.handNumber}`, kept: [...deal.kept] }));
}
function keptIn(match: MatchState): Set<string> {
  try {
    const saved = JSON.parse(read(KEPT_KEY) ?? "null") as { deal?: unknown; kept?: unknown } | null;
    if (saved?.deal === dealId(match) && Array.isArray(saved.kept)) return new Set(saved.kept.filter((k) => typeof k === "string"));
  } catch {
    // Then nothing was kept.
  }
  return new Set();
}

const waitingLine = (state: HandState): string => (state.phase === "discard" ? `${seatName(state.turn)} picks it up.` : `${seatName(state.turn)}'s turn.`);

/** Shows what a move did, for as long as it takes to see it. */
async function showMove(id: string, before: HandState, action: Action, after: HandState, top: string): Promise<void> {
  const seat = before.turn;
  if (action.type === "play") {
    if (seat !== YOU) say(playText({ seat, card: action.card }));
    if (after.tricks.length === before.tricks.length) {
      // The next to play is lit at once, and the loop goes on.
      return;
    }
    const done = after.tricks.at(-1)!;
    const line = takesText(done.winner!);
    // The trick count waits for the trick to be cleared away, but for the last, which is not followed by anything.
    showTable({ ...tableOf(id, after, top, line), plays: done.plays, center: done, taker: done.winner!, asking: false });
    say(line);
    return wait(PACE.trick);
  }
  if (action.type === "discard") return;
  const line = bidText(seat, action, before);
  if (seat === YOU && action.type === "pass") return;
  const sitsOut = after.sittingOut === YOU ? " You sit this one out." : "";
  const passed = action.type === "pass" ? [...passedIn(before), seat] : [];
  showTable({ ...tableOf(id, after, top, line + sitsOut), upcard: before.phase === "bid1" ? before.upcard : null, passed, plays: [], asking: true });
  say(line + sitsOut);
  return wait(action.type === "pass" ? PACE.bid - 300 : PACE.call + (sitsOut ? 1200 : 0));
}

/* ---------- The game ---------- */

const reviewer = new Reviewer();

function saveGame(): void {
  write(GAME_KEY, game && packGame(game));
}

/** Every move the player has made in this hand, by name, with the look at it: asked for now unless it has been already. */
function lookAt(match: MatchState): Promise<{ name: string; review: DecisionReview | null }[]> {
  const { hand, handNumber } = match;
  const states = replayHand(match, handNumber, hand);
  const deal = dealOf(match);
  return Promise.all(
    hand.log.flatMap(({ seat, action }, step) => (seat === YOU ? [lookAtMove(deal, states[step]!, action).then((review) => ({ name: moveName(deal, states[step]!, action), review }))] : [])),
  );
}

/** The deal a game is at, by name. */
const dealId = (match: MatchState): string => `${match.seed}:${match.handNumber}`;

/** Waits for the table to have loaded, saying so if it takes a moment. False if the player has gone elsewhere meanwhile. */
async function tableReady(now: number): Promise<boolean> {
  if (!view && !(await Promise.race([viewReady, wait(400).then(() => null)]))) {
    if (now !== visit) return false;
    showEnd("Getting the cards out.", [], back);
    fit();
    await viewReady;
  }
  return now === visit;
}

async function playGame(): Promise<void> {
  const now = go("game");
  if (!(await tableReady(now))) return;
  if (!game) {
    game = createMatch({ seed: crypto.getRandomValues(new Uint32Array(1))[0]! });
    saveGame();
  }
  if (game.hand.phase !== "done") {
    const deal = dealOf(game, keptIn(game));
    if (game.hand.log.length === 0) {
      const line = `New hand. ${dealsText(game.hand.dealer)}.`;
      showTable(tableOf(dealId(game), game.hand, scoreText(game.scores), line, { deal: true }));
      say(line);
      await wait(view!.dealTime);
    }
    const seed = (state: HandState) => botSeed(game!.seed, game!.handNumber, state.log.length);
    if (now !== visit) return;
    await playHand(
      dealId(game),
      game.hand,
      now,
      () => scoreText(game!.scores),
      seed,
      (action) => {
        game = applyMatchAction(game!, action);
        saveGame();
        return game.hand;
      },
      deal,
    );
    if (now !== visit) return;
  }
  await afterHand(now);
}

/** The screen after a hand of the game. */
async function afterHand(now: number): Promise<void> {
  const match = game!;
  const { hand } = match;
  const top = scoreText(match.scores);
  const title = resultText(hand.result!);
  const next = () => {
    reviewer.clear();
    if (match.winner !== null) return gameOver();
    game = nextHand(match);
    saveGame();
    void playGame();
  };
  const onwardText = match.winner === null ? "Next hand" : "See who won";
  const start = replayHand(match, match.handNumber, hand)[0]!;
  const satOut = hand.sittingOut === YOU;
  const put = (text: string, from: HandState | null, moment?: LookBack["moment"]) => {
    // With something to do differently, trying it is the thing to press; with nothing, going on is.
    const again = press("Try it again", () => from && void tryAgain(from), { waiting: !from, quiet: !moment });
    showLookBack({ id: dealId(match), state: hand, top, title, text, moment, buttons: [again, press(onwardText, next, { quiet: !!moment })] });
    focusFirst();
  };

  const looking = lookAt(match);
  // Usually it is all there already, the moves having been looked at as they were made.
  const ready = await Promise.race([looking, wait(150).then(() => null)]);
  if (now !== visit) return;
  say(title);
  if (!ready) {
    put("One moment, looking back at that hand.", null);
    say("One moment, looking back at that hand.");
  }
  const looked = ready ?? (await Promise.race([looking, wait(REVIEW_LIMIT).then(() => [{ name: "", review: null }])]));
  if (now !== visit) return;

  // What the player was shown as it happened, and let stand, is not gone over again.
  const kept = keptIn(match);
  const reviews = looked.map((l) => l.review);
  const mistake = worstMistake(looked.flatMap((l) => (l.review && !kept.has(l.name) ? [l.review] : [])));
  if (mistake) {
    const reasons = why(observe(mistake.before, YOU), mistake.chosen, mistake.better, mistake.values);
    // A bad call that came in would otherwise seem to be scolded for nothing.
    const cameIn = mistake.better.type === "pass" && hand.result?.kind === "played" && hand.result.scoringTeam === teamOf(YOU);
    const because = cameIn ? `It worked this time. But ${reasons.charAt(0).toLowerCase()}${reasons.slice(1)}` : reasons;
    put("", mistake.before, { heading: "One thing to do differently:", mistake, why: because, right: false });
    return say(`One thing to do differently. ${because}`);
  }
  // Where a move could not be looked at, nothing is claimed about it.
  const text = reviews.includes(null) || kept.size > 0 ? "" : satOut ? "You sat this one out." : "Nothing to change. Well played.";
  put(text, start);
  say(text);
}

/** Plays the finished hand of the game over from `from`, with the same cards. Nothing of it is kept, and the score stays as it is. */
async function tryAgain(from: HandState): Promise<void> {
  const now = ++visit;
  const match = game!;
  const seed = (state: HandState) => botSeed(match.seed, match.handNumber, state.log.length);
  let state = from;
  await playHand(dealId(match), from, now, () => "Second try", seed, (action) => (state = applyAction(state, action)), dealOf(match));
  if (now !== visit) return;
  const title = againText(state.result!, match.hand.result!);
  const next = () => {
    reviewer.clear();
    if (match.winner !== null) return gameOver();
    game = nextHand(match);
    saveGame();
    void playGame();
  };
  const buttons = [press("Try it again", () => void tryAgain(from), { quiet: true }), press(match.winner === null ? "Next hand" : "See who won", next)];
  showLookBack({ id: dealId(match), state, top: scoreText(match.scores), title, text: "That was practice. The score stays the same.", buttons });
  say(title);
  focusFirst();
}

function gameOver(): void {
  visit++;
  const title = finalText(game!.scores);
  game = null;
  saveGame();
  write(KEPT_KEY, null);
  showEnd(title, [press("Play another game", () => void playGame())], back);
  fit();
  say(title);
  focusFirst();
}

/* ---------- Puzzles ---------- */

const without = (hands: readonly (readonly Card[])[], gone: readonly { card: Card }[]): Card[][] => hands.map((held) => held.filter((c) => !gone.some((p) => cardEquals(p.card, c))));

async function playPuzzle(earlier = true): Promise<void> {
  const now = go("puzzle");
  if (!(await tableReady(now))) return;
  const open = openPuzzle(puzzle);
  if (!open) return start();
  puzzle = open.index;
  write(PUZZLE_KEY, PUZZLES[puzzle]!.id);
  const { decision } = open;
  const state = decision.before;
  const top = "Puzzle";
  const id = PUZZLES[puzzle]!.id;

  // The tricks before the question are played out first, so that nothing has to be explained.
  if (earlier) {
    for (let i = 0; i < state.tricks.length; i++) {
      const trick = state.tricks[i]!;
      // Everyone's cards as they were: what they hold at the question, and what they have played since.
      const since = [...state.tricks.slice(i), ...(state.trick ? [state.trick] : [])].flatMap((t) => t.plays);
      const hands = state.hands.map((held, seat) => [...held, ...since.filter((p) => p.seat === seat).map((p) => p.card)]);
      for (let n = 0; n <= trick.plays.length; n++) {
        const down = trick.plays.slice(0, n);
        const at: HandState = { ...state, tricks: state.tricks.slice(0, i), hands: without(hands, down), trick: { ...trick, plays: down, winner: null } };
        showTable(tableOf(id, at, top, i === 0 ? "Here is the first trick." : "Here is the next trick.", { asking: false }));
        if (n < trick.plays.length) await wait(n === 0 ? 900 : PACE.earlier);
        if (now !== visit) return;
      }
      const line = takesText(trick.winner!);
      const after: HandState = { ...state, tricks: state.tricks.slice(0, i + 1), hands: without(hands, trick.plays), trick: null };
      showTable(tableOf(id, after, top, line, { plays: trick.plays, center: trick, taker: trick.winner!, asking: false }));
      say(`${trick.plays.map(playText).join(". ")}. ${line}`);
      await wait(PACE.trick);
      if (now !== visit) return;
    }
  }
  if (state.trick?.plays.length) say(state.trick.plays.map(playText).join(". "));

  const answer = await ask(id, state, top, now, false);
  if (now !== visit) return;
  const { right, mistake } = mark(decision, answer);
  const seen = observe(state, YOU);
  const because = (right && reason(seen, mistake.chosen, mistake.better, mistake.values)) || why(seen, right ? decision.chosen : answer, decision.best, decision.values);
  const title = right ? `${GOOD_MOVE}.` : BETTER_MOVE;
  const next = () => {
    puzzle = puzzleAt(PUZZLES[puzzle]!.id, 1);
    void playPuzzle();
  };
  showLookBack({ id, state, top, title, moment: { heading: "", mistake, why: because, right }, buttons: [press("Try it again", () => void playPuzzle(false), { quiet: right }), press("Next puzzle", next, { quiet: !right })] });
  say(`${title} ${because}`);
  focusFirst();
}

/* ---------- Going from one screen to another ---------- */

type Place = "game" | "puzzle";
const session = () => sessionStorage;

/** Leaves whatever was going on for a game or a puzzle, and lets the phone's own Back lead to the start again. */
function go(place: Place): number {
  write(HERE_KEY, place, session);
  if (!(history.state as { inside?: boolean } | null)?.inside) history.pushState({ inside: true }, "");
  return ++visit;
}

/** The Back button: the same as the phone's own. Everything is kept as it goes along, so there is nothing to lose. */
const back = once(() => {
  if ((history.state as { inside?: boolean } | null)?.inside) history.back();
  else start();
});
addEventListener("popstate", () => {
  if (!(history.state as { inside?: boolean } | null)?.inside) start();
  else if (visit === 0 || !document.querySelector(".table, .lookback, .end")) void resume();
});

function start(): void {
  visit++;
  write(HERE_KEY, null, session);
  showStart([press(game ? "Keep playing" : "Play a game", () => void playGame()), press("Puzzles", () => void playPuzzle())]);
  fit();
  focusFirst();
}

/** After a reload: back to the table that was up. */
function resume(): void {
  const here = read(HERE_KEY, session);
  if (here === "game" && game) void playGame();
  else if (here === "puzzle") void playPuzzle();
  else start();
}

let resizing = 0;
addEventListener("resize", () => {
  cancelAnimationFrame(resizing);
  resizing = requestAnimationFrame(() => (document.querySelector(".start, .end") ? fit() : view?.refit()));
});
resume();
