// Checks the access rules of supabase/migrations against a running LOCAL Supabase stack:
// three guests (a host, a player and a stranger) each try to read and write what they should and shouldn't.
//
//   npx supabase start && npx supabase db reset
//   npx vite build --config server.vite.config.ts
//   node scripts/online-rls-check.mjs            (reads the address and keys from .env.local, or the environment)
//
// It only ever talks to that address; never point that at the real project for this.
import { existsSync, readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";

const env = Object.fromEntries(
  (existsSync(new URL("../.env.local", import.meta.url)) ? readFileSync(new URL("../.env.local", import.meta.url), "utf8") : "")
    .split("\n")
    .filter((line) => line.includes("="))
    .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1).trim()]),
);
Object.assign(env, process.env);
const url = env.VITE_SUPABASE_URL;
const key = env.VITE_SUPABASE_ANON_KEY ?? env.VITE_SUPABASE_PUBLISHABLE_KEY;
// (The local stack's own secret key, from `npx supabase status -o env`: SERVICE_ROLE_KEY.)
const serverKey = env.SERVICE_ROLE_KEY;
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

// The game runs on the server (api/table.ts), which is called here as the site calls it.
const { handleTable } = await import("../server-dist/table.mjs");
const server = createClient(url, serverKey, { auth: { persistSession: false } });
const store = {
  who: async (token) => (await server.auth.getUser(token)).data.user?.id ?? null,
  load: async (id) => (await server.rpc("table_load", { p_table: id })).data,
  store: async (id, rev, n) => (await server.rpc("table_store", { p_table: id, p_rev: rev, p_status: n.status, p_level: n.level, p_turn_seconds: n.turnSeconds, p_state: n.state, p_data: n.data, p_hands: n.hands })).data === true,
};
const ask = async (who, call) => handleTable((await who.client.auth.getSession()).data.session.access_token, { table: table.id, ...call }, store);
const denied = async (query) => {
  const { data, error } = await query;
  return error !== null || (data ?? []).length === 0;
};

check("a player can't deal", !(await ask(player, { do: "begin" })).answer.ok);
check("a stranger isn't told there is a table", (await ask(stranger, { do: "begin" })).status === 404);
const begun = await ask(host, { do: "begin" });
check("the host has the server deal", begun.answer.ok && begun.answer.status === "playing", JSON.stringify(begun).slice(0, 200));
const mine = (await player.client.from("table_hands").select("user_id, cards").eq("table_id", table.id)).data ?? [];
check("a player reads their own hand and only that", mine.length === 1 && mine[0].user_id === player.id && mine[0].cards.length === 5);
const hosts = (await host.client.from("table_hands").select("user_id").eq("table_id", table.id)).data ?? [];
check("the host reads no more than their own either", hosts.length === 1 && hosts[0].user_id === host.id);
await new Promise((resolve) => setTimeout(resolve, 2500));
check("Realtime pushes a player their own hand and nobody else's", heard.player.length === 1 && heard.player[0] === player.id, JSON.stringify(heard.player));
check("Realtime pushes a stranger nothing", heard.stranger.length === 0, JSON.stringify(heard.stranger));
check("a stranger reads no hands", await denied(stranger.client.from("table_hands").select("user_id")));
const state = (await player.client.from("tables").select("state").eq("id", table.id).single()).data?.state;
check("a player reads the state, with no secret in it", state?.handNumber === 1 && !/seed|"key"/.test(JSON.stringify(state)) && state.view.hand.length === 0);
for (const [who, name] of [[host, "the host"], [player, "a player"]]) {
  check(`${name} can't read what only the server knows`, (await denied(who.client.from("table_games").select("*"))) && (await denied(who.client.from("table_secrets").select("*"))) && (await denied(who.client.from("table_here").select("*"))));
  check(`${name} can't write the state`, await denied(who.client.from("tables").update({ state: { v: 99 }, status: "done" }).eq("id", table.id).select()));
  check(`${name} can't write cards`, (await denied(who.client.from("table_hands").upsert({ table_id: table.id, user_id: who.id, hand_number: 1, cards: [] }, { onConflict: "table_id,user_id" }).select())) && (await denied(who.client.from("table_hands").delete().eq("table_id", table.id).select())));
  check(`${name} can't use the server's own functions`, (await who.client.rpc("table_load", { p_table: table.id })).error !== null && (await who.client.rpc("table_store", { p_table: table.id, p_rev: 1, p_status: "done", p_level: "strong", p_turn_seconds: 0, p_state: null, p_data: {}, p_hands: [] })).error !== null);
}
check("a table can't be made to belong to someone else", (await denied(player.client.from("tables").insert({ code: "AAAAAA", host_id: player.id }).select())));
const both = await Promise.all([ask(host, { do: "options", level: "casual", turnSeconds: 30 }), ask(host, { do: "open", want: true })]);
const after = (await server.rpc("table_load", { p_table: table.id })).data;
check("two asks at the same moment are both done", both.every((b) => b.answer.ok) && after.turnSeconds === 30 && after.data.open !== null, JSON.stringify(after).slice(0, 160));
check("seats are fixed once the game is on", (await player.client.rpc("take_seat", { p_table: table.id, p_seat: 3 })).error !== null);

