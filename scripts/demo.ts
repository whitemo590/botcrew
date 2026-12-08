import { spawn } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { createPeer, Events, Methods, type Peer, type Port } from "@botcrew/protocol";

/**
 * End-to-end smoke: boots a real server, injects the demo plan and drives it to a terminal state.
 *
 * It asserts *structure*, never text: with a real model the wording is not reproducible, and this
 * script has to stay useful on a machine with no API key at all (steps then fail, the plan blocks,
 * and that is still a valid proof that dispatch, retries and the outbox worked).
 */

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PORT = Number(process.env["DEMO_PORT"] ?? 8801);
const DATA_DIR = join(ROOT, ".data", "demo-run");
const TIMEOUT_MS = Number(process.env["DEMO_TIMEOUT_MS"] ?? 120_000);

interface PlanView {
  id: string;
  status: string;
  steps: { id: string; state: string; attempt: number; unmet: string[] }[];
}

function log(line: string): void {
  console.log(`[demo] ${line}`);
}

async function waitForHealth(): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://localhost:${PORT}/health`);
      if (res.ok) return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error("server did not become healthy");
}

async function main(): Promise<void> {
  rmSync(DATA_DIR, { recursive: true, force: true });
  mkdirSync(DATA_DIR, { recursive: true });

  const child = spawn(
    process.execPath,
    ["--experimental-strip-types", "--no-warnings", "apps/server/src/main.ts"],
    {
      cwd: ROOT,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        PORT: String(PORT),
        DATA_DIR,
        DEV_PLAN_INJECT: "1",
        // No API key on purpose: the engine path must work without a model.
        API_KEY: process.env["DEMO_USE_MODEL"] === "1" ? (process.env["API_KEY"] ?? "") : "",
      },
    },
  );
  const serverLog: string[] = [];
  child.stdout?.on("data", (b: Buffer) => serverLog.push(String(b)));
  child.stderr?.on("data", (b: Buffer) => serverLog.push(String(b)));

  let peer: Peer | null = null;

  try {
    await waitForHealth();
    log("server healthy");

    const ws = new WebSocket(`ws://localhost:${PORT}/rpc`);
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

    const client = createPeer({ port, methods: Methods, events: Events, log: (l) => log(`peer ${l}`) });
    peer = client;

    const planUpdates: string[] = [];
    client.on((name, payload) => {
      if (name === "plan.updated") {
        const plan = (payload as { plan: PlanView }).plan;
        planUpdates.push(plan.status);
        log(`plan.updated → ${plan.status} (${plan.steps.map((s) => `${s.id}:${s.state}`).join(" ")})`);
      }
    });

    const conversation = (await client.call("conversations.open", {})) as { id: string };
    log(`conversation ${conversation.id}`);

    const plan = (await client.call("dev.injectPlan", {
      conversationId: conversation.id,
      reason: "demo",
    })) as PlanView;
    log(`plan ${plan.id}: ${plan.steps.length} steps, status ${plan.status}`);

    const started = (await client.call("plans.resolve", {
      planId: plan.id,
      action: "start",
    })) as PlanView;
    log(`started: ${started.status}`);

    const deadline = Date.now() + TIMEOUT_MS;
    let latest: PlanView | null = null;
    while (Date.now() < deadline) {
      latest = (await client.call("plans.latest", { conversationId: conversation.id })) as PlanView | null;
      if (latest !== null && ["done", "blocked", "partial", "abandoned"].includes(latest.status)) break;
      await new Promise((r) => setTimeout(r, 500));
    }

    if (latest === null) throw new Error("no plan found");
    log(`final status: ${latest.status}`);
    for (const step of latest.steps) {
      log(`  ${step.id.padEnd(10)} ${step.state.padEnd(9)} attempt=${step.attempt} ${step.unmet.join(",")}`);
    }

    const audit = (await client.call("audit.list", { limit: 20 })) as { items: { kind: string }[] };
    log(`audit entries: ${audit.items.length} (latest: ${audit.items[0]?.kind ?? "-"})`);

    // Structural assertions only.
    if (latest.status === "pending" || latest.status === "started") {
      throw new Error(`plan did not reach a terminal state: ${latest.status}`);
    }
    if (!planUpdates.some((s) => s === "started" || s === "blocked" || s === "done")) {
      throw new Error("no plan.updated event was observed");
    }
    if (audit.items.length === 0) {
      throw new Error("nothing was written to the audit log");
    }
    const anyAttempt = latest.steps.some((s) => s.attempt > 0 || s.state === "blocked" || s.state === "done");
    if (!anyAttempt) throw new Error("no step was ever dispatched");

    log("PASS");
    ws.close();
  } finally {
    peer?.dispose();
    child.kill();
    if (process.env["DEMO_KEEP"] !== "1") {
      setTimeout(() => rmSync(DATA_DIR, { recursive: true, force: true }), 500);
    } else {
      log(`kept ${DATA_DIR}`);
    }
    const tail = serverLog.join("").split(/\r?\n/).slice(-6).join("\n");
    if (tail.trim() !== "") log(`server tail:\n${tail}`);
  }
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error(`[demo] FAIL ${(error as Error).message}`);
    process.exit(1);
  },
);
