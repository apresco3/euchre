import { BotClient } from "../ai/client";
import { heuristicAction } from "../ai/heuristic";
import { BOT_LEVELS } from "../ai/search";
import { decisionSeed } from "../analysis/analyze";
import { scoresBefore } from "../analysis/scoreScale";
import { type Card, type Suit, SUITS, cardEquals } from "../engine/cards";
import { type Action, type HandState, type Seat, applyAction, teamOf } from "../engine/hand";
import { type MatchState, applyMatchAction, createMatch, nextHand } from "../engine/match";
import { replayHand } from "../engine/timeline";
import { observe } from "../engine/view";
import { botSeed } from "../game/botSeed";
import { askAlone, worstMistake } from "./mistake";
import { PUZZLES, mark, openPuzzle, puzzleAt } from "./puzzles";
import { LEVEL, Reviewer } from "./review";
import { GAME_KEY, HERE_KEY, PUZZLE_KEY, packGame, read, unpackGame, write } from "./save";
import { type Button, type Table, fit, showEnd, showLookBack, showStart, showTable } from "./screens";
import { ALONE_QUESTION, YOU, againText, bidText, calledText, capital, dealsText, finalText, playText, questionText, refusal, resultText, scoreText, seatName, sortHand, takesText } from "./words";
import { reason, why } from "./why";

/** The simple page: a game or a puzzle, one thing to do at a time. */

