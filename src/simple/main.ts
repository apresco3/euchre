import { BotClient } from "../ai/client";
import { heuristicAction } from "../ai/heuristic";
import type { BotOptions } from "../ai/botMove";
import { type DecisionReview, decisionSeed } from "../analysis/analyze";
import { scoresBefore } from "../analysis/scoreScale";
import { type Card, SUITS, cardEquals } from "../engine/cards";
import { type Action, type HandResult, type HandState, NEW_GAME_RULES, type PlayedCard, type Seat, actionEquals, applyAction, legalActions, partnerOf, teamOf } from "../engine/hand";
import { type MatchState, applyMatchAction, createMatch, nextHand } from "../engine/match";
import { actionChar } from "../engine/record";
import { replayHand } from "../engine/timeline";
import { observe } from "../engine/view";
import { countVisit } from "../launch/counts";
import { type UsedPart, countUse } from "../launch/uses";
import { feedbackEnabled, feedbackFacts, sendFeedback } from "../launch/feedback";
import { botSearch } from "../game/botSeed";
import { type Mistake, goodMove, mistakeIn, worstMistake } from "./mistake";
import { countPuzzle, nextCount } from "../puzzles/count";
import { isRight, memoryRound, openingOf } from "../lessons/lessons";
import { type PickQuestion, pickHint, pickText, practiceQuestion } from "../lessons/picks";
import type { Question, WatchedHand } from "../lessons/types";
import { LESSON_NAMES, ROUND_NAME, explanation, optionText, questionText as lessonText } from "../lessons/words";
import { EXPLAINERS, type Studied, TAUGHT, type Taught, answerLesson, answerMemory, fateText, givenAway, memoryText, newLesson, newMemory, nextRound, openingLine, openingSteps, proofCards, partsText, proofText, turnedUpText } from "./lesson";
import { CALLED, waitOrTap } from "./pace";
import { type Note, TITLE, answered, attachedText, newNote, pressedSend, written } from "./note";
import { PUZZLES, mark, openPuzzle, puzzleAt } from "./puzzles";
import { LEVEL, PARTNER_LEVEL, Reviewer } from "./review";
import { ASK_KEY, COUNT_KEY, GAME_KEY, HERE_KEY, KEPT_KEY, LEARNED_KEY, PLAYED_KEY, PUZZLE_KEY, TELL_KEY, firstVisit, learnKey, learnedOf, lessonKey, packGame, reachKey, read, sawIt, seen, unpackGame, unpackLesson, unpackMemory, write } from "./save";
import { type Button, type LookBack, type Table, type Tick, type View, drawnTable, fit, showEnd, showExplainer, showList, showNote, showPlayed, showQuestion, showScore, showSettings, showSeven, showStart, showWords } from "./screens";
import { ALONE_QUESTION, COUNT_QUESTION, TELLS, TELL_WHEN, type Tell, YOU, againText, bidText, calledText, capital, cardName, countText, dealsText, finalText, nameSeats, pickUpText, playText, questionText, refusal, resultText, scoreText, seatName, sortHand, takesText, tellText, tricksText } from "./words";
import { WORDS, WORDS_TITLE, partsOf } from "./glossary";
import { STOCK_HINT, STOCK_QUESTION, checkStock, stockOf } from "./stock";
import { Picker } from "./picker";
import { reason, why } from "./why";
import { CALLING, COURSE, type Lesson } from "./course";
import type { Editor } from "./edit";
import { closeMap, putMap, runLesson, showMap, stopsOf } from "./learn";

/** The simple page: a game or a puzzle, one thing to do at a time. */

/** How long things stay up, in milliseconds: slow enough to follow without hurrying. */
const PACE = { bid: 1300, card: 1000, trick: 2300, good: 1100 } as const;
/** Tricks to be watched: the wait before the first card of one, and between two cards. */
const WATCHED = { first: 1000, card: 1200 } as const;
/** A move is looked at as it is made. This long with nothing said, then "Checking your move", then the game goes on without a word (a bid takes longer to work out than a card). */
const CHECK = { quiet: 300, limit: 1500, bidLimit: 3000 } as const;
const BETTER_MOVE = "There was a better move.";
const GOOD_MOVE = "Good move";
/** How long to say that the hand is being looked back at before giving it up. */
const REVIEW_LIMIT = 15000;
/** The same for a whole game, which after a reload has to be gone through from the start. */
const GAME_REVIEW_LIMIT = 60000;
/** A second tap this soon after a first is a nervous finger, not an answer to what has just come up. */
const DOUBLE_TAP = 450;

const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

let game: MatchState | null = unpackGame(read(GAME_KEY));
/** The puzzle that is up, by its place in PUZZLES. */
let puzzle = puzzleAt(read(PUZZLE_KEY));

/** When the player wants to hear about mistakes. */
let tell: Tell = TELLS.find((t) => t === read(TELL_KEY)) ?? "move";
/** Whether that is asked before each new game. */
let asks = read(ASK_KEY) !== "no";

/** Where the player is: a game, a puzzle, the lessons or one of them. */
let place: Place | null = null;

/** Where Back leads inside a lesson, when that is a screen before this one and not yet the list. */
let stepBack: (() => void) | null = null;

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
/** The same for a box to tick: it may lie where the button was that brought it up. */
const tickOf = (text: string, on: boolean, act: (on: boolean) => void): Tick => ({
  text,
  on,
  change: (to) => {
    if (Date.now() - lastTap < DOUBLE_TAP) return false;
    lastTap = Date.now();
    act(to);
    return true;
  },
});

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

const showTable = (table: Table): void => view!.showTable(table, leave());
/** A moment comes up with its reason behind a "Why?", so that there is little to read until it is asked for. */
function showLookBack(look: LookBack): void {
  const { moment } = look;
  if (typeof moment?.why !== "string") return view!.showLookBack(look, leave());
  const because = moment.why;
  const ask = press("Why?", () => {
    view!.showLookBack(look, leave());
    say(because);
    focusFirst();
  });
  view!.showLookBack({ ...look, moment: { ...moment, why: ask } }, leave());
}

/* ---------- Bots ---------- */

let bots: BotClient | null = null;

async function botMove(state: HandState, search: BotOptions): Promise<Action> {
  const view = observe(state, state.turn);
  try {
    bots ??= new BotClient();
    const answer = await Promise.race([bots.choose(view, search), wait(8000).then(() => null)]);
    if (answer) return answer.action;
  } catch {
    // The plain rules below will do.
  }
  bots?.dispose();
  bots = null;
  return heuristicAction(view);
}

/* ---------- The table ---------- */

/** Who has passed in the round of bidding that is on. */
function passedIn(state: HandState): Seat[] {
  if (state.phase !== "bid1" && state.phase !== "bid2") return [];
  const before = state.phase === "bid2" ? 4 : 0;
  return state.log.slice(before).filter((e) => e.action.type === "pass").map((e) => e.seat);
}

