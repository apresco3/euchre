import { type Card, type Rank, type Suit, RANKS, SUITS } from "../engine/cards";
import { type Marked, type PickQuestion, markCard, markSuits, rankName } from "../lessons/picks";
import type { Shown } from "./lesson";
import type { Button } from "./screens";
import { capital, seatName } from "./words";

/**
 * Answers that are put together: a row of suits and a row of values, or any number of the four suits, and
 * Check under them. What is picked shows on the buttons; nothing says how many there should be. The styles
 * are in picker.css, which goes by the marks `dress` puts on the buttons.
 */

type Choice = { readonly suit: Suit } | { readonly rank: Rank };
const VALUES: readonly Rank[] = [...RANKS].reverse();

export class Picker {
  private readonly suits = new Set<Suit>();
  private rank: Rank | null = null;
  private readonly choices: readonly Choice[];

  constructor(private readonly question: PickQuestion) {
    this.choices = [...SUITS.map((suit) => ({ suit })), ...(this.one ? VALUES.map((rank) => ({ rank })) : [])];
  }

  /** One suit and one value, not any number of suits. */
  private get one(): boolean {
    return this.question.pick.type === "card";
  }

  get ready(): boolean {
    return this.suits.size > 0 && (!this.one || this.rank !== null);
  }

  /** A tap on the `i`th choice. */
  pick(i: number): void {
    const choice = this.choices[i]!;
    if ("rank" in choice) this.rank = choice.rank;
    else if (this.one) {
      this.suits.clear();
      this.suits.add(choice.suit);
    } else if (!this.suits.delete(choice.suit)) this.suits.add(choice.suit);
  }

  /** A button for each choice, in order. `tap` is given its place. */
  buttons(tap: (i: number) => void): Button[] {
    return this.choices.map((c, i) => ("rank" in c ? { text: c.rank, press: () => tap(i) } : { text: this.one ? "" : capital(c.suit), suit: c.suit, press: () => tap(i) }));
  }

  /** Marks the buttons, which are on the page in the same order, as what they are and as picked or not. */
  dress(nodes: readonly Element[]): void {
    this.choices.forEach((c, i) => {
      const node = nodes[i] as HTMLElement | undefined;
      if (!node) return;
      const on = "rank" in c ? c.rank === this.rank : this.suits.has(c.suit);
      node.dataset.pick = "rank" in c ? "value" : this.one ? "suit" : "suits";
      node.setAttribute("aria-pressed", String(on));
      node.setAttribute("aria-label", capital("rank" in c ? rankName(c.rank) : c.suit));
    });
  }

  mark(): Marked & { readonly shown: Shown[] } {
    const { question, rank } = this;
    const { pick, hand } = question;
    if (pick.type === "card") {
      const { pickedUpBy, leftLying } = hand.opening;
      const caption = leftLying ? "Nobody took it" : pickedUpBy === null ? "Turned down" : `${seatName(pickedUpBy)} picked it up`;
      const picked: Card = { suit: [...this.suits][0]!, rank: rank! };
      return { ...markCard(question, picked), shown: [{ card: pick.card, caption, mark: true }] };
    }
    const marked = markSuits(question, [...this.suits]);
    return { ...marked, shown: pick.starts.map(({ card, suit, trick }) => ({ card, caption: ["First", "Second", "Third", "Fourth"][trick]!, mark: marked.missed.includes(suit) })) };
  }
}
