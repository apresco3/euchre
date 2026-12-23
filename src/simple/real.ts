import * as THREE from "three";
import { type Card, cardKey } from "../engine/cards";
import { type Action, type HandState, type Seat, type Trick, SEATS } from "../engine/hand";
import { setBigCorners } from "../table/cardArt";
import { CARD_H, CARD_W, type HandFrame, type Placement, dealOrder, deckPlacement, layoutTable, sortHand } from "../table/layout";
import { type CardMarker, Table3D } from "../table/scene";
import { GLIDE } from "./pace";
import type { Shown } from "./lesson";
import { type Button, type LookBack, type Table, type View, announcement, button, el, header, icon, show, shownCards, textScale, verdictClass, whyNode } from "./screens";
import { YOU, calledText, capital, cardName, dealsText, list, sayText, seatMarks, seatName, seatTag, tricksText, trumpName } from "./words";

/**
 * The game's own table and cards (src/table), with this page's few big words round them. The words have the
 * top and the bottom of an upright screen, or a column on the right of a wide one; the table gets the rest,
 * and is set so that nothing of theirs lies over a card.
 */

/** The least of the screen the table may be left with before enlarged text gives way: a share of the height, in an upright view. */
const LEAST_ROOM = 0.42;
/** How large the cards in the middle may be drawn (the app's own are 1.3 to 1.7): as large as the ring of hands leaves room for. */
const MOST_TABLE_SCALE = 4;
/** And how wide each, in pixels and as a share of the table's view: three side by side leave room for the names and hands at the sides. */
const MOST_CARD_WIDTH = 160;
const MOST_CARD_SHARE = 0.21;
const LEAST_TABLE_SCALE = 1.2;
/** How far from your hand (in pixels) what you called may be marked; further off it would seem to be someone else's. */
const MOST_ASTRAY = 120;
/** What it takes for a name to lie over a card that is face down, in pixels of being further from its seat. */
const BACK_COST = 70;
/** Lying on the table, upright for the player: with the cards of a trick this close there is no room for a lean. */
const FLAT = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2);
/** A marked card stands this far out of the hand (scene.ts), and its label sits on top of it. */
const MARK_LIFT = 0.3;
/** How far above the bottom of the view the middle of the hand is, in cards' heights: the whole of every card of the fan is seen. */
const HAND_RISE = 0.7;

const BETTER = 0x2fb866;
const CHOSEN = 0xf08a24;
const MARKED = 0xffd84a;

/** What is laid out on the table just now. */
interface Scene {
  readonly id: string;
  readonly state: HandState;
  readonly center: Trick | null;
  readonly markers: ReadonlyMap<string, CardMarker>;
}

export class RealTable implements View {
  readonly dealTime = 2500;
  private readonly root: HTMLElement;
  private readonly parts: Record<"head" | "title" | "facts" | "foot" | "line" | "heading" | "pair" | "why" | "situation" | "buttons" | "hand" | "stage", HTMLElement>;
  private readonly tags: HTMLElement[];
  private readonly table: Table3D;
  private readonly canvas: HTMLCanvasElement;
  private scene: Scene | null = null;
  /** Counts what has been laid out, so that a deal overtaken by something else stops. */
  private laid = 0;
  /** The view the canvas was last fitted to. */
  private fitted = "";
  private snug = false;
  /** How far down the canvas the words at the top reach over it. */
  private ceiling = 2;
  /** The hand's cards, as large as the view has room for. */
  private frame: HandFrame | null = null;
  private leave: Button = { text: "Home", press: () => undefined };
  /** Who called trump, while it is said in the middle of the table and on its way from there. */
  private announced: { readonly node: HTMLElement; gliding: boolean } | null = null;
  /** The cards that show why an answer is right, in the middle of the table. */
  private proof: HTMLElement | null = null;
  private readonly still = matchMedia("(prefers-reduced-motion: reduce)").matches;

