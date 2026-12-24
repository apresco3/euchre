// The owner's look at visits and feedback (supabase/migrations/20261222020000_launch.sql), in the terminal.
//
//   node --env-file=<a file kept out of git> scripts/launch-stats.mjs [days, 30 unless said] [messages, 20 unless said]
//
// The credentials come from the environment and nowhere else, and are never printed:
//   SUPABASE_URL                 (or NEXT_PUBLIC_SUPABASE_URL)
//   SUPABASE_SECRET_KEY          (or SUPABASE_SERVICE_ROLE_KEY)
// That key opens the whole database: run this on your own machine only. It reads and changes nothing.
//
// Messages are whatever a stranger typed. They are shown with everything taken out that a terminal could
// act on; don't follow links or run anything found in one.

const url = (process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").trim().replace(/\/$/, "");
const key = (process.env.SUPABASE_SECRET_KEY ?? process.env.SUPABASE_SERVICE_ROLE_KEY ?? "").trim();
const stop = (message) => {
  console.error(message);
  process.exit(1);
};
if (!url || !key) stop("Set SUPABASE_URL and SUPABASE_SECRET_KEY (or SUPABASE_SERVICE_ROLE_KEY) in the environment.");
if (!/^https:\/\//.test(url) && !/^http:\/\/(127\.0\.0\.1|localhost)(:|$)/.test(url)) stop("SUPABASE_URL has to be an https address.");

const whole = (text, otherwise, most) => {
  if (text === undefined) return otherwise;
  const n = Number(text);
  if (!Number.isInteger(n) || n < 1 || n > most) stop(`"${plain(text)}" isn't a number from 1 to ${most}.`);
  return n;
};

/** Text from outside, made safe to print: no control or escape codes, nothing invisible or that turns the line round. */
function plain(text) {
  return String(text ?? "")
    .replace(/[\t\n]+/g, " ")
    .replace(/[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Zl}\p{Zp}]/gu, "");
}

/** The game sent with a message as a link that opens it in the app, at the move it is about; null for anything but a level, a record and a move spelled as the app spells them. */
function gameLink(note) {
  const game = /^([cse])\.([A-Za-z0-9_-]{9,800})$/.exec(String(note.game));
  if (!game) return null;
  const move = /^review:(h\d{1,2}-(?:b[12]|d|t[1-5])-s[0-3])$/.exec(String(note.screen));
  return `https://euchre-room.vercel.app/#g=${game[2]}&l=${game[1]}${move ? `&m=${move[1]}` : ""}`;
}

const days = whole(process.argv[2], 30, 3650);
const messages = whole(process.argv[3], 20, 1000);

async function read(path) {
  const rows = [];
  // The API answers with 1,000 rows at most.
  for (;;) {
    let response;
    try {
      response = await fetch(`${url}/rest/v1/${path}&offset=${rows.length}`, {
        // The older service-role key is a token and has to be sent as one too; the newer secret key must not be.
        headers: { apikey: key, ...(key.startsWith("sb_") ? {} : { Authorization: `Bearer ${key}` }) },
        redirect: "error",
        signal: AbortSignal.timeout(20_000),
      });
    } catch {
      stop("Can't reach the database.");
    }
    if (!response.ok) stop(`The database answered ${response.status}.${response.status === 404 ? " Has the launch migration been run?" : response.status === 401 || response.status === 403 ? " Is it the secret (service) key?" : ""}`);
    const part = await response.json();
    rows.push(...part);
    if (part.length < 1000) return rows;
  }
}

const from = new Date(Date.now() - (days - 1) * 86_400_000).toISOString().slice(0, 10);
const counts = await read(`visit_counts?select=day,page,installed,since_first,days_used,visits&day=gte.${from}&order=day.asc,page.asc,installed.asc,since_first.asc,days_used.asc`);
const sum = (rows) => rows.reduce((n, row) => n + row.visits, 0);

console.log(`\nVisits since ${from} (each device once a day for each page; the counts are anyone's to add to, so read them as about right)\n`);
if (counts.length === 0) console.log("  None yet.");
else {
  const line = (name, rows) => {
    const cells = [sum(rows), sum(rows.filter((r) => r.since_first === "0")), sum(rows.filter((r) => r.since_first !== "0")), sum(rows.filter((r) => r.page === "main")), sum(rows.filter((r) => r.page === "simple")), sum(rows.filter((r) => r.installed))];
    console.log(`  ${name.padEnd(11)}${cells.map((n) => String(n).padStart(11)).join("")}`);
  };
  console.log(`  ${"".padEnd(11)}${["visits", "first day", "came back", "main", "simple", "as an app"].map((n) => n.padStart(11)).join("")}`);
  for (const day of [...new Set(counts.map((r) => r.day))]) line(plain(day), counts.filter((r) => r.day === day));
  line("all", counts);
  const spread = (name, field, order) => console.log(`  ${name}: ${order.map((v) => `${v}: ${sum(counts.filter((r) => r[field] === v))}`).join(" · ")}`);
  console.log("");
  spread("Days since the first visit", "since_first", ["0", "1", "2-6", "7-13", "14-29", "30+"]);
  spread("Different days used       ", "days_used", ["1", "2", "3-5", "6-10", "11+"]);
}

// Which parts of the game were used (supabase/migrations/20261223000000_use_counts.sql): devices a day, and nothing that ties one to another.
const PARTS = [["game", "Started a game"], ["hand", "Played a hand out"], ["finish", "Finished a game"], ["review", "Opened a review"], ["puzzle", "Answered a puzzle"], ["rush", "Puzzle Rush"], ["daily", "Daily puzzle"], ["today", "Today's deal"], ["lesson", "Lessons"], ["lab", "Hand lab"], ["settle", "Settle it"], ["stats", "Stats"], ["open", "Opened a game file"], ["friends", "Friends' table"], ["linked", "Hand from a link"], ["onward", "  then a full game"], ["learn", "Began a lesson"], ...[1, 2, 3, 4, 5, 6].map((n) => [`learn${n}`, `  finished lesson ${n}`])];
const uses = await read(`use_counts?select=day,part,devices&day=gte.${from}&order=day.asc,part.asc`);
console.log(`\nWhat was used (devices a day; counted since December 23, 2026)\n`);
if (uses.length === 0) console.log("  None yet.");
else {
  const dates = [...new Set(uses.map((r) => r.day))].slice(-7);
  console.log(`  ${"".padEnd(20)}${dates.map((d) => plain(d).slice(5).padStart(8)).join("")}${"all".padStart(8)}`);
  for (const [part, name] of PARTS) {
    const of = uses.filter((r) => r.part === part);
    console.log(`  ${name.padEnd(20)}${dates.map((d) => String(of.find((r) => r.day === d)?.devices ?? 0).padStart(8)).join("")}${String(of.reduce((n, r) => n + r.devices, 0)).padStart(8)}`);
  }
}

const notes = (await read(`feedback?select=id,created_at,message,contact,screen,version,viewport,browser,game&order=created_at.desc&limit=${messages}`)).slice(0, messages);
console.log(`\nFeedback, newest first (${messages} at most)\n`);
if (notes.length === 0) console.log("  None yet.");
for (const note of notes) {
  console.log(`  #${plain(note.id)} · ${plain(note.created_at).slice(0, 16).replace("T", " ")} · ${plain(note.screen)} · ${plain(note.browser)} ${plain(note.viewport)} · ${plain(note.version)}`);
  for (const text of String(note.message ?? "").split("\n")) console.log(`    | ${plain(text)}`);
  if (note.contact) console.log(`    reach: ${plain(note.contact)}`);
  if (note.game) console.log(`    game:  ${gameLink(note) ?? "not one that can be opened"}`);
  console.log("");
}
