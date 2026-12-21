import { defineConfig } from "vitest/config";

/** Slow bot-vs-bot matches, run on demand with `npm run arena`. */
export default defineConfig({
  test: {
    include: ["scripts/**/*.arena.ts"],
    testTimeout: 30 * 60 * 1000,
  },
});
