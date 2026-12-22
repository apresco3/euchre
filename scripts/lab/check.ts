import { prepare } from "../../src/lab/evaluate";
import type { BatchItem } from "./batch";

/** Checks that every position in scripts/lab/specs.ts is a legal one: `node scripts/lab/run.mjs scripts/lab/check.ts specs`. */
export async function specs(): Promise<void> {
  const lists = (await import("./specs")) as unknown as Record<string, unknown>;
  let bad = 0;
  for (const [name, list] of Object.entries(lists)) {
    if (!Array.isArray(list)) continue;
    const ids = new Set<string>();
    for (const item of list as BatchItem[]) {
      if (ids.has(item.id)) {
        console.log(`${name}/${item.id}: the id is used twice`);
        bad++;
      }
      ids.add(item.id);
      try {
        prepare(item.position, { ...item.options, seed: 1 });
      } catch (error) {
        console.log(`${name}/${item.id}: ${error instanceof Error ? error.message : error}`);
        bad++;
      }
    }
    console.log(`${name}: ${(list as BatchItem[]).length} positions`);
  }
  if (bad) throw new Error(`${bad} problems`);
}
