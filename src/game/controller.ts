import { BotClient } from "../ai/client";
import type { BotLevel } from "../ai/search";
import { cardKey, effectiveSuit } from "../engine/cards";
import { type Action, type HandState, NEW_GAME_RULES, type Seat, type Trick, ledSuit, legalActions, teamOf } from "../engine/hand";
import { type MatchState, applyMatchAction, createMatch, nextHand, sealDeals } from "../engine/match";
import { matchHands } from "../engine/timeline";
import { observe } from "../engine/view";
import { type Placement, dealOrder, deckPlacement, layoutTable, sortHand } from "../table/layout";
import { celebrate, endCelebration, handMoment } from "../table/moments";
import type { Table3D } from "../table/scene";
import { type Hud, SEAT_NAMES, SUIT_NAMES, cardText, suitSpan } from "../ui/hud";
import { playSound } from "../ui/sound";
import { handSummary } from "../ui/summary";
import { upcardEdge } from "../ui/bidRoom";
import { skipLine } from "../ui/skipText";
import { botSearch } from "./botSeed";
import { attachTableText, describeTable } from "../ui/tableText";
import { saveMatch, saveAsked } from "./save";
import { type Earlier, type SameCards, type SkipKind, handRestart, legalMatch, loadSameCards, redoFrom, redoHand, restAsBefore, sameCards, saveSameCards, skipKind, startFrom, withSkip } from "./skip";

/** Runs a match: deals, asks you or the bots for each move, and animates the table. */

export const HUMAN: Seat = 0;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface GameSettings {
  /** How strong the bots are in the next match dealt; a match under way keeps the level it started with. */
  botLevel: BotLevel;
  /** Development aid: a bot plays your seat and result panels are skipped. */
  readonly autoplay?: boolean;
  /** Leave each finished trick in the middle until the player taps. */
  pauseAfterTrick?: boolean;
  /** Play the player's last card of a hand for them. */
  autoPlayLast?: boolean;
  /**
   * A card you have just played can be taken back for a moment (see GameController.takeBack). Off unless
   * set: only the solo game against the bots turns it on.
   */
  takeBack?: boolean;
}

/** The least time a card stays open to be taken back, at speeds where the bots answer faster than that. */
const TAKE_BACK_FLOOR_MS = 600;
/** Below this animation speed (Instant) the next card is down before a finger could get back: no take-back is offered. */
const TAKE_BACK_MIN_SPEED = 0.2;

/** Hooks for following a live match from outside; they must not block the game. */
export interface GameEvents {
  /** A new match is about to be dealt. */
  readonly onMatchStart?: (match: MatchState) => void;
  /** A hand just reached its end (the last entry of the match's hands), before its result is shown. */
  readonly onHandFinished?: (match: MatchState) => void;
  /** The match moved on: a hand was dealt or a move was made. */
  readonly onChange?: (match: MatchState) => void;
  /** Something to say under a hand's result, when there is anything (a block for the result panel), else null. */
  readonly resultNote?: (hand: HandState) => HTMLElement | null;
  /**
   * The same cards are about to be dealt again (see newMatch): the game they were last played in, when it
   * was yours to repeat, and the hand to start from (the ones before it are taken as they went then).
   */
  readonly sameCards?: (ended: MatchState) => SameStart | undefined;
  /** Whether hands may be skipped right now, where the match itself allows it (not while the game is shared live). */
  readonly skipAllowed?: () => boolean;
}

/** How a game on cards played before starts. */
export interface SameStart {
  readonly earlier: Earlier | null;
  readonly from?: number;
  /** Carried on from a playout (skip.ts, playedOn): the game as it stands, against the earlier game's bots. */
  readonly on?: { readonly match: MatchState; readonly same: SameCards };
}

/** A game taken straight from another screen's button takes no card for this long: a second tap there would play one. */
const FIRST_TAP_MS = 700;

/** What the table shows of a skipped hand, at each animation speed: the whole of it lasts about this long. */
const SKIP_SHOW_MS = 1300;
/** How long the line about a skipped hand, with its "Play it instead", stays up. */
const SKIP_LINE_MS = 6500;

/** What to do after a match: a fresh deal, the same cards again, another game at the same friends' table (`again`; `same`: on the same cards), or nothing (`leave`: the page puts something else on the table itself). */
export type MatchEndChoice = "new" | "rematch" | "again" | "same" | "leave";

/**
 * A fixed number of hands played as a set (Today's deal) in place of a match to 10: the bots are the
 * level it is started with whatever the settings say, it is saved wherever `save` puts it (never in
 * the ordinary game's place), and after its last hand `over` is called and the table is left as it is.
 */
export interface SetPlay {
  readonly hands: number;
  /** Called after every move, with the set as it stands. */
  readonly save: (match: MatchState) => void;
  /** Called when a hand of the set has been dealt. */
  readonly dealt?: (match: MatchState) => void;
  /** Called once the last hand's result has been seen. */
  readonly over: (match: MatchState) => void;
  /** The button under the last hand's result. */
  readonly lastLabel?: string;
}

/** Where the deck on an empty table is clear of the home page's words; anywhere smaller the felt is bare. */
const IDLE_DECK = "(min-width: 1000px) and (min-height: 700px)";

