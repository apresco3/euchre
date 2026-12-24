import { createHmac, randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isMainThread, parentPort } from "node:worker_threads";
import { type Done, Pool, type Task } from "./pool";
import { Recorder } from "./record";
import { Session } from "./session";
import { think } from "./think";

/**
 * The Expert bot at NextSuit Arena. It calls the arena and is asked for its moves down that line, so
 * nothing on this machine is open to the outside. See arena/README.md.
 */

function work(): void {
  parentPort!.on("message", (task: Task) => {
    const start = performance.now();
    const actions = task.decisions.map((d) => think(d, Date.now() < task.by ? task.effort : 0));
    parentPort!.postMessage({ n: task.n, actions, ms: performance.now() - start } satisfies Done);
  });
}

/** Closed for good: another copy took over, the bot was paused or its secret changed, or it was suspended. */
const FINAL: Record<number, string> = {
  1008: "the arena says it was sent too much",
  4001: "another copy of this bot connected",
  4002: "the arena disconnected it (paused, deleted, or a new secret)",
  4003: "the bot was suspended: see why on its page at nextsuit.org/arena/bots",
};

const say = (...words: unknown[]) => console.log(new Date().toISOString().slice(0, 19).replace("T", " "), ...words);

/** Records to a file a day in arena/games, which Git ignores. */
function keep(): Recorder {
  const folder = fileURLToPath(new URL("../games/", import.meta.url));
  const recorder = new Recorder(
    (day, text) => {
      mkdirSync(folder, { recursive: true });
      appendFileSync(`${folder}${day}.jsonl`, text, { mode: 0o600 });
    },
    (error) => say("Recording stopped:", error),
  );
  setInterval(() => recorder.flush(), 2000);
  process.on("exit", () => recorder.flush());
  return recorder;
}

function run(): void {
  // From arena/dist, where this is built to, up to arena/.
  const file = fileURLToPath(new URL("../.env.arena", import.meta.url));
  if (existsSync(file)) process.loadEnvFile(file);
  const { ARENA_BOT_ID: id, ARENA_HMAC_SECRET: secret, ARENA_WS_URL: url = "wss://arena.nextsuit.org/ws/bot", BOT_AUTHOR: author = "Euchre Room", ARENA_EFFORT, ARENA_WORKERS, ARENA_RECORD } = process.env;
  if (!id || !secret) {
    console.error("No ARENA_BOT_ID and ARENA_HMAC_SECRET yet. Put them in arena/.env.arena (see arena/README.md).");
    process.exit(2);
  }
  const pool = new Pool(new URL(import.meta.url), Number(ARENA_EFFORT) || 4, ...(Number(ARENA_WORKERS) ? [Number(ARENA_WORKERS)] : []));
  const recorder = ARENA_RECORD === "0" ? undefined : keep();
  const session = new Session({ name: "Euchre Room", version: "1.0.0", author }, (d, ms) => pool.decide(d, ms), recorder);
  say(`${pool.size} workers ready${recorder ? ", recording to arena/games" : ""}`);
  let tries = 0;
  let live: WebSocket | null = null;
  let stopping = false;

  const connect = () => {
    const stamp = Math.floor(Date.now() / 1000);
    const nonce = randomUUID();
    const signature = `sha256=${createHmac("sha256", secret).update(`${stamp}.WS_CONNECT:${id}:${nonce}`).digest("hex")}`;
    // Node's WebSocket takes headers; the browser's type, which TypeScript knows it by, doesn't say so.
    const init = { headers: { "X-Arena-Bot-Id": id, "X-Arena-Timestamp": String(stamp), "X-Arena-Nonce": nonce, "X-Arena-Signature": signature } } as unknown as string[];
    const line = (live = new WebSocket(url, init));
    line.binaryType = "arraybuffer";
    let opened = 0;
    const send = (data: string | Uint8Array) => {
      if (line.readyState === WebSocket.OPEN) line.send(data as Uint8Array<ArrayBuffer>);
    };
    line.onopen = () => {
      opened = Date.now();
      say("Connected to the arena");
    };
    line.onmessage = ({ data }) => void (typeof data === "string" ? session.text(data) : session.binary(new Uint8Array(data as ArrayBuffer))).then(send);
    line.onclose = ({ code, reason }) => {
      if (stopping) return;
      if (FINAL[code]) {
        say(`Closed: ${FINAL[code]}${reason ? ` (${reason})` : ""}`);
        process.exit(1);
      }
      // A line that held for a while starts the count again.
      tries = opened && Date.now() - opened > 30_000 ? 0 : tries + 1;
      const wait = Math.min(60_000, 500 * 2 ** Math.min(tries, 7)) * (0.7 + 0.6 * Math.random());
      say(`Lost the arena (${code}); trying again in ${(wait / 1000).toFixed(1)}s`);
      setTimeout(connect, wait);
    };
    line.onerror = () => {}; // A close always follows.
  };
  connect();

  let said = 0;
  setInterval(() => {
    const { decisions, batches, errors, slowest } = session.count;
    if (decisions === said) return;
    say(`${decisions} decisions in ${batches} batches, ${errors} errors, slowest used ${(100 * slowest).toFixed(0)}% of its time`);
    said = decisions;
  }, 60_000);
  for (const signal of ["SIGINT", "SIGTERM"] as const)
    process.on(signal, () => {
      stopping = true;
      live?.close(1000);
      say("Stopped");
      void pool.close().then(() => process.exit(0));
    });
}

if (isMainThread) run();
else work();
