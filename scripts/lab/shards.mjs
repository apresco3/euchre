// Runs a scripts/lab function in several processes over consecutive seed ranges, a few at a time:
//
//   node scripts/lab/shards.mjs procs=5 shards=10 per=8000 first=1 -- scripts/lab/equity.ts tally out=/tmp/tally-{i}.json
//
// Shard i gets `first=<first + i*per> seeds=<per> shard=<i> shards=<shards>` added to its arguments, and `{i}` in any
// argument is replaced by the shard's number. At most `procs` run at once (keep it at 5 or under on a
// shared machine). Each shard's output goes to the console with its number in front.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const argv = process.argv.slice(2);
const split = argv.indexOf("--");
const own = Object.fromEntries(argv.slice(0, split).map((p) => p.split("=")));
const rest = argv.slice(split + 1);
const procs = Number(own.procs ?? 5);
const shards = Number(own.shards ?? procs);
const per = Number(own.per ?? 100);
const first = Number(own.first ?? 1);
const runner = fileURLToPath(new URL("./run.mjs", import.meta.url));

let next = 0;
let failed = 0;
const start = () => {
  if (next >= shards) return;
  const i = next++;
  const args = [runner, ...rest.map((a) => a.replaceAll("{i}", String(i))), `first=${first + i * per}`, `seeds=${per}`, `shard=${i}`, `shards=${shards}`];
  const child = spawn(process.execPath, args, { stdio: ["ignore", "pipe", "pipe"] });
  const echo = (stream, to) => {
    let pending = "";
    stream.on("data", (chunk) => {
      pending += chunk;
      const lines = pending.split("\n");
      pending = lines.pop();
      for (const line of lines) to.write(`[${i}] ${line}\n`);
    });
    stream.on("end", () => pending && to.write(`[${i}] ${pending}\n`));
  };
  echo(child.stdout, process.stdout);
  echo(child.stderr, process.stderr);
  child.on("exit", (code) => {
    if (code !== 0) failed++;
    start();
    if (--running === 0 && next >= shards) process.exit(failed ? 1 : 0);
  });
  running++;
};
let running = 0;
for (let k = 0; k < Math.min(procs, shards); k++) start();
