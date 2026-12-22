import { type Card, RANKS, SUITS, cardEquals, cardKey, createDeck } from "../engine/cards";
import {
  type Action,
  type HandResult,
  type HandState,
  type LoggedAction,
  type Rules,
  type Seat,
  type Team,
  type Trick,
  NEW_GAME_RULES,
  SEATS,
  applyAction,
  isLegal,
} from "../engine/hand";
import { type DealKey, type MatchState, applyMatchAction, createMatch, newDealKey, nextHand, sealDeals } from "../engine/match";
import { actionChar, charAction, decodeMatch, encodeRecord } from "../engine/record";
import { matchHands } from "../engine/timeline";
import { type PlayerView, observe } from "../engine/view";

/**
 * The rules of a table shared by several browsers. Nothing here talks to a server, so all of it is
 * unit tested (protocol.test.ts); tables.ts and host.ts carry these messages over Supabase.
 *
 * Who knows what:
 *   - The host's browser runs the real match. It alone holds the seed and the secret every hand is
 *     dealt from (DealKey in engine/match.ts), so it alone can work out every hand.
 *   - Everyone gets the PublicState: what a person standing at the table could see.
 *   - Each player also gets their own PrivateHand, and nobody else's.
 *   - When the match is over both are published, so everyone can replay and review it.
 * A player's browser never receives a hidden card, so reading its memory gives nothing away. The
 * host's browser does hold them: a host who opens the developer tools can see every hand.
 *
 * Seats: the host numbers the seats 0 to 3 round the table. Each browser turns that round so its own
 * player is seat 0 (South, "You"), which is the chair the rest of the app always draws you in.
 * A match turned this way is the same match (same seed, same moves, the first dealer turned too),
 * so the review, the replay and the history work on it unchanged.
 */

/** What the whole table can see. Seats here are the table's own numbering. */
export interface PublicState {
  /** Goes up with every change the host publishes. */
  readonly v: number;
  readonly handNumber: number;
  readonly scores: readonly [number, number];
  readonly winner: Team | null;
  /** The hand as a bystander sees it: `hand` is empty and `discarded` is null. */
  readonly view: PlayerView;
  readonly result: HandResult | null;
  /** Once the match is over: what it takes to replay it. */
  readonly final?: FinalRecord;
  /**
   * The moves a bot made for someone sitting at the table (their time was up, or they were away), each
   * counted from the first move of the match. Left out when there are none.
   */
  readonly covered?: readonly number[];
  /** The host asks to show, or is showing, everyone's cards to people watching (see openTable.ts). */
  readonly open?: OpenNotice;
}

/** What the players are told about the host sharing the table with everyone's cards. */
export interface OpenNotice {
  /** Names this time of asking, so an answer given once isn't asked for again. */
  readonly ask: string;
  /** The host has asked again after a no. */
  readonly again?: true;
  /** Everyone seated has said yes: hands that are over are being shown. */
  readonly on: boolean;
  readonly watching: number;
}

export interface FinalRecord {
  readonly seed: number;
  readonly key?: DealKey;
  readonly firstDealer: Seat;
  readonly rules: Rules;
  /** One character per move (engine/record.ts). */
  readonly actions: string;
}

/** One player's own cards for a hand. */
export interface PrivateHand {
  readonly handNumber: number;
  /** The five cards dealt. */
  readonly cards: readonly Card[];
  /** What this player discarded as dealer, once they have. */
  readonly discarded: Card | null;
}

/** A moment of a match from one chair, turned so that chair is seat 0. This is all a screen needs to draw. */
export interface Frame {
  readonly handNumber: number;
  /** The viewer's team first. */
  readonly scores: readonly [number, number];
  readonly winner: Team | null;
  readonly view: PlayerView;
  readonly result: HandResult | null;
  /** Seat names, the viewer's first. */
  readonly names: readonly string[];
}

/** A move asked for by a player: where in the match they think it goes, and the move. */
export interface Intent {
  readonly handNumber: number;
  readonly step: number;
  readonly action: Action;
}

/** The code a player sends to say they have seen a hand's result and are ready for the next deal. */
export const READY_CODE = 63;
/** A player's answer to the host asking to show everyone's cards. A host on an older version ignores both. */
export const OPEN_YES_CODE = 62;
export const OPEN_NO_CODE = 61;

// ---------------------------------------------------------------------------------------------
// Turning the table.
// ---------------------------------------------------------------------------------------------

/** Where table seat `seat` sits for the player in table seat `me`. */
export const toLocal = (seat: Seat, me: Seat): Seat => ((seat - me + 4) % 4) as Seat;
export const toTable = (seat: Seat, me: Seat): Seat => ((seat + me) % 4) as Seat;
const localTeam = (team: Team, me: Seat): Team => ((team + me) % 2) as Team;

