import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { createPeer, Events, Methods, type Peer, type Port } from "@botcrew/protocol";

/**
 * Plan-level approval: starting with autoApproveScopes:["command"] must let a `node --version`
 * step run without a pending approval, and the plan must persist the choice.
 */

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const MOCK_PORT = 8814;
const APP_PORT = 8840;
const DATA_DIR = join(ROOT, ".data", "e2e-plan-grants");
const WORKSPACE = join(DATA_DIR, "workspace");

function log(line: string): void {
  console.log(`[e2e-plan-grants] ${line}`);
}

function sse(chunk: unknown): string {
  return `data: ${JSON.stringify(chunk)}\n\n`;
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

async function main(): Promise<void> {
  rmSync(DATA_DIR, { recursive: true, force: true });
  mkdirSync(WORKSPACE, { recursive: true });

  const mock = createServer(async (req, res) => {
    if (req.method !== "POST" || !(req.url ?? "").endsWith("/chat/completions")) {
      res.writeHead(404).end();
      return;
    }
    let raw = "";
    for await (const chunk of req) raw += String(chunk);
    const body = JSON.parse(raw) as {
      messages?: { role?: string; content?: string }[];
    };
    const system = (body.messages ?? []).find((m) => m.role === "system")?.content ?? "";
    const toolMessages = (body.messages ?? []).filter((m) => m.role === "tool").length;
    res.writeHead(200, { "content-type": "text/event-stream" });

    if (system.includes("角色是 coordinator")) {
      const steps = [
        {
          id: "cmd",
          title: "运行命令",
          owner: { role: "builder" },
          task: "运行 node --version，然后写 out/grant.md",
          dependsOn: [],
          inputs: [],
          deliverables: [{ id: "doc", path: "out/grant.md", kind: "md" }],
          acceptance: [{ id: "a1", check: "file_exists", target: "doc" }],
          maxFixRounds: 1,
        },
      ];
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
                    id: "call_plan",
                    type: "function",
                    function: {
                      name: "group_plan",
                      arguments: JSON.stringify({ steps, budgetUsd: 0.05 }),
                    },
                  },
                ],
              },
              finish_reason: "tool_calls",
            },
          ],
        }),
      );
      res.write(sse({ choices: [], usage: { prompt_tokens: 100, completion_tokens: 40 } }));
      res.write("data: [DONE]\n\n");
      res.end();
      return;
    }

    const toolName =
      toolMessages === 0 ? "run_command" : toolMessages === 1 ? "write_file" : null;
    if (toolName === null) {
      res.write(
        sse({
          choices: [
            {
              index: 0,
              delta: { role: "assistant", content: "完成。" },
              finish_reason: "stop",
            },
          ],
        }),
      );
    } else {
      const args =
        toolName === "run_command"
          ? { argv: ["node", "--version"], cwd: "." }
          : { path: "out/grant.md", content: "# granted\n\n计划级授权测试。" };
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
                    id: `call_${toolMessages}`,
                    type: "function",
                    function: { name: toolName, arguments: JSON.stringify(args) },
                  },
                ],
              },
              finish_reason: "tool_calls",
            },
          ],
        }),
      );
    }
    res.write(sse({ choices: [], usage: { prompt_tokens: 80, completion_tokens: 20 } }));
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
        MODEL_PROVIDER: "openai",
        MODEL_NAME: "mock-grant",
        API_BASE: `http://127.0.0.1:${MOCK_PORT}`,
        API_KEY: "mock",
        MODEL_PRICE_IN: "0",
        MODEL_PRICE_OUT: "0",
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

    const conversation = (await client.call("conversations.create", {
      kind: "group",
      title: "plan grant test",
    })) as { id: string };
    await client.call("chat.send", {
      conversationId: conversation.id,
      text: "运行 node --version 然后写一个文件。先给计划。",
    });

    const deadline = Date.now() + 15_000;
    let plan: { id: string; autoApproveScopes: string[] } | null = null;
    while (Date.now() < deadline) {
      const latest = (await client.call("plans.latest", {
        conversationId: conversation.id,
      })) as typeof plan;
      if (latest !== null) {
        plan = latest;
        break;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(plan !== null, "coordinator created a plan");

    const started = (await client.call("plans.resolve", {
      planId: (plan as { id: string }).id,
      action: "start",
      autoApproveScopes: ["command"],
    })) as { autoApproveScopes: string[]; status: string };
    assert.deepEqual(started.autoApproveScopes, ["command"]);
    assert.equal(started.status, "started");

    const runDeadline = Date.now() + 20_000;
    let view = (await client.call("plans.latest", {
      conversationId: conversation.id,
    })) as { status: string; steps: { state: string }[] } | null;
    while (Date.now() < runDeadline) {
      view = (await client.call("plans.latest", {
        conversationId: conversation.id,
      })) as typeof view;
      if (view !== null && ["done", "blocked", "partial"].includes(view.status)) break;
      await new Promise((r) => setTimeout(r, 200));
    }
    assert.equal(view?.status, "done", "command step ran without an approval card");

    const approvals = (await client.call("approvals.list", { status: "pending" })) as unknown[];
    assert.equal(approvals.length, 0, "no pending approval remained");

    log("plan scope persisted; command allowed by category grant; done without pending approval");
    log("PASS");
    ws.close();
  } finally {
    peer?.dispose();
    child.kill();
    await new Promise<void>((ok) => mock.close(() => ok()));
    if (process.env["E2E_KEEP"] !== "1") {
      setTimeout(() => rmSync(DATA_DIR, { recursive: true, force: true }), 300);
    }
    const tail = serverLog.join("").split(/\r?\n/).slice(-6).join("\n");
    if (tail.trim() !== "") log(`server tail:\n${tail}`);
  }
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error(`[e2e-plan-grants] FAIL ${(error as Error).message}`);
    process.exit(1);
  },
);