  /** Throws where there is no WebGL. */
  constructor(onLost: () => void) {
    this.canvas = document.createElement("canvas");
    this.canvas.setAttribute("aria-hidden", "true");
    const parts = {
      head: header("", { text: "Home", press: () => this.leave.press() }),
      title: el("h1"),
      facts: el("p", "facts"),
      line: el("p", "line"),
      heading: el("h2", verdictClass(false)),
      pair: el("div", "pair"),
      why: el("p", "why"),
      situation: el("p", "heard-only"),
      buttons: el("div", "buttons"),
      hand: el("div", "hand"),
      stage: el("div", "stage"),
      foot: el("div", "foot"),
    };
    this.parts = parts;
    parts.hand.setAttribute("role", "group");
    parts.hand.setAttribute("aria-label", "Your cards");
    // (The table's marks keep clear of elements named like this one's children: see Table3D.placeMarks.)
    this.tags = SEATS.map((seat) => el("div", "seat", [el("span", "seat-name", seatName(seat)), el("span", "call"), el("span", "more", [el("span", "deals", " dealer"), el("span", "note")])]));
    this.tags[YOU]!.classList.add("mine");
    parts.stage.append(this.canvas, ...this.tags, parts.hand);
    parts.foot.append(parts.line, parts.title, parts.heading, parts.pair, parts.why, parts.situation, parts.buttons);
    this.root = el("main", "real", [el("div", "top", [parts.head, parts.facts]), parts.stage, parts.foot]);
    setBigCorners(true);
    this.table = new Table3D(this.canvas);
    if (this.still) this.table.speed = 0;
    let lost = 0;
    this.canvas.addEventListener("webglcontextlost", () => (lost = window.setTimeout(onLost, 3000)));
    this.canvas.addEventListener("webglcontextrestored", () => clearTimeout(lost));
  }

  /* ---------- What is said ---------- */

  private say({ kind, top, title = "", verdict, facts, line = "", yours = false, good = false, heading = "", pair = [], why = "", situation = "", buttons = [] }: {
    kind: string;
    top: string;
    title?: string;
    verdict?: boolean | undefined;
    facts: (Node | string)[];
    line?: string;
    yours?: boolean;
    good?: boolean;
    heading?: string;
    pair?: HTMLElement[];
    why?: string | Button;
    situation?: string;
    buttons?: readonly Button[];
  }): void {
    const p = this.parts;
    this.root.className = `real ${kind}`;
    p.head.querySelector(".score")!.textContent = top;
    p.head.querySelector(".back")!.textContent = this.leave.text;
    p.title.textContent = title;
    p.title.className = verdictClass(verdict);
    p.facts.replaceChildren(...facts);
    if (p.line.textContent !== line) p.line.textContent = line;
    p.line.classList.toggle("yours", yours);
    p.line.classList.toggle("good", good);
    p.line.classList.toggle("wordy", line.length > 40);
    p.heading.textContent = heading;
    p.pair.replaceChildren(...pair);
    p.why.replaceChildren(...whyNode(why).childNodes);
    p.situation.textContent = situation;
    p.buttons.replaceChildren(...buttons.map((b) => button(b)));
    p.buttons.classList.toggle("cards", !!buttons[0]?.card);
    p.buttons.classList.toggle("picking", buttons[0]?.picked !== undefined);
    p.buttons.classList.toggle("many", buttons.length > 2 && !buttons[0]?.card);
    for (const part of [p.title, p.facts, p.line, p.heading, p.pair, p.why, p.situation]) part.hidden = part.childNodes.length === 0 || part.textContent === "";
    // While bidding goes on the buttons keep their place, so that the table does not move each time they come.
    p.buttons.hidden = buttons.length === 0;
  }

  /** Marks the dealer's name, and the caller's with what they called. */
  private markSeats(state: HandState, hush = false): void {
    const { trump, alone } = state;
    for (const seat of SEATS) {
      const tag = this.tags[seat]!;
      const { dealer, called: mine, named } = hush ? { dealer: false, called: false, named: seat !== YOU } : seatMarks(state, seat);
      tag.hidden = !named;
      tag.firstElementChild!.textContent = seatTag(seat);
      tag.classList.toggle("dealer", dealer);
      tag.querySelector<HTMLElement>(".deals")!.hidden = !dealer;
      const call = tag.children[1] as HTMLElement;
      call.hidden = !mine;
      call.replaceChildren(...(mine ? [icon(trump!)] : []));
      if (mine) {
        call.setAttribute("role", "img");
        call.setAttribute("aria-label", `called ${trump}${alone ? ", alone" : ""}`);
      }
    }
  }

  private name(turn: Seat | null, taker: Seat | undefined, note: (seat: Seat) => string): void {
    for (const seat of SEATS) {
      const tag = this.tags[seat]!;
      tag.classList.toggle("turn", seat !== YOU && (turn === seat || taker === seat));
      tag.querySelector(".note")!.textContent = note(seat);
    }
  }

