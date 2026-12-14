import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { createPeer, Events, Methods, type Peer, type Port } from "@botcrew/protocol";

/**
 * The product's main loop, without a real model key.
 *
 * A tiny OpenAI-compatible server answers the coordinator's first call with a `group_plan`
 * tool call. The script then asserts the three things that were missing before:
 *   1. the model actually sees `group_plan` in its tool list
 *   2. a plan card message is pushed to the client live (message.created)
 *   3. the run reaches a terminal state (chat.runState done), not "generating" forever
 *
 * This is deliberately separate from `npm run e2e` (no model) and `npm run full-run` (real key,
 * injected plan). It is the regression test for "the model can create a plan".
 */

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const MOCK_PORT = 8810;
const APP_PORT = 8811;
const DATA_DIR = join(ROOT, ".data", "e2e-plan");
const WORKSPACE = join(DATA_DIR, "workspace");

const PLAN = {
  budgetUsd: 0.1,
  steps: [
    {
      id: "research",
      title: "调研：mock",
      owner: { role: "researcher" },
      task: "把要点写入 out/e2e-research.md",
      dependsOn: [],
      inputs: [],
      deliverables: [{ id: "notes", path: "out/e2e-research.md", kind: "md" }],
      acceptance: [{ id: "acc_notes", check: "file_exists", target: "notes" }],
      maxFixRounds: 1,
    },
    {
      id: "draft",
      title: "写稿：mock",
      owner: { role: "writer" },
      task: "基于上游写 out/e2e-brief.md",
      dependsOn: ["research"],
      inputs: [{ stepId: "research", deliverableId: "notes" }],
      deliverables: [{ id: "brief", path: "out/e2e-brief.md", kind: "md" }],
      acceptance: [{ id: "acc_brief", check: "min_words", target: "brief", value: 20 }],
      maxFixRounds: 1,
    },
    {
      id: "page",
      title: "成页：mock",
      owner: { role: "builder" },
      task: "把简报合成 out/e2e.html",
      dependsOn: ["draft"],
      inputs: [{ stepId: "draft", deliverableId: "brief" }],
      deliverables: [{ id: "page", path: "out/e2e.html", kind: "html" }],
      acceptance: [{ id: "acc_page", check: "text_contains", target: "page", value: "<html" }],
      maxFixRounds: 0,
    },
  ],
};

