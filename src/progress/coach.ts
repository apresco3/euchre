import type { MatchFacts } from "./badges";

/**
 * One line that says what kind of game it was, the way a coach would on the way out of the room,
 * from what happened in the match. Plain statements of fact; never a judgement the review hasn't made.
 */

const times = (n: number) => (n === 2 ? "twice" : n === 3 ? "three times" : `${n} times`);

/** The line under "You win!" (or the loss). */
export function matchHeadline(f: MatchFacts): string {
  const [us, them] = f.scores;
  const [usBefore, themBefore] = f.before;
  if (f.won) {
    if (them === 0) return "A shutout: they never scored";
    if (f.worstDeficit >= 6) return `A comeback: you were ${f.worstDeficit} behind`;
    if (f.closedAlone) return "Closed out alone";
    if (f.euchresFor >= 3) return `Sharp defence: ${f.euchresFor} euchres`;
    if (f.lonersStopped > 0) return "You stopped a lone hand";
    if (f.lonersMade > 0) return f.lonersMade === 1 ? "A lone hand made the difference" : `${f.lonersMade} lone hands made`;
    if (themBefore >= 8) return "Down to the last hand, and yours";
    if (f.marches >= 2) return `${f.marches} marches`;
    if (f.euchresAgainst === 0 && us - them >= 5) return "In control from start to finish";
    return "A steady win";
  }
  if (us === 0) return "Nothing went your way this time";
  if (f.euchresAgainst >= 3) return `Euchred ${times(f.euchresAgainst)}: the review shows which calls were thin`;
  if (usBefore >= 8) return "Down to the last hand";
  if (f.worstDeficit - (them - us) >= 4) return "You fought back, but not all the way";
  if (f.euchresFor >= 3) return `${f.euchresFor} euchres, and still not enough`;
  if (them - us >= 6) return "Their cards ran well; the review shows what was in your hands";
  return "A close one got away";
}