  showTable(t: Table, leave: Button): void {
    this.leave = leave;
    this.showProof(null);
    if (!this.root.isConnected || this.scene?.id !== t.id) this.endAnnouncement();
    this.say({
      kind: `table${t.asking ? " asking" : ""}${t.long ? " long" : ""}${t.long && t.turn !== YOU ? " watching" : ""}`,
      top: t.top,
      facts: typeof t.called === "string" ? [el("span", "deals", t.called)] : progress(t.state, t.hush),
      line: t.line,
      yours: t.turn === YOU,
      good: t.good === true,
      why: t.again ?? "",
      buttons: t.buttons ?? [],
    });
    this.markSeats(t.state, t.hush);
    this.name(t.turn, t.taker, (seat) => (t.out === seat ? "Sitting out" : t.passed.includes(seat) ? "Passed" : ""));
    this.lay({ id: t.id, state: t.state, center: t.center ?? null, markers: new Map(t.mark ? [[cardKey(t.mark.card), { color: MARKED, label: t.mark.text }]] : []) }, t.deal === true);

    const { state } = t;
    const mine = sortHand(t.hand, state.trump);
    const dim = mine.filter((card) => !!t.tap && !!t.dim?.(card));
    this.table.setInteractive(new Set(mine.filter((c) => !dim.includes(c)).map(cardKey)), null, t.tap ? mine.map(cardKey) : []);
    this.table.setBenched(new Set(t.out === YOU ? mine.map(cardKey) : []));
    this.table.setGlow(t.taker === undefined || !t.center ? [] : t.center.plays.filter((p) => p.seat === t.taker).map((p) => cardKey(p.card)));
    this.setCards(mine, dim, t.tap);
    this.announce(state, t.announce === true);
  }

  showLookBack({ top, title, good, long, text, proof, moment, state, id, buttons }: LookBack, leave: Button): void {
    this.leave = leave;
    this.showProof(null);
    this.endAnnouncement();
    this.markSeats(moment ? moment.mistake.before : state);
    this.table.setInteractive(new Set(), null);
    this.table.setBenched(new Set());
    this.table.setGlow([]);
    const markers = new Map<string, CardMarker>();
    if (!moment) {
      this.say({ kind: `lookback short${long ? " long" : ""}`, top, title, verdict: good, facts: state.phase === "done" ? [] : progress(state), why: text ?? "", buttons });
      this.name(null, undefined, () => "");
      this.lay({ id, state, center: null, markers });
      this.setCards(sortHand(state.hands[YOU]!, state.trump), []);
      return this.showProof(proof ?? null);
    }
    const { chosen, better, before } = moment.mistake;
    const verb = better.type === "play" ? "You played" : better.type === "discard" ? "You threw" : "You said";
    const pair: HTMLElement[] = [];
    const words = (action: Action) => ("card" in action ? trumpName(action.card, before.trump) : sayText(action, before));
    if ("card" in better && "card" in chosen) {
      if (!moment.right) markers.set(cardKey(chosen.card), { color: CHOSEN, label: verb });
      markers.set(cardKey(better.card), { color: BETTER, label: moment.right ? verb : "Better" });
      if (!moment.right) pair.push(el("p", "better", ["Better: ", el("b", "", `the ${cardName(better.card)}`)]));
    } else {
      const side = (label: string, action: Action, good: boolean) =>
        el("p", good ? "better" : "", [`${label}: `, el("b", "", words(action))]);
      if (!moment.right) pair.push(side(verb, chosen, false));
      pair.push(side(moment.right ? verb : "Better", better, true));
    }
    const down = before.trick?.plays ?? [];
    const table = before.phase === "bid1" ? `The ${cardName(before.upcard)} was turned up. ` : down.length > 0 ? `On the table: ${list(down.map((p) => `${seatName(p.seat)}'s ${cardName(p.card)}`))}. ` : before.phase === "play" ? "You were going first. " : "";
    const facts =
      before.trump !== null
        ? progress(before)
        : [el("span", "deals", dealsText(before.dealer)), ...(before.phase === "bid2" ? [el("span", "", `${capital(before.upcard.suit)} is out.`)] : [])];
    this.say({
      kind: `lookback${moment.right ? " right" : ""}${before.phase !== "play" ? " asking" : ""}`,
      top,
      title,
      verdict: good,
      facts,
      heading: moment.heading,
      pair,
      why: moment.why,
      situation: `${table}Your hand: ${list(before.hands[YOU]!.map(cardName))}. ${moment.right ? "" : `${verb}: ${words(chosen)}. `}${moment.right ? verb : "Better"}: ${words(better)}.`,
      buttons,
    });
    this.name(null, undefined, (seat) => (before.sittingOut === seat ? "Sitting out" : ""));
    this.lay({ id, state: before, center: null, markers });
    this.setCards(sortHand(before.hands[YOU]!, before.trump), []);
  }

  /* ---------- Who called trump ---------- */

