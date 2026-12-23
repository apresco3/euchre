import { defineConfig } from "vite";

/** Builds the server side of friends' tables into one file for the Vercel Function in api/. Libraries stay outside it, and Vercel packs them. */
export default defineConfig({
  publicDir: false,
  build: { ssr: "src/online/server/api.ts", outDir: "server-dist", emptyOutDir: true, target: "node24", minify: false, rolldownOptions: { output: { entryFileNames: "table.mjs" } } },
});
