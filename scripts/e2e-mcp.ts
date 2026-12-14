import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { createPeer, Events, Methods, type Peer, type Port } from "@botcrew/protocol";

/**
 * MCP server configuration is a capability: it spawns a process, so the add/remove/list path and
 * the "unknown server" error need to be locked down even before a real MCP handshake.
 */

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PORT = 8834;
const BASE = `http://127.0.0.1:${PORT}`;
const DATA_DIR = join(ROOT, ".data", "e2e-mcp");
const WORKSPACE = join(DATA_DIR, "workspace");

function log(line: string): void {
  console.log(`[e2e-mcp] ${line}`);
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

    const fixture = join(ROOT, "scripts", "fixtures", "mcp-echo.ts");
    const added = (await client.call("mcp.servers.add", {
      name: "echo",
      command: process.execPath,
      args: ["--experimental-strip-types", "--no-warnings", fixture],
      readOnlyTools: ["echo"],
    })) as { id: string };
    assert.ok(added.id.startsWith("mcp_"));

    const list = (await client.call("mcp.servers.list", {})) as {
      id: string;
      name: string;
      command: string;
      args: string[];
    }[];
    assert.equal(list.length, 1);
    assert.equal(list[0]?.name, "echo");
    assert.deepEqual(list[0]?.args, [
      "--experimental-strip-types",
      "--no-warnings",
      fixture,
    ]);

    const tools = (await client.call("mcp.tools.list", {
      serverId: added.id,
    })) as { name: string; description?: string }[];
    assert.equal(tools.length, 1);
    assert.equal(tools[0]?.name, "echo");
    assert.match(tools[0]?.description ?? "", /Echo/);

    let unknown = false;
    try {
      await client.call("mcp.tools.list", { serverId: "mcp_doesnotexist" });
    } catch (error) {
      unknown = true;
      assert.match(String((error as Error).message), /mcp|invalid_params/);
    }
    assert.equal(unknown, true, "unknown MCP server is refused before spawning");

    const api = await fetch(`${BASE}/api/mcp/servers`);
    assert.equal(api.status, 200);
    const body = (await api.json()) as { servers: { id: string }[] };
    assert.equal(body.servers[0]?.id, added.id);

    const removed = (await client.call("mcp.servers.remove", { id: added.id })) as {
      removed: boolean;
    };
    assert.equal(removed.removed, true);
    const empty = (await client.call("mcp.servers.list", {})) as { id: string }[];
    assert.equal(empty.length, 0);

    log("add/list/remove + unknown-server refusal + API list");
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
    console.error(`[e2e-mcp] FAIL ${(error as Error).message}`);
    process.exit(1);
  },
);
