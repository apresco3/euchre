import { bestDiscard } from "../ai/heuristic";
import { type Card, type Suit, cardEquals, cardKey, createDeck } from "../engine/cards";
import { type Action, type Rules, type Seat, SEATS, isLegal, nextSeat, partnerOf, trickWinner } from "../engine/hand";
import { type MatchState, type OutsideDeal, applyMatchAction, createOutside, nextHand } from "../engine/match";
import { EgnError, FILE_TYPE, holds, readCard, suitOf } from "./notation";

/** A game file read and found to be euchre as played here; `toMatch` makes a match of it. */
export interface EgnGame {
  readonly title: string | null;
  /** By the file's seats: the first player, then clockwise. */
  readonly players: readonly [string, string, string, string];
  readonly start: readonly [number, number];
  readonly rules: Rules;
  readonly deals: readonly unknown[];
}

export interface Imported {
  readonly match: MatchState;
  /** Why the game stops before its file does, or null. */
  readonly stopped: string | null;
}

type Bag = Record<string, unknown>;
const isBag = (x: unknown): x is Bag => typeof x === "object" && x !== null && !Array.isArray(x);
const list = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);

/** Files longer than this are not games. */
const MAX_TEXT = 3_000_000;
const MAX_DEALS = 100;
/** A file with a fixed number of hands and no winning score: a target no such game reaches. */
const NO_TARGET = 63;

/** House rules a game here has no place for: [the file's name for it, what counts as off, how to say it]. */
const HOUSE_RULES: readonly (readonly [string, unknown, string])[] = [
  ["joker", false, "a joker in the deck"],
  ["min_rank", 9, "a deck with cards below the nine"],
  ["num_players", 4, "a different number of players"],
  ["dealer_bids_first", false, "the dealer bidding first"],
  ["partners_best", false, "passing your best card to a lone partner"],
  ["go_under", false, "swapping cards with the kitty"],
  ["farmers", false, "farmer's hands"],
  ["loner_march_score", 4, "a different score for a lone hand"],
  ["loner_euchred_score", 2, "a different score for euchring a lone hand"],
  ["super_euchre", false, "extra points for taking all five from the callers"],
  ["fast_break", false, "fast breaks"],
  ["four_trick_tokens", false, "points for taking four tricks"],
  ["loner_requires_all_tricks", false, "lone hands that must take all five tricks"],
  ["win_by_two", false, "having to win by two"],
  ["maker_must_take_one_more", false, "callers needing four tricks"],
];

const name = (raw: unknown, i: number, most = 24): string => {
  const said = typeof raw === "string" ? raw : isBag(raw) && typeof raw.name === "string" ? raw.name : "";
  // Control and direction marks would let one name rewrite the words round it.
  return said.replace(/[\p{C}]/gu, "").replace(/\s+/g, " ").trim().slice(0, most) || `Player ${i + 1}`;
};

/** Reads a file's text. Throws EgnError, with words for the player, for anything that can't be opened. */
export function readEgn(text: string): EgnGame {
  if (text.length > MAX_TEXT) throw new EgnError("That file is too big to be a game.");
  let file: unknown;
  try {
    file = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    throw new EgnError("That isn't an EGN file. If you have a packed one (.egnb), export the game again as .egn.");
  }
  if (!isBag(file)) throw new EgnError("That isn't an EGN file.");
  if (file.fileType === "Euchre Match Notation") throw new EgnError("That file holds a whole match of several games. Open its games one at a time, as .egn files.");
  if (file.fileType !== FILE_TYPE) throw new EgnError("That isn't an EGN file.");
  const meta = isBag(file.metadata) ? file.metadata : {};
  const deals = list(file.deals);
  if (deals.length === 0) throw new EgnError("There are no hands in that file.");
  if (deals.length > MAX_DEALS) throw new EgnError("That file has too many hands to be one game.");
  if (deals.some((d) => typeof d === "string")) throw new EgnError("The hands in that file are packed. Export the game again as plain .egn.");
  const players = list(meta.players);
  if (players.length > 4) throw new EgnError("Euchre Room only knows euchre for four players.");
  const rules = isBag(meta.ruleset) ? meta.ruleset : {};
  for (const [key, off, words] of HOUSE_RULES) if (rules[key] !== undefined && rules[key] !== off) throw new EgnError(`That game was played with a rule Euchre Room doesn't have: ${words}.`);
  const score = (i: number) => {
    const s = list(meta.initialScore)[i];
    return typeof s === "number" && Number.isInteger(s) && s >= 0 ? s : 0;
  };
  const fixed = typeof rules.num_deals === "number" && rules.num_deals > 0;
  const target = typeof rules.winning_score === "number" && Number.isInteger(rules.winning_score) && rules.winning_score > 0 ? rules.winning_score : fixed ? NO_TARGET : 10;
  const start = [score(0), score(1)] as const;
  if (target > NO_TARGET || start.some((s) => s >= target)) throw new EgnError("The score in that file doesn't make sense.");
  return {
    title: typeof meta.title === "string" ? name(meta.title, 0, 60) : null,
    players: [0, 1, 2, 3].map((i) => name(players[i], i)) as [string, string, string, string],
    start,
    rules: { stickTheDealer: rules.std !== false, pointsToWin: target, ...(rules.loner_lead === "LEFT_OF_LONER" ? { leadLeftOfLoner: true } : {}) },
    deals,
  };
}

