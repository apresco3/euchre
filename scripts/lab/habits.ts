import { type Card, effectiveSuit } from "../../src/engine/cards";
import { type HandState, type Seat, applyAction, dealHand } from "../../src/engine/hand";
import { deckFor } from "../../src/engine/match";
import { mixSeed } from "../../src/engine/rng";
import { bot } from "./duel";

/**
 * How often each kind of bot does two things players remark on: passes, as dealer, a right bower turned up
 * with another trump in hand (everyone before having passed); and leads the suit a dealer has turned down
 * when it has the opening lead after a round-2 call.
 *
 *   node scripts/lab/run.mjs scripts/lab/habits.ts count seeds=20000 who=expert,before-expert,strong,before-strong,casual,rules
 */
export async function count({ first = 1, seeds = 4000, who = "expert,before-expert,strong,before-strong,casual,rules" }: { first?: number; seeds?: number; who?: string }): Promise<void> {
  for (const name of who.split(",")) {
    const act = await bot(name);
    const move = (s: HandState, seed: number) => act(s, mixSeed(seed, s.log.length));
    const right = new Map<number, [n: number, passed: number]>();
    const leads = { ours: [0, 0, 0], theirs: [0, 0, 0] };
    let hands = 0;
    for (let n = first; n < first + seeds && hands < 1500; n++) {
      const start = dealHand(deckFor(n, 0x4ab1), (n % 4) as Seat);
      const seed = mixSeed(n, 0x4ab1);
      const trump = start.upcard.suit;
      const mine = start.hands[start.dealer]!.filter((c) => effectiveSuit(c, trump) === trump).length;
      if (start.upcard.rank === "J" && mine >= 1) {
        let s = start;
        for (let k = 0; k < 3; k++) s = applyAction(s, { type: "pass" });
        const at = right.get(Math.min(mine, 3)) ?? right.set(Math.min(mine, 3), [0, 0]).get(Math.min(mine, 3))!;
        at[0]++;
        if (move(s, seed).type === "pass") at[1]++;
      }
      // Hands named in round 2, with the opening lead still to come.
      if (n % 2) continue;
      let s = start;
      for (let k = 0; k < 4; k++) s = applyAction(s, { type: "pass" });
      while (s.phase === "bid2") s = applyAction(s, move(s, seed));
      if (s.phase !== "play") continue;
      hands++;
      const held = s.hands[s.turn]!;
      const down = (c: Card) => effectiveSuit(c, s.trump!) === trump;
      const side = leads[(s.maker! + s.turn) % 2 === 0 ? "ours" : "theirs"];
      side[0]!++;
      if (!held.some(down) || held.every(down)) continue;
      side[1]!++;
      const lead = move(s, seed);
      if (lead.type === "play" && down(lead.card)) side[2]!++;
    }
    const pct = (a: number, b: number) => `${((100 * a) / Math.max(1, b)).toFixed(1)}%`;
    console.log(`${name.padEnd(14)} right up, dealer passes with 1/2/3+ more trump: ${[1, 2, 3].map((k) => { const [n, p] = right.get(k) ?? [0, 0]; return `${pct(p, n)} of ${n}`; }).join(", ")}; leads the turned-down suit when it could do either: ${(["ours", "theirs"] as const).map((k) => `${k === "ours" ? "own side called" : "defending"} ${pct(leads[k][2]!, leads[k][1]!)} of ${leads[k][1]}`).join(", ")}`);
  }
}