export class GameController {
  private match: MatchState;
  /** The bots' strength for the match on the table. */
  private matchLevel: BotLevel;
  private readonly bot = new BotClient();
  /** Set while a new match is requested mid-game, to abandon the current loop. */
  private generation = 0;
  /** Matches and sets put on the table to be played (not ones only shown): see `run`. */
  private plays = 0;
  /** Whether a match or set is being played; false while the table only shows one (see `show`). */
  private playing = false;
  /** The set being played, when it is one and not an ordinary match. */
  private set: SetPlay | null = null;
  /** Open menu sheets holding the game (see pause), and the game loops waiting on them. */
  private holds = 0;
  private waiting: (() => void)[] = [];
  /** While you are choosing a card: which ones are allowed, and why the others aren't. */
  private picking: { legal: ReadonlySet<string>; refusal: (string | Node)[]; note: string; choose: (key: string) => void } | null = null;
  /** Type-ahead: the card you picked (by click or number key) before it was your turn; played when the turn comes, if it is legal then. */
  private queuedCard: string | null = null;
  /** Type-ahead for the bid keys: the last one pressed while the others were still bidding in this round. */
  /** The match's result has been handed to the page (see `ending`). */
  private resultUp = false;
  /** The cards are on their way out: a bid key pressed now waits, even when you speak first. */
  private dealing = false;
  private queuedBid: { key: string; phase: HandState["phase"] } | null = null;
  /** Moves the bots have made in a row since you last had one. */
  private botStreak = 0;
  /**
   * The card you have just played, while it can still be taken back: nobody has played after it and
   * nothing has been shown that you hadn't seen when you played it. `before` is the match as it stood.
   */
  private undo: { readonly before: MatchState; readonly key: string; readonly at: number } | null = null;
  /** Ends the wait for the next seat's move at once, when the card it would have answered is taken back. */
  private wake: (() => void) | null = null;
  /** The table is empty between games: a match is at hand but nothing of it has been dealt (see clearTable). */
  private idling = false;
  /** Set in a game on cards played before ("Play these cards"): the earlier game, and the hands skipped in this one (skip.ts). */
  private same: SameCards | null = null;
  /** While the rest of a hand is being played for you: nothing of it is said, sounded or celebrated. */
  private skipping = false;
  /** The hand that just ended was skipped: it has no result panel and no moment. */
  private quietEnd = false;
  /** The skipped hand that "Play it instead" would go back to, while its line is up. */
  private skipUndo: { readonly restart: MatchState; readonly hand: number; readonly same: SameCards } | null = null;

  constructor(
    private readonly table: Table3D,
    private readonly hud: Hud,
    private readonly settings: GameSettings,
    /** Called when a match ends; resolves with what the player wants next. */
    private readonly onMatchOver: (match: MatchState) => Promise<MatchEndChoice>,
    private readonly events: GameEvents = {},
  ) {
    this.match = createMatch({ seed: randomSeed(), rules: NEW_GAME_RULES });
    this.matchLevel = settings.botLevel;
    attachTableText(table);
  }

  /** The bots' strength in the current match. */
  get level(): BotLevel {
    return this.matchLevel;
  }

  get current(): MatchState {
    return this.match;
  }

  /**
   * The match, for showing its finished hands with everyone's cards while it goes on (Share live): from
   * the next deal on its hands come from a new secret, so that nothing shown says what is still to come.
   * Null for a match that can't be shown so: its cards have been played before (they can't be changed,
   * and whoever knows the earlier game knows them), it is a set the whole world plays (Today's deal), or it
   * is only being looked at.
   */
  sealDeals(): MatchState | null {
    if (!this.playing || this.set || this.same) return null;
    if (!this.match.key && this.match.winner === null) {
      this.match = sealDeals(this.match);
      if (this.undo) this.undo = { ...this.undo, before: { ...this.undo.before, key: this.match.key! } };
      this.save();
    }
    return this.match;
  }

  /** Whether a match is under way that a new game would throw away. */
  get inProgress(): boolean {
    return this.match.winner === null && (this.match.history.length > 0 || this.match.hand.log.length > 0);
  }

  /** Whether nothing is being played: the table only shows a game (see `show`), or a set has ended. */
  get idle(): boolean {
    return !this.playing;
  }

  /** A match nobody has moved in yet takes on a change to the difficulty setting; one under way keeps its level. */
  adoptLevel(): void {
    // A set's bots are the same for everyone.
    if (this.set || this.inProgress || this.match.winner !== null || this.matchLevel === this.settings.botLevel) return;
    this.matchLevel = this.settings.botLevel;
    // On an empty table there is nothing to keep, and a game waiting to be continued may be what is stored.
    if (!this.idling) this.save();
  }

  /**
   * Starts a new match, abandoning any in progress. Passing a match deals the same cards again: `start`
   * (asked of the page when not given) says which game they were last played in and where to begin.
   */
  async newMatch(same?: MatchState, start: SameStart | undefined = same && this.events.sameCards?.(same)): Promise<void> {
    let match = same ? createMatch({ seed: same.seed, key: same.key, rules: same.rules, firstDealer: matchHands(same)[0]?.dealer }) : createMatch({ seed: randomSeed(), rules: NEW_GAME_RULES });
    let cards = same ? sameCards(match, match.hand.dealer, start?.earlier ?? null) : null;
    // From a later hand: the ones before it as they went last time.
    const later = start?.earlier && (start.from ?? 1) > 1 ? startFrom(start.earlier, start.from!) : null;
    if (later) ({ match, same: cards } = later);
    if (start?.on) ({ match, same: cards } = start.on);
    const gen = this.begin(match, start?.on && start.earlier ? start.earlier.level : this.settings.botLevel, null, cards);
    this.save();
    if (!this.settings.autoplay) saveSameCards(cards);
    await this.run(gen, true);
  }

  /**
   * Plays a set of hands (see SetPlay) from where `at` stands: a set not yet started is dealt, one
   * under way is picked up exactly. The ordinary match, if one was being played, stops where it was
   * saved. `at` must not be a set already over.
   */
  playSet(at: MatchState, level: BotLevel, set: SetPlay): Promise<void> {
    return this.resume(at, level, set);
  }

  /** Picks a saved, unfinished match back up where it stopped; `fromButton` when a button over the table was pressed for it (see FIRST_TAP_MS). */
  async resume(saved: MatchState, level: BotLevel, set: SetPlay | null = null, fromButton = false): Promise<void> {
    // Saved between hands: the result was already seen, so go straight to the next deal.
    const match = saved.hand.phase === "done" && saved.winner === null ? nextHand(saved) : saved;
    // A game on cards played before knows the earlier game again after a reload (kept beside it: skip.ts).
    await this.pickUp(this.begin(match, level, set, set ? null : loadSameCards(match)), fromButton);
  }

