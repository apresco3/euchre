// Checks the access rules of supabase/migrations against a running LOCAL Supabase stack:
// three guests (a host, a player and a stranger) each try to read and write what they should and shouldn't.
//
//   npx supabase start && npx supabase db reset
//   node scripts/online-rls-check.mjs            (reads the address and anon key from .env.local, or the environment)
//
// It only ever talks to that address; never point that at the real project for this.
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";

const env = Object.fromEntries(
  readFileSync(new URL("../.env.local", import.meta.url), "utf8")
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
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : ` ${detail}`}`);
};

async function guest() {
  const client = createClient(url, key, { auth: { persistSession: false } });
  const { data, error } = await client.auth.signInAnonymously();
  if (error) throw error;
  return { client, id: data.user.id };
}

const host = await guest();
const player = await guest();
const stranger = await guest();
const anon = createClient(url, key, { auth: { persistSession: false } });

const made = await host.client.rpc("create_table", { p_name: "  Hosty   McHost the Very Long Named ", p_bot_level: "strong" });
check("host creates a table", !made.error && /^[A-Z2-9]{6}$/.test(made.data?.code ?? ""), made.error?.message);
const table = made.data;

check("a stranger can't see the table", ((await stranger.client.from("tables").select("id").eq("id", table.id)).data ?? []).length === 0);
check("a signed-out visitor can't see any table", ((await anon.from("tables").select("id")).data ?? []).length === 0);
check("a signed-out visitor can't join", (await anon.rpc("join_table", { p_code: table.code, p_name: "x" })).error !== null);
check("a wrong code joins nothing", (await player.client.rpc("join_table", { p_code: "ZZZZZZ", p_name: "P" })).error !== null);

const joined = await player.client.rpc("join_table", { p_code: table.code.toLowerCase(), p_name: "Player" });
check("a player joins by code (any case)", !joined.error && joined.data?.id === table.id, joined.error?.message);
const seats = (await player.client.from("table_seats").select("seat, user_id, name").eq("table_id", table.id).order("seat")).data ?? [];
check("the player sees both seats, names cleaned", seats.length === 2 && seats[0].name === "Hosty McHost the Ver" && seats[1].seat === 1);
check("joining again keeps the seat", !(await player.client.rpc("join_table", { p_code: table.code, p_name: "Other" })).error && ((await player.client.from("table_seats").select("seat").eq("table_id", table.id)).data ?? []).length === 2);
check("the player moves to a free seat", !(await player.client.rpc("take_seat", { p_table: table.id, p_seat: 2 })).error);
check("the player can't take the host's seat", (await player.client.rpc("take_seat", { p_table: table.id, p_seat: 0 })).error !== null);
check("a player can't seat themselves directly", (await stranger.client.from("table_seats").insert({ table_id: table.id, seat: 3, user_id: stranger.id, name: "S" })).error !== null);

// What Realtime pushes obeys the same rules: the player and the stranger both listen for hands being dealt.
const heard = { player: [], stranger: [] };
const listen = (who, name) =>
  new Promise((resolve) => {
    who.client
      .channel(`check:${name}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "table_hands", filter: `table_id=eq.${table.id}` }, (change) => heard[name].push(change.new.user_id))
      .subscribe((status) => status === "SUBSCRIBED" && resolve());
  });
await Promise.all([listen(player, "player"), listen(stranger, "stranger")]);
await new Promise((resolve) => setTimeout(resolve, 1500));

const card = (rank, suit) => ({ rank, suit });
const dealt = await host.client.from("table_hands").upsert(
  [
    { table_id: table.id, user_id: host.id, hand_number: 1, cards: [card("A", "spades")], discarded: null },
    { table_id: table.id, user_id: player.id, hand_number: 1, cards: [card("9", "hearts")], discarded: null },
  ],
  { onConflict: "table_id,user_id" },
);
check("the host deals", !dealt.error, dealt.error?.message);
const mine = (await player.client.from("table_hands").select("user_id, cards").eq("table_id", table.id)).data ?? [];
check("a player reads their own hand and only that", mine.length === 1 && mine[0].user_id === player.id && mine[0].cards[0].suit === "hearts");
await new Promise((resolve) => setTimeout(resolve, 2500));
check("Realtime pushes a player their own hand and nobody else's", heard.player.length === 1 && heard.player[0] === player.id, JSON.stringify(heard.player));
check("Realtime pushes a stranger nothing", heard.stranger.length === 0, JSON.stringify(heard.stranger));
check("a stranger reads no hands", ((await stranger.client.from("table_hands").select("user_id")).data ?? []).length === 0);
check("a player can't deal", (await player.client.from("table_hands").upsert({ table_id: table.id, user_id: player.id, hand_number: 1, cards: [card("A", "hearts")] }, { onConflict: "table_id,user_id" })).error !== null);
const peek = await player.client.from("table_hands").update({ hand_number: 9 }).eq("table_id", table.id).select();
check("a player can't change hands", (peek.data ?? []).length === 0);

check("the host keeps the seed", !(await host.client.from("table_secrets").upsert({ table_id: table.id, seed: 123456789, first_dealer: 2, actions: "" }, { onConflict: "table_id" })).error);
check("a player can't read the seed", ((await player.client.from("table_secrets").select("seed")).data ?? []).length === 0);
check("a player can't plant a seed for the table", (await player.client.from("table_secrets").insert({ table_id: table.id, seed: 1, first_dealer: 0 })).error !== null);

