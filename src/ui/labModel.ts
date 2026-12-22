import { type Card, type Suit, cardEquals, createDeck } from "../engine/cards";
import type { Action, HandState, Seat } from "../engine/hand";
import type { BotLevel } from "../ai/search";
import type { Comparison, GridCell, LabOptionResult, LabResult, SamplePlayout } from "../lab/evaluate";
import type { LabIssue, LabPosition, Place, SeatModel } from "../lab/position";

/**
 * What the Hand lab's screen says, worked out apart from the screen: the position being set up and the
 * description it makes, text typed or pasted in, and every figure and sentence of a result. The screen
 * (lab.ts) draws these and adds nothing of its own, so that a test can hold each label against the
 * engine's numbers (labModel.test.ts): which side a figure is for, which way a gap points.
 *
 * Nothing here runs a playout or touches the page.
 */

// Places at the table

export const PLACES: readonly Place[] = [1, 2, 3, 4];
const PLACE_ROLES: Record<Place, string> = { 1: "first to act", 2: "dealer's partner", 3: "third to act", 4: "dealer" };
/** "S1": how players name a place, the dealer always S4. */
export const placeShort = (place: Place): string => `S${place}`;
export const placeRole = (place: Place): string => PLACE_ROLES[place];
/** "S1 · first to act": both ways of saying it. */
export const placeLabel = (place: Place): string => `S${place} · ${PLACE_ROLES[place]}`;

const SIGNS: Record<Suit, string> = { spades: "♠", hearts: "♥", clubs: "♣", diamonds: "♦" };
const SUIT_WORDS: Record<Suit, string> = { spades: "spades", hearts: "hearts", clubs: "clubs", diamonds: "diamonds" };
export const cardShort = (card: Card): string => card.rank + SIGNS[card.suit];
const LETTERS: Record<Suit, string> = { spades: "S", hearts: "H", clubs: "C", diamonds: "D" };

/**
 * Whether a result's chances of winning can be shown. The engine marks a result whose win table is a
 * stand-in made from too few hands (`equityProvisional`); such a result shows points and outcomes only.
 * This is the one place that decides it.
 */
export const winChanceReady = (result: Pick<LabResult, "equityProvisional">): boolean => !result.equityProvisional;
export const WIN_HIDDEN = "Chance of winning and the score grid aren't shown without stick the dealer yet: the table of how such games end is still being built from enough hands. Points and outcomes are final.";

// The position being set up

/** The bid that ended the bidding, when the position is later in the hand than that. */
export interface DraftCall {
  readonly by: Place;
  /** "up": the turned-up card was ordered (or picked up by the dealer); otherwise the suit named in round 2. */
  readonly suit: "up" | Suit;
  readonly alone: boolean;
}

/** A position as the screen holds it while it is being put together: anything may still be missing. */
export interface Draft {
  place: Place;
  hand: Card[];
  upcard: Card | null;
  /** The round you are bidding in, while nobody has called. */
  round: 1 | 2;
  call: DraftCall | null;
  /** The cards played so far, in the order played. */
  played: Card[];
  discard: Card | null;
  /** By place − 1. */
  holds: Card[][];
  voids: Suit[][];
  score: [number, number];
  stick: boolean;
  table: SeatModel[];
  seed: number;
}

export const newSeed = (): number => Math.floor(Math.random() * 0xffffffff);

export function emptyDraft(): Draft {
  return { place: 1, hand: [], upcard: null, round: 1, call: null, played: [], discard: null, holds: [[], [], [], []], voids: [[], [], [], []], score: [0, 0], stick: true, table: [{}, {}, {}, {}], seed: newSeed() };
}

/** The bids a draft stands for: passes up to the call, or up to your turn. */
export function draftBids(draft: Draft): Action[] {
  const pass: Action = { type: "pass" };
  if (!draft.call) return new Array<Action>((draft.round === 2 ? 4 : 0) + draft.place - 1).fill(pass);
  const { by, suit, alone } = draft.call;
  const before = (suit === "up" ? 0 : 4) + by - 1;
  return [...new Array<Action>(before).fill(pass), suit === "up" ? { type: "orderUp", alone } : { type: "callTrump", suit, alone }];
}

