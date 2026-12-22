import type { OpenNotice } from "./protocol";

/**
 * Whether the host of a friends' table may show everyone's cards to people watching: only while every
 * player seated has said yes. Kept by the host's browser (host.ts), tested in openHands.test.ts.
 *
 * Asking first, rather than showing and letting people switch it off, is the rule because they are the
 * players' own cards, and because a browser on an older version of the site can't be told at all: it
 * never answers, so nothing of its player's is shown. A yes can be taken back at any time, which stops
 * it at once; someone who sits down later is asked too, and nothing goes out until they have answered.
 */

interface Seated {
  readonly user_id: string;
  readonly name: string;
}

export class OpenTable {
  private ask: { readonly id: string; readonly again: boolean } | null = null;
  private seated: readonly Seated[] = [];
  private readonly answers = new Map<string, boolean>();
  private watching = 0;

  /** The host wants to show everyone's cards, or no longer does. `again`: whoever has said no is asked once more. */
  want(wanted: boolean, again = false): void {
    if (!wanted) this.ask = null;
    else if (!this.ask || again) {
      if (again) for (const [user, yes] of this.answers) if (!yes) this.answers.delete(user);
      this.ask = { id: [...crypto.getRandomValues(new Uint8Array(4))].map((b) => b.toString(16).padStart(2, "0")).join(""), again };
    }
  }

  /** Who sits at the table besides the host. Returns whether that changes anything here. */
  seat(seated: readonly Seated[]): boolean {
    const before = JSON.stringify(this.seated);
    this.seated = seated.map((s) => ({ user_id: s.user_id, name: s.name }));
    return this.ask !== null && JSON.stringify(this.seated) !== before;
  }

  answer(user: string, yes: boolean): boolean {
    if (this.answers.get(user) === yes) return false;
    this.answers.set(user, yes);
    return this.ask !== null;
  }

  watch(count: number): boolean {
    if (count === this.watching) return false;
    this.watching = count;
    return this.on;
  }

  /** The names of the players who have said no, and of those who haven't answered. */
  get refused(): string[] {
    return this.seated.filter((s) => this.answers.get(s.user_id) === false).map((s) => s.name);
  }

  get unanswered(): string[] {
    return this.seated.filter((s) => !this.answers.has(s.user_id)).map((s) => s.name);
  }

  get wanted(): boolean {
    return this.ask !== null;
  }

  get on(): boolean {
    return this.ask !== null && this.seated.every((s) => this.answers.get(s.user_id) === true);
  }

  /** What the players are told: nothing once one of them has said no. */
  get notice(): OpenNotice | null {
    if (!this.ask || this.refused.length > 0) return null;
    return { ask: this.ask.id, ...(this.ask.again ? { again: true as const } : {}), on: this.on, watching: this.on ? this.watching : 0 };
  }
}