/** How long things stay up, in milliseconds: slow enough to follow without hurrying. */
const PACE = { deal: 1100, bid: 1300, call: 2000, card: 1000, trick: 2300, earlier: 350 } as const;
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
  const first = page.querySelector<HTMLElement>(".buttons button, .hand button:not([aria-disabled])") ?? page.querySelector<HTMLElement>("button.big");
  first?.focus();
}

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
function tableOf(state: HandState, top: string, line: string, more: Partial<Table> = {}): Table {
  const [us, them] = tricksOf(state);
  const bidding = state.phase === "bid1" || state.phase === "bid2" || state.phase === "discard";
  return {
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
function ask(state: HandState, top: string, now: number, alone: boolean, line = questionText(state)): Promise<Action> {
  return new Promise((answer) => {
    const put = (text: string, more: Partial<Table>) => {
      if (now !== visit) return;
      showTable(tableOf(state, top, text, { turn: YOU, ...more }), back);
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
async function playHand(state: HandState, now: number, top: () => string, seed: (state: HandState) => number, apply: (action: Action) => HandState): Promise<void> {
  while (state.phase !== "done") {
    const seat = state.turn;
    let action: Action;
    if (seat === YOU) action = await ask(state, top(), now, true);
    else {
      showTable(tableOf(state, top(), waitingLine(state), { turn: seat }), back);
      [action] = await Promise.all([botMove(state, seed(state)), wait(state.phase === "play" ? PACE.card : PACE.bid)]);
    }
    if (now !== visit) return;
    const before = state;
    state = apply(action);
    await showMove(before, action, state, top());
    if (now !== visit) return;
  }
}

const waitingLine = (state: HandState): string => (state.phase === "discard" ? `${seatName(state.turn)} picks it up.` : `${seatName(state.turn)}'s turn.`);

/** Shows what a move did, for as long as it takes to see it. */
async function showMove(before: HandState, action: Action, after: HandState, top: string): Promise<void> {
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
    showTable({ ...tableOf(after, top, line), plays: done.plays, taker: done.winner!, asking: false }, back);
    say(line);
    return wait(PACE.trick);
  }
  if (action.type === "discard") return;
  const line = bidText(seat, action, before);
  if (seat === YOU && action.type === "pass") return;
  const sitsOut = after.sittingOut === YOU ? " You sit this one out." : "";
  const passed = action.type === "pass" ? [...passedIn(before), seat] : [];
  showTable({ ...tableOf(after, top, line + sitsOut), called: action.type === "pass" ? dealsText(before.dealer) : tableOf(after, top, "").called, upcard: before.phase === "bid1" ? before.upcard : null, passed, plays: [], asking: true }, back);
  say(line + sitsOut);
  return wait(action.type === "pass" ? PACE.bid - 300 : PACE.call + (sitsOut ? 1200 : 0));
}

/* ---------- The game ---------- */

const reviewer = new Reviewer();

function saveGame(): void {
  write(GAME_KEY, game && packGame(game));
}

/** Sets the review going on every move the player has made in this hand; what has been asked for already is not asked again. */
function lookAt(match: MatchState): Promise<(import("../analysis/analyze").DecisionReview | null)[]> {
  const { hand, handNumber, seed } = match;
  const states = replayHand(match, handNumber, hand);
  const scores = scoresBefore(match, handNumber);
  return Promise.all(
    hand.log.flatMap(({ seat, action }, step) =>
      seat === YOU ? [reviewer.look(`${seed}:${handNumber}:${step}`, { before: states[step]!, chosen: action, step, seed: decisionSeed(seed, handNumber, step), scores })] : [],
    ),
  );
}

async function playGame(): Promise<void> {
  const now = go("game");
  if (!game) {
    game = createMatch({ seed: crypto.getRandomValues(new Uint32Array(1))[0]! });
    saveGame();
  }
  if (game.hand.phase !== "done") {
    lookAt(game);
    if (game.hand.log.length === 0) {
      const line = `New hand. ${dealsText(game.hand.dealer)}.`;
      showTable(tableOf(game.hand, scoreText(game.scores), line), back);
      say(line);
      await wait(PACE.deal);
    }
    const seed = (state: HandState) => botSeed(game!.seed, game!.handNumber, state.log.length);
    if (now !== visit) return;
    await playHand(
      game.hand,
      now,
      () => scoreText(game!.scores),
      seed,
      (action) => {
        game = applyMatchAction(game!, action);
        saveGame();
        if (game.hand.log.at(-1)!.seat === YOU) lookAt(game);
        return game.hand;
      },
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
  const onward = press(match.winner === null ? "Next hand" : "See who won", next);
  const start = replayHand(match, match.handNumber, hand)[0]!;
  const satOut = hand.sittingOut === YOU;
  const put = (text: string, from: HandState | null, moment?: Parameters<typeof showLookBack>[0]["moment"]) => {
    const again = press("Try it again", () => from && void tryAgain(from), { waiting: !from });
    showLookBack({ top, title, text, moment, buttons: [again, onward] }, back);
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
  const looked = ready ?? (await Promise.race([looking, wait(REVIEW_LIMIT).then(() => [null])]));
  if (now !== visit) return;

  const mistake = worstMistake(looked.filter((d) => d !== null));
  if (mistake) {
    const reasons = why(observe(mistake.before, YOU), mistake.chosen, mistake.better, mistake.values);
    // A bad call that came in would otherwise seem to be scolded for nothing.
    const cameIn = mistake.better.type === "pass" && hand.result?.kind === "played" && hand.result.scoringTeam === teamOf(YOU);
    const because = cameIn ? `It worked this time. But ${reasons.charAt(0).toLowerCase()}${reasons.slice(1)}` : reasons;
    put("", mistake.before, { heading: "One thing to do differently:", mistake, why: because, right: false });
    return say(`One thing to do differently. ${because}`);
  }
  // Where a move could not be looked at, nothing is claimed about it.
  const text = looked.includes(null) ? "" : satOut ? "You sat this one out." : "Nothing to change. Well played.";
  put(text, start);
  say(text);
}

/** Plays the finished hand of the game over from `from`, with the same cards. Nothing of it is kept, and the score stays as it is. */
async function tryAgain(from: HandState): Promise<void> {
  const now = ++visit;
  const match = game!;
  const seed = (state: HandState) => botSeed(match.seed, match.handNumber, state.log.length);
  let state = from;
  await playHand(from, now, () => "Second try", seed, (action) => (state = applyAction(state, action)));
  if (now !== visit) return;
  const title = againText(state.result!, match.hand.result!);
  const next = () => {
    reviewer.clear();
    if (match.winner !== null) return gameOver();
    game = nextHand(match);
    saveGame();
    void playGame();
  };
  const buttons = [press("Try it again", () => void tryAgain(from)), press(match.winner === null ? "Next hand" : "See who won", next)];
  showLookBack({ top: scoreText(match.scores), title, text: "That was practice. The score stays the same.", buttons }, back);
  say(title);
  focusFirst();
}

function gameOver(): void {
  visit++;
  const title = finalText(game!.scores);
  game = null;
  saveGame();
  showEnd(title, [press("Play another game", () => void playGame())], back);
  fit();
  say(title);
  focusFirst();
}

/* ---------- Puzzles ---------- */

async function playPuzzle(earlier = true): Promise<void> {
  const now = go("puzzle");
  const open = openPuzzle(puzzle);
  if (!open) return start();
  puzzle = open.index;
  write(PUZZLE_KEY, PUZZLES[puzzle]!.id);
  const { decision } = open;
  const state = decision.before;
  const top = "Puzzle";

  // The tricks before the question are played out first, so that nothing has to be explained.
  if (earlier) {
    for (let i = 0; i < state.tricks.length; i++) {
      const trick = state.tricks[i]!;
      const later = [...state.tricks.slice(i), ...(state.trick ? [state.trick] : [])].flatMap((t) => t.plays.filter((p) => p.seat === YOU).map((p) => p.card));
      const hand = [...state.hands[YOU]!, ...later];
      const at: HandState = { ...state, tricks: state.tricks.slice(0, i), hands: [hand, ...state.hands.slice(1)] };
      for (let n = 0; n <= trick.plays.length; n++) {
        const down = trick.plays.slice(0, n);
        const left = hand.filter((c) => !down.some((p) => p.seat === YOU && cardEquals(p.card, c)));
        const table = tableOf(at, top, i === 0 ? "Here is the first trick." : "Here is the next trick.", { plays: down, hand: sortHand(left, state.trump), asking: false });
        showTable(table, back);
        if (n < trick.plays.length) await wait(n === 0 ? 900 : PACE.earlier);
        if (now !== visit) return;
      }
      const line = takesText(trick.winner!);
      showTable(tableOf({ ...at, tricks: state.tricks.slice(0, i + 1) }, top, line, { plays: trick.plays, taker: trick.winner!, hand: sortHand(hand.filter((c) => !trick.plays.some((p) => cardEquals(p.card, c))), state.trump), asking: false }), back);
      say(`${trick.plays.map(playText).join(". ")}. ${line}`);
      await wait(PACE.trick);
      if (now !== visit) return;
    }
  }
  if (state.trick?.plays.length) say(state.trick.plays.map(playText).join(". "));

  const answer = await ask(state, top, now, false);
  if (now !== visit) return;
  const { right, mistake } = mark(decision, answer);
  const view = observe(state, YOU);
  const because = (right && reason(view, mistake.chosen, mistake.better, mistake.values)) || why(view, right ? decision.chosen : answer, decision.best, decision.values);
  const title = right ? "That's right." : state.phase === "play" || state.phase === "discard" ? "There is a better card." : "There is a better call.";
  const next = () => {
    puzzle = puzzleAt(PUZZLES[puzzle]!.id, 1);
    void playPuzzle();
  };
  showLookBack({ top, title, moment: { heading: "", mistake, why: because, right }, buttons: [press("Try it again", () => void playPuzzle(false)), press("Next puzzle", next)] }, back);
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
  resizing = requestAnimationFrame(fit);
});
resume();