/** Whether the dealer took the upcard into their hand. */
export const pickedUp = (draft: Draft): boolean => draft.call?.suit === "up" && !(draft.call.alone && draft.call.by === 2);
/** You are the dealer with six cards and one to throw away. */
export const discarding = (draft: Draft): boolean => pickedUp(draft) && draft.place === 4 && draft.played.length === 0 && draft.discard === null;
/** How many cards your hand has to have for the rest of the draft to be possible. */
export function handSize(draft: Draft): number {
  if (!draft.call) return 5;
  if (discarding(draft)) return 6;
  const players = draft.call.alone ? 3 : 4;
  // Before your turn in a trick you have played to every finished one; the engine checks the rest.
  return Math.max(1, 5 - Math.floor(draft.played.length / players));
}

/** The description the engine checks and runs, or null while the hand or upcard is not all there. */
export function draftPosition(draft: Draft): LabPosition | null {
  if (!draft.upcard || draft.hand.length === 0) return null;
  const players = draft.call?.alone ? 3 : 4;
  const tricks: Card[][] = [];
  for (let i = 0; i < draft.played.length; i += players) tricks.push(draft.played.slice(i, i + players));
  const any = <T>(lists: readonly (readonly T[])[]) => lists.some((l, i) => i !== draft.place - 1 && l.length > 0);
  const plain = draft.table.every((m, i) => i === draft.place - 1 || ((m.level ?? "expert") === "expert" && (m.bidding ?? "standard") === "standard"));
  return {
    position: draft.place,
    upcard: draft.upcard,
    hand: draft.hand,
    bids: draftBids(draft),
    tricks,
    score: draft.score,
    stickTheDealer: draft.stick,
    ...(draft.discard ? { discard: draft.discard } : {}),
    ...(any(draft.holds) ? { holds: draft.holds.map((l, i) => (i === draft.place - 1 || l.length === 0 ? null : l)) } : {}),
    ...(any(draft.voids) ? { voids: draft.voids.map((l, i) => (i === draft.place - 1 || l.length === 0 ? null : l)) } : {}),
    ...(plain ? {} : { table: draft.table.map((m, i) => (i === draft.place - 1 ? null : m)) }),
  };
}

/** A checked position back as a draft (a link opened, a review's decision brought over). */
export function draftOf(position: LabPosition, seed: number): Draft {
  const bids = position.bids ?? new Array<Action>((position.round === 2 ? 4 : 0) + position.position - 1).fill({ type: "pass" });
  const last = bids.at(-1);
  const call: DraftCall | null =
    last !== undefined && (last.type === "orderUp" || last.type === "callTrump") ? { by: (((bids.length - 1) % 4) + 1) as Place, suit: last.type === "orderUp" ? "up" : last.suit, alone: last.alone } : null;
  const four = <T>(lists: readonly (readonly T[] | null | undefined)[] | undefined): T[][] => [0, 1, 2, 3].map((i) => [...(lists?.[i] ?? [])]);
  return {
    place: position.position,
    hand: [...position.hand],
    upcard: position.upcard,
    round: call ? (call.suit === "up" ? 1 : 2) : bids.length >= 4 ? 2 : 1,
    call,
    played: (position.tricks ?? []).flat(),
    discard: position.discard ?? null,
    holds: four(position.holds),
    voids: four(position.voids),
    score: [position.score?.[0] ?? 0, position.score?.[1] ?? 0],
    stick: position.stickTheDealer ?? true,
    table: [0, 1, 2, 3].map((i) => ({ ...(position.table?.[i] ?? {}) })),
    seed,
  };
}

/** Where a card of the deck is in a draft, as a short tag for the picker ("hand", "up", "played", "S2"). */
export function whereIs(draft: Draft, card: Card): string | null {
  const has = (list: readonly Card[]) => list.some((c) => cardEquals(c, card));
  // A dealer who picked the upcard up holds it: it is in both places and the hand is the one that counts.
  if (has(draft.hand)) return "hand";
  if (draft.upcard && cardEquals(draft.upcard, card)) return "up";
  if (has(draft.played)) return "played";
  if (draft.discard && cardEquals(draft.discard, card)) return "discard";
  const holder = draft.holds.findIndex(has);
  return holder >= 0 ? `S${holder + 1}` : null;
}

/** What is still missing before the engine can be asked, in the words shown under the cards; "" when nothing is. */
export function missing(draft: Draft): string {
  const need = handSize(draft) - draft.hand.length;
  const cards = (n: number) => `${n} more ${n === 1 ? "card" : "cards"}`;
  if (draft.hand.length === 0 && !draft.upcard) return "Tap five cards for your hand, then the turned-up card.";
  if (!draft.upcard && need > 0) return `Pick ${cards(need)} for your hand, then the turned-up card.`;
  if (need > 0) return `Pick ${cards(need)} for your hand.`;
  if (!draft.upcard) return "Now pick the turned-up card.";
  return "";
}

