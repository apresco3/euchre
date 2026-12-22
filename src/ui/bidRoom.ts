import type { HandState } from "../engine/hand";
import type { Table3D } from "../table/scene";
import type { Hud } from "./hud";
import { SPOT_SIDE } from "./spotFit";

/** Pixels of felt left between the upcard and the bid buttons. */
const GAP = 12;

/**
 * How near you the upcard may lie for the first round's bid buttons to leave it whole (LayoutOptions.upcardEdge):
 * dealt by you it is turned up nearest you, where on many screens they would cover its lower edge. Undefined
 * when nothing is being bid on, and on a phone in a puzzle or retry, where the buttons are in the
 * panel under or beside the table (spotFit.ts).
 */
export function upcardEdge(table: Table3D, hud: Hud, hand: HandState): number | undefined {
  const { classList } = document.body;
  if (hand.phase !== "bid1" || classList.contains("spot-fit") || (classList.contains("retrying") && window.matchMedia(SPOT_SIDE).matches)) return undefined;
  return table.depthAt(hud.bidTop() - GAP);
}