function turnTrick(t: Trick, me: Seat): Trick {
  return { leader: toLocal(t.leader, me), winner: t.winner === null ? null : toLocal(t.winner, me), plays: t.plays.map((p) => ({ seat: toLocal(p.seat, me), card: p.card })) };
}

function turnView(view: PlayerView, me: Seat): PlayerView {
  const handSizes: number[] = [];
  for (const seat of SEATS) handSizes[toLocal(seat, me)] = view.handSizes[seat]!;
  return {
    ...view,
    seat: toLocal(view.seat, me),
    dealer: toLocal(view.dealer, me),
    turn: toLocal(view.turn, me),
    maker: view.maker === null ? null : toLocal(view.maker, me),
    sittingOut: view.sittingOut === null ? null : toLocal(view.sittingOut, me),
    handSizes,
    bids: view.bids.map((e) => ({ seat: toLocal(e.seat, me), action: e.action })),
    tricks: view.tricks.map((t) => turnTrick(t, me)),
    trick: view.trick ? turnTrick(view.trick, me) : null,
  };
}

function turnResult(result: HandResult | null, me: Seat): HandResult | null {
  if (!result || result.kind === "thrownIn") return result;
  return { ...result, makers: localTeam(result.makers, me), scoringTeam: localTeam(result.scoringTeam, me) };
}

const turnScores = (scores: readonly [number, number], me: Seat): [number, number] => (me % 2 === 0 ? [scores[0], scores[1]] : [scores[1], scores[0]]);

// ---------------------------------------------------------------------------------------------
// The host's side.
// ---------------------------------------------------------------------------------------------

export type Refusal = "over" | "not-your-turn" | "stale" | "illegal";

/** The real match, held by the host. */
export class TableGame {
  private version = 0;
  /** See PublicState.covered. */
  private covered: number[] = [];

  private constructor(public match: MatchState) {}

  static create(seed: number, rules: Rules = NEW_GAME_RULES, key?: DealKey): TableGame {
    return new TableGame(createMatch({ seed, rules, key }));
  }

  /**
   * A new match for a table: every hand of it dealt from a secret, so that the cards a player has seen
   * say nothing about the ones to come (a seed alone could be found from them by trying them all).
   */
  static start(): TableGame {
    return TableGame.create(crypto.getRandomValues(new Uint32Array(1))[0]!, NEW_GAME_RULES, newDealKey(1));
  }

  /** Picks a match back up from the seed and the moves so far; null if they don't make a legal match. */
  static restore(seed: number, firstDealer: Seat, actions: string, rules: Rules = NEW_GAME_RULES, key?: DealKey, covered: readonly number[] = []): TableGame | null {
    try {
      let match = createMatch({ seed, rules, firstDealer, key });
      for (const char of actions) {
        if (match.winner !== null) return null;
        if (match.hand.phase === "done") match = nextHand(match);
        const action = charAction(char);
        if (!isLegal(match.hand, action)) return null;
        match = applyMatchAction(match, action);
      }
      const game = new TableGame(match);
      game.version = actions.length + match.handNumber - 1;
      game.covered = covered.filter((n) => Number.isInteger(n) && n >= 0 && n < actions.length);
      return game;
    } catch {
      return null;
    }
  }

  get seed(): number {
    return this.match.seed;
  }

  /** From the next deal on, hands come from a secret that finished hands don't give away (engine/match.ts). */
  seal(): void {
    this.match = sealDeals(this.match);
  }

  /** Goes up with every move and every deal. */
  get v(): number {
    return this.version;
  }

  get firstDealer(): Seat {
    return matchHands(this.match)[0]!.dealer;
  }

  /** Every move so far, one character each. */
  get actions(): string {
    return matchHands(this.match)
      .flatMap((hand) => hand.log.map((e) => actionChar(e.action)))
      .join("");
  }

  get over(): boolean {
    return this.match.winner !== null;
  }

  /** Whose move it is, or null between hands and after the match. */
  get turn(): Seat | null {
    return this.match.winner !== null || this.match.hand.phase === "done" ? null : this.match.hand.turn;
  }

  /** Why a move asked for by the player in `seat` can't be made, or null if it can. */
  check(seat: Seat, intent: Intent): Refusal | null {
    const hand = this.match.hand;
    if (this.match.winner !== null) return "over";
    if (intent.handNumber !== this.match.handNumber || intent.step !== hand.log.length) return "stale";
    if (hand.phase === "done" || hand.turn !== seat) return "not-your-turn";
    return isLegal(hand, intent.action) ? null : "illegal";
  }