/** Which part of the screen an engine message belongs under. */
export type FieldGroup = "seat" | "cards" | "bidding" | "score" | "played" | "discard" | "known" | "table";
const FIELD_GROUPS: Record<LabIssue["field"], FieldGroup> = {
  position: "seat",
  upcard: "cards",
  hand: "cards",
  bids: "bidding",
  round: "bidding",
  discard: "discard",
  tricks: "played",
  score: "score",
  holds: "known",
  voids: "known",
  table: "table",
  rules: "bidding",
};
export const groupOf = (issue: LabIssue): FieldGroup => FIELD_GROUPS[issue.field];

// Text in and out

const SUIT_LETTERS: Record<string, Suit> = { s: "spades", h: "hearts", c: "clubs", d: "diamonds", "♠": "spades", "♥": "hearts", "♣": "clubs", "♦": "diamonds", "♤": "spades", "♡": "hearts", "♧": "clubs", "♢": "diamonds" };
const CARD = "(10|[9TJQKAtjqka])\\s?([SHCDshcd♠♥♣♦♤♡♧♢])";
const cardFrom = (rank: string, suit: string): Card => ({ rank: (rank.toUpperCase() === "T" ? "10" : rank.toUpperCase()) as Card["rank"], suit: SUIT_LETTERS[suit.toLowerCase()]! });

export interface ParsedText {
  /** What the text said; anything it didn't mention is left out. */
  readonly found: { place?: Place; hand?: Card[]; upcard?: Card; round?: 1 | 2; score?: [number, number] };
  /** What could not be read, in plain words; empty when all of it was. */
  readonly problems: readonly string[];
}

/**
 * Reads a position typed the way players write one: "10D 9S QS 9H 10C, JD up, S1, 9-6". Cards are a rank
 * and a suit letter or sign; the card followed by "up" (or "turned down", which also means round 2) is
 * the turned-up card and the rest are your hand; S1 to S4 (or "dealer") is your seat; two numbers with
 * a dash are the score, yours first.
 */
