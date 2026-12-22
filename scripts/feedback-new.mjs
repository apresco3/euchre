// Has anybody written since the last time this was asked? Prints how many and from which screens, never
// what they wrote: that is a stranger's text, and this is read by a scheduled job.
//
//   node scripts/feedback-new.mjs            says what is new, and remembers it as told
//   node scripts/feedback-new.mjs --peek     says it without remembering
//
// Run in the project's folder, linked to Vercel (`vercel link`). The database key is fetched for the one
// request and kept nowhere: the file it comes in is made for this user only and deleted at once.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { parseEnv } from "node:util";

const KEPT = join(homedir(), ".euchre-room");
const LAST = join(KEPT, "last-feedback");
const stop = (message) => {
  console.log(`PROBLEM: ${message}`);
  process.exit(1);
};

function credentials() {
  const dir = mkdtempSync(join(tmpdir(), "euchre-")); // Readable by this user alone.
  try {
    const file = join(dir, "env");
    execFileSync("npx", ["--yes", "vercel@latest", "env", "pull", file, "--environment=production", "--yes"], { stdio: "ignore", timeout: 120_000 });
    const env = parseEnv(readFileSync(file, "utf8"));
    return { url: (env.SUPABASE_URL ?? "").replace(/\/$/, ""), key: env.SUPABASE_SECRET_KEY ?? env.SUPABASE_SERVICE_ROLE_KEY ?? "" };
  } catch {
    return stop("couldn't get the database key from Vercel. Is the project linked and Vercel signed in?");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

let last = 0;
try {
  last = Number(readFileSync(LAST, "utf8")) || 0;
} catch {
  // Never asked before.
}
const { url, key } = credentials();
if (!url.startsWith("https://") || !key) stop("the database address or key is missing.");
let rows;
try {
  const answer = await fetch(`${url}/rest/v1/feedback?select=id,screen&id=gt.${last}&order=id.asc&limit=1000`, {
    headers: { apikey: key, ...(key.startsWith("sb_") ? {} : { Authorization: `Bearer ${key}` }) },
    redirect: "error",
    signal: AbortSignal.timeout(20_000),
  });
  if (!answer.ok) stop(`the database answered ${answer.status}.`);
  rows = await answer.json();
} catch {
  stop("can't reach the database.");
}
if (rows.length === 0) console.log("NOTHING NEW");
else {
  // The database only takes a-z, 0-9, ":" and "-" here.
  const screens = [...new Set(rows.map((r) => String(r.screen).replace(/[^a-z0-9:-]/g, "").slice(0, 60)))].slice(0, 5);
  console.log(`NEW: ${rows.length} from ${screens.join(", ")}`);
  if (!process.argv.includes("--peek")) {
    mkdirSync(KEPT, { recursive: true, mode: 0o700 });
    writeFileSync(LAST, String(rows.at(-1).id));
  }
}
