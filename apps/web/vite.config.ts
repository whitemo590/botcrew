import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

/**
 * The config lives inside apps/web, but the documented build command runs from the repo
 * root, so `root` is pinned to this directory instead of the process cwd. Using the module
 * URL keeps it correct under ESM (there is no `__dirname` here).
 */
const rootDir = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
  root: rootDir,
  plugins: [react()],
  resolve: {
    alias: {
      // The protocol package imports node:crypto for server-side id generation; the browser
      // bundle only needs the symbol to exist, never the Node implementation.
      "node:crypto": fileURLToPath(new URL("./src/shims/node-crypto.ts", import.meta.url)),
    },
  },
  server: {
    port: 5174,
    // Dev is two processes (Vite on 5174, server on 8787). The page derives its RPC URL from
    // its own origin, so without this proxy every dev session dialed ws://localhost:5174/rpc
    // and sat on "connecting" forever.
    proxy: {
      "/rpc": { target: "http://127.0.0.1:8787", ws: true },
      "/health": { target: "http://127.0.0.1:8787" },
      "/files": { target: "http://127.0.0.1:8787" },
    },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
  },
});
