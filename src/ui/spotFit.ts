import "./spotFit.css";
import type { Table3D } from "../table/scene";
import type { Hud } from "./hud";

/**
 * A spot on an upright phone (a puzzle, a Rush, a retry, a what-if): the table over a panel. While a
 * move is asked for, nothing on the table may be covered, so the bid buttons leave it: they are docked
 * at the foot of the screen, under the thumb, the panel shrinks to the few lines it needs just then,
 * and the table has all the rest. With the answer the panel grows back to its usual size.
 *
 * The stylesheet (spotFit.css) does the laying out from two lengths this sets on the body: where the
 * table ends (`--spot-top`) and how tall the docked buttons are (`--spot-dock`). Every other screen
 * (desktop, the game itself) is left as it was; a phone on its side only has the buttons moved (SPOT_SIDE).
 */

/** An upright phone: the condition the rest of the interface uses for one. */
export const SPOT_PHONE = "(max-width: 520px), (max-width: 700px) and (max-aspect-ratio: 5/8)";

/**
 * A phone on its side: the table has just over half the width, and bid buttons over it would cover the
 * upcard, a name and a bid. They go at the foot of the panel beside it, as they do under it upright.
 */
export const SPOT_SIDE = "(max-height: 480px) and (min-aspect-ratio: 3/2)";

/** How long the table takes to make room for the panel, or to take it back. */
const MOVE_MS = 240;
/** The share of the screen the panel has at rest (the table has 56vh: see review.css). */
const REST = 0.44;

/**
 * `ask`: a move is wanted, the panel is as small as its contents. `hold`: nothing is asked just now, but
 * nothing moves either (a Rush between puzzles, the bots' turns in a what-if). `rest`: the usual split.
 */
export type SpotMode = "ask" | "hold" | "rest";

export class SpotFit {
  private mode: SpotMode | "off" = "off";
  private readonly media = window.matchMedia(SPOT_PHONE);
  private readonly sideways = window.matchMedia(SPOT_SIDE);
  private readonly prompt: HTMLElement | null;
  private readonly watch: ResizeObserver | null;
  /** How much of the screen's height is under the table now, and where that is heading. */
  private below: number | null = null;
  private target = 0;
  /** The top of the panel as last written (so the table is measured again only when it moves). */
  private top = -1;
  private tween: { from: number; start: number; frame: number } | null = null;
  private queued = false;
  private smooth = false;
  private listening = false;
  private readonly onWindow = () => this.apply(false);