  /** Starts a new match, abandoning any in progress, from where `match` stands: its first hand may be under way (a puzzle's, played on). */
  async playFrom(match: MatchState): Promise<void> {
    const gen = this.begin(match, this.settings.botLevel);
    this.save();
    if (!this.settings.autoplay) {
      saveSameCards(null);
      saveAsked(match.seed);
    }
    await this.pickUp(gen, true);
  }

  /** Puts the match on the table as it stands and plays on. */
  private async pickUp(gen: number, fromButton = false): Promise<void> {
    const { hand } = this.match;
    const fresh = hand.log.length === 0;
    if (!fresh) {
      this.refreshHud();
      await this.table.sync(this.layout(hand), { instant: true });
      // Bids made so far stay up until the first card, as they would have.
      if (hand.tricks.length === 0 && (hand.trick?.plays.length ?? 0) === 0) {
        for (const e of hand.log) {
          if (e.action.type !== "discard" && e.action.type !== "play") this.hud.showBid(e.seat, bidLabel(e.action, e.seat === hand.dealer));
        }
      }
      if (fromButton) {
        await new Promise((resolve) => setTimeout(resolve, FIRST_TAP_MS));
        if (!this.alive(gen)) return;
        this.clearQueue();
      }
    }
    await this.run(gen, fresh);
  }

  /** Clears the table's state for a match that is about to be played. */
  private begin(match: MatchState, level: BotLevel, set: SetPlay | null = null, same: SameCards | null = null): number {
    const gen = ++this.generation;
    this.same = same;
    this.skipping = false;
    this.quietEnd = false;
    this.dropSkipUndo();
    this.idling = false;
    this.plays++;
    this.playing = true;
    this.resultUp = this.dealing = false;
    this.set = set;
    endCelebration();
    this.picking = null;
    this.dropUndo();
    this.clearQueue();
    this.botStreak = 0;
    this.hud.dismiss();
    this.hud.clearBids();
    this.table.setGlow([]);
    this.table.setInteractive(new Set(), null);
    this.match = match;
    this.matchLevel = level;
    this.notify(this.events.onMatchStart);
    return gen;
  }

  /** Whether the match is over and its last trick is still on the table: the result comes up in a moment. */
  get ending(): boolean {
    return this.playing && this.set === null && this.match.winner !== null && !this.resultUp && !this.settings.autoplay;
  }

  private save(): void {
    if (this.set) this.set.save(this.match);
    else if (!this.settings.autoplay) saveMatch(this.match, this.matchLevel);
  }

