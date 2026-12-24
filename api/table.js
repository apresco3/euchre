// The server that runs friends' tables. Written in src/online/server/api.ts and built into one file by `npm run build`
// (server.vite.config.ts): Node doesn't find the app's own modules by the names they import each other with.
export { POST } from "../server-dist/table.mjs";
