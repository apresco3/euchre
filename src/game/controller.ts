import { BotClient } from "../ai/client";
import { cardKey } from "../engine/cards";
import { type Action, type HandState, type Seat, type Trick, legalActions, teamOf } from "../engine/hand";
import { type MatchState, applyMatchAction, createMatch, nextHand } from "../engine/match";
import { mixSeed } from "../engine/rng";
import { observe } from "../engine/view";
import { type Placement, dealOrder, deckPlacement, layoutTable } from "../table/layout";
import type { Table3D } from "../table/scene";
import { type Hud, SEAT_NAMES, SUIT_NAMES, TEAM_NAMES, suitSpan } from "../ui/hud";

/** Runs a match: deals, asks you or the bots for each move, and animates the table. */

export const HUMAN: Seat = 0;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface GameSettings {
  /** Sampled deals per bot decision. */
  readonly botSamples: number;
  /** Development aid: a bot plays your seat and result panels are skipped. */
  readonly autoplay?: boolean;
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

  /** Starts a new match, abandoning any in progress. The same seed deals the same cards. */
  async newMatch(seed = randomSeed()): Promise<void> {
    const gen = ++this.generation;
    this.match = createMatch({ seed });
    this.notify(this.events.onMatchStart);
    await this.run(gen);
  }

  /** Shows a finished match on the table without playing, e.g. one opened from a shared link. */
  show(match: MatchState): void {
    this.generation++;
    this.match = match;
    this.hud.clearBids();
    this.refreshHud();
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

  private async run(gen: number): Promise<void> {
    this.hud.setScores(this.match.scores);
    await this.deal(gen);
    while (this.alive(gen)) {
      const hand = this.match.hand;
      this.refreshHud();

      if (hand.phase === "done") {
        this.notify(this.events.onHandFinished);
        await this.finishHand(gen);
        if (!this.alive(gen)) return;
        if (this.match.winner !== null) {
          const choice = await this.onMatchOver(this.match);
          if (!this.alive(gen)) return;
          void this.newMatch(choice === "rematch" ? this.match.seed : undefined);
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
    this.hud.setTurn(hand.phase === "done" ? null : hand.turn);
    this.hud.setTrump(hand.trump, hand.maker, hand.alone);
    this.hud.setSittingOut(hand.phase === "bid1" || hand.phase === "bid2" ? null : hand.sittingOut);
    if (hand.phase === "play" || hand.phase === "done") {
      const tricks = [0, 0];
      for (const t of hand.tricks) tricks[teamOf(t.winner!)]!++;
      this.hud.setTricks(tricks);
    } else this.hud.setTricks(null);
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
          isDealer: hand.dealer === HUMAN,
          suits,
          canPass: legal.some((a) => a.type === "pass"),
          upcardSuit: hand.upcard.suit,
        });
      }
      case "discard":
      case "play":
        return this.pickCard(hand);
      case "done":
        throw new Error("No move to make");
    }
  }

  private pickCard(hand: HandState): Promise<Action> {
    const legal = legalActions(hand);
    const byKey = new Map(legal.flatMap((a) => (a.type === "play" || a.type === "discard" ? [[cardKey(a.card), a] as const] : [])));
    const handKeys = hand.hands[HUMAN]!.map(cardKey);
    this.hud.setNote(hand.phase === "discard" ? "Choose a card to discard" : "");
    return new Promise((resolve) => {
      this.table.setInteractive(new Set(byKey.keys()), (key) => {
        this.table.setInteractive(new Set(), null);
        this.hud.setNote("");
        resolve(byKey.get(key)!);
      }, handKeys);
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
    const after = this.match.hand;

    if (action.type === "pass" || action.type === "orderUp" || action.type === "callTrump") {
      this.hud.showBid(seat, bidLabel(action, seat === before.dealer));
    }
    if (action.type === "play" && before.tricks.length === 0 && before.trick!.plays.length === 0) this.hud.clearBids();
    this.refreshHud();

    const finishedTrick = action.type === "play" && after.tricks.length > before.tricks.length;
    if (finishedTrick) {
      this.hud.setTurn(null);
      await this.table.sync(this.layout(after, after.tricks.at(-1)!), { duration: 320 });
      await sleep(1000 * this.table.speed);
      if (!this.alive(gen)) return;
    }
    await this.table.sync(this.layout(after), { duration: finishedTrick ? 520 : 380 });
  }

  private async finishHand(gen: number): Promise<void> {
    const result = this.match.hand.result!;
    this.hud.setTurn(null);
    if (result.kind === "thrownIn") {
      await this.hud.showPanel("Thrown in", ["Everyone passed. The deal moves on."], [{ id: "next", label: "Next hand", primary: true }]);
      return;
    }
    if (this.match.winner !== null || this.settings.autoplay) return;
    await sleep(500 * this.table.speed);
    if (!this.alive(gen)) return;
    const hand = this.match.hand;
    const makers = TEAM_NAMES[result.makers];
    const scorers = TEAM_NAMES[result.scoringTeam];
    const headline =
      result.scoringTeam !== result.makers ? "Euchred!" : result.points === 4 ? "Loner march!" : result.points === 2 ? "March!" : "Made it";
    const detail = `${makers} called ${SUIT_NAMES[hand.trump!]} and took ${result.makerTricks} ${result.makerTricks === 1 ? "trick" : "tricks"}.`;
    await this.hud.showPanel(headline, [detail, `${scorers} +${result.points}`], [{ id: "next", label: "Next hand", primary: true }]);
  }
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
