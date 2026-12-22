import type { HandState } from "../engine/hand";
import type { Table3D } from "../table/scene";
import type { Hud } from "./hud";

/** Pixels of felt left between the upcard and the bid buttons. */
const GAP = 12;

/**
 * How near you the upcard may lie for the first round's bid buttons to leave it whole (LayoutOptions.upcardEdge):
 * dealt by you it is turned up nearest you, where on many screens they would cover its lower edge. Undefined
 * when nothing is being bid on, and on an upright phone in a puzzle or retry, where the buttons are in the
 * panel under the table (spotFit.ts).
 */
export function upcardEdge(table: Table3D, hud: Hud, hand: HandState): number | undefined {
  if (hand.phase !== "bid1" || document.body.classList.contains("spot-fit")) return undefined;
  return table.depthAt(hud.bidTop() - GAP);
}
