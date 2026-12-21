import type { Plugin } from "vite";
import { defineConfig } from "vitest/config";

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

export default defineConfig({
  plugins: [offlineManifest()],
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
});
