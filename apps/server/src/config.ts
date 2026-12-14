import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { PermissionLevels } from "@botcrew/policy";

/** Reading .env by hand keeps the dependency list at nine. */
export function loadEnvFile(path: string): void {
  if (!existsSync(path)) return;
  const text = readFileSync(path, "utf8");
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

export interface Paths {
  root: string;
  workspace: string;
  dataDir: string;
  dbPath: string;
  webDist: string;
}

/** The knobs Settings may change at runtime. Kept narrow on purpose. */
export interface RuntimeKnobs {
  levels: PermissionLevels;
  budgetUsd: number;
  confirmCostUsd: number;
  dailyBudgetUsd: number;
}

export function resolvePaths(): Paths {
  const here = dirname(fileURLToPath(import.meta.url));
  const root = resolve(here, "..", "..", "..");
  const workspace = resolve(process.env["WORKSPACE"] ?? join(root, "workspace"));
  const dataDir = resolve(process.env["DATA_DIR"] ?? join(root, ".data"));
  return {
    root,
    workspace,
    dataDir,
    dbPath: join(dataDir, "botcrew.db"),
    webDist: join(root, "apps", "web", "dist"),
  };
}

export function ensureWorkspace(workspace: string): void {
  for (const dir of [workspace, join(workspace, "out"), join(workspace, "kb"), join(workspace, "skills")]) {
    mkdirSync(dir, { recursive: true });
  }
}

export const PROFILES: Record<string, PermissionLevels> = {
  strict: { read: "ask", write: "ask", command: "ask", web: "ask", mcp: "ask", memory: "ask" },
  balanced: {
    read: "always",
    write: "ask",
    command: "ask",
    web: "ask",
    mcp: "ask",
    memory: "ask",
  },
  open: {
    read: "always",
    write: "always",
    command: "always",
    web: "always",
    mcp: "always",
    memory: "always",
  },
};

export function permissionProfileName(): "strict" | "balanced" | "open" {
  const name = (process.env["PERMISSION_PROFILE"] ?? "balanced").toLowerCase();
  return name === "strict" || name === "open" ? name : "balanced";
}

export function permissionLevels(): PermissionLevels {
  return PROFILES[permissionProfileName()] ?? PROFILES["balanced"]!;
}

export function isolationNote(sandbox: "whitelist" | "docker"): string {
  if (sandbox === "docker") {
    return "命令在 Docker 容器内执行（SANDBOX=docker）。文件仍限于工作文件夹。";
  }
  return (
    "Windows 没有系统级命令隔离：Bot 只能运行白名单程序（node / git / npm / python），" +
    "工作目录被锁在工作文件夹内，30 秒超时，输出截断。这不是沙箱，只是约束。"
  );
}
