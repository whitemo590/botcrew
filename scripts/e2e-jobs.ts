import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { createPeer, Events, Methods, type Peer, type Port } from "@botcrew/protocol";

/**
 * Jobs are the product's unit of work. This checks the path that needs no model at all:
 * template → plan card → job row → receipt, and that acceptance is refused before delivery.
 */

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PORT = 8820;
const DATA_DIR = join(ROOT, ".data", "e2e-jobs");
const WORKSPACE = join(DATA_DIR, "workspace");

function log(line: string): void {
  console.log(`[e2e-jobs] ${line}`);
}

async function waitHealth(): Promise<void> {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/health`);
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
        SHARE_SECRET: "e2e-share-secret",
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

    const templates = (await client.call("templates.list", {})) as {
      id: string;
      name: string;
      budgetUsd: number;
    }[];
    assert.ok(templates.length >= 3, "built-in templates are listed");
    const tech = templates.find((t) => t.id === "tech-brief");
    assert.ok(tech, "tech-brief template exists");

    const created = (await client.call("jobs.create", {
      templateId: "tech-brief",
      topic: "Node.js 内置 SQLite",
    })) as {
      job: { id: string; title: string; status: string; conversationId: string; planId: string };
      plan: { id: string; steps: { id: string; state: string }[]; status: string };
    };
    assert.equal(created.plan.steps.length, 5, "the template builds five steps");
    assert.equal(created.plan.status, "pending");
    assert.equal(created.job.status, "awaiting_confirmation");
    assert.ok(created.job.title.includes("Node.js 内置 SQLite"));

    const jobs = (await client.call("jobs.list", {})) as { id: string; status: string }[];
    assert.ok(jobs.some((job) => job.id === created.job.id), "the job appears in the list");

    const view = (await client.call("jobs.get", { jobId: created.job.id })) as {
      job: { planId: string };
      plan: { id: string } | null;
    };
    assert.equal(view.plan?.id, created.plan.id, "jobs.get carries the plan");

    const messages = (await client.call("conversations.messages", {
      conversationId: created.job.conversationId,
      limit: 50,
    })) as { messages: { content: { kind: string } }[] };
    assert.ok(
      messages.messages.some((message) => message.content.kind === "plan_card"),
      "the plan card is posted in the job conversation",
    );

    const receipt = (await client.call("jobs.receipt", {
      jobId: created.job.id,
    })) as { html: string; job: { id: string } };
    assert.ok(receipt.html.includes("交付凭证"), "the receipt carries its title");
    assert.ok(receipt.html.includes("Node.js 内置 SQLite"), "the receipt names the job");
    assert.ok(receipt.html.includes("sha256") || receipt.html.includes("没有捕获到交付物"));

    let refused = false;
    try {
      await client.call("jobs.accept", { jobId: created.job.id });
    } catch (error) {
      refused = true;
      assert.ok(
        String((error as Error).message).includes("job.not_done"),
        `unexpected acceptance error: ${String((error as Error).message)}`,
      );
    }
    assert.equal(refused, true, "a pending job cannot be accepted");

    const share = (await client.call("jobs.share", { jobId: created.job.id })) as {
      path: string;
    };
    assert.ok(share.path.startsWith(`/share/${created.job.id}?token=`));
    const shared = await fetch(`http://127.0.0.1:${PORT}${share.path}`);
    assert.equal(shared.status, 200, "a signed receipt link is readable");
    const sharedHtml = await shared.text();
    assert.ok(sharedHtml.includes("交付凭证"), "the shared page is the receipt");
    const tampered = await fetch(
      `http://127.0.0.1:${PORT}/share/${created.job.id}?token=bad`,
    );
    assert.equal(tampered.status, 404, "a tampered token is refused");

    log(`templates ${templates.length}, job ${created.job.id}, steps ${created.plan.steps.length}`);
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
    console.error(`[e2e-jobs] FAIL ${(error as Error).message}`);
    process.exit(1);
  },
);
