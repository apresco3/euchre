// Builds the practice pack (src/puzzles/pack.json). Run by hand, never by the app or the tests:
//
//   node src/puzzles/generate.mjs scan <firstSeed> <count> <out.jsonl> [all|cards|discards]   # find puzzles; one JSON line each
//   node src/puzzles/generate.mjs pack <found.jsonl>... [--size 54]      # choose the pack from what was found
//   node src/puzzles/generate.mjs recheck <out.jsonl> [all] [shard/shards] [deals] [pack.json]   # score the pack again (left out `all`: only spots after another player picked up)
//
// `scan` is slow (each of South's decisions is reviewed, the promising ones on hundreds of deals); run
// several at once over different seed ranges. The TypeScript is loaded through Vite, so nothing is built.
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const here = fileURLToPath(new URL(".", import.meta.url));
const [mode, ...args] = process.argv.slice(2);

const server = await createServer({ configFile: false, root: fileURLToPath(new URL("../..", import.meta.url)), server: { middlewareMode: true, hmr: false, ws: false }, appType: "custom", logLevel: "error", optimizeDeps: { noDiscovery: true } });
try {
  const gen = await server.ssrLoadModule("/src/puzzles/generate.ts");
  if (mode === "scan") {
    const [first, count, out, focus = "all"] = [Number(args[0]), Number(args[1]), args[2], args[3]];
    if (!Number.isFinite(first) || !Number.isFinite(count) || !out) throw new Error("scan <firstSeed> <count> <out.jsonl>");
    const counts = { decisions: 0, screened: 0, checked: 0 };
    let found = 0;
    const started = Date.now();
    for (let seed = first; seed < first + count; seed++) {
      for (const f of gen.scanSeed(seed, counts, focus)) {
        appendFileSync(out, JSON.stringify(f) + "\n");
        found++;
      }
      console.log(`seed ${seed}: ${counts.decisions} decisions, ${counts.checked} checked, ${found} puzzles, ${Math.round((Date.now() - started) / 1000)}s`);
    }
  } else if (mode === "pack") {
    const sizeAt = args.indexOf("--size");
    const size = sizeAt >= 0 ? Number(args[sizeAt + 1]) : 54;
    const files = args.filter((_, i) => sizeAt < 0 || (i !== sizeAt && i !== sizeAt + 1));
    const all = files.flatMap((file) => readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)));
    const pack = gen.curate(all, size);
    writeFileSync(here + "pack.json", "[\n" + pack.map((p) => JSON.stringify(p)).join(",\n") + "\n]\n");
    const by = (key) => Object.entries(pack.reduce((n, p) => ({ ...n, [p[key]]: (n[p[key]] ?? 0) + 1 }), {})).map(([k, v]) => `${k} ${v}`).join(", ");
    console.log(`${pack.length} of ${all.length} puzzles -> src/puzzles/pack.json (${by("cat")}; levels ${by("level")})`);
  } else if (mode === "recheck") {
    const [out, ...rest] = args;
    const [shard, shards] = (rest.find((a) => a.includes("/")) ?? "0/1").split("/").map(Number);
    const deals = Number(rest.find((a) => /^\d+$/.test(a)) ?? 960);
    const pack = JSON.parse(readFileSync(rest.find((a) => a.endsWith(".json")) ?? here + "pack.json", "utf8")).filter((p) => rest.includes("all") || gen.afterPickup(p));
    for (const [i, p] of pack.entries()) {
      if (i % shards !== shard) continue;
      const r = gen.recheck(p, deals);
      appendFileSync(out, JSON.stringify(r) + "\n");
      console.log(`${r.id}: ${r.was.best} ${r.was.loss} -> ${r.now.best} ${r.now.loss} ±${r.now.err}${r.fault ? `  ** ${r.fault}` : ""}`);
    }
  } else throw new Error("scan, pack or recheck");
} finally {
  await server.close();
}