  /** Makes a player's move if it is theirs to make and legal; returns why not otherwise. */
  submit(seat: Seat, intent: Intent): Refusal | null {
    const refusal = this.check(seat, intent);
    if (refusal === null) this.play(intent.action);
    return refusal;
  }

  /** Makes a move for whoever's turn it is (the host's own bots; `cover`: in a chair somebody sits in). Throws on an illegal one. */
  play(action: Action, cover = false): void {
    const n = this.actions.length;
    this.match = applyMatchAction(this.match, action);
    if (cover) this.covered.push(n);
    this.version++;
  }

  /** Deals the next hand once this one is over. */
  deal(): void {
    this.match = nextHand(this.match);
    this.version++;
  }

  publicState(): PublicState {
    const { match } = this;
    const view: PlayerView = { ...observe(match.hand, 0), hand: [], discarded: null };
    return {
      v: this.version,
      handNumber: match.handNumber,
      scores: [match.scores[0], match.scores[1]],
      winner: match.winner,
      view,
      result: match.hand.result,
      ...(this.covered.length > 0 ? { covered: [...this.covered] } : {}),
      ...(match.winner === null ? {} : { final: { seed: match.seed, ...(match.key ? { key: match.key } : {}), firstDealer: this.firstDealer, rules: match.rules, actions: this.actions } }),
    };
  }

  /** The cards dealt to a seat this hand (not the upcard a dealer picks up, which everyone saw). */
  privateHand(seat: Seat): PrivateHand {
    const hand = this.match.hand;
    const played = [...hand.tricks, ...(hand.trick ? [hand.trick] : [])].flatMap((t) => t.plays.filter((p) => p.seat === seat).map((p) => p.card));
    const discarded = seat === hand.dealer ? hand.discarded : null;
    const pickedUp = seat === hand.dealer && hand.log.some((e) => e.action.type === "orderUp") && hand.sittingOut !== seat;
    // Everything this seat has held, less the upcard if they picked it up: what they were dealt.
    let cards = [...hand.hands[seat]!, ...played, ...(discarded ? [discarded] : [])];
    if (pickedUp) cards = cards.filter((c) => !cardEquals(c, hand.upcard));
    return { handNumber: this.match.handNumber, cards, discarded };
  }
}

// ---------------------------------------------------------------------------------------------
// A player's side.
// ---------------------------------------------------------------------------------------------

/** All the cards played so far this hand, with who played them. */
function plays(view: PlayerView): { seat: Seat; card: Card }[] {
  return [...view.tricks, ...(view.trick ? [view.trick] : [])].flatMap((t) => t.plays);
}

/**
 * What the player in table seat `me` sees: the public state with their own cards put in, turned
 * to their chair. Null while their cards for this hand haven't arrived (or don't add up yet).
 * `pendingDiscard` is a discard this player has just asked for that the host hasn't confirmed.
 */
export function buildFrame(pub: PublicState, mine: PrivateHand | null, me: Seat, names: readonly string[], pendingDiscard: Card | null = null): Frame | null {
  if (!mine || mine.handNumber !== pub.handNumber) return null;
  const view = pub.view;
  const dealer = view.dealer === me;
  let hand = [...mine.cards];
  if (dealer && view.pickedUp) hand.push(view.upcard);
  const discarded = !dealer || !view.pickedUp || view.phase === "discard" ? null : (mine.discarded ?? pendingDiscard);
  const gone = plays(view)
    .filter((p) => p.seat === me)
    .map((p) => p.card);
  if (discarded) gone.push(discarded);
  hand = hand.filter((c) => !gone.some((g) => cardEquals(g, c)));
  if (hand.length !== view.handSizes[me]) return null;
  const local = turnView({ ...view, seat: me, hand, discarded }, me);
  const turned: string[] = [];
  for (const seat of SEATS) turned[toLocal(seat, me)] = names[seat] ?? "";
  return { handNumber: pub.handNumber, scores: turnScores(pub.scores, me), winner: pub.winner === null ? null : localTeam(pub.winner, me), view: local, result: turnResult(pub.result, me), names: turned };
}

/** The frame for a match held whole (a solo game, or the host's own): seat 0's view of it. */
export function frameOfMatch(match: MatchState, names: readonly string[]): Frame {
  return { handNumber: match.handNumber, scores: [match.scores[0], match.scores[1]], winner: match.winner, view: observe(match.hand, 0), result: match.hand.result, names };
}

