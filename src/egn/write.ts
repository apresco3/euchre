import type { DecisionReview, GameReview, Grade } from "../analysis/analyze";
import { cardEquals } from "../engine/cards";
import type { Action, HandState } from "../engine/hand";
import type { MatchState } from "../engine/match";
import { matchHands, replayHand, scoresBefore } from "../engine/timeline";
import { DISCARD_NOTE, type EgnDeal, type EgnFile, FILE_TYPE, type Notes, VERSION, cardText, suitLetter } from "./notation";
import { turnsOnUnseen } from "./unseen";

/** What a grade is called in the format's own marks. Moves with nothing to say about them get no note. */
const MARKS: Partial<Record<Grade, string>> = { blunder: "[??]", mistake: "[?]", inaccuracy: "[?!]", great: "[!]" };

export interface WriteOptions {
  /** By seat: South, West, North, East. */
  readonly players: readonly [string, string, string, string];
  readonly date?: Date;
  /** Its grades go along as notes on the moves. */
  readonly review?: GameReview | null;
}

const said = (action: Action): string =>
  action.type === "play" || action.type === "discard"
    ? cardText(action.card)
    : action.type === "pass"
      ? "pass"
      : `${action.type === "orderUp" ? "order it up" : `call ${action.suit}`}${action.alone ? " alone" : ""}`;

function note(d: DecisionReview): string | null {
  const mark = MARKS[d.grade];
  if (!mark) return null;
  if (d.grade === "great") return `${mark}Great move.`;
  return `${mark}Better: ${said(d.best)}. Gave up ${d.loss.toFixed(2)} points on average.`;
}

function writeDeal(match: MatchState, hand: HandState, i: number, review: GameReview | null): EgnDeal {
  const dealt = replayHand(match, i + 1, hand)[0]!;
  const calls: string[] = [];
  let discard: string | undefined;
  const callNotes: Notes = {};
  const playNotes: Notes = {};
  const of = review?.hands.find((h) => h.handNumber === i + 1);
  const judged = [...(of?.decisions ?? []), ...(of?.others ?? [])].filter((d) => !turnsOnUnseen(match, i + 1, d));
  let played = 0;
  // A card nobody saw is not passed on as if somebody had.
  const guessed = match.outside?.deals[i]?.guessed ?? [];
  hand.log.forEach(({ action }, step) => {
    const d = judged.find((x) => x.step === step);
    const text = d && note(d);
    if (action.type === "play") {
      if (text) playNotes[played] = [text];
      played++;
    } else if (action.type === "discard") {
      if (!guessed.includes(hand.dealer) || cardEquals(action.card, hand.upcard)) discard = cardText(action.card);
      if (text) callNotes[DISCARD_NOTE] = [text];
    } else {
      if (text) callNotes[calls.length] = [text];
      calls.push(action.type === "pass" ? "Pass" : action.type === "orderUp" ? "Order" : suitLetter(action.suit));
    }
  });
  return {
    dealNumber: i,
    initialState: { dealer: hand.dealer, upCard: cardText(hand.upcard), ...(guessed.length === 0 ? { playerCards: dealt.hands.map((h) => h.map(cardText)) } : {}) },
    phases: [
      { type: "EUCHRE_BIDDING", calls, isAlone: hand.alone, ...(discard ? { discard } : {}), ...(Object.keys(callNotes).length ? { callAnnotations: callNotes } : {}) },
      ...(hand.tricks.length
        ? [{ type: "TRICK_PLAY" as const, tricks: hand.tricks.map((t) => t.plays.map((p) => cardText(p.card))), ...(Object.keys(playNotes).length ? { playAnnotations: playNotes } : {}) }]
        : []),
    ],
  };
}

/** A game as an EGN file: its finished hands, everyone's cards, and the review's grades where it has them. */
export function writeEgn(match: MatchState, { players, date, review = null }: WriteOptions): string {
  const hands = matchHands(match).filter((h) => h.phase === "done");
  const file: EgnFile = {
    fileType: FILE_TYPE,
    version: VERSION,
    metadata: {
      title: `${players[0]} & ${players[2]} v ${players[1]} & ${players[3]}`.slice(0, 128),
      description: "From Euchre Room, https://euchre-room.vercel.app",
      players,
      initialScore: scoresBefore(match, 1),
      finalScore: [match.scores[0], match.scores[1]],
      ...(date ? { date: date.toISOString() } : {}),
      ruleset: { std: match.rules.stickTheDealer, winning_score: match.rules.pointsToWin, loner_lead: match.rules.leadLeftOfLoner ? "LEFT_OF_LONER" : "LEFT_OF_DEALER" },
    },
    deals: hands.map((hand, i) => writeDeal(match, hand, i, review)),
  };
  return `${JSON.stringify(file, null, 2).replace(/\[[^[\]{}]*\]/g, (m) => m.replace(/\s*\n\s*/g, " ").replace("[ ", "[").replace(" ]", "]"))}\n`;
}
