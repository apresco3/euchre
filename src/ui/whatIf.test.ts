import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { chooseAction } from "../ai/search";
import { type HandState, legalActions } from "../engine/hand";
import { type MatchState, applyMatchAction, createMatch } from "../engine/match";
import { observe } from "../engine/view";
import { type Chooser, forgetTries, whatIfSpot } from "../game/whatIf";
import type { WhatIfOptions, WhatIfView as View } from "./whatIf";

/**
 * The playout's panel, run without a browser: just enough of a page to press its buttons, and a table and
 * HUD that only note what they are asked. A player wrote that the program froze when they started a replayed
 * hand over ("wouldn't respond to anything except exit"), so this is about what can still be pressed then.
 */

type Listener = (e: { target: unknown }) => void;

class Node {
  readonly kids: (Node | string)[] = [];
  parent: Node | null = null;
  className = "";
  disabled = false;
  hidden = false;
  scrollTop = 0;
  readonly dataset: Record<string, string> = {};
  readonly style = { setProperty() {}, removeProperty() {} };
  private readonly listeners: Listener[] = [];
  readonly classList = {
    contains: (c: string) => this.className.split(" ").includes(c),
    add: (...cs: string[]) => void (this.className = [...new Set([...this.className.split(" "), ...cs])].join(" ").trim()),
    remove: (...cs: string[]) => void (this.className = this.className.split(" ").filter((c) => !cs.includes(c)).join(" ")),
  };
  get textContent(): string {
    return this.kids.map((k) => (typeof k === "string" ? k : k.textContent)).join("");
  }
  set textContent(text: string) {
    this.replaceChildren(text);
  }
  set innerHTML(_: string) {}
  setAttribute(): void {}
  addEventListener(_: string, fn: Listener): void {
    this.listeners.push(fn);
  }
  append(...nodes: (Node | string)[]): void {
    for (const n of nodes) {
      if (n instanceof Node) {
        n.remove();
        n.parent = this;
      }
      this.kids.push(n);
    }
  }
  replaceChildren(...nodes: (Node | string)[]): void {
    for (const k of [...this.kids]) if (k instanceof Node) k.remove();
    this.kids.length = 0;
    this.append(...nodes);
  }
  private put(at: number, node: Node): void {
    node.remove();
    node.parent = this;
    this.kids.splice(at, 0, node);
  }
  after(node: Node): void {
    this.parent!.put(this.parent!.kids.indexOf(this) + 1, node);
  }
  replaceWith(node: Node): void {
    this.after(node);
    this.remove();
  }
  remove(): void {
    if (this.parent) this.parent.kids.splice(this.parent.kids.indexOf(this), 1);
    this.parent = null;
  }
  get isConnected(): boolean {
    return this === page.body || (this.parent?.isConnected ?? false);
  }
  contains(other: unknown): boolean {
    return other === this || this.kids.some((k) => k instanceof Node && k.contains(other));
  }
  focus(): void {}
  getClientRects(): unknown[] {
    return [];
  }
  all(): Node[] {
    return this.kids.flatMap((k) => (k instanceof Node ? [k, ...k.all()] : []));
  }
  querySelector(selector: string): Node | null {
    return this.all().find((n) => n.classList.contains(selector.replace(/^.*\./, ""))) ?? null;
  }
  press(): void {
    if (!this.disabled) for (const fn of this.listeners) fn({ target: this });
  }
}

const page = { body: new Node(), activeElement: null, createElement: () => new Node(), getElementById: () => null };

/** What listens on the window (only for keys, here), and a key pressed. */
type KeyListener = (e: { key: string; target: unknown; preventDefault(): void }) => void;
const keys = new Set<KeyListener>();
const key = (name: string) => [...keys].forEach((fn) => fn({ key: name, target: page.body, preventDefault() {} }));

let WhatIfView: typeof View;
beforeAll(async () => {
  vi.stubGlobal("document", page);
  vi.stubGlobal("window", { addEventListener: (_: string, fn: KeyListener) => keys.add(fn), removeEventListener: (_: string, fn: KeyListener) => keys.delete(fn), matchMedia: () => ({ matches: false }) });
  for (const name of ["HTMLInputElement", "HTMLSelectElement", "HTMLTextAreaElement"]) vi.stubGlobal(name, class {});
  ({ WhatIfView } = await import("./whatIf"));
});
afterEach(() => {
  forgetTries();
  keys.clear();
  page.body.replaceChildren();
});
afterAll(() => vi.unstubAllGlobals());

/** One hand against casual bots, the player making the first legal move each time. */
function oneHand(seed: number): MatchState {
  let match = createMatch({ seed, rules: { stickTheDealer: true, pointsToWin: 63 } });
  while (match.hand.phase !== "done") {
    const hand = match.hand;
    match = applyMatchAction(match, hand.turn === 0 ? legalActions(hand)[0]! : chooseAction(observe(hand, hand.turn), { samples: 4, seed: 1 }).action);
  }
  return match;
}

const bots: Chooser = (view) => chooseAction(view, { samples: 4, seed: 1 }).action;