const late = await stranger.client.rpc("join_table", { p_code: table.code, p_name: "Late" });
check("someone can join a bot's seat mid-game", !late.error);
check("...and is given that seat's cards by the server", (await ask(stranger, { do: "tick", v: 0 })).answer.hand?.cards.length === 5);

// Leaving in the middle of a game: the seat (2) is theirs to come back to, though 1 is free as well.
const seatOf = async (who) => ((await host.client.from("table_seats").select("seat").eq("table_id", table.id).eq("user_id", who.id)).data ?? [])[0]?.seat;
const leave = (who) => who.client.rpc("leave_table", { p_table: table.id });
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

// Play again: the host has the finished table put back in its lobby; the seats stay, and who left the last game is forgotten.
await leave(player);
const finished = async () => server.from("tables").update({ status: "done" }).eq("id", table.id);
await finished();
check("a player can't set up the next game", !(await ask(stranger, { do: "again" })).answer.ok);
check("nobody new joins a finished game", (await player.client.rpc("join_table", { p_code: table.code, p_name: "Player" })).error !== null);
check("the host puts the table back in its lobby", (await ask(host, { do: "again" })).answer.status === "lobby");
check("...with nothing left of the last game", (await denied(stranger.client.from("table_hands").select("*"))) && (await server.rpc("table_load", { p_table: table.id })).data.data.match === null);
const sameCards = async (who) => (await who.client.from("tables").select("same_cards").eq("id", table.id).single()).data?.same_cards;
check("the table says it could be played on the same cards again", (await sameCards(stranger)) === false);
check("a player can't write that into the row", (await denied(stranger.client.from("tables").update({ same_cards: true }).eq("id", table.id).select())) && (await sameCards(stranger)) === false);
check("...but can ask for it, and everyone sees it", (await ask(stranger, { do: "cards", same: true })).answer.ok && (await sameCards(host)) === true);
check("...and take it back", (await ask(host, { do: "cards", same: false })).answer.ok && (await sameCards(stranger)) === false);
check("...with everyone where they sat", (await seatOf(stranger)) === lateSeat);
check("whoever left the last game may take any free seat in the next", !(await player.client.rpc("join_table", { p_code: table.code, p_name: "Player", p_seat: 3 })).error && (await seatOf(player)) === 3);

// The host gets up in the middle of a game: it goes on, and the next player has the table.
await ask(host, { do: "begin" });
await leave(host);
const heir = (await player.client.from("tables").select("host_id, status").eq("id", table.id).maybeSingle()).data;
check("the game goes on without its host", heir?.status === "playing" && [player.id, stranger.id].includes(heir.host_id), JSON.stringify(heir));
check("whoever left reads the table no more", await denied(host.client.from("tables").select("id").eq("id", table.id)));
host.client.rpc && (await host.client.rpc("join_table", { p_code: table.code, p_name: "Hosty" }));

