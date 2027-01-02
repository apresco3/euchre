import type { Seat } from "../../engine/hand";
import { toTable } from "../protocol";
import type { SeatRow } from "../tables";

/** A chair in the lobby, as the player looking at it sees it: they are at the bottom, with their partner across. */
export interface Chair {
  readonly seat: Seat;
  readonly name: string;
  /** Who it is to the player: "Your partner", "Opponent". */
  readonly role: string;
  /** Host, away, or that a friend can still have the chair. */
  readonly note: string;
  /** What sitting here would do for the player. Null where it is taken, or where it would change nothing about who plays with whom. */
  readonly move: string | null;
  readonly taken: boolean;
  /** Who the host can take off the table from here. Null for anyone else, and for a chair nobody has. */
  readonly remove: { readonly user: string; readonly name: string; readonly away: boolean } | null;
}

export interface Chairs {
  /** The player, the opponent on the left, the partner, the opponent on the right. */
  readonly around: readonly [Chair, Chair, Chair, Chair];
  /** Who plays with whom, in a sentence. */
  readonly teams: string;
}

export function chairsFor(seats: readonly Pick<SeatRow, "seat" | "user_id" | "name">[], me: string, host: string, present: ReadonlySet<string>, names: readonly string[]): Chairs {
  const mine = seats.find((s) => s.user_id === me)?.seat ?? 0;
  const at = (local: number) => seats.find((s) => s.seat === toTable((local % 4) as Seat, mine));
  const partner = at(2);
  const chair = (local: 0 | 1 | 2 | 3): Chair => {
    const seat = toTable(local, mine);
    const who = at(local);
    const role = local === 0 ? "" : local === 2 ? "Your partner" : "Opponent";
    if (who) {
      // (Nobody present, not even this player: the live connection isn't up yet, and nothing is known.)
      const away = who.user_id !== me && present.size > 0 && !present.has(who.user_id);
      const note = who.user_id === host ? "Host" : away ? "Away" : "";
      return { seat, name: local === 0 ? "You" : who.name, role, note, move: null, taken: true, remove: me === host && who.user_id !== me ? { user: who.user_id, name: who.name, away } : null };
    }
    // Across from the player nothing would change but the side of the table they are on.
    const across = local === 2 ? undefined : at(local + 2);
    const move = local === 2 ? null : across ? `Play with ${across.name}` : partner ? `Play against ${partner.name}` : null;
    return { seat, name: names[seat]!, role, note: "Open for a friend", move, taken: false, remove: null };
  };
  const around = [chair(0), chair(1), chair(2), chair(3)] as const;
  return { around, teams: `You and ${around[2].name} against ${around[1].name} and ${around[3].name}` };
}
