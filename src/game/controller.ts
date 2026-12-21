import { BotClient } from "../ai/client";
import { cardKey, effectiveSuit } from "../engine/cards";
import { type Action, type HandState, type Seat, type Trick, ledSuit, legalActions, teamOf } from "../engine/hand";
import { type MatchState, applyMatchAction, createMatch, nextHand } from "../engine/match";
import { mixSeed } from "../engine/rng";
import { matchHands } from "../engine/timeline";
import { observe } from "../engine/view";
import { type Placement, dealOrder, deckPlacement, layoutTable } from "../table/layout";
import type { Table3D } from "../table/scene";
import { type Hud, SEAT_NAMES, SUIT_NAMES, cardText, suitSpan } from "../ui/hud";
import { playSound } from "../ui/sound";
import { handSummary } from "../ui/summary";
import { saveMatch } from "./save";

/** Runs a match: deals, asks you or the bots for each move, and animates the table. */

export const HUMAN: Seat = 0;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface GameSettings {
  /** Sampled deals per bot decision. */
  readonly botSamples: number;
  /** Development aid: a bot plays your seat and result panels are skipped. */
  readonly autoplay?: boolean;
  /** Leave each finished trick in the middle until the player taps. */
  pauseAfterTrick?: boolean;
  /** Play the player's last card of a hand for them. */
  autoPlayLast?: boolean;
}

/** Hooks for following a live match from outside; they must not block the game. */
export interface GameEvents {
  /** A new match is about to be dealt. */
  readonly onMatchStart?: (match: MatchState) => void;
  /** A hand just reached its end (the last entry of the match's hands), before its result is shown. */
  readonly onHandFinished?: (match: MatchState) => void;
}

/** What to do after a match: a fresh deal, or the same cards again. */
export type MatchEndChoice = "new" | "rematch";

export class GameController {
  private match: MatchState;
  private readonly bot = new BotClient();
  /** Set while a new match is requested mid-game, to abandon the current loop. */
  private generation = 0;
  /** While you are choosing a card: which ones are allowed, and why the others aren't. */
  private picking: { legal: ReadonlySet<string>; refusal: (string | Node)[]; note: string } | null = null;

  constructor(
    private readonly table: Table3D,
    private readonly hud: Hud,
    private readonly settings: GameSettings,
    /** Called when a match ends; resolves with what the player wants next. */
    private readonly onMatchOver: (match: MatchState) => Promise<MatchEndChoice>,
    private readonly events: GameEvents = {},
  ) {
    this.match = createMatch({ seed: randomSeed() });
  }

  get current(): MatchState {
    return this.match;
  }

  /** Whether a match is under way that a new game would throw away. */
  get inProgress(): boolean {
    return this.match.winner === null && (this.match.history.length > 0 || this.match.hand.log.length > 0);
  }

  /** Starts a new match, abandoning any in progress. Passing a match deals the same cards again. */
  async newMatch(same?: MatchState): Promise<void> {
    const gen = this.begin(
      same
        ? createMatch({ seed: same.seed, rules: same.rules, firstDealer: matchHands(same)[0]?.dealer })
        : createMatch({ seed: randomSeed() }),
    );
    this.save();
    await this.run(gen, true);
  }