function log(line: string): void {
  console.log(`[e2e-plan] ${line}`);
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
  const modelsSeen = new Set<string>();
  const mock = createServer(async (req, res) => {
    if (req.method !== "POST" || !(req.url ?? "").endsWith("/chat/completions")) {
      res.writeHead(404).end();
      return;
    }
    let raw = "";
    for await (const chunk of req) raw += String(chunk);
    const body = JSON.parse(raw) as {
      model?: string;
      messages?: { role?: string; content?: string }[];
      tools?: { function?: { name?: string } }[];
    };
    if (body.model !== undefined) modelsSeen.add(body.model);
    toolsSeen = (body.tools ?? []).map((t) => t.function?.name ?? "").filter((n) => n !== "");
    const system = (body.messages ?? []).find((m) => m.role === "system")?.content ?? "";
    const isCoordinator = system.includes("角色是 coordinator");
    log(
      `mock request: ${isCoordinator ? "coordinator" : "step"} roles=${(body.messages ?? []).map((m) => m.role).join(",")}`,
    );

    res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      connection: "keep-alive",
    });

    if (isCoordinator) {
      log(`mock: coordinator call (group_plan offered: ${toolsSeen.includes("group_plan") ? "yes" : "NO"})`);
      const args = JSON.stringify({ steps: PLAN.steps, budgetUsd: PLAN.budgetUsd });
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
                    function: { name: "group_plan", arguments: args },
                  },
                ],
              },
              finish_reason: null,
            },
          ],
        }),
      );
      res.write(sse({ choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] }));
      res.write(sse({ choices: [], usage: { prompt_tokens: 120, completion_tokens: 60 } }));
      res.write("data: [DONE]\n\n");
      res.end();
      return;
    }

    // A step run: after the write_file result, answer with text; otherwise write the deliverable.
    const alreadyWrote = (body.messages ?? []).some((m) => m.role === "tool");
    if (alreadyWrote) {
      res.write(
        sse({
          choices: [
            {
              index: 0,
              delta: { role: "assistant", content: "已完成，产物已写入。" },
              finish_reason: null,
            },
          ],
        }),
      );
      res.write(sse({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }));
      res.write(sse({ choices: [], usage: { prompt_tokens: 80, completion_tokens: 20 } }));
      res.write("data: [DONE]\n\n");
      res.end();
      return;
    }

    const user = [...(body.messages ?? [])].reverse().find((m) => m.role === "user")?.content ?? "";
    // The reference block lists upstream paths before the task; the deliverable is the LAST path.
    const paths = [...user.matchAll(/out\/[a-z0-9_\/-]+\.(?:md|html|svg|json)/g)].map((m) => m[0]!);
    const path = paths[paths.length - 1] ?? "out/e2e.md";
    const content = path.endsWith(".html")
      ? `<!doctype html><html lang="zh-CN"><body><h1>Mock</h1><p>${"这是 mock 页面内容。".repeat(8)}</p></body></html>`
      : `# Mock\n\n${"这是 mock 模型写下的内容，用于验证产物捕获与验收流程。".repeat(20)}`;
    log(`mock: step writes ${path}`);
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
                  function: {
                    name: "write_file",
                    arguments: JSON.stringify({ path, content }),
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
        MODEL_NAME: "mock-plan",
        API_BASE: `http://127.0.0.1:${MOCK_PORT}`,
        API_KEY: "mock",
        MODEL_PRICE_IN: "0",
        MODEL_PRICE_OUT: "0",
        PERMISSION_PROFILE: "open",
        BUDGET_USD: "0.5",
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

    const events: { name: string; payload: unknown }[] = [];
    client.on((name, payload) => events.push({ name, payload }));

    const conversation = (await client.call("conversations.open", {})) as { id: string };
    await client.call("chat.send", {
      conversationId: conversation.id,
      text: "先给我看计划：做一份 mock 简报",
    });

    const deadline = Date.now() + 20_000;
    interface PlanView {
      id: string;
      status: string;
      steps: { id: string; state: string; unmet?: string[] }[];
      requiresConfirmation: boolean;
      confirmedByUser: boolean;
    }
    let plan: PlanView | null = null;
    while (Date.now() < deadline) {
      plan = (await client.call("plans.latest", { conversationId: conversation.id })) as PlanView | null;
      if (plan !== null) break;
      await new Promise((r) => setTimeout(r, 200));
    }

    assert.ok(toolsSeen.includes("group_plan"), "the coordinator must be offered group_plan");
    assert.ok(plan !== null, "a plan must be created from a model tool call");
    assert.equal(plan.steps.length, 3, "the plan keeps all submitted steps");
    assert.equal(plan.status, "pending", "a new plan waits for the user");
    assert.equal(plan.requiresConfirmation, true, "cost/step count should require confirmation");
    assert.equal(plan.confirmedByUser, false, "the user has not confirmed anything");

    const messageEvent = events.find(
      (e) =>
        e.name === "message.created" &&
        (e.payload as { message?: { content?: { kind?: string } } }).message?.content?.kind ===
          "plan_card",
    );
    assert.ok(messageEvent, "the plan card must be pushed live, not only after reload");

    const doneEvent = events.find((e) => {
      if (e.name !== "chat.runState") return false;
      return (e.payload as { status?: string }).status === "done";
    });
    assert.ok(doneEvent, "the coordinator run must reach a terminal state");

    const page = (await client.call("conversations.messages", {
      conversationId: conversation.id,
      limit: 50,
    })) as { messages: { content: { kind: string } }[] };
    assert.ok(
      page.messages.some((m) => m.content.kind === "plan_card"),
      "the plan card is persisted as a message",
    );

    log(`plan ${plan.id}: ${plan.steps.length} steps, ${plan.status}`);

    await client.call("plans.resolve", { planId: plan.id, action: "start" });
    const runDeadline = Date.now() + 45_000;
    let finalPlan: PlanView = plan;
    while (Date.now() < runDeadline) {
      finalPlan = (await client.call("plans.get", { planId: plan.id })) as PlanView;
      if (["done", "blocked", "partial", "abandoned"].includes(finalPlan.status)) break;
      await new Promise((r) => setTimeout(r, 250));
    }
    log(
      `final steps: ${finalPlan.steps
        .map((s) => `${s.id}:${s.state}${s.unmet !== undefined ? ` (${s.unmet.join(",")})` : ""}`)
        .join(" ")}`,
    );
    assert.equal(finalPlan.status, "done", "the mock plan must run to completion");
    assert.ok(events.some(event => {
      if (event.name !== "plan.updated") return false;
      const updated = (event.payload as { plan: PlanView }).plan;
      return updated.id === plan.id && updated.status === "done";
    }), "the open plan card receives the final state without a reload");

    interface ArtifactView {
      id: string;
      path: string;
      kind: string;
      bytes: number;
      acceptedAt: number | null;
    }
    const artifacts = (await client.call("artifacts.list", {
      conversationId: conversation.id,
    })) as ArtifactView[];
    assert.equal(artifacts.length, 3, "one artifact per deliverable");
    const brief = artifacts.find((a) => a.path === "out/e2e-brief.md");
    assert.ok(brief, "the draft artifact is captured");

    const read = (await client.call("artifacts.read", { artifactId: brief.id })) as {
      text?: string;
      stale: boolean;
      truncated: boolean;
    };
    assert.equal(read.stale, false, "the captured hash matches the bytes on disk");
    assert.ok((read.text ?? "").includes("mock"), "the preview returns file text");

    const accepted = (await client.call("artifacts.accept", { artifactId: brief.id })) as ArtifactView;
    assert.notEqual(accepted.acceptedAt, null, "accepting an artifact stamps acceptedAt");

    assert.ok(
      events.some((e) => e.name === "artifacts.changed"),
      "artifact capture is pushed to open clients",
    );

    log(`artifacts: ${artifacts.map((a) => a.path).join(", ")}`);

    // A template job needs no model to be created, but it does need the model to run its steps.
    // The same mock closes that loop: release-notes writes three files under out/<job>/.
    const jobResult = (await client.call("jobs.create", {
      templateId: "release-notes",
      topic: "mock release",
    })) as {
      job: { id: string; conversationId: string; planId: string };
      plan: { id: string; status: string; steps: unknown[] };
    };
    assert.equal(jobResult.plan.steps.length, 3, "template job has three steps");
    await client.call("plans.resolve", { planId: jobResult.plan.id, action: "start" });
    const jobDeadline = Date.now() + 45_000;
    let jobView = (await client.call("jobs.get", { jobId: jobResult.job.id })) as {
      job: { status: string; acceptedAt: number | null };
      plan: { status: string } | null;
    } | null;
    while (Date.now() < jobDeadline) {
      jobView = (await client.call("jobs.get", { jobId: jobResult.job.id })) as typeof jobView;
      if (jobView?.plan !== null && ["done", "blocked", "partial"].includes(jobView?.plan?.status ?? "")) {
        break;
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    assert.equal(jobView?.plan?.status, "done", "the template job runs to completion");
    assert.equal(jobView?.job.status, "done", "job status is derived from its plan");

    const jobArtifacts = (await client.call("artifacts.list", {
      conversationId: jobResult.job.conversationId,
      planId: jobResult.job.planId,
    })) as { path: string }[];
    assert.equal(jobArtifacts.length, 3, "the job captured its three deliverables");
    assert.ok(jobArtifacts.every((artifact) => artifact.path.includes("out/")));

    const jobReceipt = (await client.call("jobs.receipt", {
      jobId: jobResult.job.id,
    })) as { html: string };
    assert.ok(jobReceipt.html.includes("交付凭证"));
    assert.ok(jobReceipt.html.includes("changes.md"), "the receipt lists the delivered file");
    assert.ok(jobReceipt.html.includes("模型用量"), "the receipt lists model usage");
    assert.ok(jobReceipt.html.includes("tokens"), "the receipt carries token counts");

    const acceptedJob = (await client.call("jobs.accept", {
      jobId: jobResult.job.id,
    })) as { acceptedAt: number | null };
    assert.notEqual(acceptedJob.acceptedAt, null, "a done job can be accepted");

    // Per-bot model override: the Writer's requests should carry its own model name while the
    // rest keep the global mock model.
    const bots = (await client.call("bots.list", {})) as {
      id: string;
      role: string;
      model: string;
    }[];
    const writer = bots.find((bot) => bot.role === "writer");
    assert.ok(writer, "seed has a writer");
    await client.call("bots.update", {
      botId: writer.id,
      model: "mock-writer-model",
    });
    const routed = (await client.call("jobs.create", {
      templateId: "release-notes",
      topic: "route model",
    })) as { job: { id: string }; plan: { id: string } };
    await client.call("plans.resolve", { planId: routed.plan.id, action: "start" });
    const routeDeadline = Date.now() + 30_000;
    let routedView = (await client.call("jobs.get", { jobId: routed.job.id })) as {
      plan: { status: string } | null;
    } | null;
    while (Date.now() < routeDeadline) {
      routedView = (await client.call("jobs.get", { jobId: routed.job.id })) as typeof routedView;
      if (routedView?.plan !== null && routedView?.plan?.status === "done") break;
      await new Promise((r) => setTimeout(r, 200));
    }
    assert.equal(routedView?.plan?.status, "done", "the routed job completes");
    assert.ok(modelsSeen.has("mock-writer-model"), "writer uses the bot model override");
    assert.ok(modelsSeen.has("mock-plan"), "other roles keep the global model");

    log(`job ${jobResult.job.id}: 3 steps done, ${jobArtifacts.length} artifacts, accepted`);
    log(`events: ${[...new Set(events.map((e) => e.name))].join(", ")}`);
    log("PASS");
    ws.close();
  } finally {
    peer?.dispose();
    child.kill();
    await new Promise<void>((ok) => mock.close(() => ok()));
    if (process.env["E2E_KEEP"] !== "1") {
      setTimeout(() => rmSync(DATA_DIR, { recursive: true, force: true }), 300);
    } else {
      log(`kept ${DATA_DIR}`);
    }
    const tail = serverLog.join("").split(/\r?\n/).slice(-8).join("\n");
    if (tail.trim() !== "") log(`server tail:\n${tail}`);
  }
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error(`[e2e-plan] FAIL ${(error as Error).message}`);
    process.exit(1);
  },
);
