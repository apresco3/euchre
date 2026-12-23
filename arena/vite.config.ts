import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

/** Builds the arena bot into one file that plain Node runs: `npm run arena:bot`. */
export default defineConfig({
  root: fileURLToPath(new URL("..", import.meta.url)),
  publicDir: false,
  build: { ssr: "arena/main.ts", outDir: "arena/dist", emptyOutDir: true, target: "node24", minify: false, rollupOptions: { output: { entryFileNames: "bot.mjs" } } },
});