export function parseLabText(text: string): ParsedText {
  const found: ParsedText["found"] = {};
  const problems: string[] = [];
  let rest = ` ${text.replace(/[\u2012-\u2015]/g, "-")} `;
  const edge = "(?<![A-Za-z0-9])";
  const end = "(?![A-Za-z0-9])";
  const down = /turn(?:ed)?\s+down|round\s*(?:2|two)|second\s+round|\br2\b/i.test(rest);
  const upAfter = new RegExp(`${edge}${CARD}${end}\\s*(?:is\\s+|was\\s+)?(?:turned\\s+up|turned\\s+down|turned|up(?:card)?|down)${end}`, "i").exec(rest);
  const upBefore = new RegExp(`(?:upcard|turned\\s+up|turned\\s+down|up)\\s*(?:is|was|:|=)?\\s*${edge}${CARD}${end}`, "i").exec(rest);
  const up = upAfter ?? upBefore;
  if (up) {
    found.upcard = cardFrom(up[1]!, up[2]!);
    rest = rest.slice(0, up.index) + " " + rest.slice(up.index + up[0].length);
  }
  const hand: Card[] = [];
  for (const m of rest.matchAll(new RegExp(`${edge}${CARD}${end}`, "g"))) {
    const card = cardFrom(m[1]!, m[2]!);
    if (hand.some((c) => cardEquals(c, card))) problems.push(`The ${cardShort(card)} is there twice.`);
    else hand.push(card);
  }
  rest = rest.replace(new RegExp(`${edge}${CARD}${end}`, "g"), " ");
  if (hand.length > 0) found.hand = hand;
  const seat = /(?<![A-Za-z0-9])(?:s|seat\s*|position\s*)([1-4])(?![0-9])/i.exec(rest);
  if (seat) found.place = Number(seat[1]) as Place;
  else if (/\bdealer'?s\s+partner\b/i.test(rest)) found.place = 2;
  else if (/\bdealer\b/i.test(rest)) found.place = 4;
  const score = /(?<![0-9])([0-9])\s*(?:-|:|to)\s*([0-9])(?![0-9])/i.exec(seat ? rest.replace(seat[0], " ") : rest);
  if (score) found.score = [Number(score[1]), Number(score[2])];
  if (down) found.round = 2;
  else if (up) found.round = 1;
  if (!found.hand && !found.upcard) problems.push("No cards found. Write them like 10D 9S QS 9H 10C, JD up.");
  else {
    if (found.hand && found.hand.length > 6) problems.push(`That is ${found.hand.length} cards for your hand; a hand has five.`);
    if (found.hand && found.upcard && found.hand.some((c) => cardEquals(c, found.upcard!))) problems.push(`The ${cardShort(found.upcard)} is both in the hand and turned up.`);
    if (!found.upcard) problems.push('Which card was turned up? Add it with "up" after it: JD up.');
  }
  return { found, problems };
}

/** A draft in the same form, to copy out or type over: "10D 9S QS 9H 10C, JD up, S1, 9-6". */
export function draftText(draft: Draft): string {
  const key = (c: Card) => c.rank + LETTERS[c.suit];
  const parts = [draft.hand.map(key).join(" ")];
  if (draft.upcard) parts.push(`${key(draft.upcard)} ${!draft.call && draft.round === 2 ? "turned down" : "up"}`);
  parts.push(`S${draft.place}`, `${draft.score[0]}-${draft.score[1]}`);
  return parts.filter(Boolean).join(", ");
}

/** A position in one line for people: "S1 · 10♦ 9♠ Q♠ 9♥ 10♣ · J♦ up · 9–6". */
export function draftLine(draft: Draft): string {
  const up = draft.upcard ? `${cardShort(draft.upcard)} ${draft.call ? (draft.call.suit === "up" ? "ordered up" : "turned down") : draft.round === 2 ? "turned down" : "up"}` : "";
  const trump = draft.call && draft.call.suit !== "up" ? `${SIGNS[draft.call.suit]} called by S${draft.call.by}` : "";
  return [`S${draft.place}`, draft.hand.map(cardShort).join(" "), up, trump, `${draft.score[0]}–${draft.score[1]}`].filter(Boolean).join(" · ");
}

// Ready examples

export interface LabExample {
  readonly id: string;
  readonly name: string;
  readonly about: string;
  readonly draft: Draft;
}

function example(id: string, name: string, about: string, text: string, more: Partial<Draft> = {}): LabExample {
  const { found } = parseLabText(text);
  return { id, name, about, draft: { ...emptyDraft(), ...found, seed: 2026, ...more } };
}

export const EXAMPLES: readonly LabExample[] = [
  example("donate", "Donate at 9–6?", "A junk hand, a jack turned up, and they need four", "10D 9S QS 9H 10C, JD up, S1, 9-6"),
  example("next", "Call next from S1?", "Round 2 after a red nine was turned down", "JD 10D AC 9S 10S, 9H turned down, S1, 0-0"),
  example("assist", "Order your partner up?", "The left, a small trump and an ace", "JH 10D AC KS 9S, KD up, S2, 3-5"),
  example("pickup", "Thin pick-up as dealer", "Two small trump with the queen turned", "9H 10H AS KC 9D, QH up, S4, 6-6"),
  example("lead", "What to lead?", "Your partner ordered it up from third seat", "QS AH KH 10D 9C, 9S up, S1, 0-0", { call: { by: 3, suit: "up", alone: false } }),
];

/** A hand dealt at random at a score picked from the ones players ask about. */
export function randomDraft(random: () => number = Math.random): Draft {
  const deck = createDeck();
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [deck[i], deck[j]] = [deck[j]!, deck[i]!];
  }
  const scores: [number, number][] = [[0, 0], [0, 0], [4, 4], [6, 6], [9, 6], [6, 9], [9, 9], [8, 9], [9, 7], [5, 8]];
  const place = (Math.floor(random() * 4) + 1) as Place;
  return { ...emptyDraft(), place, hand: deck.slice(0, 5), upcard: deck[5]!, round: random() < 0.25 ? 2 : 1, score: [...scores[Math.floor(random() * scores.length)]!] };
}

export const QUICK_SCORES: readonly (readonly [number, number])[] = [[0, 0], [4, 4], [6, 6], [9, 6], [6, 9], [9, 8], [8, 9], [9, 9]];

/**
 * A decision from a game as a lab position: what that player could see and nothing else (their own
 * cards, the bids, the cards played, their own discard), with the seats turned so that the dealer is
 * S4. `scores` is by engine team (0 for seats 0 and 2). Null for a game the lab has no table for.
 */