  /**
   * Holds the game between moves while a menu sheet is open, so the bots don't play on (and no result
   * panel comes up) behind it. Returns the function that lets the game go on.
   */
  pause(): () => void {
    this.holds++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (--this.holds > 0) return;
      for (const resume of this.waiting.splice(0)) resume();
    };
  }

  /** The game these cards were last played in, in a game on cards played before that was yours. */
  get earlier(): Earlier | null {
    return this.same?.earlier ?? null;
  }

  /**
   * How the rest of the hand on the table would be played for you: as you played it last time ("same"),
   * or by an Expert bot in your seat ("bot"). Null when hands can't be skipped: any game not started with
   * "Play these cards", Today's deal, a game shared live, and between hands.
   */
  get skipOffer(): SkipKind | null {
    return this.skipsHeld ? null : this.skipShown;
  }

  /** What the button says. It stays up while the game is shared live, so that pressing it can say why it does nothing. */
  private get skipShown(): SkipKind | null {
    if (!this.same || !this.playing || this.set || this.settings.autoplay || this.idling || this.skipping) return null;
    return skipKind(this.same, this.match, this.matchLevel);
  }

  /** Whether hands can't be skipped just now because the game is shared live. */
  get skipsHeld(): boolean {
    return this.events.skipAllowed?.() === false;
  }

  /** Whether another hand to start from can be picked: nothing of this game has been played by you yet. */
  get jumpOffer(): boolean {
    return !this.skipsHeld && this.jumpShown;
  }

  private get jumpShown(): boolean {
    const same = this.same;
    if (!same?.earlier || this.skipShown === null) return false;
    if (this.match.hand.log.some((e) => e.seat === HUMAN)) return false;
    return this.match.history.every((_, i) => same.skipped.some((s) => s.hand === i + 1 && s.from === 0 && s.how !== "retry" && s.how !== "redo"));
  }

  /** Said when a skip is asked for while the game is shared live. */
  saySkipsHeld(): void {
    this.hud.showSkipLine("Hands can't be skipped or redone while you're sharing live. Turn off Share live in Online first.", null, 5000);
  }

  /**
   * Plays the rest of the hand for you (the quiet button beside your hand, or F), wherever the hand
   * stands: see skip.ts for which way. The cards go by in a second or two with no sounds and no
   * moments, a line says how it came out, and the next hand is dealt with no result panel between.
   * Returns whether a hand was skipped.
   */
  async skipHand(): Promise<boolean> {
    if (this.skipShown && this.skipsHeld && !this.hud.modalOpen) this.saySkipsHeld();
    const kind = this.skipOffer;
    if (!kind || this.hud.modalOpen || this.holds > 0) return false;
    const same = this.same!;
    // The loop under way stops wherever it is waiting: for you, for a bot, for a card to land.
    const gen = ++this.generation;
    this.skipping = true;
    this.dropUndo();
    this.dropSkipUndo();
    this.wake = null;
    this.picking = null;
    this.clearQueue();
    this.hud.cancelBid();
    this.hud.setNote("");
    this.hud.hideLastTrick();
    this.hud.hideSkipLine();
    this.hud.clearBids();
    this.table.setGlow([]);
    this.table.setInteractive(new Set(), null);
    endCelebration();
    const number = this.match.handNumber;
    // Where your own moves in the hand end: nowhere, when you hadn't made one.
    const from = this.match.hand.log.some((e) => e.seat === HUMAN) ? this.match.hand.log.length : 0;
    const restart = handRestart(this.match, this.match.scores);
    // Instant, or reduced motion: the hand is not shown going by, only how it ended.
    const still = this.table.speed < TAKE_BACK_MIN_SPEED || reducedMotion();
    const show = async (ms: number) => {
      if (still) return;
      this.refreshHud();
      await this.table.sync(this.layout(this.match.hand), { duration: ms });
    };
    this.refreshHud();
    const rest = restAsBefore(same, this.match, this.matchLevel);
    if (rest) {
      // About the same second or so at every speed that shows it (the table stretches its moves by the speed; Slow not by all of it).
      const each = (SKIP_SHOW_MS * Math.min(1, 1.25 / this.table.speed)) / Math.max(rest.length, 10);
      for (const action of rest) {
        const legal = legalMatch(this.match.hand, action);
        if (!legal) break;
        this.match = applyMatchAction(this.match, legal);
        await show(each);
        if (!this.alive(gen)) return false;
      }
    }
    // The bots at their own level, an Expert in your seat: each with the seed that move has (botSeed.ts).
    if (this.match.hand.phase !== "done") this.hud.setNote(FINISHING_NOTE);
    while (this.match.hand.phase !== "done") {
      const hand = this.match.hand;
      const level = hand.turn === HUMAN ? "expert" : this.matchLevel;
      const { action } = await this.bot.choose(observe(hand, hand.turn), botSearch(level, this.match, this.match.handNumber, hand.log.length, this.match.scores));
      if (!this.alive(gen)) return false;
      this.match = applyMatchAction(this.match, action);
      await show(70);
      if (!this.alive(gen)) return false;
    }
    this.hud.clearNote(FINISHING_NOTE);
    this.skipping = false;
    this.same = withSkip(same, { hand: number, from, how: kind });
    this.save();
    if (!this.settings.autoplay) saveSameCards(this.same);
    this.notify(this.events.onChange);
    // The table in words is told the hand's end, not the moves on the way: the line below says it.
    describeTable(null);
    this.refreshHud();
    await this.table.sync(this.layout(this.match.hand), still ? { instant: true } : { duration: 200 });
    if (!this.alive(gen)) return false;
    const over = this.match.winner !== null;
    // Finished by an Expert, the hand has shown how it can go: played after all, it is practice as a hand redone is.
    this.skipUndo = over ? null : { restart, hand: number, same: kind === "same" ? same : withSkip(same, { hand: number, from: 0, how: "redo" }) };
    this.hud.showSkipLine(skipLine(number, this.match.hand, this.match.scores, kind), over ? null : () => void this.playInstead(), SKIP_LINE_MS);
    // The cards as they ended, for a moment, before they are gathered for the next deal.
    await sleep(still ? 300 : 650 * Math.min(1, this.table.speed));
    if (!this.alive(gen)) return false;
    this.quietEnd = true;
    void this.run(gen, false);
    return true;
  }

  /** Which hand "Redo" would go back to, in a game whose hands can be skipped. */
  private get redoShown(): "this" | "last" | null {
    const hand = this.skipShown === null ? null : redoHand(this.match);
    return hand === null ? null : hand === this.match.handNumber ? "this" : "last";
  }

  /**
   * Back to the deal of the hand on the table, or of the one before when you haven't moved in this one
   * (the button beside the skip button, or R): the same cards, with the score as it was. Such a game is
   * practice, like one with a skipped hand. Returns whether it went back.
   */
  redo(): boolean {
    if (this.hud.modalOpen || this.holds > 0 || this.redoShown === null) return false;
    if (this.skipsHeld) {
      this.saySkipsHeld();
      return false;
    }
    const back = redoFrom(this.same!, this.match);
    if (!back) return false;
    this.hud.cancelBid();
    this.hud.setNote("");
    this.hud.hideLastTrick();
    this.hud.hideSkipLine();
    const gen = this.begin(back.match, this.matchLevel, null, back.same);
    this.save();
    if (!this.settings.autoplay) saveSameCards(back.same);
    this.hud.showSkipLine(`Hand ${back.match.handNumber} again. Practice, not counted.`, null, 2500);
    void this.run(gen, true);
    return true;
  }

  /**
   * Takes a skipped hand back to its deal, to be played after all: offered on the line about it for a
   * few seconds, until you have made a move in the next hand.
   */
  playInstead(): boolean {
    const undo = this.skipUndo;
    if (!undo || this.hud.modalOpen || this.set) return false;
    this.skipUndo = null;
    const gen = this.begin(undo.restart, this.matchLevel, null, undo.same);
    this.save();
    if (!this.settings.autoplay) saveSameCards(undo.same);
    void this.run(gen, true);
    return true;
  }

  /** The skipped hand stands from here on. */
  private dropSkipUndo(): void {
    if (!this.skipUndo) return;
    this.skipUndo = null;
    this.hud.endSkipUndo();
  }

  /** Shows or hides the last finished trick of this hand. */
  toggleLastTrick(show = !this.hud.lastTrickShown): void {
    const trick = this.match.hand.tricks.at(-1);
    if (show && trick) this.hud.showLastTrick(trick);
    else this.hud.hideLastTrick();
  }

  /** A click on a card that isn't a playable one: a won trick shows the last trick; a card you may not play says why. */
  cardClicked(key: string): void {
    const hand = this.match.hand;
    if (hand.tricks.some((t) => t.plays.some((p) => cardKey(p.card) === key))) {
      this.toggleLastTrick();
      return;
    }
    // The card you just played, tapped again: it comes back to your hand.
    if (this.undo?.key === key) {
      this.takeBack();
      return;
    }
    const picking = this.picking;
    const mine = hand.hands[HUMAN]!.some((c) => cardKey(c) === key);
    if (picking && !picking.legal.has(key) && mine) {
      this.table.shake(key);
      this.hud.flashNote(picking.refusal, picking.note);
    } else if (!picking && mine) this.queueCard(key);
  }

  /**
   * Type-ahead: a card of yours picked while the bots are playing or a trick is being gathered waits, lifted,
   * and is played when your turn comes if it is legal then (it shakes like any refused card if not).
   * Picking it again takes it back.
   */
  private queueCard(key: string): void {
    const hand = this.match.hand;
    if (this.settings.autoplay || this.match.winner !== null || hand.phase !== "play" || hand.sittingOut === HUMAN) return;
    this.queuedCard = this.queuedCard === key ? null : key;
    this.table.setQueued(this.queuedCard);
  }

  /** Whether the card you just played can still be taken back. */
  get canTakeBack(): boolean {
    return this.undo !== null;
  }

  /**
   * Takes back the card you just played (tap it again, or Backspace): it returns to your hand and the
   * turn is yours again. Only while it is the last thing that happened: once the next seat has played,
   * or anything you hadn't seen has been shown, the card stands. Returns whether a card came back.
   */
  takeBack(): boolean {
    const undo = this.undo;
    if (!undo || this.hud.modalOpen) return false;
    this.undo = null;
    this.hud.clearNote(TAKE_BACK_NOTE);
    this.match = undo.before;
    this.save();
    this.clearQueue();
    this.refreshHud();
    playSound("card");
    void this.table.sync(this.layout(this.match.hand), { duration: 240 });
    // The seat that was about to answer stops thinking: its move was for a card that is no longer there.
    this.wake?.();
    return true;
  }

  /** The first few cards that can be taken back say so; after that the table stays quiet about it. */
  private hintTakeBack(): void {
    try {
      const shown = Number(localStorage.getItem(TAKE_BACK_HINT_KEY) ?? "0");
      if (!(shown < TAKE_BACK_HINTS)) return;
      localStorage.setItem(TAKE_BACK_HINT_KEY, String(shown + 1));
    } catch {
      return;
    }
    this.hud.flashNote(TAKE_BACK_NOTE, "", 1100 * Math.max(0.6, this.table.speed));
  }

  /** The card just played stands from here on. */
  private dropUndo(): void {
    if (!this.undo) return;
    this.undo = null;
    // What followers of the game were not told while the card could still come back.
    this.notify(this.events.onChange);
  }

  /**
   * Whether this play of yours may be taken back: a real choice (not your only card), and one that the
   * next seat answers in the same trick, so the bots' own thinking time is the window and nothing new
   * (a trick's winner, a score) reaches the screen inside it.
   */
  private offersTakeBack(hand: HandState, action: Action): boolean {
    // Never in a set (Today's deal): everyone plays those hands once, as they fall.
    if (!this.settings.takeBack || this.set || this.settings.autoplay || action.type !== "play" || this.table.speed < TAKE_BACK_MIN_SPEED) return false;
    if (legalActions(hand).length < 2) return false;
    const active = hand.sittingOut === null ? 4 : 3;
    return hand.trick!.plays.length + 1 < active;
  }

  /** Type-ahead for a bid key (P, O or a suit's initial) pressed before the bidding reaches you in this round. */
  queueBidKey(key: string): void {
    const hand = this.match.hand;
    if (this.settings.autoplay || this.match.winner !== null || this.picking) return;
    if ((hand.phase !== "bid1" && hand.phase !== "bid2") || (hand.turn === HUMAN && !this.dealing)) return;
    // Only keys the prompt will have: Pass and Order up in the first round, Pass and the three other suits in the second.
    const suits = hand.phase === "bid2" ? ["spades", "hearts", "clubs", "diamonds"].filter((s) => s !== hand.upcard.suit).map((s) => s[0]) : ["o"];
    if (key !== "p" && !suits.includes(key)) return;
    // Nothing to queue once you have spoken in this round, or when the hand's bidding will not come back to you.
    const round = hand.log.filter((e) => e.action.type === "pass").length >= 4 ? 2 : 1;
    const spoken = hand.log.filter((e) => e.seat === HUMAN && e.action.type === "pass").length;
    if (spoken >= round) return;
    this.queuedBid = { key, phase: hand.phase };
    this.hud.flashNote(`${key.toUpperCase()} is queued for your bid`, "", 1400);
  }

  private clearQueue(): void {
    this.queuedCard = null;
    this.queuedBid = null;
    this.table.setQueued(null);
  }

  /** Plays (or discards) the card at this place in your hand, counted from the left as it is fanned: the number keys. */
  pickByIndex(index: number): void {
    const picking = this.picking;
    const hand = this.match.hand;
    const card = sortHand(hand.hands[HUMAN]!, hand.trump)[index];
    if (!card) return;
    const key = cardKey(card);
    if (picking?.legal.has(key)) picking.choose(key);
    else this.cardClicked(key);
  }

  /** Shows a finished match on the table without playing, e.g. one opened from a shared link. */
  show(match: MatchState): void {
    this.generation++;
    this.dropUndo();
    if (match !== this.match) this.idling = false;
    this.playing = false;
    // A set that gave the table up for a moment (a menu's puzzle, say) is still the one to be saved as a set.
    if (match !== this.match) this.set = null;
    if (match !== this.match) this.same = null;
    this.dropSkipUndo();
    this.skipping = false;
    this.quietEnd = false;
    endCelebration();
    this.match = match;
    this.picking = null;
    this.clearQueue();
    this.hud.dismiss();
    this.hud.clearBids();
    this.table.setGlow([]);
    this.refreshHud();
    this.hud.lastTrickButton.hidden = true;
    this.table.setBenched(new Set());
    this.table.setPeekable(new Set());
    this.table.setInteractive(new Set(), null);
    this.relayout();
  }

  /**
   * An empty table between games: the deck squared up in front of the dealer, nothing dealt, the score
   * at nothing. What is there behind the home page (see main.ts); a deal starts from it.
   */
  clearTable(): void {
    this.generation++;
    this.playing = false;
    this.set = null;
    this.same = null;
    this.dropUndo();
    this.dropSkipUndo();
    this.skipping = false;
    this.quietEnd = false;
    // The deck stands across the table, clear of what the home page says over the near half.
    this.match = createMatch({ seed: randomSeed(), rules: NEW_GAME_RULES, firstDealer: 2 });
    this.matchLevel = this.settings.botLevel;
    this.picking = null;
    this.clearQueue();
    this.hud.dismiss();
    this.hud.clearBids();
    this.table.setGlow([]);
    this.table.setBenched(new Set());
    this.table.setPeekable(new Set());
    this.table.setInteractive(new Set(), null);
    this.idling = true;
    this.refreshHud();
    this.relayout();
  }

  /** The whole deck in one pile in front of the dealer: where a deal starts from. */
  private deck(hand: HandState): Map<string, Placement> {
    const deck = new Map<string, Placement>();
    [...hand.hands.flat(), hand.upcard, ...hand.kitty].forEach((card, i) => deck.set(cardKey(card), deckPlacement(hand.dealer, 23 - i, this.idling ? 3 : undefined)));
    return deck;
  }

  /** Tells a listener about the current match; its failures never stop the game. */
  private notify(listener: ((match: MatchState) => void) | undefined): void {
    try {
      listener?.(this.match);
    } catch (error) {
      console.error(error);
    }
  }

  private alive(gen: number): boolean {
    return gen === this.generation;
  }

  private async run(gen: number, deal: boolean): Promise<void> {
    this.hud.setScores(this.match.scores);
    if (deal) await this.deal(gen);
    while (this.alive(gen)) {
      while (this.holds > 0) await new Promise<void>((resume) => this.waiting.push(resume));
      if (!this.alive(gen)) return;
      const hand = this.match.hand;
      this.refreshHud();

      if (hand.phase === "done") {
        // A skipped hand has had its line: no result panel, and nothing is celebrated.
        const quiet = this.quietEnd;
        this.quietEnd = false;
        this.notify(this.events.onHandFinished);
        if (!quiet) await this.finishHand(gen);
        if (!this.alive(gen)) return;
        if (this.set && this.match.handNumber >= this.set.hands) {
          this.hud.lastTrickButton.hidden = true;
          this.playing = false;
          this.set.over(this.match);
          return;
        }
        if (this.match.winner !== null) {
          // Not behind a sheet that was opened while the last trick lay there: Home in it still finds the match ending.
          while (this.holds > 0) await new Promise<void>((resume) => this.waiting.push(resume));
          if (!this.alive(gen)) return;
          this.hud.lastTrickButton.hidden = true;
          if (!this.settings.autoplay && !quiet) celebrate("match", { table: this.table, won: this.match.winner === teamOf(HUMAN) });
          const play = this.plays;
          const ended = this.match;
          this.resultUp = true;
          const choice = await this.onMatchOver(ended);
          // The result's menu may have shown other games on the table meanwhile (Stats, a puzzle): the choice
          // still stands unless something else has been dealt since.
          if (this.plays !== play) return;
          if (choice === "leave") {
            this.playing = false;
            return;
          }
          void this.newMatch(choice === "rematch" ? ended : undefined);
          return;
        }
        this.match = nextHand(this.match);
        await this.deal(gen);
        continue;
      }

      const seat = hand.turn;
      const yours = seat === HUMAN && !this.settings.autoplay;
      const action = yours ? await this.humanAction(hand) : await this.botAction(hand);
      if (!this.alive(gen)) return;
      // Your card was taken back while the next seat was thinking: the turn is yours again.
      if (action === null) continue;
      this.dropUndo();
      if (yours) this.dropSkipUndo();
      this.botStreak = yours ? 0 : this.botStreak + 1;
      if (yours && this.offersTakeBack(hand, action)) {
        this.undo = { before: this.match, key: cardKey((action as Extract<Action, { type: "play" }>).card), at: performance.now() };
        this.hintTakeBack();
      }
      await this.apply(seat, action, gen);
    }
  }

  /**
   * `counted` is what the score box shows while a trick is still on the table: the points and tricks from
   * before it, so the box never gives the result away before the last card has landed.
   */
  private refreshHud(counted: Pick<MatchState, "scores"> & Pick<HandState, "tricks"> = { scores: this.match.scores, tricks: this.match.hand.tricks }): void {
    const hand = this.match.hand;
    this.hud.setScores(counted.scores);
    this.hud.setDealer(hand.dealer);
    // While a hand is being skipped nobody is waited for.
    this.hud.setTurn(hand.phase === "done" || this.skipping ? null : hand.turn, this.turnTag(hand));
    this.hud.setTrump(hand.trump, hand.maker, hand.alone);
    this.hud.setSittingOut(hand.phase === "bid1" || hand.phase === "bid2" ? null : hand.sittingOut);
    // Once the upcard is turned face down, a chip keeps saying what it was.
    const pickedUp = hand.log.some((e) => e.action.type === "orderUp");
    this.hud.setTurnedDown(hand.phase !== "bid1" && !pickedUp ? hand.upcard : null);
    if (hand.phase === "play" || hand.phase === "done") {
      const tricks = [0, 0];
      for (const t of counted.tricks) tricks[teamOf(t.winner!)]!++;
      this.hud.setTricks(tricks);
    } else this.hud.setTricks(null);
    this.hud.lastTrickButton.hidden = hand.tricks.length === 0 || this.match.winner !== null;
    this.table.setPeekable(new Set(hand.tricks.flatMap((t) => t.plays.map((p) => cardKey(p.card)))));
    if (hand.tricks.length === 0) this.hud.hideLastTrick();
    // Your partner is playing alone: your cards go dark and a line says why you aren't asked to play.
    const benched = hand.sittingOut === HUMAN && hand.trump !== null;
    this.table.setBenched(new Set(benched ? hand.hands[HUMAN]!.map(cardKey) : []));
    if (benched && hand.phase !== "done") this.hud.setNote(SITTING_OUT_NOTE);
    else this.hud.clearNote(SITTING_OUT_NOTE);
    // An empty table has no dealer and nobody to wait for.
    if (this.idling) {
      this.hud.setDealer(null);
      this.hud.setTurn(null);
    }
    const skip = this.skipShown;
    this.hud.setSkip(skip === null ? null : skip === "same" ? "Same as last time" : "Finish this hand for me", this.jumpShown, skip === "same" ? "As last time" : "Finish for me", skip === null ? null : this.redoShown);
    // Nothing is in words either while nothing has been dealt; a hand being skipped is said once, at its end.
    if (this.idling) describeTable(null);
    else if (!this.skipping) describeTable(hand, HUMAN, { scores: counted.scores, counted: counted.tricks.length });
  }

  /** The words beside your name when it is your move. They say what is expected, never what to do. */
  private turnTag(hand: HandState): string {
    if (hand.turn !== HUMAN || this.settings.autoplay) return "";
    switch (hand.phase) {
      case "bid1":
      case "bid2":
        return "Your bid";
      case "discard":
        return "Your discard";
      case "play":
        return hand.trick!.plays.length === 0 ? "Your lead" : "Your turn";
      case "done":
        return "";
    }
  }

  /**
   * How long the waits and animations run, as a share of the usual: half while you sit out your partner's
   * lone hand, or once the bots have played a full round with no move of yours. Only at Normal speed or slower.
   */
  private pace(hand: HandState): number {
    if (this.settings.autoplay || this.table.speed < 1) return 1;
    const benched = hand.sittingOut === HUMAN && hand.trump !== null;
    return benched || this.botStreak >= 4 ? 0.5 : 1;
  }

  private layout(hand: HandState, centerTrick: Trick | null = null) {
    // The game is always seen from your own chair (a review may have turned the table to another's).
    this.table.setBottom(HUMAN);
    this.table.setRevealed(false);
    // Nothing has been dealt yet (see clearTable): the deck stays squared up whatever asks for the table to be laid again.
    if (this.idling) {
      const deck = this.deck(hand);
      // Kept on the table at no size (a card can't be taken off it), so a deal grows it from there.
      return window.matchMedia(IDLE_DECK).matches ? deck : new Map([...deck].map(([key, at]) => [key, { ...at, scale: 0.001 }]));
    }
    return layoutTable(hand, HUMAN, { hand: this.table.handFrame(), centerTrick, lowerSittingOut: true, upcardEdge: upcardEdge(this.table, this.hud, hand) });
  }

  /** Re-lays the table instantly, e.g. after the window changes size. */
  relayout(): void {
    void this.table.sync(this.layout(this.match.hand), { instant: true });
  }

  /** Puts the table and scores back to the current match, e.g. after a review or replay showed other positions. */
  restore(): void {
    this.hud.clearBids();
    this.hud.hideLastTrick();
    this.refreshHud();
    this.relayout();
  }

  /** Gathers the cards to the dealer and deals them out. */
  private async deal(gen: number): Promise<void> {
    const hand = this.match.hand;
    this.notify(this.events.onChange);
    this.notify(this.set?.dealt);
    this.clearQueue();
    this.dealing = true;
    this.botStreak = 0;
    this.hud.clearBids();
    this.refreshHud();
    this.table.setInteractive(new Set(), null);
    const gather = this.deck(hand);
    await this.table.sync(gather, { duration: 350 });
    if (!this.alive(gen)) return;
    playSound("deal");
    const order = dealOrder(hand);
    const delays = new Map([...order].map(([k, i]) => [k, i * 70]));
    await this.table.sync(this.layout(hand), { delays, duration: 380 });
    if (this.alive(gen)) this.dealing = false;
  }

  private humanAction(hand: HandState): Promise<Action> {
    switch (hand.phase) {
      case "bid1":
      case "bid2": {
        const legal = legalActions(hand);
        const suits = [...new Set(legal.flatMap((a) => (a.type === "callTrump" ? [a.suit] : [])))];
        const bid = this.hud.askBid({
          round: hand.phase === "bid1" ? 1 : 2,
          dealer: hand.dealer,
          suits,
          canPass: legal.some((a) => a.type === "pass"),
          upcard: hand.upcard,
        });
        // A bid key pressed while the others were bidding this round: answer with it once the prompt has shown.
        const queued = this.queuedBid;
        this.queuedBid = null;
        if (queued && queued.phase === hand.phase) {
          const generation = this.generation;
          setTimeout(() => {
            if (this.alive(generation) && this.match.hand === hand && !this.hud.modalOpen) this.hud.pressBidKey(queued.key);
          }, 220 * Math.min(1, this.table.speed));
        }
        return bid;
      }
      case "discard":
      case "play":
        return this.pickCard(hand);
      case "done":
        throw new Error("No move to make");
    }
  }

  private async pickCard(hand: HandState): Promise<Action> {
    const legal = legalActions(hand);
    const byKey = new Map(legal.flatMap((a) => (a.type === "play" || a.type === "discard" ? [[cardKey(a.card), a] as const] : [])));
    const cards = hand.hands[HUMAN]!;
    const queued = hand.phase === "play" ? this.queuedCard : null;
    this.queuedCard = null;
    this.table.setQueued(null);
    if (hand.phase === "play" && cards.length === 1 && this.settings.autoPlayLast) {
      await sleep(450 * this.table.speed);
      return legal[0]!;
    }
    const note = hand.phase === "discard" ? "Choose a card to discard" : "";
    // The note goes where your "Picking it up" bubble is.
    if (note) this.hud.hideBid(HUMAN);
    this.hud.setNote(note);
    return new Promise((resolve) => {
      const choose = (key: string) => {
        this.picking = null;
        this.table.setInteractive(new Set(), null);
        this.hud.setNote("");
        resolve(byKey.get(key)!);
      };
      this.picking = { legal: new Set(byKey.keys()), refusal: followNote(hand), note, choose };
      this.table.setInteractive(new Set(byKey.keys()), choose, cards.map(cardKey));
      // The card picked ahead of the turn: played if it is legal now, refused with the usual shake if not.
      if (queued && cards.some((c) => cardKey(c) === queued)) {
        setTimeout(() => {
          if (this.picking?.choose !== choose || this.hud.modalOpen) return;
          if (byKey.has(queued)) choose(queued);
          else this.cardClicked(queued);
        }, 140 * Math.min(1, this.table.speed));
      }
    });
  }

  /**
   * The next seat's move, after the time a player would take over it. While your own card can still be
   * taken back, that time is the window for it (never less than TAKE_BACK_FLOOR_MS from when you played):
   * null if the card did come back, and the move, which was an answer to it, is thrown away.
   */
  private async botAction(hand: HandState): Promise<Action | null> {
    const started = performance.now();
    const offer = this.undo;
    const search = botSearch(this.matchLevel, this.match, this.match.handNumber, hand.log.length, this.match.scores);
    const thinking = hand.phase === "play" ? 650 : 900;
    const move = (async () => {
      const { action } = await this.bot.choose(observe(hand, hand.turn), search);
      const now = performance.now();
      const usual = thinking * this.table.speed * this.pace(hand) - (now - started);
      const floor = offer ? TAKE_BACK_FLOOR_MS - (now - offer.at) : 0;
      await sleep(Math.max(0, usual, floor));
      return action;
    })();
    if (!offer) return move;
    const woken = new Promise<null>((resolve) => (this.wake = () => resolve(null)));
    const action = await Promise.race([move, woken]);
    this.wake = null;
    // Taken back (even in the instant the move arrived): the match is back where it was, and it is your turn.
    return this.match.hand === hand ? action : null;
  }

  private async apply(seat: Seat, action: Action, gen: number): Promise<void> {
    const before = this.match.hand;
    const scoresBefore = this.match.scores;
    this.match = applyMatchAction(this.match, action);
    this.save();
    // A card that can still come back isn't told to the game's followers until it stands (see dropUndo).
    if (!this.undo) this.notify(this.events.onChange);
    const after = this.match.hand;
    const pace = this.pace(before);
    // A queued bid key was for the round it was pressed in.
    if (after.phase !== before.phase) this.queuedBid = null;

    if (action.type === "pass" || action.type === "orderUp" || action.type === "callTrump") {
      this.hud.showBid(seat, bidLabel(action, seat === before.dealer));
      if (action.type === "pass") playSound("knock");
      else celebrate("trump", { table: this.table, hand: after });
    }
    if (action.type === "play" && before.tricks.length === 0 && before.trick!.plays.length === 0) this.hud.clearBids();
    const finishedTrick = action.type === "play" && after.tricks.length > before.tricks.length;
    // The trick, and the points if it ends the hand, count once it has gone to its winner's pile (see `run`).
    this.refreshHud(finishedTrick ? { scores: scoresBefore, tricks: before.tricks } : undefined);
    if (action.type === "play" || action.type === "discard") playSound("card");

    if (finishedTrick) {
      // The trick stays in the middle a moment, its winner's card and name lit, before it goes to their pile.
      const trick = after.tricks.at(-1)!;
      const winner = trick.winner!;
      this.hud.setTurn(null);
      await this.table.sync(this.layout(after, trick), { duration: 320 * pace });
      if (!this.alive(gen)) return;
      this.hud.setTurn(winner);
      this.table.setGlow([cardKey(trick.plays.find((p) => p.seat === winner)!.card)]);
      if (this.settings.pauseAfterTrick && !this.settings.autoplay) await this.hud.waitForTap("Tap to continue");
      else await sleep(1100 * this.table.speed * pace);
      if (!this.alive(gen)) return;
      this.table.setGlow([]);
      playSound("collect");
    }
    await this.table.sync(this.layout(after), { duration: (finishedTrick ? 520 : 380) * pace });
  }

  private async finishHand(gen: number): Promise<void> {
    const hand = this.match.hand;
    this.clearQueue();
    this.hud.setTurn(null);
    if (this.settings.autoplay && hand.result!.kind !== "thrownIn") return;
    // The last trick is in its pile and the score has counted it: now the hand's moment, over the pause before the result.
    celebrate("hand", { table: this.table, hand });
    // The hand that ends the match has no panel of its own: the match's result says how it went (one tap
    // fewer). With no panel to hold the table still, a euchre, march or loner that ended it gets its beat here.
    const last = this.set === null && this.match.winner !== null;
    await sleep((last && handMoment(hand) ? 1100 : 500) * this.table.speed);
    if (!this.alive(gen) || last) return;
    const { headline, lines } = handSummary(hand, this.match.scores);
    // A line of the game's own under the result (the one-time offer of sound: see main.ts).
    const extra = this.events.resultNote?.(hand);
    if (extra) lines.push(extra);
    // A set (Today's deal) names the button under its last hand itself.
    const setOver = this.set !== null && this.match.handNumber >= this.set.hands;
    const next = setOver ? (this.set!.lastLabel ?? "Final result") : "Next hand";
    await this.hud.showPanel(headline, lines, [{ id: "next", label: next, primary: true }], { escapeId: "next" });
  }
}

