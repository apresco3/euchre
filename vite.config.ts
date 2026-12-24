import { type Plugin, build, loadEnv } from "vite";
import { defineConfig } from "vitest/config";
import { PUBLIC_KEY_NAMES, PUBLIC_URL_NAMES, leakedSecrets, publicSupabase, secretValues } from "./scripts/secretGuard.ts";

// The build runs in Node; this is all of it that the config uses.
declare const process: { env: Record<string, string | undefined>; cwd(): string };

/**
 * Lists the built files for the service worker (public/sw.js), which keeps them for offline play.
 * The list goes in its own small script, sw-manifest.js, that the worker imports; because the
 * built files are named after their contents, the list (and the cache name made from it) changes
 * exactly when the app does.
 */
function offlineManifest(): Plugin {
  return {
    name: "euchre-offline-manifest",
    apply: "build",
    enforce: "post",
    generateBundle(_options, bundle) {
      const files = Object.keys(bundle)
        .filter((name) => name.startsWith("assets/") && !name.endsWith(".map"))
        .sort()
        .map((name) => `/${name}`);
      // FNV-1a over the names: short, and stable for the same build.
      let hash = 0x811c9dc5;
      for (const char of files.join("\n")) hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193) >>> 0;
      const source = `self.__EUCHRE_BUILD = ${JSON.stringify({ version: hash.toString(36), files })};\n`;
      this.emitFile({ type: "asset", fileName: "sw-manifest.js", source });
    },
  };
}

/**
 * Says in the page which build it is: its date, and the commit when the build knows it. In the page and not
 * in a script, so that the scripts' names, made from what is in them, don't change with every build.
 */
function appVersion(): Plugin {
  const version = `${new Date().toISOString().slice(0, 10)} ${(process.env.VERCEL_GIT_COMMIT_SHA ?? "").slice(0, 7)}`.trim();
  return { name: "euchre-app-version", transformIndexHtml: () => [{ tag: "meta", attrs: { name: "app-version", content: version }, injectTo: "head" }] };
}

/**
 * Fails the build if a server secret from the environment (the Supabase service-role key, the JWT
 * secret, a database password) is in any built file. See scripts/secretGuard.ts.
 */
function secretGuard(): Plugin {
  return {
    name: "euchre-secret-guard",
    apply: "build",
    enforce: "post",
    generateBundle(_options, bundle) {
      const secrets = secretValues(process.env);
      if (secrets.length === 0) return;
      for (const [name, file] of Object.entries(bundle)) {
        const text = file.type === "chunk" ? file.code : typeof file.source === "string" ? file.source : new TextDecoder().decode(file.source);
        const leaked = leakedSecrets(text, secrets);
        if (leaked.length > 0) this.error(`Refusing to build: ${name} contains the value of ${leaked.join(", ")}, which must stay on the server.`);
      }
    },
  };
}

/**
 * Builds the simple page (simple/index.html, src/simple) into the same dist, as a build of its own once the
 * app's is written. Apart, so that the app's files are exactly what they would be without it: nothing is
 * split out to be shared, and the service worker's list (offlineManifest above) has none of the page's files
 * in it, so nobody downloads them but by going to /simple. It is written twice, as simple/index.html (which is
 * how Vercel serves /simple, as it does /privacy) and as simple.html (which is where `vite preview` looks).
 */
function simplePage(define: Record<string, string>): Plugin {
  let outDir = "dist";
  let root = "";
  const twice: Plugin = {
    name: "euchre-simple-page-twice",
    enforce: "post",
    generateBundle(_options, bundle) {
      // (/learn is the same page, opened on its first lesson, with words of its own for a link to it.)
      for (const name of ["simple", "learn"]) {
        const page = bundle[`${name}/index.html`];
        if (page?.type !== "asset") this.error(`The ${name} page is missing from its build.`);
        this.emitFile({ type: "asset", fileName: `${name}.html`, source: page.source });
      }
    },
  };
  return {
    name: "euchre-simple-page",
    apply: "build",
    configResolved(config) {
      root = config.root;
      outDir = config.build.outDir;
    },
    async closeBundle(error) {
      if (error) return;
      await build({
        configFile: false,
        root,
        appType: "mpa",
        logLevel: "warn",
        define,
        plugins: [appVersion(), twice, secretGuard()],
        build: { outDir, emptyOutDir: false, copyPublicDir: false, rolldownOptions: { input: { simple: `${root}/simple/index.html`, learn: `${root}/learn/index.html` } } },
      });
    },
  };
}

/** `npm run dev` answers /api/table as the site does (api/table.js), when .env.local has a local stack's address and secret key. */
function tableServer(): Plugin {
  return {
    name: "table-server",
    apply: "serve",
    configureServer(server) {
      for (const [name, value] of Object.entries(loadEnv("development", process.cwd(), ["SUPABASE_URL", "SUPABASE_SECRET_KEY"]))) process.env[name] ??= value;
      server.middlewares.use("/api/table", (req, response) => {
        const request = req as unknown as AsyncIterable<Uint8Array> & { headers: Record<string, string | undefined> };
        const answer = async (): Promise<void> => {
          const text = new TextDecoder();
          let body = "";
          for await (const part of request) body += text.decode(part, { stream: true });
          const api = (await server.ssrLoadModule("/src/online/server/api.ts")) as { POST(request: Request): Promise<Response> };
          const got = await api.POST(new Request("http://localhost/api/table", { method: "POST", headers: { authorization: request.headers.authorization ?? "" }, body }));
          response.statusCode = got.status;
          response.setHeader("Content-Type", "application/json");
          response.end(await got.text());
        };
        answer().catch(() => {
          response.statusCode = 500;
          response.end("{}");
        });
      });
    },
  };
}

export default defineConfig(({ mode }) => {
  // The online features (src/online) are built in only when the public Supabase address and key are in the
  // environment. Those two are read by name; nothing else from the environment reaches the browser
  // (Vite's own import.meta.env keeps to VITE_ names, and none of the server secrets has one).
  const names = [...PUBLIC_URL_NAMES, ...PUBLIC_KEY_NAMES];
  const online = mode === "test" ? { url: "", key: "" } : publicSupabase(loadEnv(mode, process.cwd(), names));
  const define = {
    __SUPABASE_URL__: JSON.stringify(online.url),
    __SUPABASE_KEY__: JSON.stringify(online.key),
    __ONLINE__: JSON.stringify(online.url !== ""),
  };
  return {
    plugins: [appVersion(), offlineManifest(), secretGuard(), simplePage(define), tableServer()],
    define,
    // One page: an unknown address is a 404 (dist/404.html, which Vercel serves the same way), not the game.
    appType: "mpa",
    build: {
      rolldownOptions: {
        output: {
          // three.js in a file of its own: it is most of the download and only changes when the library is
          // updated, so a new release of the game doesn't make returning players fetch it again.
          codeSplitting: { groups: [{ name: "three", test: /node_modules[\\/]three[\\/]/ }] },
        },
      },
      // That file is about 520 kB (130 kB compressed) with everything unused already shaken out.
      chunkSizeWarningLimit: 560,
    },
    test: {
      include: ["src/**/*.test.ts", "arena/*.test.ts"],
    },
  };
});