export function positionFromDecision(before: HandState, seat: Seat, scores: readonly number[], level: BotLevel | null): LabPosition | null {
  if (before.rules.pointsToWin !== 10 || before.phase === "done") return null;
  const place = (((seat - before.dealer + 3) % 4) + 1) as Place;
  const bids = before.log.map((e) => e.action).filter((a) => a.type === "pass" || a.type === "orderUp" || a.type === "callTrump");
  const tricks = [...before.tricks, ...(before.trick && before.trick.plays.length > 0 ? [before.trick] : [])].map((t) => t.plays.map((p) => p.card));
  const us = scores[seat % 2] ?? 0;
  const them = scores[1 - (seat % 2)] ?? 0;
  if (us > 9 || them > 9) return null;
  const mine = seat === before.dealer && before.discarded !== null;
  return {
    position: place,
    upcard: before.upcard,
    hand: before.hands[seat]!,
    bids,
    tricks,
    score: [us, them],
    stickTheDealer: before.rules.stickTheDealer,
    ...(mine ? { discard: before.discarded! } : {}),
    ...(level && level !== "expert" ? { table: PLACES.map((p) => (p === place ? null : { level })) } : {}),
  };
}

// Results

const MINUS = "\u2212";
/** A number with its sign, a real minus for negatives: "+0.12", "−0.40". */
export function signed(value: number, digits = 2): string {
  const text = Math.abs(value).toFixed(digits);
  return (Number(text) === 0 ? "" : value < 0 ? MINUS : "+") + text;
}
/** A chance as a percentage: "73.6%". */
export const percent = (share: number, digits = 1): string => `${(100 * share).toFixed(digits)}%`;
/** A gap between two chances, in percentage points: "+9.1". */
export const points100 = (gap: number, digits = 1): string => signed(100 * gap, digits);
export const count = (n: number): string => n.toLocaleString("en-US");

export interface OptionContext {
  /** The place of the player deciding. */
  readonly place: Place;
}

/** An option by the name players use. */
export function optionName(action: Action, context: OptionContext): string {
  const alone = "alone" in action && action.alone ? " alone" : "";
  switch (action.type) {
    case "pass":
      return "Pass";
    case "orderUp":
      return context.place === 4 ? `Pick it up${alone}` : `Order up${alone}`;
    case "callTrump":
      return `Call ${SUIT_WORDS[action.suit]}${alone}`;
    case "discard":
      return `Discard ${cardShort(action.card)}`;
    case "play":
      return `Play ${cardShort(action.card)}`;
  }
}

export interface OptionRow {
  readonly index: number;
  readonly name: string;
  readonly scored: boolean;
  /** Why an unscored option has no figures, or which option one shares its figures with. */
  readonly note: string;
  readonly points: string;
  readonly pointsError: string;
  /** Empty when the chance of winning isn't shown (see winChanceReady). */
  readonly win: string;
  readonly winError: string;
  readonly bestByWin: boolean;
  readonly bestByPoints: boolean;
  /** For a screen reader: the whole row in a sentence. */
  readonly spoken: string;
}

/** The options as the table lists them: best chance of winning first (most points, where winning isn't shown), those not played out last. */
export function optionRows(result: LabResult, context: OptionContext, withWin = true): OptionRow[] {
  const name = (i: number) => optionName(result.options[i]!.action, context);
  const rows = result.options.map((o, index): OptionRow => {
    const twin = o.scored && o.sameAs !== index;
    const note = !o.scored ? (o.dominatedBy >= 0 ? `Never better than ${name(o.dominatedBy).replace(/^Play /, "the ")}: not played out` : "Left out") : twin ? `The same play as ${name(o.sameAs).replace(/^Play /, "the ")}` : "";
    const points = signed(o.points.mean);
    const win = withWin ? percent(o.win.mean) : "";
    const pointsError = `±${o.points.error.toFixed(2)}`;
    const winError = withWin ? `±${(100 * o.win.error).toFixed(1)}` : "";
    const bestByWin = withWin && index === result.bestByWin;
    const best = [bestByWin ? "best chance of winning" : "", index === result.bestByPoints ? "most points" : ""].filter(Boolean).join(" and ");
    const winSaid = withWin ? `; wins ${win} of games, give or take ${(100 * o.win.error).toFixed(1)}` : "";
    return {
      index,
      name: name(index),
      scored: o.scored,
      note,
      points,
      pointsError,
      win,
      winError,
      bestByWin,
      bestByPoints: index === result.bestByPoints,
      spoken: o.scored ? `${name(index)}: ${points} points a hand, give or take ${o.points.error.toFixed(2)}${winSaid}${best ? `; ${best}` : ""}${note ? `. ${note}` : ""}` : `${name(index)}: ${note}`,
    };
  });
  const top = withWin ? result.bestByWin : result.bestByPoints;
  const value = (r: OptionRow) => (r.scored ? -(withWin ? result.options[r.index]!.win.mean : result.options[r.index]!.points.mean) : Infinity);
  return rows.sort((a, b) => Number(b.index === top) - Number(a.index === top) || value(a) - value(b) || a.index - b.index);
}

