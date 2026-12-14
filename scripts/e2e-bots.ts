import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { createPeer, Events, Methods, type Peer, type Port } from "@botcrew/protocol";

/**
 * The crew must be editable without breaking history: create, rename, change role/model/norms,
 * archive and restore; the last coordinator cannot be archived or demoted.
 */

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PORT = 8824;
const DATA_DIR = join(ROOT, ".data", "e2e-bots");
const WORKSPACE = join(DATA_DIR, "workspace");

function log(line: string): void {
  console.log(`[e2e-bots] ${line}`);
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

    interface BotView {
      id: string;
      name: string;
      role: string;
      model: string;
      norms: string;
      archived: boolean;
    }

    const initial = (await client.call("bots.list", {})) as BotView[];
    assert.equal(initial.length, 6, "seed crew is six bots");
    assert.ok(initial.every((bot) => bot.archived === false));

    const created = (await client.call("bots.create", {
      name: "Researcher Two",
      role: "researcher",
      model: "deepseek-chat",
      norms: "只做只读调研。",
    })) as BotView;
    assert.equal(created.name, "Researcher Two");
    assert.equal(created.role, "researcher");

    let duplicate = false;
    try {
      await client.call("bots.create", {
        name: "researcher two",
        role: "writer",
      });
    } catch (error) {
      duplicate = true;
      assert.match(String((error as Error).message), /name_taken/);
    }
    assert.equal(duplicate, true, "names are unique case-insensitively");

    const updated = (await client.call("bots.update", {
      botId: created.id,
      name: "Researcher Prime",
      role: "researcher",
      model: "gpt-4o-mini",
      norms: "只读、必须带来源。",
    })) as BotView;
    assert.equal(updated.name, "Researcher Prime");
    assert.equal(updated.model, "gpt-4o-mini");

    const archived = (await client.call("bots.archive", {
      botId: created.id,
      archived: true,
    })) as BotView;
    assert.equal(archived.archived, true);
    const restored = (await client.call("bots.archive", {
      botId: created.id,
      archived: false,
    })) as BotView;
    assert.equal(restored.archived, false);

    const coordinator = initial.find((bot) => bot.role === "coordinator");
    assert.ok(coordinator, "seed has a coordinator");
    let lastCoordinator = false;
    try {
      await client.call("bots.archive", { botId: coordinator.id, archived: true });
    } catch (error) {
      lastCoordinator = true;
      assert.match(String((error as Error).message), /last_coordinator/);
    }
    assert.equal(lastCoordinator, true, "the last coordinator cannot be archived");

    const listed = (await client.call("bots.list", {})) as BotView[];
    assert.equal(listed.length, 7);
    assert.ok(listed.some((bot) => bot.id === created.id && bot.name === "Researcher Prime"));

    log(`bots ${initial.length} → ${listed.length}; create/update/archive/restore passed`);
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
    console.error(`[e2e-bots] FAIL ${(error as Error).message}`);
    process.exit(1);
  },
);
