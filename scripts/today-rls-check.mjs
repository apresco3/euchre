// Checks the access rules of Today's deal's board (supabase/migrations/20261221040000_today.sql)
// against a running LOCAL Supabase stack: two signed-in players, a guest and a signed-out visitor
// each try what they should and shouldn't be able to do.
//
//   npx supabase start && npx supabase migration up
//   node scripts/today-rls-check.mjs            (reads the address and anon key from .env.local)
//
// It only ever talks to the address in .env.local; never point that at the real project for this.
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";

const env = Object.fromEntries(
  readFileSync(new URL("../.env.local", import.meta.url), "utf8")
    .split("\n")
    .filter((line) => line.includes("="))
    .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1).trim()]),
);
const url = env.VITE_SUPABASE_URL;
const key = env.VITE_SUPABASE_ANON_KEY ?? env.VITE_SUPABASE_PUBLISHABLE_KEY;
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(url ?? "")) throw new Error("This check is for a local stack only.");

let failed = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : ` ${detail ?? ""}`}`);
};

const fresh = () => createClient(url, key, { auth: { persistSession: false } });
async function player() {
  const client = fresh();
  const { data, error } = await client.auth.signUp({ email: `today-check-${randomUUID().slice(0, 8)}@example.test`, password: randomUUID() });
  if (error || !data.session) throw error ?? new Error("The local stack didn't sign the new player in (is email confirmation on?).");
  return { client, id: data.user.id };
}
async function guest() {
  const client = fresh();
  const { data, error } = await client.auth.signInAnonymously();
  if (error) throw error;
  return { client, id: data.user.id };
}

const day = (offset) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const today = day(0);
const a = await player();
const b = await player();
const g = await guest();
const anon = { client: fresh() };
const post = (who, row) => who.client.from("today_results").insert(row);

check("a player posts their four hands", !(await post(a, { date_key: today, hands: [1, -2, 2, 4] })).error);
check("a second result for the day is refused", (await post(a, { date_key: today, hands: [4, 4, 4, 4] })).error !== null);
const again = await a.client.from("today_results").upsert({ date_key: today, user_id: a.id, hands: [4, 4, 4, 4] }, { onConflict: "date_key,user_id", ignoreDuplicates: true });
check("posting again the way the game does changes nothing, quietly", !again.error, again.error?.message);
const own = await a.client.from("today_results").select("hands, net").eq("date_key", today);
check("the first result stands, with its score worked out by the database", own.data?.length === 1 && own.data[0].net === 5 && own.data[0].hands.join() === "1,-2,2,4", JSON.stringify(own.data));
check("the score can't be posted", (await post(b, { date_key: today, hands: [1, 1, 1, 1], net: 16 })).error !== null);
check("a player can't post for someone else", (await post(b, { date_key: today, user_id: a.id, hands: [1, 1, 1, 1] })).error !== null);
check("three hands aren't a result", (await post(b, { date_key: today, hands: [1, 1, 1] })).error !== null);
check("five hands aren't a result", (await post(b, { date_key: today, hands: [1, 1, 1, 1, 1] })).error !== null);
check("a hand can't be worth 3", (await post(b, { date_key: today, hands: [1, 3, 1, 1] })).error !== null);
check("a hand can't be worth 0", (await post(b, { date_key: today, hands: [1, 0, 1, 1] })).error !== null);
check("a hand can't be worth 40", (await post(b, { date_key: today, hands: [40, 1, 1, 1] })).error !== null);
check("a hand can't be missing", (await post(b, { date_key: today, hands: [1, null, 1, 1] })).error !== null);
check("a day long past is refused", (await post(b, { date_key: day(-3), hands: [1, 1, 1, 1] })).error !== null);
check("a day to come is refused", (await post(b, { date_key: day(3), hands: [1, 1, 1, 1] })).error !== null);
check("a date that isn't one is refused", (await post(b, { date_key: "tomorrow", hands: [1, 1, 1, 1] })).error !== null);
check("yesterday and tomorrow, which are today somewhere, are taken", !(await post(b, { date_key: day(-1), hands: [1, 1, 1, 1] })).error && !(await post(b, { date_key: day(1), hands: [-1, -1, -1, -1] })).error);
check("a guest can't post", (await post(g, { date_key: today, hands: [1, 1, 1, 1] })).error !== null);
check("a signed-out visitor can't post", (await post(anon, { date_key: today, hands: [1, 1, 1, 1] })).error !== null);
check("the second player posts", !(await post(b, { date_key: today, hands: [-1, -1, 1, 1] })).error);

check("a player can't change their result", ((await a.client.from("today_results").update({ hands: [4, 4, 4, 4] }).eq("date_key", today).select()).data ?? []).length === 0);
check("a player can't change someone else's", ((await b.client.from("today_results").update({ hands: [-4, -4, -4, -4] }).eq("user_id", a.id).select()).data ?? []).length === 0);
check("a player can't delete their result", ((await a.client.from("today_results").delete().eq("date_key", today).select()).data ?? []).length === 0);
const seen = await b.client.from("today_results").select("user_id").eq("date_key", today);
check("the table shows a player only their own rows", seen.data?.length === 1 && seen.data[0].user_id === b.id, JSON.stringify(seen.data));
check("the table shows a signed-out visitor nothing", ((await anon.client.from("today_results").select("user_id")).data ?? []).length === 0);

const board = await b.client.rpc("today_board", { p_date: today, p_limit: 50 });
const rows = board.data ?? [];
const mine = rows.filter((r) => r.you);
check("the board lists both players, best first", !board.error && rows.length >= 2 && rows.every((r, i) => i === 0 || rows[i - 1].net >= r.net), board.error?.message);
check("the board gives names and scores and no ids", rows.length > 0 && rows.every((r) => Object.keys(r).sort().join() === "hands,name,net,you" && typeof r.name === "string"));
check("the board marks the player's own row", mine.length === 1 && mine[0].net === 0);
check("the board is unchanged by the refused posts", rows.find((r) => !r.you && r.net === 5) !== undefined);
check("a signed-out visitor can't read the board", (await anon.client.rpc("today_board", { p_date: today })).error !== null);

console.log(failed === 0 ? "\nAll checks passed." : `\n${failed} check(s) failed.`);
process.exit(failed === 0 ? 0 : 1);