export interface OutcomeLine {
  readonly label: string;
  /** Hand points to your side when it ends this way. */
  readonly points: number;
  /** Share of all deals. */
  readonly share: number;
}
export interface CallGroup {
  readonly side: "us" | "them";
  readonly title: string;
  /** Share of all deals on which this side named trump. */
  readonly share: number;
  readonly lines: readonly OutcomeLine[];
}

/** How the hand ends after an option, grouped by which side named trump. Shares are of all deals, so the lines add up to the group and the groups (with hands thrown in) to 1. */
export function callGroups(option: LabOptionResult): { groups: CallGroup[]; thrownIn: number } {
  const o = option.outcomes;
  return {
    groups: [
      {
        side: "us",
        title: "Your side calls",
        share: option.weCall,
        lines: [
          { label: "Makes it", points: 1, share: o.makerOne },
          { label: "March", points: 2, share: o.march },
          { label: "Lone march", points: 4, share: o.loner },
          { label: "Euchred", points: -2, share: o.euchred },
        ],
      },
      {
        side: "them",
        title: "They call",
        share: option.theyCall,
        lines: [
          { label: "They make it", points: -1, share: o.oppOne },
          { label: "They march", points: -2, share: o.oppMarch },
          { label: "Their lone march", points: -4, share: o.oppLoner },
          { label: "You euchre them", points: 2, share: o.oppEuchred },
        ],
      },
    ],
    thrownIn: o.thrownIn,
  };
}

export interface Answer {
  /** "clear": one option is better; "trade": it wins more games while scoring fewer points; "close": too close to call; "only": nothing to choose. */
  readonly kind: "clear" | "trade" | "close" | "only";
  /** The option the sentence comes down for, or −1 when it is too close. */
  readonly pick: number;
  /** The two options the sentence is about (the second −1 when there is only one). */
  readonly pair: readonly [number, number];
  readonly headline: string;
  readonly detail: string;
}

/** A gap in chance of winning the way a player says it: "9%", "0.8%". */
const games = (gap: number): string => {
  const p = Math.abs(gap) * 100;
  return `${p >= 3 ? Math.round(p) : p.toFixed(1)}%`;
};

const distinct = (result: LabResult, a: number, b: number) => result.options[a]!.sameAs !== result.options[b]!.sameAs;

/** The same call with and without "alone": one choice of what to do, made two ways. */
function twins(result: LabResult, a: number, b: number): boolean {
  const x = result.options[a]!.action;
  const y = result.options[b]!.action;
  return (x.type === "orderUp" && y.type === "orderUp") || (x.type === "callTrump" && y.type === "callTrump" && x.suit === y.suit);
}

/**
 * The closest rival to the best option by chance of winning: the comparison that matters. The same
 * call made alone is passed over while there is another kind of choice (to pass, another suit): "order
 * up or pass?" is the question, and the options table has the lone call beside it.
 */
export function rival(result: LabResult): Comparison | null {
  const real = result.againstBest.filter((c) => distinct(result, c.first, c.second));
  const others = real.filter((c) => !twins(result, c.first, c.second));
  return (others.length > 0 ? others : real).reduce<Comparison | null>((least, c) => (least === null || c.win.mean < least.win.mean ? c : least), null);
}

/** The option closest in points to the one with the most, or −1. */
export function rivalByPoints(result: LabResult): number {
  const best = result.bestByPoints;
  const pick = (allowTwins: boolean): number => {
    let found = -1;
    result.options.forEach((o, i) => {
      if (!o.scored || i === best || !distinct(result, i, best) || (!allowTwins && twins(result, i, best))) return;
      if (found < 0 || o.points.mean > result.options[found]!.points.mean) found = i;
    });
    return found;
  };
  const other = pick(false);
  return other >= 0 ? other : pick(true);
}

/**
 * The plain answer for this score in one sentence, and a line of small print. Points and winning can
 * disagree (a donation gives up points to stop a lone hand); when they do, the sentence says both.
 */