  /** Picks a saved, unfinished match back up where it stopped. */
  async resume(saved: MatchState): Promise<void> {
    // Saved between hands: the result was already seen, so go straight to the next deal.
    const match = saved.hand.phase === "done" && saved.winner === null ? nextHand(saved) : saved;
    const gen = this.begin(match);
    const hand = match.hand;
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
    }
    await this.run(gen, fresh);
  }

  /** Clears the table's state for a match that is about to be played. */
  private begin(match: MatchState): number {
    const gen = ++this.generation;
    this.picking = null;
    this.hud.dismiss();
    this.hud.clearBids();
    this.table.setGlow([]);
    this.table.setInteractive(new Set(), null);
    this.match = match;
    this.notify(this.events.onMatchStart);
    return gen;
  }

  private save(): void {
    if (!this.settings.autoplay) saveMatch(this.match);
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
    const picking = this.picking;
    if (picking && !picking.legal.has(key) && hand.hands[HUMAN]!.some((c) => cardKey(c) === key)) {
      this.table.shake(key);
      this.hud.flashNote(picking.refusal, picking.note);
    }
  }

  /** Shows a finished match on the table without playing, e.g. one opened from a shared link. */
  show(match: MatchState): void {
    this.generation++;
    this.match = match;
    this.picking = null;
    this.hud.dismiss();
    this.hud.clearBids();
    this.table.setGlow([]);
    this.refreshHud();
    this.hud.lastTrickButton.hidden = true;
    this.table.setPeekable(new Set());
    this.table.setInteractive(new Set(), null);
    this.relayout();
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
      const hand = this.match.hand;
      this.refreshHud();

      if (hand.phase === "done") {
        this.notify(this.events.onHandFinished);
        await this.finishHand(gen);
        if (!this.alive(gen)) return;
        if (this.match.winner !== null) {
          this.hud.lastTrickButton.hidden = true;
          const choice = await this.onMatchOver(this.match);
          if (!this.alive(gen)) return;
          void this.newMatch(choice === "rematch" ? this.match : undefined);
          return;
        }
        this.match = nextHand(this.match);
        await this.deal(gen);
        continue;
      }

      const seat = hand.turn;
      const action = seat === HUMAN && !this.settings.autoplay ? await this.humanAction(hand) : await this.botAction(hand);
      if (!this.alive(gen)) return;
      await this.apply(seat, action, gen);
    }
  }

  private refreshHud(): void {
    const hand = this.match.hand;
    this.hud.setScores(this.match.scores);
    this.hud.setDealer(hand.dealer);
    this.hud.setTurn(hand.phase === "done" ? null : hand.turn, this.turnTag(hand));
    this.hud.setTrump(hand.trump, hand.maker, hand.alone);
    this.hud.setSittingOut(hand.phase === "bid1" || hand.phase === "bid2" ? null : hand.sittingOut);
    // Once the upcard is turned face down, a chip keeps saying what it was.
    const pickedUp = hand.log.some((e) => e.action.type === "orderUp");
    this.hud.setTurnedDown(hand.phase !== "bid1" && !pickedUp ? hand.upcard : null);
    if (hand.phase === "play" || hand.phase === "done") {
      const tricks = [0, 0];
      for (const t of hand.tricks) tricks[teamOf(t.winner!)]!++;
      this.hud.setTricks(tricks);
    } else this.hud.setTricks(null);
    this.hud.lastTrickButton.hidden = hand.tricks.length === 0 || this.match.winner !== null;
    this.table.setPeekable(new Set(hand.tricks.flatMap((t) => t.plays.map((p) => cardKey(p.card)))));
    if (hand.tricks.length === 0) this.hud.hideLastTrick();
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

  private layout(hand: HandState, centerTrick: Trick | null = null) {
    return layoutTable(hand, HUMAN, { hand: this.table.handFrame(), centerTrick });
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
    this.hud.clearBids();
    this.refreshHud();
    this.table.setInteractive(new Set(), null);
    const gather = new Map<string, Placement>();
    const all = [...hand.hands.flat(), hand.upcard, ...hand.kitty];
    all.forEach((card, i) => gather.set(cardKey(card), deckPlacement(hand.dealer, 23 - i)));
    await this.table.sync(gather, { duration: 350 });
    if (!this.alive(gen)) return;
    playSound("deal");
    const order = dealOrder(hand);
    const delays = new Map([...order].map(([k, i]) => [k, i * 70]));
    await this.table.sync(this.layout(hand), { delays, duration: 380 });
  }

  private humanAction(hand: HandState): Promise<Action> {
    switch (hand.phase) {
      case "bid1":
      case "bid2": {
        const legal = legalActions(hand);
        const suits = [...new Set(legal.flatMap((a) => (a.type === "callTrump" ? [a.suit] : [])))];
        return this.hud.askBid({
          round: hand.phase === "bid1" ? 1 : 2,
          dealer: hand.dealer,
          suits,
          canPass: legal.some((a) => a.type === "pass"),
          upcard: hand.upcard,
        });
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
    if (hand.phase === "play" && cards.length === 1 && this.settings.autoPlayLast) {
      await sleep(450 * this.table.speed);
      return legal[0]!;
    }
    const note = hand.phase === "discard" ? "Choose a card to discard" : "";
    this.hud.setNote(note);
    return new Promise((resolve) => {
      this.picking = { legal: new Set(byKey.keys()), refusal: followNote(hand), note };
      this.table.setInteractive(new Set(byKey.keys()), (key) => {
        this.picking = null;
        this.table.setInteractive(new Set(), null);
        this.hud.setNote("");
        resolve(byKey.get(key)!);
      }, cards.map(cardKey));
    });
  }

  private async botAction(hand: HandState): Promise<Action> {
    const started = performance.now();
    const seed = mixSeed(this.match.seed, this.match.handNumber * 1000 + hand.log.length);
    const { action } = await this.bot.choose(observe(hand, hand.turn), { samples: this.settings.botSamples, seed });
    const thinking = hand.phase === "play" ? 650 : 900;
    await sleep(Math.max(0, thinking * this.table.speed - (performance.now() - started)));
    return action;
  }

  private async apply(seat: Seat, action: Action, gen: number): Promise<void> {
    const before = this.match.hand;
    this.match = applyMatchAction(this.match, action);
    this.save();
    const after = this.match.hand;

    if (action.type === "pass" || action.type === "orderUp" || action.type === "callTrump") {
      this.hud.showBid(seat, bidLabel(action, seat === before.dealer));
    }
    if (action.type === "play" && before.tricks.length === 0 && before.trick!.plays.length === 0) this.hud.clearBids();
    this.refreshHud();
    if (action.type === "play" || action.type === "discard") playSound("card");

    const finishedTrick = action.type === "play" && after.tricks.length > before.tricks.length;
    if (finishedTrick) {
      // The trick stays in the middle a moment, its winner's card and name lit, before it goes to their pile.
      const trick = after.tricks.at(-1)!;
      const winner = trick.winner!;
      this.hud.setTurn(null);
      await this.table.sync(this.layout(after, trick), { duration: 320 });
      if (!this.alive(gen)) return;
      this.hud.setTurn(winner);
      this.table.setGlow([cardKey(trick.plays.find((p) => p.seat === winner)!.card)]);
      if (this.settings.pauseAfterTrick && !this.settings.autoplay) await this.hud.waitForTap("Tap to continue");
      else await sleep(1100 * this.table.speed);
      if (!this.alive(gen)) return;
      this.table.setGlow([]);
      playSound("collect");
    }
    await this.table.sync(this.layout(after), { duration: finishedTrick ? 520 : 380 });
  }

  private async finishHand(gen: number): Promise<void> {
    const hand = this.match.hand;
    this.hud.setTurn(null);
    if (this.settings.autoplay && hand.result!.kind !== "thrownIn") return;
    await sleep(500 * this.table.speed);
    if (!this.alive(gen)) return;
    const { headline, lines } = handSummary(hand, this.match.scores);
    const next = this.match.winner !== null ? "Final result" : "Next hand";
    await this.hud.showPanel(headline, lines, [{ id: "next", label: next, primary: true }]);
  }
}

/** Why a card can't be played: the rule, not advice. */
function followNote(hand: HandState): (string | Node)[] {
  if (hand.phase !== "play" || hand.trump === null || !hand.trick) return [];
  const led = ledSuit(hand.trick, hand.trump);
  if (led === null) return [];
  const note: (string | Node)[] = ["You must follow suit: ", suitSpan(led), ` ${SUIT_NAMES[led].toLowerCase()}${led === hand.trump ? " (trump)" : ""} led`];
  const left = hand.hands[HUMAN]!.find((c) => c.suit !== hand.trump && effectiveSuit(c, hand.trump) === hand.trump);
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
