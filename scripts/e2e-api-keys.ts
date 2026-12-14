import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * API keys are tenant credentials: a key sees only its own jobs, gets its own usage/limit, and
 * cannot manage keys. The admin token still sees everything.
 */

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PORT = 8838;
const BASE = `http://127.0.0.1:${PORT}`;
const ADMIN = "e2e-admin-token";
const DATA_DIR = join(ROOT, ".data", "e2e-api-keys");
const WORKSPACE = join(DATA_DIR, "workspace");

function log(line: string): void {
  console.log(`[e2e-api-keys] ${line}`);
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

async function api(
  path: string,
  token: string | null,
  options: { method?: string; body?: unknown } = {},
): Promise<{ status: number; body: unknown }> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token !== null) headers["authorization"] = `Bearer ${token}`;
  const res = await fetch(`${BASE}${path}`, {
    method: options.method ?? "GET",
    headers,
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  });
  const text = await res.text();
  let body: unknown = null;
  try {
    body = JSON.parse(text) as unknown;
  } catch {
    // plain text
  }
  return { status: res.status, body };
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
        AUTH_TOKEN: ADMIN,
        DEV_PLAN_INJECT: "0",
        SEED_DEMO_PLAN: "0",
        PERMISSION_PROFILE: "open",
      },
    },
  );
  const serverLog: string[] = [];
  child.stdout?.on("data", (b: Buffer) => serverLog.push(String(b)));
  child.stderr?.on("data", (b: Buffer) => serverLog.push(String(b)));

  try {
    await waitHealth();

    const created = await api("/api/keys", ADMIN, {
      method: "POST",
      body: { name: "ci", dailyBudgetUsd: 0.5 },
    });
    assert.equal(created.status, 201);
    const keyCreated = created.body as {
      key: { id: string; prefix: string; dailyBudgetUsd: number };
      secret: string;
    };
    assert.equal(keyCreated.key.dailyBudgetUsd, 0.5);
    assert.equal(keyCreated.secret.startsWith(keyCreated.key.prefix), true);

    const templates = await api("/api/templates", keyCreated.secret);
    assert.equal(templates.status, 200);

    const before = await api("/api/jobs", keyCreated.secret);
    assert.equal((before.body as { jobs: unknown[] }).jobs.length, 0);

    const jobCreated = await api("/api/jobs", keyCreated.secret, {
      method: "POST",
      body: { templateId: "release-notes", topic: "key tenant" },
    });
    assert.equal(jobCreated.status, 201);
    const keyJobId = (jobCreated.body as { job: { id: string; apiKeyId: string } }).job.apiKeyId;
    assert.equal(keyJobId, keyCreated.key.id);

    const keyJobs = await api("/api/jobs", keyCreated.secret);
    assert.equal((keyJobs.body as { jobs: unknown[] }).jobs.length, 1);

    const adminJob = await api("/api/jobs", ADMIN, {
      method: "POST",
      body: { templateId: "release-notes", topic: "admin tenant" },
    });
    assert.equal(adminJob.status, 201);
    const adminJobId = (adminJob.body as { job: { id: string } }).job.id;

    const crossRead = await api(`/api/jobs/${adminJobId}`, keyCreated.secret);
    assert.equal(crossRead.status, 404, "a key cannot read another tenant's job");
    const adminRead = await api(`/api/jobs/${adminJobId}`, ADMIN);
    assert.equal(adminRead.status, 200);

    const usage = await api("/api/usage", keyCreated.secret);
    assert.equal((usage.body as { limitUsd: number }).limitUsd, 0.5);
    assert.equal((usage.body as { spentUsd: number }).spentUsd, 0);
    const csv = await fetch(`${BASE}/api/usage.csv`, {
      headers: { authorization: `Bearer ${keyCreated.secret}` },
    });
    assert.equal(csv.status, 200);
    assert.match(await csv.text(), /^created_at,plan_id/);

    const keyList = await api("/api/keys", keyCreated.secret);
    assert.equal(keyList.status, 403);
    const adminList = await api("/api/keys", ADMIN);
    assert.equal((adminList.body as { keys: unknown[] }).keys.length, 1);
    assert.equal(
      (adminList.body as { keys: { secret?: string }[] }).keys[0]?.secret,
      undefined,
    );

    const revoke = await api(`/api/keys/${keyCreated.key.id}`, ADMIN, { method: "DELETE" });
    assert.equal(revoke.status, 200);
    const afterRevoke = await api("/api/jobs", keyCreated.secret);
    assert.equal(afterRevoke.status, 401);

    log(`key ${keyCreated.key.prefix}… isolated; admin sees both; revoke 401`);
    log("PASS");
  } finally {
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
    console.error(`[e2e-api-keys] FAIL ${(error as Error).message}`);
    process.exit(1);
  },
);
