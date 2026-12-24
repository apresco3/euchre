// Checks the access rules of supabase/migrations/20261222020000_launch.sql and 20261222040000_feedback_game.sql (feedback and visit counts)
// against a running LOCAL Supabase stack: a signed-out visitor and a guest each try what they should and
// shouldn't be able to do, and the owner's key reads what came in.
//
//   npx supabase start && npx supabase db reset
//   node scripts/launch-rls-check.mjs            (reads the address and anon key from .env.local, or the environment)
//
// The owner's side is checked too when SUPABASE_SERVICE_ROLE_KEY has the LOCAL stack's service key
// (`npx supabase status -o env`). It fills the hour's room for messages: reset the database to run it again.
// It only ever talks to a local address; never point it at the real project.
import { existsSync, readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";

const file = new URL("../.env.local", import.meta.url);
const env = Object.fromEntries(
  (existsSync(file) ? readFileSync(file, "utf8") : "")
    .split("\n")
    .filter((line) => line.includes("="))
    .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1).trim()]),
);
Object.assign(env, process.env);
const url = env.VITE_SUPABASE_URL;
const key = env.VITE_SUPABASE_ANON_KEY ?? env.VITE_SUPABASE_PUBLISHABLE_KEY;
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(url ?? "")) throw new Error("This check is for a local stack only.");

let failed = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : ` ${detail ?? ""}`}`);
};

const fresh = (k = key) => createClient(url, k, { auth: { persistSession: false } });
const anon = fresh();
const guest = fresh();
const signedIn = await guest.auth.signInAnonymously();
if (signedIn.error) throw signedIn.error;
const owner = env.SUPABASE_SERVICE_ROLE_KEY ? fresh(env.SUPABASE_SERVICE_ROLE_KEY) : null;

// The way the game itself asks: a plain request with the public key (src/launch/rpc.ts).
const call = async (name, body) => (await fetch(`${url}/rest/v1/rpc/${name}`, { method: "POST", headers: { apikey: key, "Content-Type": "application/json" }, body: JSON.stringify(body) })).status;
const day = (offset) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

const visit = (over = {}) => ({ p_day: day(0), p_page: "main", p_installed: false, p_since_first: "0", p_days_used: "1", ...over });
const before = owner ? ((await owner.from("visit_counts").select("visits")).data ?? []).reduce((n, r) => n + r.visits, 0) : 0;
check("a visitor counts a visit", (await call("count_visit", visit())) === 204);
check("...and another, which goes into the same total", (await call("count_visit", visit())) === 204);
check("the simple page counts too, as an app, on a later day", (await call("count_visit", visit({ p_page: "simple", p_installed: true, p_since_first: "7-13", p_days_used: "3-5" }))) === 204);
check("yesterday and tomorrow, which are today somewhere, are taken", (await call("count_visit", visit({ p_day: day(-1) }))) === 204 && (await call("count_visit", visit({ p_day: day(1) }))) === 204);
for (const [name, over] of [
  ["a day long past", { p_day: day(-3) }],
  ["a day to come", { p_day: day(3) }],
  ["a date that isn't one", { p_day: "tomorrow" }],
  ["a date with something after it", { p_day: `${day(0)} x` }],
  ["no date", { p_day: null }],
  ["another page", { p_page: "admin" }],
  ["no page", { p_page: null }],
  ["neither installed nor not", { p_installed: null }],
  ["a range that isn't one", { p_since_first: "5" }],
  ["no range", { p_since_first: null }],
  ["days used that aren't a range", { p_days_used: "12" }],
  ["no days used", { p_days_used: null }],
])
  check(`refused: ${name}`, (await call("count_visit", visit(over))) === 400);

const use = (over = {}) => ({ p_day: day(0), p_part: "review", ...over });
check("a visitor counts a part of the game", (await call("count_use", use())) === 204 && (await call("count_use", use())) === 204);
for (const [name, over] of [["a part that isn't one", { p_part: "admin" }], ["no part", { p_part: null }], ["a day long past", { p_day: day(-3) }], ["no day", { p_day: null }]]) check(`refused: ${name}`, (await call("count_use", use(over))) === 400);
for (const [who, client] of [["a visitor", anon], ["a guest", guest]]) {
  const got = await client.from("use_counts").select("*");
  check(`${who} can't read the parts used`, got.error !== null || got.data.length === 0);
  check(`${who} can't write them`, (await client.from("use_counts").insert({ day: day(0), part: "game", devices: 9 })).error !== null);
}

