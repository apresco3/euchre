// Makes public/og.png, the 1200x630 picture shown with a link to the site, from scripts/og.html.
//
//   node scripts/og.mjs            (CHROME=/path/to/chrome when it isn't in the usual place)
//
// The page is served by Vite, so that it draws its cards with the game's own code, and photographed by
// Chrome without a window, over its DevTools protocol. Look at the result before committing it.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const root = fileURLToPath(new URL("..", import.meta.url));
const chrome = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const profile = mkdtempSync(join(tmpdir(), "euchre-og-"));

const server = await createServer({ root, logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
await server.listen();
const page = `http://127.0.0.1:${server.httpServer.address().port}/scripts/og.html`;
const browser = spawn(chrome, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--hide-scrollbars", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });

try {
  const port = await new Promise((resolve, reject) => {
    let said = "";
    browser.stderr.on("data", (part) => {
      said += part;
      const found = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/.exec(said);
      if (found) resolve(found[1]);
    });
    browser.on("error", reject);
    browser.on("exit", () => reject(new Error("Chrome didn't start.")));
  });
  const target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === "page");
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve) => (socket.onopen = resolve));
  let id = 0;
  const waiting = new Map();
  socket.onmessage = ({ data }) => {
    const answer = JSON.parse(data);
    waiting.get(answer.id)?.(answer.result);
    waiting.delete(answer.id);
  };
  const send = (method, params = {}) => new Promise((resolve) => (waiting.set(++id, resolve), socket.send(JSON.stringify({ id, method, params }))));
  await send("Emulation.setDeviceMetricsOverride", { width: 1200, height: 630, deviceScaleFactor: 1, mobile: false });
  await send("Page.navigate", { url: page });
  for (let tries = 0; ; tries++) {
    const { result } = await send("Runtime.evaluate", { expression: "document.body?.dataset.ready === 'yes'" });
    if (result?.value === true) break;
    if (tries > 200) throw new Error("The page didn't draw its cards.");
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const { data } = await send("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(root, "public/og.png"), Buffer.from(data, "base64"));
  console.log("public/og.png written");
} finally {
  const gone = new Promise((resolve) => browser.once("exit", resolve));
  browser.kill();
  await gone;
  await server.close();
  rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
}