const FINISHING_NOTE = "Finishing the hand…";
const reducedMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
const TAKE_BACK_NOTE = "Tap the card again to take it back";
const TAKE_BACK_HINT_KEY = "euchre.takeBackHint";
const TAKE_BACK_HINTS = 3;
const SITTING_OUT_NOTE = "Partner is going alone. You sit this hand out.";

/** Why a card can't be played: the rule, not advice. */
export function followNote(hand: HandState, seat: Seat = HUMAN): (string | Node)[] {
  if (hand.phase !== "play" || hand.trump === null || !hand.trick) return [];
  const led = ledSuit(hand.trick, hand.trump);
  if (led === null) return [];
  const note: (string | Node)[] = ["You must follow suit: ", suitSpan(led), ` ${SUIT_NAMES[led].toLowerCase()}${led === hand.trump ? " (trump)" : ""} led`];
  const left = hand.hands[seat]!.find((c) => c.suit !== hand.trump && effectiveSuit(c, hand.trump) === hand.trump);
  const first = hand.trick.plays[0]!.card;
  const ledLeft = led === hand.trump && first.suit !== hand.trump;
  // The left bower is the one card whose printed suit isn't the suit it counts as.
  const bower = ledLeft ? first : led === hand.trump ? left : undefined;
  if (bower) note.push(" · the ", cardText(bower), " counts as trump");
  return note;
}

export function bidLabel(action: Action, isDealer: boolean): (string | Node)[] {
  const alone = "alone" in action && action.alone ? " alone" : "";
  switch (action.type) {
    case "pass":
      return ["Pass"];
    case "orderUp":
      return [(isDealer ? "Picking it up" : "Order it up") + alone];
    case "callTrump":
      return [suitSpan(action.suit), ` ${SUIT_NAMES[action.suit]}${alone}`];
    default:
      return [""];
  }
}

export function seatName(seat: Seat): string {
  return SEAT_NAMES[seat]!;
}

function randomSeed(): number {
  return crypto.getRandomValues(new Uint32Array(1))[0]!;
}
