import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { createPeer, Events, Methods, type Peer, type Port } from "@botcrew/protocol";

/**
 * Memory 2.0 + Projects end-to-end:
 * - project instructions and project memory enter the prompt;
 * - project KB is searched;
 * - expired memory is not injected;
 * - memory can be added, edited and forgotten;
 * - archived projects cannot accept new jobs.
 */

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const MOCK_PORT = 8815;
const APP_PORT = 8845;
const DATA_DIR = join(ROOT, ".data", "e2e-memory-projects");
const WORKSPACE = join(DATA_DIR, "workspace");
const capturedPrompts: string[] = [];

function log(line: string): void {
  console.log(`[e2e-memory-projects] ${line}`);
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
    capturedPrompts.push(
      (body.messages ?? [])
        .filter((m) => m.role === "system" || m.role === "user")
        .map((m) => String(m.content ?? ""))
        .join("\n"),
    );
    const toolMessages = (body.messages ?? []).filter((m) => m.role === "tool").length;
    res.writeHead(200, { "content-type": "text/event-stream" });

    if (toolMessages >= 1) {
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
      const prompt = (body.messages ?? []).map((m) => String(m.content ?? "")).join("\n");
      const path = /out\/[a-z0-9]+\/result\.md/.exec(prompt)?.[0] ?? "out/project/result.md";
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
                      arguments: JSON.stringify({ path, content: "# result\n\n项目结果。" }),
                    },
                  },
                ],
              },
              finish_reason: "tool_calls",
            },
          ],
        }),
      );
    }
    res.write(sse({ choices: [], usage: { prompt_tokens: 100, completion_tokens: 20 } }));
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
        MODEL_NAME: "mock-memory",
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

    const project = (await client.call("projects.create", {
      name: "项目空间",
      description: "memory/project e2e",
      instructions: "项目约定：所有输出使用 PROJECT_KB_MARKER 风格。",
    })) as { id: string; name: string };
    mkdirSync(join(WORKSPACE, "projects", project.id, "kb"), { recursive: true });
    writeFileSync(
      join(WORKSPACE, "projects", project.id, "kb", "notes.md"),
      "项目背景：PROJECT_KB_MARKER 是项目知识库标记。\n",
      "utf8",
    );

    const added = (await client.call("memory.add", {
      scope: "project",
      ownerId: project.id,
      text: "项目记忆标记：正式语气。",
      layer: "resident",
      expiresAt: null,
    })) as { id: string; expiresAt: number | null };
    assert.equal(added.expiresAt, null);

    const expired = (await client.call("memory.add", {
      scope: "project",
      ownerId: project.id,
      text: "过期标记：不应该被注入。",
      layer: "resident",
      expiresAt: Date.now() - 1_000,
    })) as { id: string };

    const edited = (await client.call("memory.update", {
      id: added.id,
      text: "项目记忆标记：正式、简洁。",
      expiresAt: Date.now() + 7 * 86_400_000,
    })) as { text: string; expiresAt: number | null };
    assert.ok(edited.text.includes("简洁"));
    assert.ok(edited.expiresAt !== null);

    const list = (await client.call("memory.list", {
      scope: "project",
      ownerId: project.id,
    })) as { id: string }[];
    assert.equal(list.length, 2);

    const imported = (await client.call("templates.import", {
      name: "项目测试模板",
      description: "单步项目测试",
      topicLabel: "主题",
      defaultTitle: "项目测试",
      budgetUsd: 0.05,
      steps: [
        {
          id: "write",
          title: "写",
          owner: { role: "builder" },
          task: "读取项目背景，写入 {{dir}}/result.md",
          dependsOn: [],
          inputs: [],
          deliverables: [{ id: "doc", path: "{{dir}}/result.md", kind: "md" }],
          acceptance: [{ id: "a1", check: "file_exists", target: "doc" }],
          maxFixRounds: 1,
        },
      ],
    })) as { id: string };

    const job = (await client.call("jobs.create", {
      templateId: imported.id,
      topic: "项目任务",
      projectId: project.id,
    })) as {
      job: { id: string; conversationId: string; projectId: string };
      plan: { id: string; steps: { task: string }[] };
    };
    assert.equal(job.job.projectId, project.id);
    assert.ok(!job.plan.steps[0]?.task.includes("项目约定"));

    await client.call("plans.resolve", { planId: job.plan.id, action: "start" });

    const deadline = Date.now() + 20_000;
    let view: { job: { status: string } } | null = null;
    while (Date.now() < deadline) {
      view = (await client.call("jobs.get", { jobId: job.job.id })) as {
        job: { status: string };
      } | null;
      if (view !== null && ["done", "blocked", "partial"].includes(view.job.status)) {
        break;
      }
      await new Promise((r) => setTimeout(r, 200));
    }
    assert.equal(view?.job.status, "done");

    const notifications = (await client.call("notifications.list", {
      limit: 20,
      unreadOnly: false,
    })) as { id: string; kind: string; readAt: number | null }[];
    const doneNotification = notifications.find((item) => item.kind === "job.done");
    assert.ok(doneNotification !== undefined, "job completion notification exists");
    const read = (await client.call("notifications.markRead", {
      id: doneNotification.id,
    })) as { readAt: number | null };
    assert.ok(read.readAt !== null);
    await client.call("notifications.markAllRead", {});

    const artifactRead = (await client.call("artifacts.read", {
      artifactId: (
        (await client.call("artifacts.list", {
          conversationId: job.job.conversationId,
        })) as { id: string }[]
      )[0]!.id,
    })) as { artifact: { id: string; path: string }; text: string };
    const written = (await client.call("artifacts.write", {
      artifactId: artifactRead.artifact.id,
      content: "# edited\n\nMemory/Project artifact edit.",
    })) as { artifact: { id: string; path: string }; text: string };
    assert.notEqual(written.artifact.id, artifactRead.artifact.id);
    assert.equal(written.artifact.path, artifactRead.artifact.path);
    assert.ok(written.text.includes("artifact edit"));
    const old = (await client.call("artifacts.read", {
      artifactId: artifactRead.artifact.id,
    })) as { text: string };
    assert.ok(old.text.includes("项目结果"));

    const prompt = capturedPrompts.join("\n");
    assert.ok(prompt.includes("项目约定"), "project instructions reached the prompt");
    assert.ok(prompt.includes("项目记忆标记"), "project memory reached the prompt");
    assert.ok(prompt.includes("PROJECT_KB_MARKER"), "project KB reached the prompt");
    assert.ok(!prompt.includes("过期标记"), "expired memory was not injected");

    await client.call("memory.forget", { id: expired.id });
    const afterForget = (await client.call("memory.list", {
      scope: "project",
      ownerId: project.id,
    })) as { id: string }[];
    assert.equal(afterForget.length, 1);

    await client.call("projects.update", { projectId: project.id, archived: true });
    let archivedRejected = false;
    try {
      await client.call("jobs.create", {
        templateId: imported.id,
        topic: "归档项目",
        projectId: project.id,
      });
    } catch {
      archivedRejected = true;
    }
    assert.equal(archivedRejected, true);

    log("project instructions + memory + KB injected; expired hidden; edit/forget/archive passed");
    log("PASS");
    ws.close();
  } finally {
    peer?.dispose();
    child.kill();
    await new Promise<void>((ok) => mock.close(() => ok()));
    if (process.env["E2E_KEEP"] !== "1") {
      setTimeout(() => rmSync(DATA_DIR, { recursive: true, force: true }), 300);
    }
    const tail = serverLog.join("").split(/\r?\n/).slice(-30).join("\n");
    if (tail.trim() !== "") log(`server tail:\n${tail}`);
  }
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error(`[e2e-memory-projects] FAIL ${(error as Error).message}`);
    process.exit(1);
  },
);
