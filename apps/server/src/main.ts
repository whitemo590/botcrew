import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";
import { WebSocketServer, type WebSocket } from "ws";
import { createPeer, Events, Methods, type Peer, type Port } from "@botcrew/protocol";
import { createToolDefinitions } from "@botcrew/tools";
import { createApp, type AppConfig } from "./app.ts";
import {
  ensureWorkspace,
  isolationNote,
  loadEnvFile,
  permissionLevels,
  permissionProfileName,
  resolvePaths,
} from "./config.ts";
import { migrate, migrationsDir, openDb } from "./db.ts";
import { registerMethods } from "./rpc.ts";
import { seed } from "./seed.ts";
import { createModelSource } from "./settings.ts";

const PORT = Number(process.env["PORT"] ?? 8787);

async function main(): Promise<void> {
  const paths = resolvePaths();
  loadEnvFile(join(paths.root, ".env"));
  ensureWorkspace(paths.workspace);
  mkdirSync(paths.dataDir, { recursive: true });

  const db = openDb(paths.dbPath);
  const migrated = migrate(db, migrationsDir());
  if (migrated.length > 0) console.log(`migrations applied: ${migrated.join(", ")}`);

  const sandbox = (process.env["SANDBOX"] ?? "whitelist") === "docker" ? "docker" : "whitelist";
  const publicDemo = process.env["PUBLIC_DEMO"] === "1";
  /**
   * Two separate concerns, deliberately not one flag:
   * - `publicDemo` is about safety  — strangers must not get a shell.
   * - `lockSettings` is about ownership — strangers must not repoint the model.
   * A tunnel owner often wants the second off while configuring, and it defaults to on whenever
   * the instance is public.
   */
  const lockSettings = process.env["LOCK_SETTINGS"] === undefined
    ? publicDemo
    : process.env["LOCK_SETTINGS"] === "1";

  // Built once and then mutated in place by Settings: policy and plan creation read these
  // knobs per call, so a save takes effect without rebuilding the app.
  const config: AppConfig = {
    workspace: paths.workspace,
    skillDir: join(paths.workspace, "skills"),
    budgetUsd: Number(process.env["BUDGET_USD"] ?? 0.5),
    confirmCostUsd: Number(process.env["CONFIRM_COST_USD"] ?? 0.05),
    // A public instance never gets to spawn processes, whatever ALLOWED_PROGRAMS says.
    allowedPrograms: publicDemo
      ? []
      : (process.env["ALLOWED_PROGRAMS"] ?? "node,git,npm,python")
          .split(",")
          .map((s) => s.trim())
          .filter((s) => s !== ""),
    levels: permissionLevels(),
    approvalTtlMs: Number(process.env["APPROVAL_TTL_MS"] ?? 10 * 60 * 1000),
    isolationNote: isolationNote(sandbox),
    sandbox,
    publicDemo,
    lockSettings,
  };

  const modelSource = createModelSource({
    db,
    env: process.env,
    runtime: config,
    workspace: paths.workspace,
    permissionProfile: permissionProfileName(),
    lockSettings,
  });
  // Stored settings win over `.env`, so a restart does not silently revert a UI change.
  modelSource.applyStoredRuntime();

  const app = await createApp({
    db,
    modelSource,
    tools: createToolDefinitions(),
    config,
  });

  const { conversation } = seed(app.store);

  // Dev affordance: put a ready-made plan card in the conversation so the UI can be inspected
  // (or screenshotted) without a model.
  if (process.env["SEED_DEMO_PLAN"] === "1") {
    await app.injectDemoPlan(conversation.id);
  }

  const peers = new Set<Peer>();
  app.setEmit((event, payload) => {
    for (const peer of peers) {
      try {
        peer.emit(event, payload);
      } catch {
        // A dead peer must not break the broadcaster.
      }
    }
  });

  await app.recover();

  const http = createServer((req, res) => serveStatic(req, res, paths.webDist));
  const wss = new WebSocketServer({ server: http, path: "/rpc" });

  wss.on("connection", (socket: WebSocket) => {
    const port: Port = {
      send(data) {
        if (socket.readyState === socket.OPEN) socket.send(data);
      },
      onMessage(handler) {
        const listener = (raw: unknown): void => handler(String(raw));
        socket.on("message", listener);
        return () => {
          socket.off("message", listener);
        };
      },
      close() {
        socket.close();
      },
      onClose(handler) {
        const listener = (): void => handler();
        socket.on("close", listener);
        return () => {
          socket.off("close", listener);
        };
      },
    };

    const peer = createPeer({
      port,
      methods: Methods,
      events: Events,
      role: "client",
      log: (line) => console.log(`peer ${line}`),
    });
    peers.add(peer);
    registerMethods(peer, {
      app,
      devPlanInject: process.env["DEV_PLAN_INJECT"] === "1",
      log: (line) => console.log(line),
    });

    socket.on("close", () => {
      peers.delete(peer);
    });
  });

  http.listen(PORT, () => {
    const current = modelSource.settings().model;
    console.log(`BotCrew server  http://localhost:${PORT}`);
    console.log(`workspace       ${paths.workspace}`);
    console.log(`database        ${paths.dbPath}`);
    console.log(`conversation    ${conversation.id}`);
    console.log(
      current.configured
        ? `model           ${current.provider}/${current.model} (key: ${current.apiKeySource})`
        : "model           NOT CONFIGURED — open Settings in the UI, or set MODEL_NAME / API_KEY in .env",
    );
    if (process.env["DEV_PLAN_INJECT"] === "1") {
      console.log("dev             plan injection enabled (dev.injectPlan)");
    }
  });

  const shutdown = (): void => {
    for (const peer of peers) peer.dispose();
    app.dispose();
    wss.close();
    http.close(() => {
      db.raw.close();
      process.exit(0);
    });
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json",
  ".png": "image/png",
  ".woff2": "font/woff2",
};

function serveStatic(req: IncomingMessage, res: ServerResponse, dist: string): void {
  const url = (req.url ?? "/").split("?")[0] ?? "/";
  if (url === "/health") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
    return;
  }

  const hasDist = existsSync(join(dist, "index.html"));
  if (!hasDist) {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(
      `<!doctype html><meta charset="utf-8"><title>BotCrew</title>
<body style="font-family:system-ui;padding:40px;line-height:1.7">
<h1>BotCrew server is up</h1>
<p>前端还没构建。开发模式请用 <code>npm run dev</code>（Vite 在 5174），
或者先跑 <code>npm run build</code> 生成 apps/web/dist。</p>
<p>WebSocket 端点：<code>ws://localhost:${PORT}/rpc</code></p>
</body>`,
    );
    return;
  }

  const safe = url === "/" ? "/index.html" : url;
  const file = join(dist, safe.replace(/^\/+/, ""));
  if (!file.startsWith(dist) || !existsSync(file)) {
    // SPA fallback: any unknown path serves the shell.
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(readFileSync(join(dist, "index.html")));
    return;
  }
  res.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream" });
  res.end(readFileSync(file));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
