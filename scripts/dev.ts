import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Starts the brain and Vite together; no `concurrently` dependency for two processes. */
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const NODE = process.execPath;

const children: ReturnType<typeof spawn>[] = [];

function start(name: string, command: string, args: string[], cwd: string): void {
  const child = spawn(command, args, { cwd, stdio: "inherit", env: process.env, shell: false });
  child.on("exit", (code) => {
    console.log(`[${name}] exited with ${code ?? 0}`);
    shutdown();
  });
  children.push(child);
}

let stopping = false;
function shutdown(): void {
  if (stopping) return;
  stopping = true;
  for (const child of children) {
    try {
      child.kill();
    } catch {
      // Already gone.
    }
  }
  setTimeout(() => process.exit(0), 200);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

start("server", NODE, ["--experimental-strip-types", "--no-warnings", "apps/server/src/main.ts"], ROOT);

const viteBin = join(ROOT, "node_modules", "vite", "bin", "vite.js");
if (existsSync(viteBin)) {
  start("web", NODE, [viteBin, "--config", "apps/web/vite.config.ts"], ROOT);
} else {
  console.log("[web] vite not installed; server only");
}