export function answer(result: LabResult, context: OptionContext): Answer {
  const name = (i: number) => optionName(result.options[i]!.action, context);
  const score = `${result.score[0]}–${result.score[1]}`;
  const deals = `${count(result.deals)} deals`;
  const best = result.bestByWin;
  const c = rival(result);
  if (!c) return { kind: "only", pick: best, pair: [best, -1], headline: `${name(best)} is the only real choice here.`, detail: `It scores ${signed(result.options[best]!.points.mean)} points a hand on average and wins ${percent(result.options[best]!.win.mean)} of games from ${score} (${deals}).` };
  const gap = (x: Comparison["win"]) => `${points100(x.mean)} ± ${(100 * x.error).toFixed(1)} points of win chance`;
  const t = result.riskTrade;
  if (t && distinct(result, t.first, t.second)) {
    // The option that wins most games is not the one that scores most points.
    const detail = `${name(t.first)} against ${midSentence(name(t.second))}: ${signed(t.points.mean)} ± ${t.points.error.toFixed(2)} points a hand, ${gap(t.win)}, over ${deals}.`;
    if (t.win.verdict === "first") {
      const cost = t.points.verdict === "second" ? `it costs ${Math.abs(t.points.mean).toFixed(Math.abs(t.points.mean) < 0.095 ? 2 : 1)} points on average but` : "about level on points, and it";
      return { kind: "trade", pick: t.first, pair: [t.first, t.second], headline: `${name(t.first)}: ${cost} wins ${games(t.win.mean)} more games from ${score}.`, detail };
    }
    return {
      kind: "close",
      pick: -1,
      pair: [t.first, t.second],
      headline: `Too close to call from ${score}: ${midSentence(name(t.second))} scores a little more, ${midSentence(name(t.first))} may win a little more often.`,
      detail: `${detail} More deals may separate them.`,
    };
  }
  const detail = `Against ${midSentence(name(c.second))}: ${signed(c.points.mean)} ± ${c.points.error.toFixed(2)} points a hand, ${gap(c.win)}, over ${deals}.`;
  if (c.win.verdict === "first") {
    const more = c.points.verdict === "first" ? ` and scores ${Math.abs(c.points.mean).toFixed(2)} more points a hand` : "";
    return { kind: "clear", pick: c.first, pair: [c.first, c.second], headline: `${name(c.first)}: it wins ${games(c.win.mean)} more games than ${midSentence(name(c.second))} from ${score}${more}.`, detail };
  }
  return {
    kind: "close",
    pick: -1,
    pair: [c.first, c.second],
    headline: `Too close to call between ${midSentence(name(c.first))} and ${midSentence(name(c.second))} from ${score}.`,
    detail: `${detail} ${c.win.error < 0.004 ? "They are as good as equal." : "More deals may separate them."}`,
  };
}

/** An option's name inside a sentence: "Play J♣" is "play J♣" there (the card keeps its capital). */
export function midSentence(name: string): string {
  return name.charAt(0).toLowerCase() + name.slice(1);
}

/**
 * The answer in points alone, for rules the chance of winning isn't shown for (see winChanceReady).
 * `c` is the option with the most points against its closest rival (first minus second), or null.
 */
export function answerByPoints(result: LabResult, context: OptionContext, c: Comparison | null): Answer {
  const name = (i: number) => optionName(result.options[i]!.action, context);
  const deals = `${count(result.deals)} deals`;
  const best = result.bestByPoints;
  if (!c) return { kind: "only", pick: best, pair: [best, -1], headline: `${name(best)} is the only real choice here.`, detail: `It scores ${signed(result.options[best]!.points.mean)} points a hand on average (${deals}).` };
  const detail = `Against ${midSentence(name(c.second))}: ${signed(c.points.mean)} ± ${c.points.error.toFixed(2)} points a hand over ${deals}.`;
  if (c.points.verdict === "first") return { kind: "clear", pick: c.first, pair: [c.first, c.second], headline: `${name(c.first)}: it scores ${Math.abs(c.points.mean).toFixed(2)} more points a hand than ${midSentence(name(c.second))}.`, detail };
  return { kind: "close", pick: -1, pair: [c.first, c.second], headline: `Too close to call between ${midSentence(name(c.first))} and ${midSentence(name(c.second))} on points.`, detail: `${detail} More deals may separate them.` };
}

