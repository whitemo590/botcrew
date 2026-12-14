import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { createPeer, Events, Methods, type Peer, type Port } from "@botcrew/protocol";

/**
 * A shared template is validated JSON, not code. Import → export → create a job proves the
 * {{topic}} / {{dir}} materialization and that a bad owner role is rejected before storage.
 */

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PORT = 8839;
const BASE = `http://127.0.0.1:${PORT}`;
const DATA_DIR = join(ROOT, ".data", "e2e-templates");
const WORKSPACE = join(DATA_DIR, "workspace");

function log(line: string): void {
  console.log(`[e2e-templates] ${line}`);
}

async function waitHealth(): Promise<void> {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${BASE}/health`);
      if (res.ok) return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error("server did not become healthy");
}

const TEMPLATE = {
  name: "导入周报",
  description: "收集要点并写周报",
  topicLabel: "主题",
  defaultTitle: "导入周报",
  budgetUsd: 0.05,
  steps: [
    {
      id: "collect",
      title: "收集",
      owner: { role: "researcher" },
      task: "收集 {{topic}} 的要点，写入 {{dir}}/notes.md",
      dependsOn: [],
      inputs: [],
      deliverables: [{ id: "notes", path: "{{dir}}/notes.md", kind: "md" }],
      acceptance: [{ id: "a1", check: "file_exists", target: "notes" }],
      maxFixRounds: 1,
    },
  ],
};

async function main(): Promise<void> {
  rmSync(DATA_DIR, { recursive: true, force: true });
  mkdirSync(WORKSPACE, { recursive: true });

  const child = spawn(
    process.execPath,
    ["--experimental-strip-types", "--no-warnings", "apps/server/src/main.ts"],
    {
      cwd: ROOT,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        PORT: String(PORT),
        HOST: "127.0.0.1",
        DATA_DIR,
        WORKSPACE,
        DEV_PLAN_INJECT: "0",
        SEED_DEMO_PLAN: "0",
        PERMISSION_PROFILE: "open",
      },
    },
  );
  const serverLog: string[] = [];
  child.stdout?.on("data", (b: Buffer) => serverLog.push(String(b)));
  child.stderr?.on("data", (b: Buffer) => serverLog.push(String(b)));

  let peer: Peer | null = null;
  try {
    await waitHealth();
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/rpc`);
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

    const imported = (await client.call("templates.import", TEMPLATE)) as {
      id: string;
      source: string;
    };
    assert.equal(imported.source, "custom");
    assert.match(imported.id, /^custom-/);

    const list = (await client.call("templates.list", {})) as {
      id: string;
      source: string;
    }[];
    assert.ok(list.some((template) => template.id === imported.id));

    const exported = (await client.call("templates.export", {
      templateId: imported.id,
    })) as { steps: { task: string; deliverables: { path: string }[] }[] };
    assert.ok(exported.steps[0]?.task.includes("{{topic}}"));
    assert.ok(exported.steps[0]?.deliverables[0]?.path.includes("{{dir}}"));

    const job = (await client.call("jobs.create", {
      templateId: imported.id,
      topic: "季度总结",
    })) as { plan: { steps: { task: string; deliverables: { path: string }[] }[] } };
    assert.ok(job.plan.steps[0]?.task.includes("季度总结"));
    assert.ok(!job.plan.steps[0]?.task.includes("{{topic}}"));
    assert.match(job.plan.steps[0]?.deliverables[0]?.path ?? "", /^out\/[a-z0-9]+\/notes\.md$/);

    let badRejected = false;
    try {
      await client.call("templates.import", {
        ...TEMPLATE,
        name: "bad role",
        steps: [
          {
            ...TEMPLATE.steps[0],
            id: "bad",
            owner: { role: "astronaut" },
            deliverables: [{ id: "notes", path: "{{dir}}/bad.md", kind: "md" }],
          },
        ],
      });
    } catch {
      badRejected = true;
    }
    assert.equal(badRejected, true, "invalid owner role is rejected");

    const api = await fetch(`${BASE}/api/templates/${imported.id}/export`);
    assert.equal(api.status, 200);
    assert.ok(((await api.json()) as { steps: unknown[] }).steps.length === 1);

    const removed = (await client.call("templates.delete", {
      templateId: imported.id,
    })) as { removed: boolean };
    assert.equal(removed.removed, true);
    let builtinLocked = false;
    try {
      await client.call("templates.delete", { templateId: "tech-brief" });
    } catch {
      builtinLocked = true;
    }
    assert.equal(builtinLocked, true, "built-in templates cannot be deleted");

    log(`imported ${imported.id}, exported, materialized, bad role rejected, deleted`);
    log("PASS");
    ws.close();
  } finally {
    peer?.dispose();
    child.kill();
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
    console.error(`[e2e-templates] FAIL ${(error as Error).message}`);
    process.exit(1);
  },
);
