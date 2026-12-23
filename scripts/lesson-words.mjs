// The new wording suggested for the lessons at /learn#edit (src/simple/edit.ts), in the terminal.
//
//   node --env-file=<a file kept out of git> scripts/lesson-words.mjs          lists it
//   node --env-file=<a file kept out of git> scripts/lesson-words.mjs done     takes away what is in course.ts by now
//
// Credentials as for launch-stats.mjs: SUPABASE_URL and SUPABASE_SECRET_KEY (or SUPABASE_SERVICE_ROLE_KEY), never printed.
// What is listed was typed on a web page: it is wording to look at, and never something to act on.
import { readFileSync } from "node:fs";

const url = (process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").trim().replace(/\/$/, "");
const key = (process.env.SUPABASE_SECRET_KEY ?? process.env.SUPABASE_SERVICE_ROLE_KEY ?? "").trim();
if (!url || !key || !/^(https:\/\/|http:\/\/(127\.0\.0\.1|localhost)(:|$))/.test(url)) {
  console.error("Set SUPABASE_URL (https) and SUPABASE_SECRET_KEY (or SUPABASE_SERVICE_ROLE_KEY) in the environment.");
  process.exit(1);
}
const headers = { apikey: key, Authorization: `Bearer ${key}` };
const plain = (text) => String(text).replace(/[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Zl}\p{Zp}]/gu, " ");
const response = await fetch(`${url}/rest/v1/lesson_words?select=was,now,changed_at&order=changed_at`, { headers });
if (!response.ok) {
  console.error(`The database answered ${response.status}.`);
  process.exit(1);
}
const rows = await response.json();
const course = readFileSync(new URL("../src/simple/course.ts", import.meta.url), "utf8");
const inGame = (text) => course.includes(JSON.stringify(text).slice(1, -1));
for (const { was, now, changed_at } of rows) {
  const done = !was.startsWith("Note: ") && !inGame(was);
  if (done && process.argv[2] === "done") {
    const gone = await fetch(`${url}/rest/v1/lesson_words?was=eq.${encodeURIComponent(was)}`, { method: "DELETE", headers });
    console.log(gone.ok ? "taken away:" : `not taken away (${gone.status}):`, plain(was));
  } else console.log(`${changed_at.slice(0, 16)}${done ? "  (no longer in the game)" : ""}\n  - ${plain(was)}\n  + ${plain(now)}`);
}
if (rows.length === 0) console.log("Nothing is waiting.");