/** A hand's deal and its moves. */
interface ReadDeal {
  readonly deal: OutsideDeal;
  readonly actions: readonly Action[];
}

/**
 * The game as a match, with the player in the file's seat `me` sitting South. Hands are taken up to the
 * first that is cut short or can't have been played as written; throws EgnError when not even one can.
 */
export function toMatch(game: EgnGame, me: Seat): Imported {
  const turn = (seat: number) => ((seat - me + 4) % 4) as Seat;
  const start: [number, number] = me % 2 === 0 ? [game.start[0], game.start[1]] : [game.start[1], game.start[0]];
  const read: ReadDeal[] = [];
  let stopped: string | null = null;
  let match: MatchState | null = null;
  for (const [i, raw] of game.deals.entries()) {
    if (match && match.winner !== null) {
      stopped = `The game was won in hand ${i}, so the hands after it are left out.`;
      break;
    }
    try {
      const next = readDeal(raw, game.rules, turn);
      const outside = { start, deals: [...read.map((r) => r.deal), next.deal] };
      let m: MatchState = match ? nextHand({ ...match, outside }) : createOutside(outside, game.rules, 0);
      for (const action of next.actions) {
        if (m.hand.phase === "done") throw new EgnError("it has moves after its end");
        if (!isLegal(m.hand, action)) throw new EgnError(action.type === "play" ? `the ${cardKey(action.card)} couldn't be played where it was` : "the bidding doesn't add up");
        m = applyMatchAction(m, action);
      }
      if (m.hand.phase !== "done") throw new EgnError("it isn't finished");
      read.push(next);
      match = m;
    } catch (error) {
      const why = error instanceof EgnError ? error.message : "it couldn't be read";
      if (!match) throw new EgnError(`The first hand can't be used: ${why}.`);
      stopped = `The review stops after hand ${i}. Hand ${i + 1} can't be used: ${why}.`;
      break;
    }
  }
  if (!match) throw new EgnError("There are no hands in that file.");
  // The same game always gets the same seed, so its review comes out the same each time.
  const seed = hash(read.map((r) => r.deal.deck.map(cardKey).join("")).join("/"));
  return { match: { ...match, seed, outside: { start, deals: read.map((r) => r.deal) } }, stopped };
}

const hash = (text: string): number => {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return h;
};