/** The table and the HUD as the playout sees them: they keep what may be played and what was said over the hand. */
function open(choose: Chooser, more: Partial<WhatIfOptions> = {}) {
  const match = oneHand(5);
  const step = match.hand.log.findIndex((e) => e.seat === 0 && e.action.type === "play");
  const spot = whatIfSpot(match, 1, step, "casual")!;
  const asked = { cards: [] as string[], pick: null as ((key: string) => void) | null, notes: [] as string[], laid: 0 };
  const nothing = () => {};
  const table = new Proxy({} as Record<string, unknown>, {
    get: (_, name) => {
      if (name === "speed") return 0;
      if (name === "sync") return () => (asked.laid++, Promise.resolve());
      if (name === "handFrame") return () => frame;
      if (name === "setInteractive")
        return (keys: ReadonlySet<string>, pick: (key: string) => void) => {
          asked.cards = [...keys];
          asked.pick = pick;
        };
      return nothing;
    },
  });
  const hud = new Proxy({} as Record<string, unknown>, {
    get: (_, name) => {
      if (name === "root" || name === "lastTrickButton") return new Node();
      if (name === "modalOpen") return false;
      if (name === "flashNote") return (text: string) => asked.notes.push(text);
      return nothing;
    },
  });
  const view = new WhatIfView({ spot, table, hud, from: "review", review: () => null, levelName: "Casual", choose, onClose: nothing, ...more } as unknown as WhatIfOptions);
  const buttons = () => page.body.all().filter((n) => n.classList.contains("btn"));
  const button = (label: string) => buttons().find((b) => b.textContent === label) ?? null;
  return { view, asked, button, live: () => buttons().filter((b) => !b.disabled).map((b) => b.textContent), hand: () => (view as unknown as { branch: { state: HandState } }).branch.state, start: spot.states[step]! };
}

/** Only passed through to the layout, which works out places nobody looks at here. */
let frame: unknown;
beforeAll(async () => {
  const THREE = await import("three");
  const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
  frame = { center: v(0, 2, 5), quaternion: new THREE.Quaternion(), right: v(1, 0, 0), up: v(0, 1, 0), toward: v(0, 0, 1), tableScale: 1.7, tall: 0, small: 0 };
});

const until = (done: () => boolean) => vi.waitFor(() => expect(done()).toBe(true), { timeout: 5000, interval: 1 });

describe("the playout's Start over", () => {
  it("can be pressed again once the hand is back at its start, and says over the hand that it is your move", async () => {
    const { asked, button, live, hand, start, view } = open(bots);
    await until(() => asked.cards.length > 0);
    asked.pick!(asked.cards[0]!);
    await until(() => asked.cards.length > 0);
    expect(hand().log.length).toBeGreaterThan(start.log.length);

    button("Start over")!.press();
    expect(hand()).toBe(start);
    expect(asked.cards.length).toBeGreaterThan(0);
    // The ways out must not be all that is left to press.
    expect(live()).toContain("Start over");
    expect(asked.notes).toHaveLength(1);
    expect(asked.notes[0]).toMatch(/^Back to the start\. Your (lead|turn)\.$/);

    // Pressed again: the hand is laid out afresh, a card is asked for again and it is said again.
    const laid = asked.laid;
    button("Start over")!.press();
    expect(asked.laid).toBeGreaterThan(laid);
    expect(asked.notes).toHaveLength(2);
    asked.pick!(asked.cards[0]!);
    await until(() => hand().log.length > start.log.length);
    view.close();
  });

  it("waits until the move the playout opens with has been made", async () => {
    const first = legalActions(open(bots).start)[0]!;
    page.body.replaceChildren();
    const { button, hand, start, view } = open(bots, { first });
    expect(button("Start over")!.disabled).toBe(true);
    // The R key does no more than the button: the move is still made.
    key("r");
    await until(() => hand().log.length > start.log.length);
    expect(hand().log[start.log.length]!.action).toEqual(first);
    expect(button("Start over")!.disabled).toBe(false);
    view.close();
  });

  it("is the same button from one move of the bots to the next, so a press is not lost to the panel being drawn again", async () => {
    const waiting: (() => void)[] = [];
    const slow: Chooser = (view, options) => new Promise((resolve) => waiting.push(() => void Promise.resolve(bots(view, options)).then(resolve)));
    const { asked, button, hand, start, view } = open(slow);
    await until(() => asked.cards.length > 0);
    asked.pick!(asked.cards[0]!);
    await until(() => waiting.length > 0);
    // The finger goes down here, a bot plays and the panel is drawn again, and the finger comes up.
    const [over, undo] = [button("Start over")!, button("Undo move")!];
    const before = hand().log.length;
    waiting.shift()!();
    await until(() => hand().log.length > before);
    await until(() => waiting.length > 0 || asked.cards.length > 0);
    expect(over.isConnected).toBe(true);
    expect(undo.isConnected).toBe(true);
    over.press();
    expect(hand()).toBe(start);
    view.close();
  });
});