/** The table as it stands in `state`, with whatever is different at the moment in `more`. */
function tableOf(id: string, state: HandState, top: string, line: string, more: Partial<Table> = {}): Table {
  const bidding = state.phase === "bid1" || state.phase === "bid2" || state.phase === "discard";
  return {
    id,
    state,
    top,
    called: state.trump ? { suit: state.trump, text: calledText(state) } : dealsText(state.dealer),
    tricks: tricksText(state),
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

/** A tap anywhere but on Home, or the key that would be one; not the second half of a double tap on what was there before. */
function goesOn(event: Event): boolean {
  if (event.target instanceof Element && event.target.closest("button:not([aria-disabled])")) return false;
  if (event instanceof KeyboardEvent && (event.repeat || (event.key !== "Enter" && event.key !== " "))) return false;
  let on = false;
  once(() => (on = true))();
  return on;
}

/** Says who called trump, large in the middle of `table`, and then marks it beside their name; a tap moves it along. False if the player went elsewhere meanwhile. */
async function showCall(table: Table, now: number): Promise<boolean> {
  showTable({ ...table, announce: true });
  await waitOrTap(CALLED.up, document, goesOn);
  if (now !== visit) return false;
  showTable(table);
  await wait(CALLED.away);
  return now === visit;
}

/** Puts a question to the player and waits for the answer. `top` is the corner of the table; `again` shows once more what led up to it. */
function ask(id: string, state: HandState, top: string, now: number, alone: boolean, again?: Button): Promise<Action> {
  const line = questionText(state);
  return new Promise((answer) => {
    const put = (text: string, more: Partial<Table>) => {
      if (now !== visit) return;
      showTable(tableOf(id, state, top, text, { turn: YOU, again, ...more }));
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
    const pass = press("No, pass", () => answer({ type: "pass" }));
    const { suit } = state.upcard;
    if (state.phase === "bid1") {
      const up = (lone: boolean) => () => answer({ type: "orderUp", alone: lone });
      const buttons = [press(state.dealer === YOU ? "Pick it up" : `Yes, ${suit}`, up(false), { suit }), pass];
      return put(line, { buttons: alone ? [...buttons, press("Go alone", up(true), { quiet: true })] : buttons });
    }
    const suits = (lone: boolean) => SUITS.filter((s) => s !== suit).map((s) => press(capital(s), () => answer({ type: "callTrump", suit: s, alone: lone }), { suit: s }));
    const choose = () => {
      const last = state.dealer === YOU && state.rules.stickTheDealer ? [] : [pass];
      const lone = press("Go alone", () => put(ALONE_QUESTION, { buttons: [...suits(true), press("Not alone", choose, { quiet: true })] }), { quiet: true });
      put(line, { buttons: [...suits(false), ...last, ...(alone ? [lone] : [])] });
    };
    choose();
  });
}

/**
 * Plays a hand from wherever it is to its end: the game's own, or one tried again. `apply` makes a
 * move and gives the hand after it; it is not called again once the player has gone elsewhere.
 */
async function playHand(id: string, state: HandState, now: number, top: () => string, apply: (action: Action) => HandState, deal: Deal): Promise<void> {
  while (state.phase !== "done") {
    const seat = state.turn;
    let action: Action;
    if (seat === YOU) {
      // With one thing that can be done there is nothing to say about doing it.
      const choice = tell === "move" && legalActions(state).length > 1;
      if (choice) prepare(deal, state);
      for (;;) {
        action = await ask(id, state, top(), now, true);
        if (now !== visit) return;
        if (!choice || !(await goesBack(id, state, action, top(), now, deal))) break;
        if (now !== visit) return;
      }
    } else {
      showTable(tableOf(id, state, top(), waitingLine(state), { turn: seat }));
      [action] = await Promise.all([botMove(state, botSearch(seat === partnerOf(YOU) ? PARTNER_LEVEL : LEVEL, { seed: deal.seed, rules: state.rules }, deal.handNumber, state.log.length, deal.scores)), wait(state.phase === "play" ? PACE.card : PACE.bid)]);
    }
    if (now !== visit) return;
    const before = state;
    state = apply(action);
    // While the move before the player's is being shown, the look at what the player can do has already begun.
    if (tell === "move" && state.phase !== "done" && state.turn === YOU && legalActions(state).length > 1) prepare(deal, state);
    await showMove(id, before, action, state, top(), now);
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
const placeOf = (deal: Deal, state: HandState): string => `${deal.seed}:${deal.handNumber}:${state.log.map((e) => actionChar(e.action)).join("")}`;
const moveName = (deal: Deal, state: HandState, action: Action): string => `${placeOf(deal, state)}>${actionChar(action)}`;
const question = (deal: Deal, before: HandState, chosen: Action) => ({ before, chosen, step: before.log.length, seed: decisionSeed(deal.seed, deal.handNumber, before.log.length), scores: deal.scores });
const lookAtMove = (deal: Deal, before: HandState, chosen: Action): Promise<DecisionReview | null> => reviewer.look(moveName(deal, before, chosen), question(deal, before, chosen), placeOf(deal, before));

/** Sets the look at every move that can be made in `state` going, the likeliest first, before one is made. */
function prepare(deal: Deal, state: HandState): void {
  const likely = heuristicAction(observe(state, YOU));
  const moves = legalActions(state);
  reviewer.prepare(
    placeOf(deal, state),
    [likely, ...moves.filter((a) => !actionEquals(a, likely))].map((a) => ({ key: moveName(deal, state, a), question: question(deal, state, a) })),
  );
}

const dealOf = (match: MatchState, kept = new Set<string>(), handNumber = match.handNumber): Deal => ({ seed: match.seed, handNumber, scores: scoresBefore(match, handNumber), kept });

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
    if (!goodMove(review)) return false;
    put(GOOD_MOVE, true);
    say(GOOD_MOVE);
    await wait(PACE.good);
    return false;
  }
  const because = why(observe(before, YOU), mistake.chosen, mistake.better, mistake.values);
  const back = await new Promise<boolean>((choose) => {
    const buttons = [press("Go back", () => choose(true)), press("Keep going", () => choose(false), { quiet: true })];
    showLookBack({ id, state: before, top, title: BETTER_MOVE, good: false, moment: { heading: "", mistake, why: because, right: false }, buttons });
    say(BETTER_MOVE);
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
async function showMove(id: string, before: HandState, action: Action, after: HandState, top: string, now: number): Promise<void> {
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
  // What the middle of the table says is not said again under it.
  const called = action.type !== "pass";
  const under = called ? `${after.phase === "discard" ? pickUpText(after.dealer) : ""}${sitsOut}`.trim() || "\u00a0" : line;
  const table = { ...tableOf(id, after, top, under), upcard: before.phase === "bid1" ? before.upcard : null, passed, plays: [], asking: true };
  say(line + sitsOut);
  if (called) {
    if ((await showCall(table, now)) && sitsOut) await wait(1200);
    return;
  }
  showTable(table);
  return wait(PACE.bid - 300);
}

/* ---------- The game ---------- */

const reviewer = new Reviewer();

function saveGame(): void {
  write(GAME_KEY, game && packGame(game));
}

/** Every move the player has made in a hand, this one or an earlier, by name, with the look at it: asked for now unless it has been already. */
function lookAt(match: MatchState, handNumber = match.handNumber): Promise<{ name: string; review: DecisionReview | null }[]> {
  const hand = handOf(match, handNumber);
  const states = replayHand(match, handNumber, hand);
  const deal = dealOf(match, undefined, handNumber);
  return Promise.all(
    hand.log.flatMap(({ seat, action }, step) => (seat === YOU ? [lookAtMove(deal, states[step]!, action).then((review) => ({ name: moveName(deal, states[step]!, action), review }))] : [])),
  );
}

/** The deal a game is at, by name. */
const dealId = (match: MatchState, handNumber = match.handNumber): string => `${match.seed}:${handNumber}`;
const handOf = (match: MatchState, handNumber: number): HandState => (handNumber === match.handNumber ? match.hand : match.history[handNumber - 1]!);

/** Waits for the table to have loaded, saying so if it takes a moment. False if the player has gone elsewhere meanwhile. */
async function tableReady(now: number): Promise<boolean> {
  if (!view && !(await Promise.race([viewReady, wait(400).then(() => null)]))) {
    if (now !== visit) return false;
    showEnd("Getting the cards out.", [], leave());
    fit();
    await viewReady;
  }
  return now === visit;
}

/** On with the game there is, or a new one: before that comes when to be told about mistakes, unless the player has had enough of being asked. */
function play(): void {
  if (game || !asks) void playGame();
  else askTell();
}
/** One more, whatever there was. */
function playNew(): void {
  game = null;
  saveGame();
  reviewer.clear();
  void playGame();
}

async function playGame(): Promise<void> {
  const now = go("game");
  if (!(await tableReady(now))) return;
  if (!game) {
    game = createMatch({ seed: freshSeed(), rules: NEW_GAME_RULES });
    saveGame();
  }
  // What is said at the end of the game is worked out as it goes along; what a reload has lost, again.
  if (tell === "game") for (let n = 1; n < game.handNumber; n++) void lookAt(game, n);
  if (game.hand.phase !== "done") {
    const deal = dealOf(game, keptIn(game));
    if (game.hand.log.length === 0) {
      const line = `New hand. ${dealsText(game.hand.dealer)}.`;
      showTable(tableOf(dealId(game), game.hand, scoreText(game.scores), line, { deal: true }));
      say(line);
      await wait(view!.dealTime);
    }
    if (now !== visit) return;
    await playHand(
      dealId(game),
      game.hand,
      now,
      () => scoreText(game!.scores),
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

/** On from a finished hand: the next one, or who won. */
function onward(match: MatchState): Button {
  return press(match.winner === null ? "Next hand" : "See who won", () => {
    if (tell !== "game") reviewer.clear();
    if (match.winner !== null) return gameOver();
    game = nextHand(match);
    saveGame();
    void playGame();
  });
}

/** Why a mistake was one, for a hand that ended as `result`. */
function becauseOf(mistake: Mistake, result: HandResult): string {
  const reasons = why(observe(mistake.before, YOU), mistake.chosen, mistake.better, mistake.values);
  // A bad call that came in would otherwise seem to be scolded for nothing.
  const cameIn = mistake.better.type === "pass" && result.kind === "played" && result.scoringTeam === teamOf(YOU);
  return cameIn ? `It worked this time. But ${reasons.charAt(0).toLowerCase()}${reasons.slice(1)}` : reasons;
}
const DIFFERENTLY = "One thing to do differently:";

/** The screen after a hand of the game. */
async function afterHand(now: number): Promise<void> {
  const match = game!;
  const { hand } = match;
  const top = scoreText(match.scores);
  const title = resultText(hand.result!);
  const next = onward(match);
  if (tell === "game") {
    void lookAt(match);
    showLookBack({ id: dealId(match), state: hand, top, title, text: "", buttons: [next] });
    say(title);
    return focusFirst();
  }
  const start = replayHand(match, match.handNumber, hand)[0]!;
  const satOut = hand.sittingOut === YOU;
  const put = (text: string, from: HandState | null, moment?: LookBack["moment"]) => {
    // With something to do differently, trying it is the thing to press; with nothing, going on is.
    const again = press("Try it again", () => from && void tryAgain(match, match.handNumber, from, next), { waiting: !from, quiet: !moment });
    showLookBack({ id: dealId(match), state: hand, top, title, text, moment, buttons: [again, { ...next, quiet: !!moment }] });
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
    put("", mistake.before, { heading: DIFFERENTLY, mistake, why: becauseOf(mistake, hand.result!), right: false });
    return say(DIFFERENTLY);
  }
  // Where a move could not be looked at, nothing is claimed about it.
  const text = reviews.includes(null) || kept.size > 0 ? "" : satOut ? "You sat this one out." : "Nothing to change. Well played.";
  put(text, start);
  say(text);
}

/** Plays a finished hand of the game over from `from`, with the same cards. Nothing of it is kept, and the score stays as it is. `next` is where to go after it. */
async function tryAgain(match: MatchState, handNumber: number, from: HandState, next: Button): Promise<void> {
  const now = ++visit;
  const id = dealId(match, handNumber);
  let state = from;
  await playHand(id, from, now, () => "Second try", (action) => (state = applyAction(state, action)), dealOf(match, undefined, handNumber));
  if (now !== visit) return;
  const title = againText(state.result!, handOf(match, handNumber).result!);
  const buttons = [press("Try it again", () => void tryAgain(match, handNumber, from, next), { quiet: true }), { ...next, quiet: false }];
  showLookBack({ id, state, top: scoreText(match.scores), title, text: "That was practice. The score stays the same.", buttons });
  say(title);
  focusFirst();
}

/** (The finished game is there until the question is answered: it may still be looked back at.) */
const another = (quiet = false): Button => press("Play another game", () => (asks ? askTell() : playNew()), { quiet });

function gameOver(): void {
  visit++;
  const match = game!;
  const title = finalText(match.scores);
  write(KEPT_KEY, null);
  // A game still to be looked back at is kept until another is begun.
  if (tell !== "game") {
    game = null;
    saveGame();
  }
  showEnd(title, tell === "game" ? [press("See what to do better", () => void lookBackAtGame(match)), another(true)] : [another()], leave());
  fit();
  say(title);
  focusFirst();
}

/** The most to go over after a whole game. */
const MOST_MOMENTS = 5;

/** After a whole game: the costliest mistakes in it, one a hand at most, in the order they came. */
async function lookBackAtGame(match: MatchState): Promise<void> {
  const now = ++visit;
  showEnd("One moment, looking back at your game.", [], leave());
  fit();
  say("One moment, looking back at your game.");
  const hands = await Promise.all(
    Array.from({ length: match.handNumber }, async (_, i) => {
      const n = i + 1;
      const looked = await Promise.race([lookAt(match, n), wait(GAME_REVIEW_LIMIT).then(() => null)]);
      return { n, mistake: looked && worstMistake(looked.flatMap((l) => (l.review ? [l.review] : []))), missing: !looked || looked.some((l) => !l.review) };
    }),
  );
  if (now !== visit) return;
  const moments = hands
    .flatMap(({ n, mistake }) => (mistake ? [{ n, mistake }] : []))
    .sort((a, b) => b.mistake.loss - a.mistake.loss)
    .slice(0, MOST_MOMENTS)
    .sort((a, b) => a.n - b.n);
  const end = (title: string) => {
    visit++;
    showEnd(title, [another()], leave());
    fit();
    say(title);
    focusFirst();
  };
  if (moments.length === 0) return end(hands.some((h) => h.missing) ? "Nothing stood out." : "Nothing big to change. Well played!");
  const show = (i: number): void => {
    const { n, mistake } = moments[i]!;
    const more = i + 1 < moments.length;
    const next = press(more ? "Next one" : "Done", () => (more ? (visit++, show(i + 1)) : end("That's everything.")), { quiet: true });
    const again = press("Try it again", () => void tryAgain(match, n, mistake.before, next));
    const title = `Hand ${n}`;
    showLookBack({ id: dealId(match, n), state: mistake.before, top: `${title}, ${i + 1} of ${moments.length}`, title: DIFFERENTLY, good: false, moment: { heading: "", mistake, why: becauseOf(mistake, handOf(match, n).result!), right: false }, buttons: [again, next] });
    say(`${title}. ${DIFFERENTLY}`);
    focusFirst();
  };
  show(0);
}

/* ---------- Puzzles ---------- */

const without = (hands: readonly (readonly Card[])[], gone: readonly { card: Card }[]): Card[][] => hands.map((held) => held.filter((c) => !gone.some((p) => cardEquals(p.card, c))));

/** The hand of a question with the tricks before `i` finished, and `down` on the table. Everyone holds what they will play later. */
function handAt(state: HandState, i: number, down: readonly PlayedCard[]): HandState {
  const tricks = tricksOf(state);
  const later = tricks.slice(i).flatMap((t) => t.plays);
  const hands = state.hands.map((held, seat) => [...held, ...later.filter((p) => p.seat === seat).map((p) => p.card)]);
  return { ...state, tricks: state.tricks.slice(0, i), hands: without(hands, down), trick: tricks[i] ? { ...tricks[i], plays: down, winner: null } : null };
}
const tricksOf = (state: HandState) => [...state.tricks, ...(state.trick?.plays.length ? [state.trick] : [])];

interface LeadUp {
  /** See Table. */
  readonly long?: boolean;
  /** Something to look at meanwhile, given what brings the table back. */
  readonly aside?: (back: () => void) => Button;
  /** Who called trump has been told already. */
  readonly told?: boolean;
  /** Comes between the call and the first trick. False if the player went elsewhere meanwhile. */
  readonly first?: () => Promise<boolean>;
}

/**
 * Shows what led up to a question: who called trump, the tricks there have been, each staying until the player goes on,
 * and the cards already down in the trick that is on. False if the player went elsewhere meanwhile.
 */
async function leadUp(id: string, state: HandState, top: string, now: number, { long = false, aside, told = false, first }: LeadUp = {}): Promise<boolean> {
  const tricks = tricksOf(state);
  const at = (i: number, down: readonly PlayedCard[]) => handAt(state, i, down);
  if (!told) {
    say(`${calledText(state)}.`);
    if (!(await showCall(tableOf(id, at(0, []), top, "\u00a0", { asking: false, long }), now))) return false;
  }
  if (first && !(await first())) return false;
  for (const [i, trick] of tricks.entries()) {
    const last = i === state.tricks.length;
    const line = i === 0 ? "Here is the first trick." : last ? "Now this trick." : "Here is the next trick.";
    for (let n = 0; n <= trick.plays.length; n++) {
      showTable(tableOf(id, at(i, trick.plays.slice(0, n)), top, line, { asking: false, long }));
      if (n < trick.plays.length) await wait(n === 0 ? WATCHED.first : WATCHED.card);
      if (now !== visit) return false;
    }
    if (last) break;
    const taken = takesText(trick.winner!);
    say(`${trick.plays.map(playText).join(". ")}. ${taken}`);
    await new Promise<void>((on) => {
      const put = () => {
        showTable(tableOf(id, { ...at(i + 1, []), trick: null }, top, taken, { plays: trick.plays, center: trick, taker: trick.winner!, asking: false, long, buttons: [press("Next", on)], again: aside?.(put) }));
        focusFirst();
      };
      put();
    });
    if (now !== visit) return false;
  }
  return true;
}

async function playPuzzle(earlier = true): Promise<void> {
  const now = go("puzzle");
  if (!(await tableReady(now))) return;
  const open = openPuzzle(puzzle);
  if (!open) return start();
  puzzle = open.index;
  write(PUZZLE_KEY, PUZZLES[puzzle]!.id);
  const { decision, dealt } = open;
  const state = decision.before;
  // The pack is judged on the points of the hand, which is right for the start of a game.
  const top = `Puzzle. ${scoreText([0, 0])}`;
  const id = PUZZLES[puzzle]!.id;

  if (earlier && state.phase === "play") {
    // The turned-up card first, and who took it: it can be what the answer hangs on.
    const line = openingLine(openingOf(observe(state, YOU)));
    say(line);
    await new Promise<void>((on) => {
      showTable(tableOf(id, dealt, top, line, { asking: false, passed: [], buttons: [press("Next", on)] }));
      focusFirst();
    });
    if (now !== visit) return;
  }
  if (earlier && state.trump && !(await leadUp(id, state, top, now))) return;
  if (state.trick?.plays.length) say(state.trick.plays.map(playText).join(". "));

  const watched = state.tricks.length > 0 || !!state.trick?.plays.length;
  const answer = await ask(id, state, top, now, false, watched ? press("Watch again", () => void playPuzzle()) : undefined);
  if (now !== visit) return;
  const { right, mistake } = mark(decision, answer);
  const seen = observe(state, YOU);
  const because = (right && reason(seen, mistake.chosen, mistake.better, mistake.values)) || why(seen, right ? decision.chosen : answer, decision.best, decision.values);
  const title = right ? `${GOOD_MOVE}.` : BETTER_MOVE;
  const next = () => {
    puzzle = puzzleAt(PUZZLES[puzzle]!.id, 1);
    void playPuzzle();
  };
  showLookBack({ id, state, top, title, good: right, moment: { heading: "", mistake, why: because, right }, buttons: [press("Try it again", () => void playPuzzle(false), { quiet: right }), press("Next puzzle", next, { quiet: !right })] });
  say(title);
  focusFirst();
}

/* ---------- Count trump ---------- */

/** What a lesson is about, before its first question and whenever it is asked for. `on` goes to where the player was going. */
function explain(name: "count" | Studied, text: string, on: () => void, step = 0): void {
  const { title, steps } = EXPLAINERS[name];
  const to = (n: number) => () => explain(name, text, on, n);
  stepBack = step > 0 ? to(step - 1) : null;
  const go = step + 1 < steps.length ? press("Next", to(step + 1)) : press(text, () => {
    stepBack = null;
    on();
  });
  const parts = steps[step]!;
  if (name === "count") showSeven(go, leave());
  else showExplainer(title, parts, go, leave());
  fit();
  say(`${step === 0 ? `${title}. ` : ""}${partsText(parts)}`);
  focusFirst();
}
const explainAgain = (name: "count" | Studied) => (put: () => void): Button => press(EXPLAINERS[name].title, () => explain(name, "Go back", put));
/** The first time a lesson is opened: the explainer, and then `open` once more. True if that is what is up now. */
function explainFirst(name: "count" | Studied, open: () => Promise<void>): boolean {
  if (seen(name)) return false;
  explain(name, "Start", () => {
    sawIt(name);
    void open();
  });
  return true;
}

/** Which of the seven someone else could have, before a card is played. It counts for nothing. False if the player went elsewhere meanwhile. */
async function takeStock(id: string, state: HandState, top: string, now: number): Promise<boolean> {
  const start = handAt(state, 0, []);
  const stock = stockOf(start);
  const picked = new Set<Card>();
  await new Promise<void>((done) => {
    const put = (line: string) => {
      const pick = (card: Card): Button => ({ text: capital(cardName(card)), card, picked: picked.has(card), press: () => void (picked.delete(card) || picked.add(card)) });
      const check = press("Check", () => (picked.size > 0 ? done() : put(STOCK_HINT)));
      showTable(tableOf(id, start, top, line, { turn: YOU, asking: false, long: true, buttons: [...stock.seven.map(pick), check] }));
      say(line);
      focusFirst();
    };
    put(STOCK_QUESTION);
  });
  if (now !== visit) return false;
  const { right, text, shown } = checkStock(stock, [...picked]);
  const title = right ? "That's right." : "Not quite.";
  await new Promise<void>((on) => {
    showLookBack({ id, state: start, top, title, good: right, long: true, text, proof: shown, buttons: [press("Next", on)] });
    say(`${title} ${text}`);
    focusFirst();
  });
  return now === visit;
}

/** A hand the player called, a few tricks of it, and whether anyone else could still have trump. `stock`: they are asked first what is out. */
async function playCount(stock = true): Promise<void> {
  const now = go("count");
  if (explainFirst("count", playCount)) return;
  if (!(await tableReady(now))) return;
  const puzzle = countPuzzle(Number(read(COUNT_KEY) ?? NaN) >>> 0) ?? nextCount(freshSeed());
  write(COUNT_KEY, String(puzzle.seed));
  const { state } = puzzle;
  const id = `count:${puzzle.seed}`;
  const top = "Count trump";
  if (!(await leadUp(id, state, top, now, { long: true, aside: explainAgain("count"), ...(stock ? { first: () => takeStock(id, state, top, now) } : {}) }))) return;
  const answer = await new Promise<boolean>((give) => {
    const put = () => {
      showTable(tableOf(id, state, top, COUNT_QUESTION, { turn: YOU, long: true, buttons: [press("Yes", () => give(true)), press("No, all gone", () => give(false))], again: explainAgain("count")(put) }));
      say(COUNT_QUESTION);
      focusFirst();
    };
    put();
  });
  if (now !== visit) return;
  const right = answer === puzzle.left;
  const title = right ? "That's right!" : puzzle.left ? "Not quite. There could be more." : "Not quite. They are all gone.";
  const text = countText(puzzle);
  const next = () => {
    write(COUNT_KEY, String(nextCount(puzzle.seed).seed));
    void playCount();
  };
  showLookBack({ id, state, top, title, good: right, long: true, text, buttons: [press("Watch again", () => void playCount(false), { quiet: true }), press("Next one", next)] });
  say(`${title} ${text}`);
  focusFirst();
}

/* ---------- Lessons ---------- */

const freshSeed = (): number => crypto.getRandomValues(new Uint32Array(1))[0]!;

/** A step to be looked at for as long as the player likes. False if they went elsewhere. */
async function untilNext(table: Table, now: number, name: Studied): Promise<boolean> {
  await new Promise<void>((on) => {
    const put = () => {
      showTable({ ...table, buttons: [press("Next", on)], again: explainAgain(name)(put) });
      focusFirst();
    };
    put();
    say(table.line);
  });
  return now === visit;
}

/** The whole of a hand up to its question: the card turned up, who called, what became of the card, and then the tricks. */
async function watchHand(id: string, hand: WatchedHand, top: string, now: number, name: Studied): Promise<boolean> {
  const { state, opening } = hand;
  const { dealt, passed, called } = openingSteps(hand);
  const step = (at: HandState, line: string, more: Partial<Table> = {}) => tableOf(id, at, top, line, { long: true, passed: [], ...more });
  if (!(await untilNext(step(dealt, turnedUpText(opening)), now, name))) return false;
  const fate = fateText(opening);
  if (passed && !(await untilNext(step(passed, fate), now, name))) return false;
  // Just called: a card that was wanted is on its way to whoever dealt.
  say(`${calledText(called)}.`);
  if (!(await showCall(step(called, "\u00a0"), now))) return false;
  if (!passed) {
    const mark = opening.yourDiscard ? { card: opening.yourDiscard, text: "Thrown away" } : undefined;
    if (!(await untilNext(step(called, fate, { mark }), now, name))) return false;
  }
  return leadUp(id, state, top, now, { long: true, aside: explainAgain(name), told: true });
}

/** Asks a question about the hand that was watched, and gives the option picked. */
function askLesson(id: string, question: Question, top: string): Promise<number> {
  const line = lessonText(question);
  const { state } = question.hand;
  return new Promise((give) => {
    const hush = givenAway(question);
    const buttons = question.options.map((o, i) => press(optionText(o), () => give(i), o.type === "card" ? { card: o.card } : {}));
    showTable(tableOf(id, state, top, line, { long: true, passed: [], hush, buttons, ...(hush ? { called: "\u00a0" } : {}) }));
    say(line);
    focusFirst();
  });
}

/** The same for an answer that is put together (picker.ts). As the turned-up card is what is asked for, or the suits, no mark at a name says anything of it. */
function askPick(id: string, question: PickQuestion, top: string): Promise<Picker> {
  const picker = new Picker(question);
  return new Promise((give) => {
    const nodes = () => [...document.querySelectorAll("#page .buttons button")];
    // One pick may follow another as fast as it likes: only the tap that brought the question up is not to be one.
    const tap = (i: number) => {
      if (Date.now() - lastTap < DOUBLE_TAP) return;
      picker.pick(i);
      picker.dress(nodes());
    };
    const put = (line: string) => {
      const check = press("Check", () => (picker.ready ? give(picker) : put(pickHint(question))));
      const hush = question.pick.type === "card";
      showTable(tableOf(id, question.hand.state, top, line, { long: true, passed: [], hush, buttons: [...picker.buttons(tap), check], ...(hush ? { called: "\u00a0" } : {}) }));
      picker.dress(nodes());
      // Dressed, they take another height than the one the table was fitted to.
      view!.refit();
      say(line);
      focusFirst();
    };
    put(pickText(question));
  });
}

interface Verdict {
  readonly right: boolean;
  readonly text: string;
  readonly shown: ReturnType<typeof proofCards>;
}
const verdictOn = (question: Question, right: boolean): Verdict => ({ right, text: explanation(question), shown: proofCards(question) });

/** Whether it was right and why, with the cards that show it. */
function showAnswer(id: string, state: HandState, top: string, { right, text, shown: proof }: Verdict, buttons: readonly Button[]): void {
  const title = right ? "That's right." : "Not quite.";
  showLookBack({ id, state, top, title, good: right, long: true, text, proof, buttons });
  const seen = proofText(proof);
  say(`${title} ${text}${seen ? ` ${seen}.` : ""}`);
  focusFirst();
}

async function playLesson(name: Taught): Promise<void> {
  const now = go(name);
  const open = () => playLesson(name);
  if (explainFirst(name, open) || !(await tableReady(now))) return;
  const key = lessonKey(name);
  let at = unpackLesson(read(key)) ?? newLesson(freshSeed());
  const keep = () => write(key, JSON.stringify(at));
  keep();
  const question = practiceQuestion({ lesson: name, level: at.asked, seed: at.seed });
  const id = `${name}:${at.seed}`;
  const top = LESSON_NAMES[name];
  if (!(await watchHand(id, question.hand, top, now, name))) return;
  let verdict: Verdict;
  if ("pick" in question) verdict = (await askPick(id, question, top)).mark();
  else verdict = verdictOn(question, isRight(question, await askLesson(id, question, top)));
  if (now !== visit) return;
  at = answerLesson(at, verdict.right);
  keep();
  const on = () => {
    at = { ...at, seed: (at.seed + 1) >>> 0, asked: at.level, answered: false };
    keep();
    void open();
  };
  showAnswer(id, question.hand.state, top, verdict, [press("Watch again", () => void open(), { quiet: true }), press("Next one", on)]);
}

/** One hand, a question of each kind about it, and how many in a row have been right. */
async function playMemory(): Promise<void> {
  const now = go("memory");
  if (explainFirst("memory", playMemory) || !(await tableReady(now))) return;
  const key = lessonKey("memory");
  let at = unpackMemory(read(key)) ?? newMemory(freshSeed());
  const keep = () => write(key, JSON.stringify(at));
  keep();
  const round = memoryRound(at);
  const of = round.questions.length;
  const id = `memory:${at.run}:${at.n}`;
  // (After a reload the hand is shown once more, and the questions go on from where they were.)
  if (at.marks.length < of && !(await watchHand(id, round.hand, ROUND_NAME, now, "memory"))) return;
  while (at.marks.length < of) {
    const n = at.marks.length + 1;
    const top = `Question ${n} of ${of}`;
    const question = round.questions[n - 1]!;
    const right = isRight(question, await askLesson(id, question, top));
    if (now !== visit) return;
    at = answerMemory(at, right);
    keep();
    await new Promise<void>((on) => showAnswer(id, round.hand.state, top, verdictOn(question, right), [press(n < of ? "Next question" : "See how you did", on)]));
    if (now !== visit) return;
  }
  const { title, text, fine } = memoryText(at);
  const on = press("Next hand", () => {
    at = nextRound(at);
    keep();
    void playMemory();
  });
  showScore(title, at.marks, text, fine, on, leave());
  fit();
  say(`${title}. ${text}`);
  focusFirst();
}

/* ---------- Going from one screen to another ---------- */

/** Learning to play (course.ts), a place for each lesson; and the lessons in strategy. (The memory game is a game: it is on the start, and leads back there.) */
type LearnPlace = `learn${number}`;
/** The lessons, in new words while they are being edited (edit.ts). */
let course: readonly Lesson[] = COURSE;
let calling: Lesson = CALLING;
let editor: Editor | null = null;
let editing: typeof import("./edit") | null = null;
const LEARN_PLACES: readonly LearnPlace[] = COURSE.map((_, i) => `learn${i + 1}` as const);
const TRACK_PLACES = ["call", "count", ...TAUGHT] as const;
type TrackPlace = (typeof TRACK_PLACES)[number];
type LessonPlace = LearnPlace | TrackPlace;
const LESSON_PLACES: readonly LessonPlace[] = [...LEARN_PLACES, ...TRACK_PLACES];
const isLearn = (at: Place | null): at is LearnPlace => (LEARN_PLACES as readonly (Place | null)[]).includes(at);
type Place = "game" | "memory" | "puzzle" | "words" | "lessons" | "track" | LessonPlace;
const inLesson = (at: Place | null): at is LessonPlace => (LESSON_PLACES as readonly (Place | null)[]).includes(at);
const session = () => sessionStorage;

/** How far in from the start this is, as the phone's own Back goes: 1 for a game, a puzzle or the list of lessons, 2 for a lesson. */
interface Inside {
  readonly inside?: boolean;
  readonly depth?: number;
}
const depth = (): number => {
  const at = history.state as Inside | null;
  return at?.inside ? (at.depth ?? 1) : 0;
};
/** How far in it was when last seen, to know the phone's Back from its Forward. */
let deep = depth();
const deeper = (): void => {
  history.pushState({ inside: true, depth: depth() + 1 } satisfies Inside, "");
  deep = depth();
};

/** Leaves whatever was going on for a game, a puzzle or a lesson, and lets the phone's own Back lead to where it was chosen. */
function go(to: Place): number {
  write(HERE_KEY, to, session);
  if (depth() === 0 || (inLesson(to) && (place === "lessons" || place === "track") && depth() === 1)) deeper();
  place = to;
  stepBack = null;
  closeMap();
  nameSeats(null);
  return ++visit;
}

/** The Home button. Everything is kept as it goes along, so there is nothing to lose. */
function goHome(): void {
  if (depth() === 0) return start();
  homeward = true;
  history.go(-depth());
}
const home = press("Home", goHome);
/** Set while Home is on its way back through the phone's history: wherever that comes out, it is the start. */
let homeward = false;
/** In a lesson: to the list of them, or (in the words too) a screen back where there are several; the same as the phone's own Back. */
const toList = press("Back", () => {
  if (stepBack) return stepBack();
  if (depth() > 1) history.back();
  // (Come back to by an address of its own, or from when Count trump was on the start screen.)
  else showListOf(place);
});
/** While the words are being edited "When to call" is on the list of Learn to play too, and leads back there if it was opened there. */
let callFromCourse = true;
const showListOf = (at: Place | null): void => (isLearn(at) || (at === "call" && editor && callFromCourse) ? showCourse() : showLessons());
const leave = (): Button => (inLesson(place) || stepBack ? toList : home);

addEventListener("popstate", () => {
  const back = depth() < deep;
  deep = depth();
  if (homeward && depth() > 0) history.replaceState(null, "");
  if (stepBack && !homeward) {
    // The phone has gone back past this screen already: in again, and one screen back.
    deeper();
    return stepBack();
  }
  homeward = false;
  // From a game begun at the end of a lesson, say, Back is out to the start, however far in that was.
  if (back && depth() > 0 && !inLesson(place) && !document.querySelector(".start")) history.replaceState(null, "");
  deep = depth();
  if (depth() === 0) start();
  else if (inLesson(place)) showListOf(place);
  else if (visit === 0 || !document.querySelector(".table, .lookback, .end")) void resume();
});

function start(): void {
  visit++;
  place = null;
  closeMap();
  nameSeats(null);
  stepBack = null;
  write(HERE_KEY, null, session);
  if (firstVisit()) return askPlayed();
  showStart(
    [press(game ? "Keep playing" : "Play a game", play), press(ROUND_NAME, () => void playMemory()), press("Puzzles", () => void playPuzzle()), press(COURSE_TITLE, showCourse), press("Level up your strategy", showLessons), press(WORDS_TITLE, openWords)],
    [press(SETTINGS_TITLE, openSettings), press("The full game", () => void location.assign("/")), ...(feedbackEnabled ? [press(TITLE, writeNote)] : [])],
  );
  fit();
  focusFirst();
}

const openLesson = (name: LessonPlace): void => void (isLearn(name) ? playLearn(Number(name.slice(5))) : name === "call" ? playCalling() : name === "count" ? playCount() : playLesson(name));

const COURSE_TITLE = "Learn to play";
const SETTINGS_TITLE = "Settings";

/** Learning to play, from the first card on. */
function showCourse(): void {
  go("lessons");
  const learned = learnedOf(read(LEARNED_KEY));
  const lessons = course.map(({ name, about, minutes }, i) => press(`${learned.includes(i + 1) ? "✓ " : ""}${name}`, () => openLesson(LEARN_PLACES[i]!), { under: learned.includes(i + 1) ? "done" : reached(i + 1, 0) ? `${about}, ${minutes} min` : `after lesson ${i}` }));
  showList(COURSE_TITLE, lessons, editor ? press(calling.name, () => openLesson("call"), { under: "in Level up" }) : null, home);
  document.querySelector(".end.list")!.classList.add("course");
  document.querySelectorAll<HTMLButtonElement>(".course > .big").forEach((b, i) => (b.disabled = i < course.length && !reached(i + 1, 0)));
  putMap(() => openMap(0, 0));
  editWords([...COURSE.map((_, i) => [i + 1, -1] as const), [CALL_AT, -1]], showCourse);
  fit();
  say(COURSE_TITLE);
  focusFirst();
}

/** One lesson of learning to play, from where it was left. */
/** While the words are being edited: the way to change what a screen says (a step, or -1 for what a lesson is called), and then to see it again. */
function editWords(what: readonly (readonly [lesson: number, step: number])[], again: () => void): void {
  if (!editor || !editing) return;
  const { fieldsOf, lessonFields, reworded } = editing;
  const by = editor;
  const groups = what.map(([n, i]) => {
    const lesson = n === CALL_AT ? CALLING : COURSE[n - 1]!;
    return { name: i < 0 ? lesson.name : `${lesson.name}, step ${i + 1}: ${lesson.steps[i]!.title}`, fields: i < 0 ? lessonFields(lesson) : fieldsOf(lesson.steps[i]!) };
  });
  by.put({ name: groups.length > 1 ? "the list of lessons" : groups[0]!.name, groups }, () => {
    course = reworded(COURSE, by.words);
    calling = reworded([CALLING], by.words)[0]!;
    again();
  });
}
/** Whether a step has been come to: any of a lesson that is done, and what follows only once the lesson before it is. */
const reached = (n: number, step: number): boolean => {
  if (editor) return true;
  const learned = learnedOf(read(LEARNED_KEY));
  if (learned.includes(n)) return true;
  const far = Math.max(-1, ...[reachKey(n), learnKey(n)].map((key) => Number(read(key) ?? -1)).filter(Number.isInteger));
  return step <= far || (step === 0 && (n === 1 || learned.includes(n - 1)));
};
/** Where "When to call" stands among the lessons while they are being edited: after those of learning to play. */
const CALL_AT = COURSE.length + 1;
/** All the steps of all the lessons, to go to any that has been come to. */
const openMap = (n: number, at: number): void =>
  showMap([...course, ...(editor ? [calling] : [])].map((lesson, i) => {
    const stops = stopsOf(lesson);
    const here = i + 1 === n ? stops.filter(({ step }) => step <= at).at(-1) : undefined;
    return { name: lesson.name, stops: stops.map((stop) => ({ name: stop.name, open: reached(i + 1, stop.step), here: stop === here, go: () => void (i + 1 === CALL_AT ? playCalling(stop.step) : playLearn(i + 1, stop.step)) })) };
  }));
async function playLearn(n: number, from = Number(read(learnKey(n)) ?? 0) || 0): Promise<void> {
  const now = go(LEARN_PLACES[n - 1]!);
  const lesson = course[n - 1]!;
  let at = from;
  const step = (i: number) => {
    at = i;
    // (Begun once past its first screen: opening it to look is not yet that.)
    if (i > 0 && !editor) void countUse("learn");
    if (!reached(n, i) || read(reachKey(n)) === null) write(reachKey(n), String(i));
    write(learnKey(n), i > 0 ? String(i) : null);
    stepBack = i > 0 ? () => void playLearn(n, i - 1) : null;
  };
  await runLesson(lesson, from, step, { press, leave, say, fit, focusFirst, wait, here: () => now === visit, tableReady: () => tableReady(now), showTable, tableOf, showCall: (table) => showCall(table, now), map: () => {
    putMap(() => openMap(n, at));
    editWords([[n, at]], () => void playLearn(n, at));
  } });
  stepBack = null;
  closeMap();
  if (!editor) void countUse(`learn${n}` as UsedPart);
  // Learning here, and never yet asked about mistakes: they needn't be.
  if (read(PLAYED_KEY) !== "yes") newToIt();
  write(learnKey(n), null);
  write(LEARNED_KEY, [...new Set([...learnedOf(read(LEARNED_KEY)), n])].join(","));
  const next = course[n];
  const title = lesson.done;
  const playNow = press("Play a game", play);
  const go2 = next ? [press(`Next: ${next.name.slice(3)}`, () => void playLearn(n + 1), { quiet: n > 1 })] : [];
  showEnd(title, n === 1 ? [...go2, press("All the lessons", showCourse, { quiet: true })] : [playNow, ...go2, press("All the lessons", showCourse, { quiet: true })], leave());
  fit();
  say(title);
  focusFirst();
}

const CALL_KEY = "euchre.simple.call";
/** When to call: shown as a lesson of learning to play is, from where it was left, with nothing locked and nothing kept once it is done. */
async function playCalling(from = Number(read(CALL_KEY) ?? 0) || 0): Promise<void> {
  if (place === "track") callFromCourse = false;
  else if (place !== "call" && place !== null) callFromCourse = true;
  const now = go("call");
  let at = from;
  const step = (i: number) => {
    at = i;
    write(CALL_KEY, i > 0 ? String(i) : null);
    stepBack = i > 0 ? () => void playCalling(i - 1) : null;
  };
  const edits = () => {
    if (!editor) return;
    putMap(() => openMap(CALL_AT, at));
    editWords([[CALL_AT, at]], () => void playCalling(at));
  };
  await runLesson(calling, from, step, { press, leave, say, fit, focusFirst, wait, here: () => now === visit, tableReady: () => tableReady(now), showTable, tableOf, showCall: (table) => showCall(table, now), map: edits });
  stepBack = null;
  closeMap();
  write(CALL_KEY, null);
  showEnd(calling.done, [press("Play a game", play), press("All the lessons", () => showListOf("call"), { quiet: true })], leave());
  fit();
  say(calling.done);
  focusFirst();
}

/** For whoever knows the rules: when to call, and the lessons in keeping track of the cards. */
function showLessons(): void {
  go("track");
  showList("Level up", [press(calling.name, () => openLesson("call")), ...(["count", ...TAUGHT] as const).map((name) => press(LESSON_NAMES[name], () => openLesson(name)))], null, leave());
  editWords([[CALL_AT, -1]], showLessons);
  fit();
  say("Level up your strategy");
  focusFirst();
}

/** All the words of the game, to be looked up or gone through. */
function openWords(): void {
  go("words");
  showWords(WORDS_TITLE, WORDS.map(({ word }, i) => press(word, () => showWord(i))), leave());
  fit();
  say(WORDS_TITLE);
  focusFirst();
}

function showWord(i: number): void {
  const word = WORDS[i]!;
  stepBack = openWords;
  const more = i + 1 < WORDS.length;
  showExplainer(word.word, partsOf(word), press(more ? "Next word" : "All the words", () => (more ? showWord(i + 1) : openWords())), leave());
  fit();
  say(`${word.word}. ${partsText(partsOf(word))}`);
  focusFirst();
}

const PLAYED_QUESTION = "Have you played euchre before?";
/** The first time of all: someone new goes straight to the first lesson. */
function askPlayed(): void {
  showPlayed(PLAYED_QUESTION, [
    press("Yes, I have", () => {
      write(PLAYED_KEY, "yes");
      start();
    }),
    press("No, teach me", () => {
      newToIt();
      void playLearn(1);
    }),
  ]);
  fit();
  say(PLAYED_QUESTION);
  focusFirst();
}
/** Someone who has never played isn't asked about hands and mistakes before a game: they hear of each as it happens. It can be changed in Settings. */
function newToIt(): void {
  write(PLAYED_KEY, "no");
  if (read(TELL_KEY) !== null) return;
  setTell("move");
  setAsks(false);
}

const TELL_QUESTION = "When should mistakes be pointed out?";
function setTell(to: Tell): void {
  tell = to;
  write(TELL_KEY, to);
}
function setAsks(to: boolean): void {
  asks = to;
  write(ASK_KEY, to ? null : "no");
}

/** Before a new game: when to be told about mistakes. An answer begins the game. */
function askTell(): void {
  if (depth() === 0) deeper();
  visit++;
  let again = true;
  const answer = (t: Tell) => () => {
    setTell(t);
    if (!again) setAsks(false);
    playNew();
  };
  const answers = TELLS.map((t) => press(tellText(t), answer(t), { quiet: t !== tell, under: TELL_WHEN[t] }));
  showQuestion(TELL_QUESTION, answers, read(TELL_KEY) === null ? -1 : TELLS.indexOf(tell), tickOf("Don't ask me again", false, (on) => (again = !on)), `You can change this in ${SETTINGS_TITLE}.`, leave());
  fit();
  say(TELL_QUESTION);
  focusChosen();
}
/** From the keyboard: to the choice there is, so that Enter alone changes nothing. */
function focusChosen(): void {
  if (byKeyboard) document.querySelector<HTMLElement>(".end .big:not(.quiet)")?.focus();
}

function openSettings(): void {
  if (depth() === 0) deeper();
  visit++;
  const choices = TELLS.map((t, i) =>
    press(tellText(t), () => {
      setTell(t);
      mark(i);
      fit();
      say(`${tellText(t)}.`);
    }, { under: TELL_WHEN[t] }),
  );
  const mark = showSettings(SETTINGS_TITLE, TELL_QUESTION, choices, tickOf("Ask me before each game", asks, setAsks), leave());
  mark(TELLS.indexOf(tell));
  fit();
  say(SETTINGS_TITLE);
  focusChosen();
}

/** What is being written to whoever makes the game, for as long as the page is open: going elsewhere loses none of it. */
let note: Note = newNote();

function writeNote(): void {
  if (depth() === 0) deeper();
  const now = ++visit;
  const facts = feedbackFacts("simple:start");
  const send = async () => {
    const next = pressedSend(note);
    if (!next) return;
    note = next;
    putNote(note);
    if (!note.sending) return document.querySelector<HTMLElement>(".note-page textarea")?.focus();
    const result = await sendFeedback(note.draft, facts);
    note = answered(note, result);
    // Sent while the player was off somewhere else, there is nothing to show; come back to meanwhile, there is.
    if (!document.querySelector(".note-page")) return;
    if (result !== "sent") return putNote(note);
    visit++;
    showEnd("Thank you.", [press("Done", goHome)], home);
    fit();
    say("Thank you.");
    focusFirst();
  };
  const putNote = (n: Note) => now === visit ? put(n) : writeNote();
  const put = showNote(note, attachedText(facts), { write: (more) => (note = written(note, more)) && put(note), send: () => void send() }, home);
  fit();
  say(TITLE);
  if (byKeyboard) document.querySelector<HTMLElement>(".note-page textarea")?.focus();
}

/** After a reload: back to the table that was up. */
function resume(): void {
  const here = read(HERE_KEY, session);
  if (here === "game" && game) void playGame();
  else if (here === "puzzle") void playPuzzle();
  else if (here === "memory") void playMemory();
  else if (here === "words") openWords();
  else if (here === "lessons") showCourse();
  else if (here === "track") showLessons();
  else if (LESSON_PLACES.some((name) => name === here)) openLesson(here as LessonPlace);
  // The address to send to someone who has never played: straight into the first lesson, or the list once that is done.
  else if (here === null && location.pathname.startsWith("/learn")) {
    if (!editor && firstVisit()) newToIt();
    if (editor || learnedOf(read(LEARNED_KEY)).includes(1)) showCourse();
    else void playLearn(1);
  } else start();
}

let resizing = 0;
addEventListener("resize", () => {
  cancelAnimationFrame(resizing);
  resizing = requestAnimationFrame(() => (document.querySelector(".start, .end") ? fit() : view?.refit()));
});
/** The lessons with a way to change their words, for whoever has the password. */
async function edit(): Promise<void> {
  editing = await import("./edit");
  editor = await editing.letIn();
  course = editing.reworded(COURSE, editor.words);
  calling = editing.reworded([CALLING], editor.words)[0]!;
  resume();
}
if (location.hash === "#edit" && location.pathname.startsWith("/learn")) void edit();
else resume();
// One more for today's count of visits (launch/counts.ts), once the page has settled.
setTimeout(() => void countVisit("simple"), 2000);