check("the host publishes the state", !(await host.client.from("tables").update({ state: { v: 1 }, status: "playing" }).eq("id", table.id)).error);
check("a player reads the state", (await player.client.from("tables").select("state").eq("id", table.id).single()).data?.state?.v === 1);
const hijack = await player.client.from("tables").update({ state: { v: 99 } }).eq("id", table.id).select();
check("a player can't write the state", (hijack.data ?? []).length === 0);
check("seats are fixed once the game is on", (await player.client.rpc("take_seat", { p_table: table.id, p_seat: 3 })).error !== null);

check("a player asks for a move", !(await player.client.from("table_intents").insert({ table_id: table.id, hand_number: 1, step: 0, action: 48 })).error);
check("a player can't ask in someone else's name", (await player.client.from("table_intents").insert({ table_id: table.id, user_id: host.id, hand_number: 1, step: 0, action: 48 })).error !== null);
check("a stranger can't ask for moves", (await stranger.client.from("table_intents").insert({ table_id: table.id, hand_number: 1, step: 0, action: 48 })).error !== null);
const asks = (await host.client.from("table_intents").select("user_id, action").eq("table_id", table.id)).data ?? [];
check("the host reads the asks, stamped with who asked", asks.length === 1 && asks[0].user_id === player.id);

const late = await stranger.client.rpc("join_table", { p_code: table.code, p_name: "Late" });
check("someone can join a bot's seat mid-game", !late.error);
check("...and gets no cards until the host deals to them", ((await stranger.client.from("table_hands").select("user_id")).data ?? []).length === 0);

// Leaving in the middle of a game: the seat (2) is theirs to come back to, though 1 is free as well.
const seatOf = async (who) => ((await host.client.from("table_seats").select("seat").eq("table_id", table.id).eq("user_id", who.id)).data ?? [])[0]?.seat;
const leave = (who) => who.client.from("table_seats").delete().eq("table_id", table.id).eq("user_id", who.id);
const lateSeat = await seatOf(stranger);
await leave(stranger);
await leave(player);
check("a player who left can't come back to another seat", !(await player.client.rpc("join_table", { p_code: table.code, p_name: "Player", p_seat: 3 })).error && (await seatOf(player)) === 2);
await leave(player);
const taker = await guest();
check("someone else can take a seat that was left", !(await taker.client.rpc("join_table", { p_code: table.code, p_name: "Taker", p_seat: 2 })).error && (await seatOf(taker)) === 2);
check("...and whoever left it is then not given another", /taken your seat/.test((await player.client.rpc("join_table", { p_code: table.code, p_name: "Player" })).error?.message ?? ""));
check("nobody can read who left", (await player.client.from("table_left").select("*")).error !== null);
await leave(taker);
check("...until it is free again", !(await player.client.rpc("join_table", { p_code: table.code, p_name: "Player" })).error && (await seatOf(player)) === 2);
check("someone who joined late comes back to their own seat too", !(await stranger.client.rpc("join_table", { p_code: table.code, p_name: "Late" })).error && (await seatOf(stranger)) === lateSeat);

// Play again: the host puts the finished table back in its lobby; the seats stay, and who left the last game is forgotten.
await leave(player);
await host.client.from("tables").update({ status: "done" }).eq("id", table.id);
await stranger.client.from("tables").update({ status: "lobby", state: null }).eq("id", table.id);
check("a player can't set up the next game", (await host.client.from("tables").select("status").eq("id", table.id).single()).data?.status === "done");
check("nobody new joins a finished game", (await player.client.rpc("join_table", { p_code: table.code, p_name: "Player" })).error !== null);
check("the host puts the table back in its lobby", !(await host.client.from("tables").update({ status: "lobby", state: null }).eq("id", table.id)).error);
check("...with everyone where they sat", (await seatOf(stranger)) === lateSeat);
check("whoever left the last game may take any free seat in the next", !(await player.client.rpc("join_table", { p_code: table.code, p_name: "Player", p_seat: 3 })).error && (await seatOf(player)) === 3);

// Sync rows.
const game = { code: "A".repeat(40), at: Date.now(), level: "strong", score_us: 10, score_them: 4, won: true, tally: {} };
check("a player stores a game", !(await player.client.from("games").upsert(game, { onConflict: "user_id,code_hash" })).error);
check("...twice is still one row", !(await player.client.from("games").upsert({ ...game, accuracy: 88.5 }, { onConflict: "user_id,code_hash" })).error && ((await player.client.from("games").select("accuracy")).data ?? []).length === 1);
check("nobody else reads it", ((await host.client.from("games").select("code")).data ?? []).length === 0);
check("a player can't store a game as someone else", (await player.client.from("games").insert({ ...game, user_id: host.id })).error !== null);
check("a player keeps their own state", !(await player.client.from("user_state").insert({ practice: {}, settings: {}, rev: 1 })).error);
const stale = await player.client.from("user_state").update({ rev: 5 }).eq("user_id", player.id).eq("rev", 3).select();
check("a stale write changes nothing", (stale.data ?? []).length === 0);

// The daily board: guests can't post.
check("a guest can't post a daily result", (await player.client.from("daily_results").insert({ date_key: "2026-12-21", solved_first_try: true, ms: 1000 })).error !== null);
check("anyone can read the board", !(await anon.rpc("daily_board", { p_date: "2026-12-21" })).error);

check("the host closes the table", !(await host.client.from("tables").delete().eq("id", table.id)).error);
check("...and everything of it goes", ((await player.client.from("table_hands").select("user_id")).data ?? []).length === 0);

await Promise.all([host, player, stranger].map((who) => who.client.removeAllChannels()));
console.log(failed === 0 ? "\nAll access checks passed." : `\n${failed} check(s) FAILED.`);
process.exit(failed === 0 ? 0 : 1);