  /**
   * `steady`: the panel is one fixed height while a move is asked for or held (the stylesheet says
   * which), with the bid buttons inside it, so nothing moves from one position to the next (a Rush).
   */
  constructor(
    private readonly table: Table3D,
    hud: Hud,
    private readonly panel: HTMLElement,
    private readonly steady = false,
  ) {
    this.prompt = hud.root.querySelector<HTMLElement>(".prompt");
    this.watch = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => this.apply(this.tween !== null));
  }

  /** Whether this is the upright phone the fitting is for (where the panel, not a note on the table, says what is asked). */
  get phone(): boolean {
    return this.media.matches;
  }

  /** Whether the table is on its way to a new size (cards laid out meanwhile should glide, not jump). */
  get moving(): boolean {
    return this.tween !== null;
  }

  /**
   * Says what the spot is doing now. The sizes follow once the caller has finished drawing its panel
   * (and again whenever the panel's contents or the bid buttons change size).
   */
  set(mode: SpotMode, smooth = true): void {
    this.mode = mode;
    this.smooth = smooth;
    if (!this.listening) {
      this.listening = true;
      window.addEventListener("resize", this.onWindow);
    }
    if (this.queued) return;
    this.queued = true;
    queueMicrotask(() => {
      this.queued = false;
      this.observe();
      this.apply(this.smooth);
    });
  }

  /** Gives the screen back: the stylesheet's usual split, which the caller measures the table for. */
  release(): void {
    const had = this.mode !== "off";
    this.mode = "off";
    this.stop();
    this.watch?.disconnect();
    if (this.listening) window.removeEventListener("resize", this.onWindow);
    this.listening = false;
    if (had) this.clear();
    this.below = null;
    this.top = -1;
  }

  private observe(): void {
    if (!this.watch) return;
    this.watch.disconnect();
    for (const child of this.panel.children) this.watch.observe(child);
    if (this.prompt) this.watch.observe(this.prompt);
  }

  private clear(): void {
    const body = document.body;
    body.classList.remove("spot-fit", "spot-asking", "spot-bid", "spot-side");
    body.style.removeProperty("--spot-top");
    body.style.removeProperty("--spot-dock");
  }

  private stop(): void {
    if (this.tween) cancelAnimationFrame(this.tween.frame);
    this.tween = null;
  }

  /** The height the panel's contents ask for, with nothing stretched and nothing scrolled away. */
  private natural(): number {
    let height = this.panel.offsetHeight - this.panel.clientHeight;
    for (const child of this.panel.children) {
      if (!(child instanceof HTMLElement) || child.classList.contains("sr-only")) continue;
      height += child.offsetHeight;
      if (!this.steady) height += Math.max(0, child.scrollHeight - child.clientHeight);
    }
    return height;
  }

  /** How tall the bid buttons are; 0 while there are none. */
  private docked(): number {
    return this.prompt?.classList.contains("show") ? this.prompt.offsetHeight : 0;
  }

  private apply(smooth: boolean): void {
    if (this.mode === "off") return;
    // Stepped aside (a what-if over a retry, a missed puzzle over a Rush's results): the screen is another's.
    if (!this.panel.isConnected || this.panel.getClientRects().length === 0) return;
    if (!this.media.matches) {
      this.stop();
      if (this.below !== null) {
        this.clear();
        this.below = null;
        this.top = -1;
        this.table.resize();
      }
      const side = this.sideways.matches;
      document.body.classList.toggle("spot-side", side);
      if (side) document.body.style.setProperty("--spot-dock", `${this.docked()}px`);
      else document.body.style.removeProperty("--spot-dock");
      return;
    }
    const body = document.body;
    const screen = window.innerHeight;
    body.classList.remove("spot-side");
    body.classList.add("spot-fit");
    body.classList.toggle("spot-asking", this.mode !== "rest");
    const dock = this.docked();
    body.classList.toggle("spot-bid", dock > 0);
    body.style.setProperty("--spot-dock", `${dock}px`);
    let target = this.target;
    if (this.mode === "rest") target = Math.round(screen * REST);
    else if (this.mode === "ask" || target === 0) target = this.natural() + (this.steady ? 0 : dock);
    // The table keeps a third of the screen whatever the panel would like: the panel scrolls.
    target = Math.min(target, screen - Math.max(170, Math.round(screen * 0.32)));
    this.target = target;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (this.below === null || !smooth || still || Math.abs(target - this.below) < 2) {
      this.stop();
      this.put(target);
      return;
    }
    if (this.tween) return;
    const from = this.below;
    const step = (now: number): void => {
      const tw = this.tween;
      if (!tw) return;
      const t = Math.min(1, (now - tw.start) / MOVE_MS);
      if (t >= 1) {
        this.tween = null;
        this.put(this.target);
        return;
      }
      tw.frame = requestAnimationFrame(step);
      const eased = 1 - (1 - t) ** 3;
      this.put(tw.from + (this.target - tw.from) * eased);
    };
    this.tween = { from, start: performance.now(), frame: requestAnimationFrame(step) };
  }

  /** Puts the panel's top edge there and has the table drawn for the room it now has. */
  private put(below: number): void {
    this.below = below;
    const top = Math.round(window.innerHeight - below);
    if (top === this.top) return;
    this.top = top;
    document.body.style.setProperty("--spot-top", `${top}px`);
    this.table.resize();
    // Sizing the canvas clears it, and this may be inside a frame: draw before that frame is shown.
    this.table.drawNow();
  }
}
