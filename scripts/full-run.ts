import WebSocket from "ws";
import { createPeer, Events, Methods, type Port } from "@botcrew/protocol";

/**
 * Full path with a real model: connect → check the model → inject the demo plan → start it →
 * auto-approve whatever asks → wait for a terminal state → print the timeline and the audit tail.
 *
 * The API key never appears here: the server reads it from its own environment.
 *
 *   node --experimental-strip-types scripts/full-run.ts
 */
const PORT = Number(process.env["PORT"] ?? 8787);
const DEADLINE_MS = Number(process.env["RUN_TIMEOUT_MS"] ?? 600_000);

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

function log(line: string): void {
  console.log(`[run] ${line}`);
}

const ws = new WebSocket(`ws://localhost:${PORT}/rpc`);
await new Promise<void>((ok, bad) => {
  ws.once("open", () => ok());
  ws.once("error", (e) => bad(e));
});

const port: Port = {
  send: (d) => ws.send(d),
  onMessage: (h) => {
    ws.on("message", (raw) => h(String(raw)));
    return () => {};
  },
  close: () => ws.close(),
  onClose: (h) => {
    ws.on("close", h);
    return () => {};
  },
};

const peer = createPeer({ port, methods: Methods, events: Events, log: (l) => log(`peer ${l}`) });

interface PlanView {
  id: string;
  status: string;
  spentUsd: number;
  steps: { id: string; title: string; state: string; attempt: number; unmet: string[] }[];
}

peer.on((name, payload) => {
  if (name === "chat.runState") {
    const data = payload as { runId: string; status: string };
    if (data.status === "done") log("run finished");
  }
});

const settings = (await peer.call("settings.get", {})) as {
  model: { provider: string; model: string; configured: boolean; hasApiKey: boolean };
};
log(`model ${settings.model.provider}/${settings.model.model} configured=${settings.model.configured}`);

const test = (await peer.call("settings.testModel", {})) as {
  ok: boolean;
  latencyMs: number;
  message: string;
};
log(`testModel ok=${test.ok} ${test.latencyMs}ms — ${test.message}`);
if (!test.ok) {
  peer.dispose();
  process.exit(2);
}

const conversation = (await peer.call("conversations.open", {})) as { id: string; title: string };
const plan = (await peer.call("dev.injectPlan", {
  conversationId: conversation.id,
  reason: "full-run",
})) as PlanView;
log(`plan ${plan.id}: ${plan.steps.length} steps`);

await peer.call("plans.resolve", { planId: plan.id, action: "start" });

const handled = new Set<string>();
let lastLine = "";
const deadline = Date.now() + DEADLINE_MS;
let final: PlanView | null = null;

while (Date.now() < deadline) {
  const pending = (await peer.call("approvals.list", { status: "pending" })) as {
    id: string;
    reasonCode: string;
    question: string;
    category: string;
  }[];
  for (const approval of pending) {
    if (handled.has(approval.id)) continue;
    handled.add(approval.id);
    log(`APPROVAL ${approval.reasonCode} · ${approval.category} · ${approval.question}`);
    await peer.call("approvals.resolve", { approvalId: approval.id, decision: "always" });
    log("  → allowed for always (grant written)");
  }

  const latest = (await peer.call("plans.latest", { conversationId: conversation.id })) as
    | PlanView
    | null;
  if (latest !== null) {
    final = latest;
    const line = latest.steps.map((s) => `${s.id}:${s.state}`).join(" ");
    if (line !== lastLine) {
      lastLine = line;
      log(`step  ${line}  (spent $${latest.spentUsd.toFixed(4)})`);
    }
    if (["done", "blocked", "partial", "abandoned"].includes(latest.status)) break;
  }
  await sleep(1500);
}

if (final === null) {
  log("FAIL no plan found");
  peer.dispose();
  process.exit(1);
}

log(`plan status: ${final.status} · spent $${final.spentUsd.toFixed(4)}`);
for (const step of final.steps) {
  const unmet = step.unmet.length > 0 ? `  unmet: ${step.unmet.join(" | ")}` : "";
  log(`  ${step.id.padEnd(9)} ${step.state.padEnd(9)} attempt=${step.attempt}${unmet}`);
}

const audit = (await peer.call("audit.list", { limit: 40 })) as {
  items: { kind: string; summary: string }[];
};
log(`audit: ${audit.items.length} recent entries`);
for (const item of audit.items.slice(0, 12)) log(`  ${item.kind.padEnd(20)} ${item.summary}`);

const messages = (await peer.call("conversations.messages", {
  conversationId: conversation.id,
  limit: 60,
})) as { messages: { role: string; content: { kind: string } }[] };
log(`messages: ${messages.messages.length}`);

peer.dispose();
process.exit(final.status === "done" || final.status === "partial" ? 0 : 1);
