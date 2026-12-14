import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { createPeer, Events, Methods, type Peer, type Port } from "@botcrew/protocol";

/**
 * Skills are just markdown in workspace/skills, but they need to be discoverable by both the
 * model (skill_list/skill_read) and the human (right-panel "技能"). This checks the shared list
 * and content paths without a model.
 */

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PORT = 8832;
const BASE = `http://127.0.0.1:${PORT}`;
const DATA_DIR = join(ROOT, ".data", "e2e-skills");
const WORKSPACE = join(DATA_DIR, "workspace");
const TOKEN = "e2e-skills-token";

function log(line: string): void {
  console.log(`[e2e-skills] ${line}`);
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

async function main(): Promise<void> {
  rmSync(DATA_DIR, { recursive: true, force: true });
  mkdirSync(join(WORKSPACE, "skills"), { recursive: true });
  writeFileSync(
    join(WORKSPACE, "skills", "demo-skill.md"),
    "# Demo 技能\n\n这是给模型看的技能说明。\n",
    "utf8",
  );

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
        AUTH_TOKEN: TOKEN,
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
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/rpc?token=${TOKEN}`);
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

    const skills = (await client.call("skills.list", {})) as {
      name: string;
      title: string;
      bytes: number;
    }[];
    assert.equal(skills.length, 1);
    assert.equal(skills[0]?.name, "demo-skill");
    assert.equal(skills[0]?.title, "Demo 技能");
    assert.ok((skills[0]?.bytes ?? 0) > 0);

    const content = (await client.call("skills.read", { name: "demo-skill" })) as {
      text: string;
      truncated: boolean;
    };
    assert.ok(content.text.includes("技能说明"));
    assert.equal(content.truncated, false);

    let missing = false;
    try {
      await client.call("skills.read", { name: "missing" });
    } catch {
      missing = true;
    }
    assert.equal(missing, true, "unknown skill is refused");

    const api = await fetch(`${BASE}/api/skills`, {
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    assert.equal(api.status, 200);
    const body = (await api.json()) as { skills: { name: string }[] };
    assert.equal(body.skills[0]?.name, "demo-skill");

    const one = await fetch(`${BASE}/api/skills/demo-skill`, {
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    assert.equal(one.status, 200);
    assert.ok(((await one.json()) as { text: string }).text.includes("技能说明"));

    log("list/read via RPC and HTTP; missing skill refused");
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
    console.error(`[e2e-skills] FAIL ${(error as Error).message}`);
    process.exit(1);
  },
);