  /** Says it in the middle of the table; and when that is over, sends it off to the caller's name, where it stays as a mark. */
  private announce(state: HandState, on: boolean): void {
    const mark = this.tags[state.maker ?? YOU]!.children[1] as HTMLElement;
    if (on) {
      this.endAnnouncement();
      const node = el("div", "announce", announcement(state));
      node.setAttribute("aria-hidden", "true");
      this.parts.stage.append(node);
      this.announced = { node, gliding: false };
      // (Its room beside the name is kept, so that the name stays where it is.)
      mark.style.visibility = "hidden";
      return this.placeAnnouncement();
    }
    if (!this.announced || this.announced.gliding) return;
    if (this.still) return this.endAnnouncement();
    const { node } = this.announced;
    this.announced.gliding = true;
    for (const tag of this.tags) tag.style.visibility = "";
    const [from, to, box] = [node.querySelector(".suit")!, mark.firstElementChild!, node].map((n) => n.getBoundingClientRect()) as [DOMRect, DOMRect, DOMRect];
    const middle = (r: DOMRect) => ({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
    const [a, b] = [middle(from), middle(to)];
    node.style.transformOrigin = `${a.x - box.left}px ${a.y - box.top}px`;
    node.classList.add("going");
    const glide = node.animate({ transform: ["none", `translate(${b.x - a.x}px, ${b.y - a.y}px) scale(${to.width / from.width})`] }, { duration: GLIDE, easing: "ease-in-out", fill: "forwards" });
    glide.onfinish = () => this.announced?.node === node && this.endAnnouncement();
  }

  private endAnnouncement(): void {
    this.announced?.node.remove();
    this.announced = null;
    for (const tag of this.tags) tag.style.visibility = (tag.children[1] as HTMLElement).style.visibility = "";
  }

  /** Puts the cards that show an answer over the middle of the table, as large as there is room for. */
  private showProof(cards: readonly Shown[] | null): void {
    if (this.proof) {
      this.proof.remove();
      this.proof = null;
      for (const tag of this.tags) tag.style.visibility = "";
    }
    if (!cards?.length) return;
    this.proof = el("div", "proof", shownCards(cards));
    this.proof.setAttribute("aria-hidden", "true");
    this.parts.stage.append(this.proof);
    this.placeProof();
  }

  private placeProof(): void {
    const node = this.proof!;
    const [w, h] = [this.canvas.clientWidth - 12, this.handTop() - this.ceiling - 12];
    for (let c = 96; c >= 34; c -= 2) {
      node.style.setProperty("--c", `${c}px`);
      if (node.offsetWidth <= w && node.offsetHeight <= h) break;
    }
    this.placeOver(node);
  }

  private placeAnnouncement(): void {
    this.placeOver(this.announced!.node);
  }

  /** In the middle of the felt, or under the turned-up card while that is there. */
  private placeOver(node: HTMLElement): void {
    const [w, h] = [node.offsetWidth, node.offsetHeight];
    const { x, y } = this.table.project(new THREE.Vector3(0, 0.03, 0));
    const middle = [...this.places().values()].filter((p) => p.position.y < 0.2 && (p.scale ?? 1) > 1).map((p) => this.box(p).bottom + 8);
    const top = Math.max(this.ceiling, Math.min(Math.max(y - h / 2, ...middle), this.handTop() - h - 8));
    const left = Math.round(x - w / 2);
    Object.assign(node.style, { left: `${left}px`, top: `${Math.round(top)}px` });
    // A name it would lie half over is away for as long as it is there.
    const stage = this.parts.stage.getBoundingClientRect();
    for (const tag of this.tags) {
      const name = tag.getBoundingClientRect();
      const [nx, ny] = [name.left - stage.left, name.top - stage.top];
      tag.style.visibility = nx < left + w + 3 && nx + name.width > left - 3 && ny < top + h + 3 && ny + name.height > top - 3 ? "hidden" : "";
    }
  }

  /* ---------- What is on the table ---------- */

  private lay(scene: Scene, deal = false): void {
    const last = this.scene;
    const turn = ++this.laid;
    this.scene = scene;
    const fresh = !this.root.isConnected;
    if (fresh) show(this.root);
    const moved = this.fit();
    // The marks go on once the cards are where they were; cleared at once.
    this.table.setMarkers(scene.markers);
    if (deal) {
      const hand = scene.state;
      const all = [...hand.hands.flat(), hand.upcard, ...hand.kitty];
      const seen = new Map(all.map((card, i) => [cardKey(card), deckPlacement(hand.dealer, 23 - i)]));
      void this.table.sync(seen, fresh ? { instant: true } : { duration: 350 }).then(() => {
        if (turn !== this.laid) return;
        const delays = new Map([...dealOrder(hand)].map(([key, i]) => [key, i * 70]));
        void this.table.sync(this.places(), { delays, duration: 380 });
      });
      return;
    }
    const jump = fresh || moved || last?.id !== scene.id;
    const swept = last?.center && !scene.center;
    void this.table.sync(this.places(), jump ? { instant: true } : { duration: scene.markers.size > 0 || swept ? 520 : 380 });
    if (jump) this.table.drawNow();
  }

  private places(): Map<string, Placement> {
    const { state, center } = this.scene!;
    const frame = this.frame!;
    const edge = this.table.depthAt(this.handTop() - 8);
    const at = layoutTable(state, YOU, { hand: frame, centerTrick: center, lowerSittingOut: true, upcardEdge: edge });
    // The cards in the middle are what there is to read: they get all the room there is, down to the hand or the words on it.
    const rows = this.markRows();
    const there = state.phase === "bid1" ? [state.dealer] : (state.trick?.plays ?? []).map((p) => p.seat);
    let set = this.middle(this.handTop() - 6, rows > 0 ? there : SEATS);
    if (rows > 0) {
      // Words that would lie over one of them: then it is down to those words only.
      const { scale, spot } = set;
      const words = this.labels(at);
      const boxes = there.map((seat) => this.box({ position: spot(seat).setY(0.12), quaternion: FLAT, scale }));
      if (boxes.some((b) => words.some((l) => l.left < b.right && l.right > b.left && l.top < b.bottom + 4))) set = this.middle(this.markTop(rows), there, true);
    }
    const { scale, spot, clear } = set;
    const put = (key: string, seat: Seat, i: number) => {
      const p = at.get(key);
      if (!p) return;
      const position = spot(seat);
      // Over the piles of tricks taken, which they may reach.
      position.y = 0.12 + i * 0.004;
      at.set(key, { ...p, position, quaternion: FLAT, scale });
    };
    (center ?? state.trick)?.plays.forEach((p, i) => put(cardKey(p.card), p.seat, i));
    if (state.phase === "bid1") put(cardKey(state.upcard), state.dealer, 0);
    // Left's and Right's own cards make way, as far as the edge of the table's view.
    for (const seat of [1, 3] as const) for (const card of state.hands[seat]!) at.get(cardKey(card))!.position.x += seat === 1 ? -clear : clear;
    return at;
  }

  /**
   * The four places of a trick, touching in the middle: as large as fits between Partner's cards and `bottom`, and across
   * with something left for Left's and Right's. The same for one card as for four, so that nothing moves as they come.
   * Looked back at, nothing more comes, and it is enough to have room for those that are there: `seats`.
   * `over`: there is so little that they may lie over the backs of Partner's cards.
   */
  private middle(bottom: number, seats: readonly Seat[] = SEATS, over = false): { scale: number; spot: (seat: Seat) => THREE.Vector3; clear: number } {
    const { clientWidth: w } = this.canvas;
    const x = (v: number, z: number) => this.table.project(new THREE.Vector3(v, 0.12, z)).x;
    const y = (z: number) => this.table.project(new THREE.Vector3(0, 0.12, z)).y;
    const top = over ? y(-3.85) : y(-2.8) + 4;
    const gap = 0.08;
    for (let scale = MOST_TABLE_SCALE; ; scale -= 0.05) {
      const [cw, ch] = [CARD_W * scale, CARD_H * scale];
      // Your card down to the bottom, Partner's right over it (or without yours, those at the sides down there); and all up by half of what is left over.
      const [sides, across] = [seats.some((s) => s % 2 === 1), seats.includes(2)];
      let near = this.table.depthAt(bottom) + (seats.includes(YOU) ? -ch / 2 : sides ? gap / 2 : ch / 2 + gap);
      const far = across ? ch + gap : sides ? (ch + gap) / 2 : 0;
      // (Where Partner is named beside their cards, a card at the side leaves that name its place.)
      const spare = (z: number) => y(z - far - ch / 2) - top - (this.snug && sides && !across ? this.tagHeight() / 2 : 0);
      if (scale > LEAST_TABLE_SCALE && (spare(near) < 0 || x(cw / 2, near) - x(-cw / 2, near) > Math.min(MOST_CARD_WIDTH, w * MOST_CARD_SHARE))) continue;
      const full = spare(near);
      while (spare(near) > full / 2 && full > 0) near -= 0.02;
      const middle = near - (ch + gap) / 2;
      const side = cw + gap;
      const spot = (seat: Seat) => (seat === YOU ? new THREE.Vector3(0, 0, near) : seat === 2 ? new THREE.Vector3(0, 0, near - ch - gap) : new THREE.Vector3(seat === 1 ? -side : side, 0, middle));
      // How much further out Left's cards go: their inner edge off the trick, their outer one still in view.
      const inner = x(-side - cw / 2, middle) - 5;
      let clear = 0;
      while (clear < 1.2 && x(-2.85 - clear, 0.6) > inner && x(-3.85 - clear, 0.6) > 3) clear += 0.03;
      return { scale, spot, clear };
    }
  }

  /** The top of the words on the marked cards, in the canvas's pixels. */
  private markTop(rows: number): number {
    const px = this.canvas.clientHeight / (2 * Math.tan(THREE.MathUtils.degToRad(this.table.camera.fov / 2)) * this.frame!.center.distanceTo(this.table.camera.position));
    return this.handTop() - MARK_LIFT * px - rows * this.markHeight() - 4;
  }

  /** Where the hand's cards begin, in the canvas's pixels; lower than a marked or picked card's own top. */
  private handTop(): number {
    const f = this.frame!;
    return this.table.project(f.center.clone().addScaledVector(f.up, CARD_H / 2 + 0.03)).y;
  }

  /**
   * Makes everything fit without scrolling: the text as large as the phone asks for, the table in the room
   * that leaves, and only when that would be too little does enlarged text come back towards its usual size.
   * True if the table's view has changed, so that its cards have to be laid again.
   */
  fit(): boolean {
    if (!this.root.isConnected || !this.scene) return false;
    const { stage, foot } = this.parts;
    const top = this.root.querySelector<HTMLElement>(".top")!;
    const wide = getComputedStyle(this.root).getPropertyValue("--wide").trim() === "1";
    let room: { left: number; top: number; width: number; bottom: number } = { left: 0, top: 0, width: 0, bottom: 0 };
    for (let t = textScale(); ; t = Math.max(1, t - 0.05)) {
      document.documentElement.style.setProperty("--t", t.toFixed(3));
      const upper = top.getBoundingClientRect();
      const lower = foot.getBoundingClientRect();
      room = wide ? { left: 0, top: 0, width: Math.floor(upper.left) - 8, bottom: innerHeight } : { left: 0, top: Math.ceil(upper.bottom), width: innerWidth, bottom: Math.floor(lower.top) - 2 };
      const enough = wide ? lower.bottom <= innerHeight && lower.top >= upper.bottom - 1 && foot.scrollWidth <= foot.clientWidth + 1 : room.bottom - room.top >= innerHeight * LEAST_ROOM;
      if (enough || t <= 1) break;
    }
    const marked = this.markRows();
    this.snug = !wide && room.bottom - room.top < 470;
    const key = [...Object.values(room), marked].join();
    if (key === this.fitted) return false;
    this.fitted = key;
    // The far rim of the table runs up behind the words as long as Partner's name and cards stay clear of them.
    for (let from = wide ? 0 : Math.max(0, room.top - 260); ; from += 10) {
      const y = Math.min(from, room.top);
      Object.assign(stage.style, { left: `${room.left}px`, top: `${y}px`, width: `${room.width}px`, height: `${room.bottom - y}px` });
      this.table.resize();
      const partner = Math.min(this.anchor(2).y - this.tagHeight() / 2, this.table.project(new THREE.Vector3(0, 0, -3.95)).y) + y;
      if (partner >= room.top + 2 || y >= room.top) break;
    }
    this.ceiling = wide ? 2 : room.top - parseFloat(stage.style.top) + 2;
    this.frame = this.handFrame();
    return true;
  }

  /** Where a seat is named. On a small screen Partner is named beside their cards, not beyond them, which leaves the table more height. */
  private anchor(seat: Seat): { x: number; y: number } {
    // Yours is above the left end of your hand.
    if (seat === YOU) return { x: this.table.project(new THREE.Vector3(-1.9, 0.02, 3)).x, y: this.handTop() - (this.tags[YOU]!.offsetHeight || this.tagHeight()) / 2 - 10 };
    if (!this.snug || seat !== 2) return this.table.project(this.table.seatAnchor(seat));
    const { x, y } = this.table.project(new THREE.Vector3(1.05, 0.02, -3.4));
    return { x: x + this.tags[2]!.offsetWidth / 2 + 4, y };
  }

  /** (With the dealer's second line or without it the same, so that the table lies the same whoever deals.) */
  private tagHeight(): number {
    return this.tags[2]!.firstElementChild!.getBoundingClientRect().height + 3 || 34;
  }

  /** The table's own frame for the hand, nearer or further so that five cards fill the width without taking more than their share of the height. */
  private handFrame(): HandFrame {
    const { camera } = this.table;
    const [w, h] = [this.canvas.clientWidth, this.canvas.clientHeight];
    const tan = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    const own = this.table.handFrame();
    const forward = own.toward.clone().negate();
    const tall = Math.min(w / 3.75, h * 0.25, 190);
    let dist = h / (2 * tan * tall);
    // Never so far off that the hand sinks into the table (as in Table3D.handFrame).
    const slope = forward.y - tan * own.up.y;
    if (slope < 0) dist = Math.min(dist, (0.85 - (camera.position.y + HAND_RISE * own.up.y)) / slope);
    const center = camera.position.clone().addScaledVector(forward, dist).addScaledVector(own.up, -(dist * tan - HAND_RISE));
    const frame: HandFrame = { ...own, center, tall: 1 };
    // (The cards in the middle have sizes of their own: see `middle`.)
    return frame;
  }

  /** How many labels stand one above the other over the hand: two marked cards side by side have theirs so. */
  private markRows(): number {
    const { state, markers } = this.scene!;
    const at = sortHand(state.hands[YOU]!, state.trump).flatMap((card, i) => (markers.has(cardKey(card)) ? [i] : []));
    return at.length === 2 && at[1]! - at[0]! < 2 ? 2 : Math.min(at.length, 1);
  }

  private markHeight(): number {
    return parseFloat(getComputedStyle(this.root).fontSize) * 1.25 + 8;
  }

  /* ---------- What lies over it ---------- */

  /** A real button over every card of the hand, for the finger, the keyboard and the screen reader. */
  private setCards(cards: readonly Card[], dim: readonly Card[], tap?: (card: Card) => void): void {
    const { hand } = this.parts;
    hand.classList.toggle("yours", !!tap);
    const at = this.places();
    const held = document.activeElement instanceof HTMLElement ? document.activeElement.dataset.card : undefined;
    this.table.setFocused(null);
    hand.replaceChildren(
      ...cards.map((card) => {
        const key = cardKey(card);
        const node = document.createElement("button");
        node.type = "button";
        node.dataset.card = key;
        const off = dim.includes(card);
        node.className = off ? "dim" : "";
        node.setAttribute("aria-label", capital(cardName(card)) + (off ? ", can't be played now" : ""));
        if (!tap || off) node.setAttribute("aria-disabled", "true");
        const box = this.box(at.get(key)!);
        Object.assign(node.style, { left: `${box.left}px`, top: `${box.top}px`, width: `${box.right - box.left}px`, height: `${Math.min(box.bottom, this.canvas.clientHeight) - box.top}px` });
        if (tap) {
          node.addEventListener("click", () => {
            if (off) this.table.shake(key);
            tap(card);
          });
          const lift = (on: boolean) => () => this.table.setFocused(on && !off ? key : null);
          node.addEventListener("focus", () => node.matches(":focus-visible") && lift(true)());
          node.addEventListener("blur", lift(false));
          node.addEventListener("pointerenter", (e) => e.pointerType === "mouse" && lift(true)());
          node.addEventListener("pointerleave", lift(false));
        }
        return node;
      }),
    );
    if (held) hand.querySelector<HTMLElement>(`[data-card="${held}"]`)?.focus();
    this.placeTags(at);
  }

  /** The upright box round a card as it will lie, in the canvas's pixels. */
  private box({ position, quaternion, scale = 1 }: Placement): Box {
    const xs: number[] = [];
    const ys: number[] = [];
    for (const [x, y] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const) {
      const p = this.table.project(new THREE.Vector3((x * CARD_W) / 2, (y * CARD_H) / 2, 0).multiplyScalar(scale).applyQuaternion(quaternion).add(position));
      xs.push(p.x);
      ys.push(p.y);
    }
    return { left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) };
  }

  /** The words on the marked cards of the hand, as they will stand. */
  private labels(at: ReadonlyMap<string, Placement>): Box[] {
    const rows = this.markRows();
    if (rows === 0) return [];
    const top = this.markTop(rows);
    const labels: Box[] = [];
    const letter = parseFloat(getComputedStyle(this.root).fontSize) * 0.6;
    for (const [key, { label = "" }] of this.scene!.markers) {
      const box = at.get(key) && this.box(at.get(key)!);
      if (!box) continue;
      const [middle, half] = [(box.left + box.right) / 2, Math.max(box.right - box.left, label.length * letter + 20) / 2 + 4];
      labels.push({ left: middle - half, right: middle + half, top, bottom: box.top });
    }
    // Two that would run into each other are set one above the other.
    const [one, two] = labels;
    const taller = rows === 1 && one && two && one.left < two.right && two.left < one.right ? this.markHeight() : 0;
    return labels.map((l) => ({ ...l, top: l.top - taller }));
  }

  /** The names, at their seats, moved along until they cover no card that is face up and are wholly on the screen; one that is face down only where it would take them far off. */
  private placeTags(at: ReadonlyMap<string, Placement>): void {
    const mine = new Set(this.scene!.state.hands[YOU]!.map(cardKey));
    const cards: Box[] = [];
    const backs: Box[] = [];
    for (const [key, p] of at) {
      if ((p.scale ?? 1) <= 0.01) continue;
      const up = mine.has(key) || p.inTrick || (p.position.y < 0.2 && (p.scale ?? 1) > 1);
      (up ? cards : backs).push(this.box(p));
    }
    // The words on a marked card need their room too: a name in it would send them off somewhere else.
    cards.push(...this.labels(at));
    const { clientWidth: w, clientHeight: h } = this.canvas;
    for (const seat of [1, 2, 3, YOU] as const) {
      const tag = this.tags[seat]!;
      if (tag.hidden) continue;
      const [tw, th] = [tag.offsetWidth, tag.offsetHeight];
      const p = this.anchor(seat);
      const under = (x: number, y: number) => (c: Box) => c.left < x + tw + 2 && c.right > x - 2 && c.top < y + th + 2 && c.bottom > y - 2;
      const within = (v: number, least: number, most: number) => Math.max(least, Math.min(most, v));
      const start = { x: within(p.x - tw / 2, 6, w - tw - 6), y: within(p.y - th / 2, this.ceiling, h - th - 4) };
      // The nearest place that is free, along the edge rather than in towards the middle. Left's is past the far end of
      // their cards, Right's past the near end, Partner's beyond their row: outwards first.
      let { x, y } = start;
      let least = Infinity;
      for (let dy = -260; dy <= 260; dy += 4) {
        for (let dx = -260; dx <= 260; dx += 4) {
          const [tx, ty] = [within(start.x + dx, 6, w - tw - 6), within(start.y + dy, this.ceiling, h - th - 4)];
          const cost = Math.abs(ty - start.y) + 2 * Math.abs(tx - start.x) + (dy !== 0 && dy > 0 !== (seat === 3) ? 3 : 0);
          if (cost >= least || cards.some(under(tx, ty))) continue;
          const all = cost + BACK_COST * backs.filter(under(tx, ty)).length;
          if (all < least) [x, y, least] = [tx, ty, all];
        }
      }
      if (seat === YOU && least > MOST_ASTRAY) {
        // No room for it anywhere near your hand (a very short screen, and marks on the cards): the words at the top say it.
        tag.hidden = true;
        const { state } = this.scene!;
        const { dealer, called } = seatMarks(state, YOU);
        const { facts } = this.parts;
        if (called) facts.replaceChildren(el("span", "", calledText(state)));
        // (While the bidding is on it is there already. With someone alone there is room for two things only.)
        else if (state.trump !== null && facts.children.length > 1) facts.lastElementChild!.remove();
        if (dealer && state.trump !== null) facts.append(el("span", "deals", dealsText(YOU)));
        continue;
      }
      tag.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
      // The next name keeps clear of this one too.
      cards.push({ left: x, right: x + tw, top: y, bottom: y + th });
    }
  }

  /** After the window or the text has changed size. */
  refit(): void {
    if (!this.root.isConnected || !this.scene) return;
    this.fitted = "";
    this.fit();
    this.laid++;
    const at = this.places();
    void this.table.sync(at, { instant: true });
    this.table.drawNow();
    for (const node of this.parts.hand.children) {
      const box = this.box(at.get((node as HTMLElement).dataset.card!)!);
      Object.assign((node as HTMLElement).style, { left: `${box.left}px`, top: `${box.top}px`, width: `${box.right - box.left}px`, height: `${Math.min(box.bottom, this.canvas.clientHeight) - box.top}px` });
    }
    this.placeTags(at);
    if (this.announced?.gliding) this.endAnnouncement();
    else if (this.announced) this.placeAnnouncement();
    if (this.proof) this.placeProof();
  }
}

/** How a hand stands. (What was called is told beside the caller's name.) */
const progress = (state: HandState, hush = false): HTMLElement[] => [...(state.alone && !hush ? [el("span", "", `${seatName(state.maker!)} alone`)] : []), el("span", "", tricksText(state))];

interface Box {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}