export interface CompareView {
  readonly first: string;
  readonly second: string;
  /** "Order up is better", "Pass is better" or "Too close to call", for points and for winning. */
  readonly pointsVerdict: string;
  readonly winVerdict: string;
  /** First minus second. */
  readonly points: string;
  readonly pointsRange: string;
  readonly win: string;
  readonly winRange: string;
  readonly differ: string;
  /** Deals by how many points the first did better, for bars: negative is the second doing better. */
  readonly bars: readonly { readonly points: number; readonly share: number; readonly label: string }[];
}

/** Two options against each other on the same deals: every figure is the first minus the second. */
export function compareView(c: Comparison, result: LabResult, context: OptionContext): CompareView {
  const first = optionName(result.options[c.first]!.action, context);
  const second = optionName(result.options[c.second]!.action, context);
  const verdict = (v: Comparison["win"]["verdict"]) => (v === "first" ? `${first} is better` : v === "second" ? `${second} is better` : "Too close to call");
  return {
    first,
    second,
    pointsVerdict: verdict(c.points.verdict),
    winVerdict: verdict(c.win.verdict),
    points: `${signed(c.points.mean)} ± ${c.points.error.toFixed(2)}`,
    pointsRange: `${signed(c.points.low)} to ${signed(c.points.high)}`,
    win: `${points100(c.win.mean)} ± ${(100 * c.win.error).toFixed(1)}`,
    winRange: `${points100(c.win.low)} to ${points100(c.win.high)}`,
    differ: percent(c.differ, 0),
    bars: c.histogram.map((h) => ({ points: h.points, share: c.deals > 0 ? h.deals / c.deals : 0, label: h.points === 0 ? "Same result" : h.points > 0 ? `${first} +${h.points}` : `${second} +${-h.points}` })),
  };
}

export interface GridCellView {
  readonly us: number;
  readonly them: number;
  /** What the cell shows: a signed number of percentage points, or ≈ when it is too close to call. */
  readonly text: string;
  readonly tone: "first" | "second" | "close";
  /** 0 to 1: how strongly to colour it. */
  readonly strength: number;
  /** The cell in a sentence, for a screen reader and for the figures shown when it is picked. */
  readonly spoken: string;
  readonly mean: number;
  readonly error: number;
}

/** What a cell of the score grid shows for a gap of so many percentage points: its text, and how strongly it is coloured. */
export function gridFace(tone: GridCellView["tone"], gap: number): Pick<GridCellView, "text" | "strength"> {
  if (tone === "close") return { text: "≈", strength: 0 };
  const p = Math.abs(gap);
  return { text: (gap < 0 ? MINUS : "+") + (p < 0.05 ? "0" : p < 0.95 ? p.toFixed(1).replace(/^0/, "") : String(Math.round(p))), strength: Math.min(1, 0.3 + p / 12) };
}

/**
 * The score grid as drawn: the change in the chance of winning between two options (first minus
 * second) at every score, rows your score and columns theirs. Plus means the first option wins more.
 */
export function gridView(grid: readonly (readonly GridCell[])[], first: string, second: string): GridCellView[][] {
  return grid.map((row, us) =>
    row.map((cell, them): GridCellView => {
      const tone = cell.verdict === "first" ? "first" : cell.verdict === "second" ? "second" : "close";
      const figures = `${points100(cell.mean) || "0.0"} ± ${(100 * cell.error).toFixed(1)}`;
      const says = tone === "first" ? `${first} wins more games` : tone === "second" ? `${second} wins more games` : "too close to call";
      return { us, them, tone, ...gridFace(tone, 100 * cell.mean), spoken: `You ${us}, they ${them}: ${says} (${figures} points of win chance)`, mean: cell.mean, error: cell.error };
    }),
  );
}

const ENDINGS: Record<string, string> = {
  euchred: "Your side is euchred",
  makerOne: "Your side makes it",
  march: "Your side marches",
  loner: "Your side's lone march",
  oppEuchred: "You euchre them",
  oppOne: "They make it",
  oppMarch: "They march",
  oppLoner: "Their lone march",
  thrownIn: "Thrown in",
};

/** A sample playout's ending: "They make it · −1 for your side". */
export function sampleLine(sample: Pick<SamplePlayout, "outcome" | "points">): string {
  return `${ENDINGS[sample.outcome] ?? sample.outcome} · ${signed(sample.points, 0) || "0"} for your side`;
}

/** What is shared with a link: the position and the answer in one line. */
export function shareLine(draft: Draft, headline: string | null, deals: number): string {
  const position = `Hand lab: ${draftLine(draft)}`;
  return headline ? `${position}. ${headline} (${count(deals)} deals)` : position;
}
