import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { createPeer, Events, Methods, type Peer, type Port } from "@botcrew/protocol";

/**
 * A daily cap must stop the *next* step after the first model call crosses it, and the receipt
 * must still be available. Prices are deliberately tiny so one mock call crosses the cap.
 */

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const MOCK_PORT = 8813;
const APP_PORT = 8830;
const DATA_DIR = join(ROOT, ".data", "e2e-quota");
const WORKSPACE = join(DATA_DIR, "workspace");

function log(line: string): void {
  console.log(`[e2e-quota] ${line}`);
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
    const body = JSON.parse(raw) as { messages?: { role?: string; content?: string }[] };
    const alreadyWrote = (body.messages ?? []).some((m) => m.role === "tool");
    res.writeHead(200, { "content-type": "text/event-stream" });
    if (alreadyWrote) {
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
      res.write(sse({ choices: [], usage: { prompt_tokens: 20, completion_tokens: 10 } }));
      res.write("data: [DONE]\n\n");
      res.end();
      return;
    }
    const user = [...(body.messages ?? [])].reverse().find((m) => m.role === "user")?.content ?? "";
    const paths = [...user.matchAll(/out\/[a-z0-9_\/-]+\.(?:md|html|svg|json)/g)].map((m) => m[0]!);
    const path = paths[paths.length - 1] ?? "out/quota.md";
    const content = path.endsWith(".html")
      ? `<!doctype html><html><body><svg xmlns="http://www.w3.org/2000/svg"></svg>${"x".repeat(400)}</body></html>`
      : `# quota\n\n${"这是配额测试内容。".repeat(40)}`;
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
                  id: "call_write",
                  type: "function",
                  function: { name: "write_file", arguments: JSON.stringify({ path, content }) },
                },
              ],
            },
            finish_reason: null,
          },
        ],
      }),
    );
    // 90 in + 40 out at $100/MTok = $0.013, above the $0.01 daily cap.
    res.write(sse({ choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] }));
    res.write(sse({ choices: [], usage: { prompt_tokens: 90, completion_tokens: 40 } }));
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
        MODEL_NAME: "mock-quota",
        API_BASE: `http://127.0.0.1:${MOCK_PORT}`,
        API_KEY: "mock",
        MODEL_PRICE_IN: "100",
        MODEL_PRICE_OUT: "100",
        DAILY_BUDGET_USD: "0.01",
        BUDGET_USD: "0.5",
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

    const created = (await client.call("jobs.create", {
      templateId: "tech-brief",
      topic: "配额测试",
    })) as { job: { id: string }; plan: { id: string } };
    await client.call("plans.resolve", { planId: created.plan.id, action: "start" });

    const deadline = Date.now() + 20_000;
    let view = (await client.call("jobs.get", { jobId: created.job.id })) as {
      plan: { status: string; steps: { state: string }[] } | null;
    } | null;
    while (Date.now() < deadline) {
      view = (await client.call("jobs.get", { jobId: created.job.id })) as typeof view;
      if (view?.plan !== null && view?.plan?.status === "blocked") break;
      await new Promise((r) => setTimeout(r, 200));
    }
    assert.equal(view?.plan?.status, "blocked", "the plan blocks once the daily cap is crossed");
    assert.equal(view?.plan?.steps[0]?.state, "done", "the first step ran");
    assert.equal(view?.plan?.steps[1]?.state, "blocked", "the next step is blocked by quota");

    const usage = (await client.call("usage.summary", {})) as {
      limitUsd: number;
      spentUsd: number;
      remainingUsd: number | null;
      calls: number;
    };
    assert.equal(usage.limitUsd, 0.01);
    assert.ok(usage.spentUsd >= 0.01, "spend is recorded");
    assert.equal(usage.remainingUsd, 0);
    assert.ok(usage.calls >= 1, "usage calls are recorded");

    const receipt = (await client.call("jobs.receipt", {
      jobId: created.job.id,
    })) as { html: string };
    assert.ok(receipt.html.includes("模型用量"));

    log(`spent $${usage.spentUsd.toFixed(4)} / $${usage.limitUsd}; second step blocked; receipt ok`);
    log("PASS");
    ws.close();
  } finally {
    peer?.dispose();
    child.kill();
    mock.close();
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
    console.error(`[e2e-quota] FAIL ${(error as Error).message}`);
    process.exit(1);
  },
);