/** The finished match as the player in table seat `me` saw it: they are South, their team is team 0. */
export function localMatch(final: FinalRecord, me: Seat): MatchState | null {
  try {
    return decodeMatch(encodeRecord(final.seed, toLocal(final.firstDealer, me), final.rules, final.actions, final.key));
  } catch {
    return null;
  }
}

/** How many moves a hand has had, counted from what a player can see of it. */
export function stepsIn(view: PlayerView): number {
  const discarded = view.pickedUp && (view.phase === "play" || view.phase === "done") ? 1 : 0;
  return view.bids.length + discarded + plays(view).length;
}

// ---------------------------------------------------------------------------------------------
// Drawing a hand without knowing the hidden cards.
//
// The table draws 24 card objects and moves each by name. A player's browser knows only some of
// the names, so the face-down cards are given names from those it hasn't seen, any way round: they
// all look alike from the back. When a card is played from a hand that the made-up deal had put
// somewhere else, the two are swapped while both are still face down (nothing moves on screen), and
// then the card is turned over and played from the right hand.
// ---------------------------------------------------------------------------------------------

/** Where the unseen cards are imagined to be: the three other hands (seats 1 to 3), the dealer's discard, the kitty. */
export interface Hidden {
  readonly handNumber: number;
  readonly hands: readonly (readonly Card[])[];
  readonly discard: readonly Card[];
  readonly kitty: readonly Card[];
}

function lastNot(cards: readonly Card[], test: (c: Card) => boolean): number {
  for (let i = cards.length - 1; i >= 0; i--) if (!test(cards[i]!)) return i;
  return -1;
}

function hiddenPool(view: PlayerView): Card[] {
  const seen = [...view.hand, ...plays(view).map((p) => p.card)];
  if (view.discarded) seen.push(view.discarded);
  // The upcard is out of sight only once another player has picked it up.
  if (!view.pickedUp || view.dealer === 0) seen.push(view.upcard);
  return createDeck().filter((c) => !seen.some((s) => cardEquals(s, c)));
}

/**
 * The made-up places of the unseen cards for `frame`, carried on from `prev` where possible.
 * `before` is `prev` with the swaps made that let the newly shown cards come from the right hands:
 * lay it out (instantly) before animating to the result.
 */
export function imagine(frame: Frame, prev: Hidden | null): { hidden: Hidden; before: Hidden | null } {
  const view = frame.view;
  const pool = hiddenPool(view);
  const inPool = (c: Card) => pool.some((p) => cardEquals(p, c));
  const upcard = (c: Card) => cardEquals(c, view.upcard);
  const need = [0, view.handSizes[1]!, view.handSizes[2]!, view.handSizes[3]!];
  const discardNeed = view.pickedUp && view.dealer !== 0 && view.phase !== "discard" ? 1 : 0;

  let before: Hidden | null = null;
  let hands: Card[][] = [[], [], [], []];
  let discard: Card[] = [];
  let kitty: Card[] = [];
  if (prev && prev.handNumber === frame.handNumber) {
    hands = prev.hands.map((h) => [...h]);
    discard = [...prev.discard];
    kitty = [...prev.kitty];
    const groups = [...hands, discard, kitty];
    // A card just shown that was imagined elsewhere changes places with one from the hand it came from.
    for (const play of plays(view)) {
      const from = hands[play.seat]!;
      if (play.seat === 0 || from.some((c) => cardEquals(c, play.card))) continue;
      const at = groups.find((g) => g.some((c) => cardEquals(c, play.card)));
      if (!at || from.length === 0) continue;
      // Not the upcard, if there is a choice: everyone saw that go into the dealer's hand.
      let give = lastNot(from, upcard);
      if (give < 0) give = from.length - 1;
      const i = at.findIndex((c) => cardEquals(c, play.card));
      [at[i], from[give]] = [from[give]!, at[i]!];
    }
    before = { handNumber: prev.handNumber, hands: hands.map((h) => [...h]), discard: [...discard], kitty: [...kitty] };
    hands = hands.map((h) => h.filter(inPool));
    discard = discard.filter(inPool);
    kitty = kitty.filter(inPool);
  }

  // Make every group the size it should be: what is over goes to wherever is short.
  const groups: { cards: Card[]; need: number }[] = [
    ...[1, 2, 3].map((s) => ({ cards: hands[s]!, need: need[s]! })),
    { cards: discard, need: discardNeed },
    { cards: kitty, need: 3 },
  ];
  const placed = groups.flatMap((g) => g.cards);
  const spare = pool.filter((c) => !placed.some((p) => cardEquals(p, c)));
  for (const g of groups) {
    while (g.cards.length > g.need) {
      let drop = lastNot(g.cards, upcard);
      if (drop < 0) drop = g.cards.length - 1;
      spare.push(...g.cards.splice(drop, 1));
    }
  }
  // The upcard goes to the dealer's hand first: that is where everyone saw it go.
  spare.sort((a, b) => Number(upcard(b)) - Number(upcard(a)));
  const dealerGroup = view.dealer === 0 ? null : groups[view.dealer - 1]!;
  for (const g of dealerGroup ? [dealerGroup, ...groups.filter((x) => x !== dealerGroup)] : groups) {
    while (g.cards.length < g.need && spare.length > 0) g.cards.push(spare.shift()!);
  }
  return { hidden: { handNumber: frame.handNumber, hands: [[], hands[1]!, hands[2]!, hands[3]!], discard, kitty }, before };
}