function readDeal(raw: unknown, rules: Rules, turn: (seat: number) => Seat): ReadDeal {
  if (!isBag(raw) || !isBag(raw.initialState)) throw new EgnError("it has no deal");
  const at = raw.initialState;
  if (typeof at.dealer !== "number" || ![0, 1, 2, 3].includes(at.dealer)) throw new EgnError("it doesn't say who dealt");
  const dealer = turn(at.dealer);
  const upcard = readCard(at.upCard);
  if (!upcard) throw new EgnError("it doesn't say which card was turned up");

  const phases = list(raw.phases).filter(isBag);
  const bidding = phases.find((p) => Array.isArray(p.calls));
  const played = phases.find((p) => Array.isArray(p.tricks));
  if (!bidding) throw new EgnError("it has no bidding");
  if (list(bidding.cardExchanges).length > 0) throw new EgnError("cards were swapped in it");
  if (typeof bidding.aloneDefender === "number" && bidding.aloneDefender >= 0) throw new EgnError("a defender went alone in it");
  const alone = bidding.isAlone === true || played?.isAlone === true;

  const actions: Action[] = [];
  let caller: Seat | null = null;
  let trump: Suit | null = null;
  let seat = nextSeat(dealer);
  for (const [i, call] of list(bidding.calls).entries()) {
    if (caller !== null || typeof call !== "string") throw new EgnError("the bidding doesn't add up");
    if (/^p(ass)?$/i.test(call) || call === "x") actions.push({ type: "pass" });
    else if (/^o(rder)?$/i.test(call)) {
      if (i > 3) throw new EgnError("the bidding doesn't add up");
      actions.push({ type: "orderUp", alone });
      [caller, trump] = [seat, upcard.suit];
    } else {
      const suit = call.length === 1 ? suitOf(call) : null;
      if (!suit) throw new EgnError("it was played without trump");
      actions.push({ type: "callTrump", suit, alone });
      [caller, trump] = [seat, suit];
    }
    seat = nextSeat(seat);
  }
  // Thrown in: nobody showed a card, so there is nothing to go by but the bids, and no hand to judge them on.
  if (caller === null || trump === null) {
    if (actions.length < 8 || rules.stickTheDealer) throw new EgnError("nobody named trump");
    return { deal: fill({ dealer, upcard, known: [[], [], [], []], trump: null, sitting: null, pickedUp: false, thrown: null }), actions };
  }

  // Whose card each was follows from who took the trick before.
  const sitting = alone ? partnerOf(caller) : null;
  const next = (s: Seat): Seat => (nextSeat(s) === sitting ? nextSeat(nextSeat(s)) : nextSeat(s));
  const held: Card[][] = [[], [], [], []];
  const plays: Action[] = [];
  let leader = next(alone && rules.leadLeftOfLoner ? caller : dealer);
  const tricks = list(played?.tricks);
  if (tricks.length < 5) throw new EgnError("it isn't finished");
  for (const trick of tricks) {
    const cards = list(trick).map((c) => readCard(c, trump));
    if (cards.length !== (alone ? 3 : 4)) throw new EgnError("it isn't finished");
    const down: { seat: Seat; card: Card }[] = [];
    let s = leader;
    for (const card of cards) {
      if (!card) throw new EgnError("it has a card nobody saw");
      if (held.some((h) => holds(h, card))) throw new EgnError(`the ${cardKey(card)} was played twice`);
      held[s]!.push(card);
      down.push({ seat: s, card });
      plays.push({ type: "play", card });
      s = next(s);
    }
    leader = trickWinner(down, trump);
  }

  const pickedUp = actions.at(-1)!.type === "orderUp" && sitting !== dealer;
  let thrown = pickedUp ? readCard(bidding.discard, trump) : null;
  if (thrown && holds(held[dealer]!, thrown)) throw new EgnError(`the ${cardKey(thrown)} was thrown away and played`);
  // Hands as dealt, where the file has them.
  const said = list(at.playerCards).map((h) => list(h).map((c) => readCard(c, trump)));
  const known: Card[][] = held.map((h) => [...h]);
  if (pickedUp) {
    if (holds(known[dealer]!, upcard)) {
      known[dealer] = known[dealer]!.filter((c) => !cardEquals(c, upcard));
      if (thrown) known[dealer]!.push(thrown);
    } else thrown = upcard;
  }
  said.forEach((hand, i) => {
    if (i > 3 || hand.length !== 5 || hand.some((c) => c === null)) return;
    const mine = turn(i);
    const cards = hand as Card[];
    if (!known[mine]!.every((c) => holds(cards, c))) throw new EgnError("the hands in it don't match the cards played");
    known[mine] = cards;
  });
  if (pickedUp && !thrown) thrown = known[dealer]!.length === 5 ? (known[dealer]!.find((c) => !holds(held[dealer]!, c)) ?? null) : null;
  const deal = fill({ dealer, upcard, known, trump, sitting, pickedUp, thrown });
  if (pickedUp) {
    const six = [...dealtTo(deal, dealer), upcard];
    actions.push({ type: "discard", card: six.find((c) => !holds(held[dealer]!, c))! });
  }
  return { deal, actions: [...actions, ...plays] };
}

/** The five cards a seat is dealt from a deck laid out as dealHand takes it. */
const dealtTo = (deal: Pick<OutsideDeal, "deck" | "dealer">, seat: Seat): Card[] => {
  const place = (seat - deal.dealer + 3) % 4;
  return deal.deck.slice(place * 5, place * 5 + 5);
};

/**
 * The whole deck, with cards that fit where nobody saw what was held: what the dealer threw away, and the
 * hand of a lone caller's partner. The dealer is given a card they would have been right to throw.
 */
function fill(x: { dealer: Seat; upcard: Card; known: readonly (readonly Card[])[]; trump: Suit | null; sitting: Seat | null; pickedUp: boolean; thrown: Card | null }): OutsideDeal {
  const { dealer, upcard, trump } = x;
  const seen = [upcard, ...x.known.flat()];
  if (new Set(seen.map(cardKey)).size !== seen.length) throw new EgnError("the same card is in it twice");
  const left = createDeck().filter((c) => !holds(seen, c));
  const take = (card: Card): Card => left.splice(left.findIndex((c) => cardEquals(c, card)), 1)[0]!;
  const guessed: Seat[] = [];
  const hands = x.known.map((h) => [...h]);
  // The dealer first: theirs is the one card with something to go by.
  for (const seat of [dealer, ...SEATS.filter((s) => s !== dealer)]) {
    const hand = hands[seat]!;
    if (hand.length > 5) throw new EgnError("somebody has too many cards in it");
    if (hand.length < 5) guessed.push(seat);
    if (seat === dealer && x.pickedUp && trump && hand.length === 4) hand.push(take(left.find((c) => cardEquals(bestDiscard([...hand, upcard, c], trump), c)) ?? left[0]!));
    while (hand.length < 5) hand.push(take(left[0]!));
  }
  let seat = nextSeat(dealer);
  const deck: Card[] = [];
  for (let i = 0; i < 4; i++, seat = nextSeat(seat)) deck.push(...hands[seat]!);
  return { dealer, deck: [...deck, upcard, ...left], guessed: guessed.sort() };
}
