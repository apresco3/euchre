// Runs one exported function of a TypeScript module under scripts/lab or src/lab in plain Node (the
// TypeScript is loaded through Vite, as src/puzzles/generate.mjs does; no test runner, no time limit):
//
//   node scripts/lab/run.mjs <module> <function> [key=value ...]
//
// e.g. `node scripts/lab/run.mjs scripts/lab/equity.ts tally seeds=2000 first=1 out=/tmp/t.json`.
// The function gets one object of the key=value pairs (numbers where they look like numbers).
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const [modulePath, fn, ...pairs] = process.argv.slice(2);
if (!modulePath || !fn) {
  console.error("usage: node scripts/lab/run.mjs <module.ts> <function> [key=value ...]");
  process.exit(2);
}
const args = {};
for (const pair of pairs) {
  const at = pair.indexOf("=");
  const key = at < 0 ? pair : pair.slice(0, at);
  const value = at < 0 ? "true" : pair.slice(at + 1);
  args[key] = value !== "" && !Number.isNaN(Number(value)) ? Number(value) : value;
}
const root = fileURLToPath(new URL("../..", import.meta.url));
const server = await createServer({ configFile: false, root, server: { middlewareMode: true, hmr: false, ws: false }, appType: "custom", logLevel: "error", optimizeDeps: { noDiscovery: true } });
try {
  const mod = await server.ssrLoadModule("/" + modulePath.replace(/^\.?\//, ""));
  if (typeof mod[fn] !== "function") throw new Error(`${modulePath} has no function ${fn}`);
  await mod[fn](args);
} finally {
  await server.close();
}
