/*
 * Offline play. After the first visit the page, its scripts and its icons are kept in a cache,
 * so the game opens without a connection (everything, bots and review included, runs in the browser).
 *
 * - The page itself is fetched from the network first, so a new release shows up on the next visit;
 *   the kept copy is only used when the network fails.
 * - Files under /assets/ are named after their contents and never change, so the kept copy is used.
 * - Anything else from this site (icons, the manifest) is network first with the kept copy as fallback.
 *
 * sw-manifest.js is written by the build (see vite.config.ts) and lists the built files. A new build
 * means a new cache; the old one is dropped once no open tab still runs the old build.
 * Kept copies are matched by address alone (ignoreVary): the precached copy was fetched without the
 * headers a page's own <script crossorigin> request carries, and would otherwise not count as the same.
 * Only registered in production builds (see the end of src/main.ts).
 */

importScripts("/sw-manifest.js");

const BUILD = self.__EUCHRE_BUILD;
const CACHE = `euchre-${BUILD.version}`;
const SHELL = ["/", "/manifest.webmanifest", "/icon.svg", "/icon-192.png", "/icon-512.png", "/apple-touch-icon.png"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll([...SHELL, ...BUILD.files].map((url) => new Request(url, { cache: "reload" })))),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((names) => Promise.all(names.filter((name) => name.startsWith("euchre-") && name !== CACHE).map((name) => caches.delete(name)))),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (request.mode === "navigate") event.respondWith(page(request, url));
  else if (url.pathname.startsWith("/assets/")) event.respondWith(builtFile(request));
  else event.respondWith(networkFirst(request));
});

/** The app's page: fresh when online, the kept copy when not (whatever its ?query). */
async function page(request, url) {
  const cache = await caches.open(CACHE);
  try {
    const response = await fetch(request);
    if (response.ok && url.pathname === "/") await cache.put("/", response.clone());
    return response;
  } catch (error) {
    const kept = url.pathname === "/" ? await cache.match("/", { ignoreVary: true }) : undefined;
    if (kept) return kept;
    throw error;
  }
}

async function builtFile(request) {
  const cache = await caches.open(CACHE);
  const kept = await cache.match(request, { ignoreVary: true });
  if (kept) return kept;
  const response = await fetch(request);
  if (response.ok) await cache.put(request, response.clone());
  return response;
}

async function networkFirst(request) {
  const cache = await caches.open(CACHE);
  try {
    const response = await fetch(request);
    if (response.ok && SHELL.includes(new URL(request.url).pathname)) await cache.put(request, response.clone());
    return response;
  } catch (error) {
    const kept = await cache.match(request, { ignoreVary: true });
    if (kept) return kept;
    throw error;
  }
}