const sent = randomUUID();
const note = (over = {}) => ({ p_key: randomUUID(), p_message: "The left bower should be bigger.", p_contact: null, p_screen: "home", p_version: "2026-12-22 abc1234", p_viewport: "390x664", p_browser: "Safari", ...over });
check("a visitor sends a message", (await call("send_feedback", note({ p_key: sent, p_message: "  First line\nSecond <b>line</b> \n", p_contact: " someone " }))) === 204);
check("...and again with the same key, which is taken for the same one", (await call("send_feedback", note({ p_key: sent, p_message: "Again" }))) === 204);
check("a message about an answer, as long as may be", (await call("send_feedback", note({ p_screen: "settle:rule-next", p_message: "é".repeat(1000), p_version: "" }))) === 204);
const GAME = `s.${"AZaz09-_".repeat(30)}`;
const withGame = randomUUID();
check("a message with a game", (await call("send_feedback", note({ p_key: withGame, p_screen: "review:h8-t2-s0", p_game: GAME }))) === 204);
check("...and with no game said outright", (await call("send_feedback", note({ p_game: null }))) === 204);
for (const [name, over] of [
  ["a game with anything else in it", { p_game: `${GAME}<` }],
  ["a game on two lines", { p_game: `${GAME}\n${GAME}` }],
  ["a game with an unknown level", { p_game: "x.AAAAAAAAAA" }],
  ["an empty game", { p_game: "" }],
  ["a game too long", { p_game: `s.${"A".repeat(799)}` }],
  ["an empty message", { p_message: " \n " }],
  ["no message", { p_message: null }],
  ["a message too long", { p_message: "x".repeat(1001) }],
  ["a way to be reached that is too long", { p_contact: "x".repeat(121) }],
  ["no key", { p_key: null }],
  ["a key that isn't one", { p_key: "1" }],
  ["a screen with anything else in it", { p_screen: "home <script>" }],
  ["a screen on two lines", { p_screen: "home\nhome" }],
  ["a version too long", { p_version: "a".repeat(41) }],
  ["a window that isn't a size", { p_viewport: "big" }],
  ["a whole user agent for the browser", { p_browser: "Mozilla/5.0" }],
]) {
  const status = await call("send_feedback", note(over));
  check(`refused: ${name}`, status === 400, status);
}

for (const [who, client] of [["a visitor", anon], ["a guest", guest]]) {
  for (const table of ["feedback", "visit_counts", "launch_brake"]) {
    check(`${who} can't read ${table}`, (await client.from(table).select("*")).error !== null);
    check(`${who} can't delete from ${table}`, (await client.from(table).delete().not(table === "feedback" ? "id" : table === "visit_counts" ? "page" : "kind", "is", null)).error !== null);
  }
  check(`${who} can't add a message straight to the table`, (await client.from("feedback").insert({ send_key: randomUUID(), message: "x", screen: "home", version: "", viewport: "1x1", browser: "Other" })).error !== null);
  check(`${who} can't change a total`, (await client.from("visit_counts").update({ visits: 9999 }).eq("page", "main")).error !== null);
  check(`${who} can't use up the room for others directly`, (await client.rpc("launch_take", { p_kind: "visit-hour", p_since: new Date().toISOString(), p_most: 1 })).error !== null);
}
check("the functions are for the public key alone: not run with a signed-in user's token", (await guest.rpc("send_feedback", note())).error !== null && (await guest.rpc("count_visit", visit())).error !== null);

if (owner) {
  const notes = (await owner.from("feedback").select("*").order("id")).data ?? [];
  const first = notes.find((n) => n.send_key === sent);
  check("the message is there once, trimmed, as it was typed", notes.filter((n) => n.send_key === sent).length === 1 && first.message === "First line\nSecond <b>line</b>" && first.contact === "someone", JSON.stringify(first));
  check("a row has nothing in it about who sent it", Object.keys(first).sort().join() === "browser,contact,created_at,game,id,message,screen,send_key,version,viewport");
  check("a game is kept as it was sent, and is empty without one", notes.find((n) => n.send_key === withGame)?.game === GAME && first.game === null);
  const counts = (await owner.from("visit_counts").select("*")).data ?? [];
  check("five visits were added to the totals, and none of the refused ones", counts.reduce((n, r) => n + r.visits, 0) - before === 5, JSON.stringify(counts));
  check("...two of them in one row", (counts.find((r) => r.day === day(0) && r.page === "main" && r.since_first === "0")?.visits ?? 0) >= 2);
}

// The brake: 40 messages an hour from everyone together.
let status = 204;
let taken = 0;
for (let i = 0; i < 45 && status === 204; i++) if ((status = await call("send_feedback", note({ p_message: `Flood ${i}` }))) === 204) taken++;
check("after 40 messages in an hour the answer is busy", status === 429 && taken <= 36, `${status} after ${taken}`);
check("...a message that was stored before still gets its yes", (await call("send_feedback", note({ p_key: sent }))) === 204);
check("...and visits are still counted", (await call("count_visit", visit())) === 204);

console.log(failed === 0 ? "\nAll access checks passed." : `\n${failed} check(s) FAILED.`);
process.exit(failed === 0 ? 0 : 1);