// Friends: for signed-in players (made here by the local stack's own key), by link or by asking someone at one's table.
const signedIn = async (name) => {
  const email = `${name.toLowerCase()}-${crypto.randomUUID()}@example.test`;
  const password = crypto.randomUUID();
  const { data, error } = await server.auth.admin.createUser({ email, password, email_confirm: true });
  if (error) throw error;
  const client = createClient(url, key, { auth: { persistSession: false } });
  await client.auth.signInWithPassword({ email, password });
  await client.from("profiles").upsert({ id: data.user.id, display_name: name });
  return { client, id: data.user.id };
};
const [ann, ben, eve] = [await signedIn("Ann"), await signedIn("Ben"), await signedIn("Eve")];
const look = async (who) => (await who.client.rpc("friends_look")).data;
const names = (list) => (list ?? []).map((f) => f.name).join();
check("a guest has no friends list", (await player.client.rpc("friends_look")).error !== null && (await player.client.rpc("friend_link")).error !== null && (await anon.rpc("friends_look")).error !== null);
const link = (await ann.client.rpc("friend_link")).data;
check("a player has a link of their own, the same each time", /^[A-Z2-9]{12}$/.test(link) && (await ann.client.rpc("friend_link")).data === link);
check("nobody befriends themselves", (await ann.client.rpc("friend_add", { p_code: link })).error !== null);
check("opening a link makes two friends", (await ben.client.rpc("friend_add", { p_code: link.toLowerCase() })).data === "Ann" && names((await look(ann)).friends) === "Ben" && names((await look(ben)).friends) === "Ann");
check("friends see that the other is here", (await look(ann)).friends[0].here === true && (await look(ann)).friends[0].playing === false);
const newer = (await ann.client.rpc("friend_link", { p_new: true })).data;
check("a new link ends the old one", newer !== link && (await eve.client.rpc("friend_add", { p_code: link })).error !== null);
check("a stranger sees nothing of either", names((await look(eve)).friends) === "" && (await denied(eve.client.from("friends").select("*"))) && (await denied(eve.client.from("friend_codes").select("*"))) && (await denied(eve.client.from("friend_seen").select("*"))) && (await denied(eve.client.from("friend_invites").select("*"))));
check("nobody makes friends for other people", (await eve.client.rpc("make_friends", { p_one: eve.id, p_other: ann.id })).error !== null && (await eve.client.rpc("are_friends", { p_one: ben.id, p_other: ann.id })).error !== null && (await eve.client.rpc("friend_new_code", { p_user: ann.id })).error !== null);
check("nobody can be asked from nowhere", /at your table/.test((await eve.client.rpc("friend_ask", { p_user: ann.id })).error?.message ?? ""));
const theirs = (await ann.client.rpc("create_table", { p_name: "Ann", p_bot_level: "strong" })).data;
check("a friend is invited to a table", !(await ann.client.rpc("friend_invite", { p_user: ben.id, p_table: theirs.id })).error && (await look(ben)).invites[0]?.code === theirs.code);
check("a stranger can't be", (await ann.client.rpc("friend_invite", { p_user: eve.id, p_table: theirs.id })).error !== null && (await look(eve)).invites.length === 0);
check("nor anyone to a table one isn't at", (await ben.client.rpc("friend_invite", { p_user: ann.id, p_table: theirs.id })).error !== null);
await ben.client.rpc("friend_invite_seen", { p_user: ann.id });
check("an invitation answered is gone", (await look(ben)).invites.length === 0);
await eve.client.rpc("join_table", { p_code: theirs.code, p_name: "Eve" });
await eve.client.rpc("table_here", { p_table: theirs.id });
check("someone at the table can be asked, and nothing comes of it by itself", !(await eve.client.rpc("friend_ask", { p_user: ann.id })).error && names((await look(ann)).asks) === "Eve" && names((await look(eve)).friends) === "");
await ann.client.rpc("friend_answer", { p_user: eve.id, p_yes: false });
await eve.client.rpc("friend_ask", { p_user: ann.id });
check("a no is a no: asking again doesn't show", names((await look(ann)).asks) === "" && names((await look(ann)).friends) === "Ben");
check("...until the other asks", !(await ann.client.rpc("friend_ask", { p_user: eve.id })).error && names((await look(ann)).friends) === "Ben,Eve");
check("friends see who is at a table", (await look(ann)).friends.find((f) => f.name === "Eve").playing === true);
await ben.client.rpc("friend_remove", { p_user: ann.id });
check("either can end it, for both", names((await look(ann)).friends) === "Eve" && names((await look(ben)).friends) === "");
await ann.client.rpc("leave_table", { p_table: theirs.id });
await eve.client.rpc("leave_table", { p_table: theirs.id });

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

for (const who of [host, player]) await leave(who);
check("the table stays while anyone is at it", !(await denied(stranger.client.from("tables").select("id").eq("id", table.id))));
await leave(stranger);
check("...and goes with the last", (await server.rpc("table_load", { p_table: table.id })).data === null);

await Promise.all([host, player, stranger].map((who) => who.client.removeAllChannels()));
console.log(failed === 0 ? "\nAll access checks passed." : `\n${failed} check(s) FAILED.`);
process.exit(failed === 0 ? 0 : 1);
