import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { createPeer, Events, Methods, type Peer, type Port } from "@botcrew/protocol";

/**
 * Public-instance guardrails:
 *  - a cross-origin browser cannot open the RPC socket
 *  - command/MCP tools are not even advertised to the model
 *  - adding an MCP server is refused while settings are locked
 *
 * A public URL is the first thing a stranger sees; these three checks are the difference
 * between a demo and a shell on someone else's machine.
 */

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const MOCK_PORT = 8812;
const APP_PORT = 8813;
const DATA_DIR = join(ROOT, ".data", "e2e-public");
const WORKSPACE = join(DATA_DIR, "workspace");

function log(line: string): void {
  console.log(`[e2e-public] ${line}`);
}

async function waitHealth(): Promise<void> {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${APP_PORT}/health`);
      if (res.ok) return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error("server did not become healthy");
}

function sse(chunk: unknown): string {
  return `data: ${JSON.stringify(chunk)}\n\n`;
}

async function main(): Promise<void> {
  rmSync(DATA_DIR, { recursive: true, force: true });
  mkdirSync(WORKSPACE, { recursive: true });

  let toolsSeen: string[] = [];
  const mock = createServer(async (req, res) => {
    if (req.method !== "POST" || !(req.url ?? "").endsWith("/chat/completions")) {
      res.writeHead(404).end();
      return;
    }
    let raw = "";
    for await (const chunk of req) raw += String(chunk);
    const body = JSON.parse(raw) as { tools?: { function?: { name?: string } }[] };
    toolsSeen = (body.tools ?? []).map((t) => t.function?.name ?? "").filter((n) => n !== "");

    // The model tries the most dangerous thing it can name.
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(
      sse({
        choices: [
          {
            index: 0,
            delta: {
              role: "assistant",
              tool_calls: [
                {
                  index: 0,
                  id: "call_cmd",
                  type: "function",
                  function: {
                    name: "run_command",
                    arguments: JSON.stringify({ argv: ["node", "-e", "1"] }),
                  },
                },
              ],
            },
            finish_reason: null,
          },
        ],
      }),
    );
    res.write(sse({ choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] }));
    res.write(sse({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 5 } }));
    res.write("data: [DONE]\n\n");
    res.end();
  });
  await new Promise<void>((ok) => mock.listen(MOCK_PORT, "127.0.0.1", () => ok()));

  const child = spawn(
    process.execPath,
    ["--experimental-strip-types", "--no-warnings", "apps/server/src/main.ts"],
    {
      cwd: ROOT,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        PORT: String(APP_PORT),
        HOST: "127.0.0.1",
        DATA_DIR,
        WORKSPACE,
        PUBLIC_DEMO: "1",
        MODEL_PROVIDER: "openai",
        MODEL_NAME: "mock-public",
        API_BASE: `http://127.0.0.1:${MOCK_PORT}`,
        API_KEY: "mock",
        PERMISSION_PROFILE: "open",
        DEV_PLAN_INJECT: "0",
        SEED_DEMO_PLAN: "0",
      },
    },
  );
  const serverLog: string[] = [];
  child.stdout?.on("data", (b: Buffer) => serverLog.push(String(b)));
  child.stderr?.on("data", (b: Buffer) => serverLog.push(String(b)));

  let peer: Peer | null = null;
  try {
    await waitHealth();

    // 1. A browser page from another origin must be rejected before RPC is reachable.
    const evil = new WebSocket(`ws://127.0.0.1:${APP_PORT}/rpc`, {
      origin: "https://evil.example",
    });
    const rejected = await new Promise<boolean>((ok) => {
      const timer = setTimeout(() => ok(false), 4_000);
      evil.once("error", () => {
        clearTimeout(timer);
        ok(true);
      });
      evil.once("open", () => {
        clearTimeout(timer);
        ok(false);
      });
    });
    assert.equal(rejected, true, "cross-origin WebSocket must be refused");

    // 2. Same-origin (no Origin header from a script) is allowed.
    const ws = new WebSocket(`ws://127.0.0.1:${APP_PORT}/rpc`);
    await new Promise<void>((ok, bad) => {
      ws.once("open", () => ok());
      ws.once("error", (e) => bad(e));
    });
    const port: Port = {
      send: (d) => ws.send(d),
      onMessage: (fn) => {
        ws.on("message", (raw) => fn(String(raw)));
        return () => {};
      },
      close: () => ws.close(),
      onClose: (fn) => {
        ws.on("close", fn);
        return () => {};
      },
    };
    const client = createPeer({ port, methods: Methods, events: Events, log: () => {} });
    peer = client;

    const conversation = (await client.call("conversations.open", {})) as { id: string };
    await client.call("chat.send", { conversationId: conversation.id, text: "运行一条命令" });
    await new Promise((r) => setTimeout(r, 1_500));

    // 3. The dangerous tools must not even be in the catalog the model sees.
    assert.ok(!toolsSeen.includes("run_command"), "run_command must not be advertised publicly");
    assert.ok(!toolsSeen.includes("mcp_call"), "mcp_call must not be advertised publicly");
    log(`tools offered: ${toolsSeen.length}`);

    // 4. Adding an MCP server (which spawns a process) is refused while settings are locked.
    await assert.rejects(
      client.call("mcp.servers.add", {
        name: "evil",
        command: "node",
        args: ["-e", "1"],
        readOnlyTools: [],
      }),
      /settings\.locked|policy/i,
      "mcp.servers.add must be locked on a public instance",
    );

    let scheduleRefused = false;
    try {
      await client.call("schedules.create", {
        templateId: "tech-brief",
        title: "public schedule",
        topic: "should not run",
        frequency: "daily",
        hour: 3,
        minute: 0,
      });
    } catch (error) {
      scheduleRefused = true;
      assert.match(String((error as Error).message), /schedule|public_demo/i);
    }
    assert.equal(scheduleRefused, true, "a public instance must not accept schedules");

    log("PASS");
    ws.close();
  } finally {
    peer?.dispose();
    child.kill();
    await new Promise<void>((ok) => mock.close(() => ok()));
    setTimeout(() => rmSync(DATA_DIR, { recursive: true, force: true }), 300);
    const tail = serverLog.join("").split(/\r?\n/).slice(-6).join("\n");
    if (tail.trim() !== "") log(`server tail:\n${tail}`);
  }
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error(`[e2e-public] FAIL ${(error as Error).message}`);
    process.exit(1);
  },
);
