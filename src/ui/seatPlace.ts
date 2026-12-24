/**
 * Seat numbers: a player's place in the order from the dealer, as euchre players name it. S1 sits left
 * of the dealer and speaks first, S2 is the dealer's partner, S3 sits on the dealer's right, and the
 * dealer is S4. It moves with the deal, so it goes beside a seat's name and never replaces it.
 *
 * Seats are numbered clockwise (0 South, 1 West, 2 North, 3 East), which is also the order of play.
 */

export type Place = 1 | 2 | 3 | 4;

/** A seat's place from the dealer: 1 for the seat on the dealer's left, 4 for the dealer. */
export function placeOf(dealer: number, seat: number): Place {
  return ((((seat - dealer - 1) % 4) + 4) % 4 + 1) as Place;
}

/** The short form shown on the table: "S1". */
export function placeTag(dealer: number, seat: number): string {
  return `S${placeOf(dealer, seat)}`;
}

const SPOKEN = ["first seat", "second seat", "third seat", "fourth seat, the dealer"] as const;

/** The same in full, for a screen reader: "first seat". */
export function placeSpoken(dealer: number, seat: number): string {
  return SPOKEN[placeOf(dealer, seat) - 1]!;
}

let shown = true;

/** The "Seat numbers" setting: off, no number is shown or written anywhere. */
export function setSeatNumbers(on: boolean): void {
  shown = on;
}

export function seatNumbersOn(): boolean {
  return shown;
}

/** "S1" where a seat's number is shown: not for the dealer, who is called the dealer (the gold tag), nor with the setting off. */
export function placeShown(dealer: number | null, seat: number): string | null {
  return shown && dealer !== null && seat !== dealer ? placeTag(dealer, seat) : null;
}

/** " (S1)" to go after a name in a sentence, or nothing (see placeShown). */
export function placeNote(dealer: number, seat: number): string {
  const tag = placeShown(dealer, seat);
  return tag ? ` (${tag})` : "";
}

/** The three seats that aren't dealing, in the order they speak, for a screen reader: "West first seat, Partner second, East third". */
export function placesSpoken(dealer: number, names: readonly string[]): string {
  const at = (n: number) => names[(dealer + n) % 4]!;
  return `${at(1)} first seat, ${at(2)} second, ${at(3)} third`;
}
