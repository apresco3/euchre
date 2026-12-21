import { type Plugin, loadEnv } from "vite";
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

export default defineConfig(({ mode }) => {
  // The online features (src/online) are built in only when the public Supabase address and key are in the
  // environment. Those two are read by name; nothing else from the environment reaches the browser
  // (Vite's own import.meta.env keeps to VITE_ names, and none of the server secrets has one).
  const names = [...PUBLIC_URL_NAMES, ...PUBLIC_KEY_NAMES];
  const online = mode === "test" ? { url: "", key: "" } : publicSupabase(loadEnv(mode, process.cwd(), names));
  return {
    plugins: [offlineManifest(), secretGuard()],
    define: {
      __SUPABASE_URL__: JSON.stringify(online.url),
      __SUPABASE_KEY__: JSON.stringify(online.key),
      __ONLINE__: JSON.stringify(online.url !== ""),
    },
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
      include: ["src/**/*.test.ts"],
    },
  };
});
