import { readFileSync, writeFileSync } from "node:fs";
import type { SettleFigures, SettleGap } from "../../src/settle/types";
import type { Action } from "../../src/engine/hand";
import type { Place } from "../../src/lab/position";
import { optionName } from "../../src/ui/labModel";
import { SETTLE_HANDS } from "./specs";

/**
 * Makes the figures the "Settle it" page shows from its runs:
 *
 *   node scripts/lab/run.mjs scripts/lab/batch.ts collect spec=settleIt dir=<dir> out=scripts/lab/results/settleIt.json
 *   node scripts/lab/run.mjs scripts/lab/settleFigures.ts make
 */
export function make(): void {
  const raw = JSON.parse(readFileSync("scripts/lab/results/settleIt.json", "utf8")) as any;
  const items: any[] = Array.isArray(raw) ? raw : raw.items;
  const item = (id: string) => items.find((i) => i.id === id);
  const round = (x: number, places = 3) => Number(x.toFixed(places));
  const gapOf = (i: any): SettleGap => ({ points: round(i.grid.points.mean), error: round(i.grid.points.error) });
  const name = (action: Action, place: Place) => optionName(action, { place });

  const figures: Record<string, SettleFigures> = {};
  for (const hand of SETTLE_HANDS) {
    const main = item(hand.id);
    if (!main) {
      console.log(`${hand.id}: not run yet`);
      continue;
    }
    const place = hand.position.position;
    figures[hand.id] = {
      deals: main.result.deals,
      options: main.result.options.filter((o: any) => o.scored).map((o: any) => ({ label: name(o.action, place), points: round(o.points.mean), error: round(o.points.error), win: round(o.win.mean, 4) })),
      pair: [name(hand.pair[0], place), name(hand.pair[1], place)],
      gap: gapOf(main),
      tables: { strong: gapOf(item(`${hand.id}--strong`)), casual: gapOf(item(`${hand.id}--casual`)), full: gapOf(item(`${hand.id}--full`)) },
      ...(hand.scores
        ? {
            at: hand.scores.map((score) => {
              const i = item(`${hand.id}--at-${score.join("-")}`);
              const errors = i.result.options.filter((o: any) => o.scored).map((o: any) => o.win.error as number);
              // The two options are run on the same deals, so this is on the wide side.
              return { score, win: round(i.grid.gap[score[0]][score[1]], 1), error: round(100 * Math.hypot(...errors), 1) };
            }),
          }
        : { grid: { gap: main.grid.gap, verdict: main.grid.verdict } }),
    };
  }
  writeFileSync("src/settle/figures.json", `${JSON.stringify(figures)}\n`);
  console.log(Object.keys(figures).length, "hands");
}