/** A whole hand for the table to lay out: the viewer's real cards and everything public, the rest as imagined. */
export function imaginedState(frame: Frame, hidden: Hidden): HandState {
  const view = frame.view;
  const log: LoggedAction[] = [...view.bids];
  const discarded = view.discarded ?? hidden.discard[0] ?? null;
  if (view.pickedUp && (view.phase === "play" || view.phase === "done") && discarded) log.push({ seat: view.dealer, action: { type: "discard", card: discarded } });
  for (const p of plays(view)) log.push({ seat: p.seat, action: { type: "play", card: p.card } });
  return {
    rules: view.rules,
    dealer: view.dealer,
    hands: [view.hand, hidden.hands[1]!, hidden.hands[2]!, hidden.hands[3]!],
    upcard: view.upcard,
    kitty: hidden.kitty,
    phase: view.phase,
    turn: view.turn,
    trump: view.trump,
    maker: view.maker,
    alone: view.alone,
    sittingOut: view.sittingOut,
    discarded,
    tricks: view.tricks,
    trick: view.trick,
    log,
    result: frame.result,
  };
}

/**
 * The frame after the viewer's own move, worked out on the spot so their card moves at once instead
 * of waiting for the host. Only what they can see goes into it, so it matches what the host sends next.
 */
export function afterOwnMove(frame: Frame, state: HandState, action: Action): Frame {
  const next = applyAction(state, action);
  const scores: [number, number] = [frame.scores[0], frame.scores[1]];
  const result = next.result;
  if (result?.kind === "played") scores[result.scoringTeam] += result.points;
  const winner = result?.kind === "played" && scores[result.scoringTeam] >= state.rules.pointsToWin ? result.scoringTeam : null;
  return { ...frame, scores, winner, view: observe(next, 0), result };
}

/** Whether a frame is well formed enough to draw: for frames that arrive from other browsers. */
export function soundFrame(raw: unknown): raw is Frame {
  const f = raw as Partial<Frame> | null;
  if (!f || typeof f !== "object" || !Number.isInteger(f.handNumber) || !Array.isArray(f.scores) || !Array.isArray(f.names) || f.names.length !== 4) return false;
  const v = f.view as Partial<PlayerView> | undefined;
  if (!v || typeof v !== "object" || !Array.isArray(v.hand) || !Array.isArray(v.handSizes) || !Array.isArray(v.bids) || !Array.isArray(v.tricks)) return false;
  if (![0, 1, 2, 3].includes(v.dealer as number) || ![0, 1, 2, 3].includes(v.turn as number) || !v.upcard || !v.rules) return false;
  if (!["bid1", "discard", "bid2", "play", "done"].includes(v.phase as string)) return false;
  const card = (c: unknown): boolean => {
    const x = c as Partial<Card> | null;
    return !!x && typeof x === "object" && (SUITS as readonly unknown[]).includes(x.suit) && (RANKS as readonly unknown[]).includes(x.rank);
  };
  const tricks = [...v.tricks, ...(v.trick ? [v.trick] : [])] as Trick[];
  if (!tricks.every((t) => t && Array.isArray(t.plays) && t.plays.every((p) => p && card(p.card) && [0, 1, 2, 3].includes(p.seat)))) return false;
  const all = [...(v.hand as Card[]), ...tricks.flatMap((t) => t.plays.map((p) => p.card))];
  if (!all.every(card) || !card(v.upcard)) return false;
  // No card twice, and the hand sizes are possible.
  if (new Set(all.map(cardKey)).size !== all.length) return false;
  if (v.handSizes.length !== 4 || !v.handSizes.every((n) => Number.isInteger(n) && n >= 0 && n <= 6) || v.handSizes[0] !== v.hand.length) return false;
  // A name at a table is 20 characters at most, a bot's a little more; nothing longer is put on the screen.
  return f.names.every((n) => typeof n === "string" && n.length <= 40);
}
