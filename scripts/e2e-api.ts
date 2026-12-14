import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The HTTP API is a thin transport over the same App methods as the WebSocket RPC. This checks
 * auth, the job lifecycle, errors, and the schedule endpoints without a browser.
 */

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PORT = 8828;
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = "e2e-api-token";
const DATA_DIR = join(ROOT, ".data", "e2e-api");
const WORKSPACE = join(DATA_DIR, "workspace");

function log(line: string): void {
  console.log(`[e2e-api] ${line}`);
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
  options: { method?: string; body?: unknown; token?: string | null } = {},
): Promise<{ status: number; body: unknown; text: string }> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (options.token !== null) headers["authorization"] = `Bearer ${options.token ?? TOKEN}`;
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
    // receipt HTML / plain text
  }
  return { status: res.status, body, text };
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
        AUTH_TOKEN: TOKEN,
        ALLOWED_ORIGINS: "http://localhost:5174",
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

    const preflight = await fetch(`${BASE}/api/jobs`, {
      method: "OPTIONS",
      headers: {
        origin: "http://localhost:5174",
        "access-control-request-method": "POST",
      },
    });
    assert.equal(preflight.status, 204);
    assert.equal(
      preflight.headers.get("access-control-allow-origin"),
      "http://localhost:5174",
    );
    const blockedPreflight = await fetch(`${BASE}/api/jobs`, {
      method: "OPTIONS",
      headers: { origin: "https://evil.example" },
    });
    assert.equal(blockedPreflight.headers.get("access-control-allow-origin"), null);

    const noAuth = await api("/api/templates", { token: null });
    assert.equal(noAuth.status, 401, "missing token is rejected");

    const badToken = await api("/api/templates", { token: "wrong" });
    assert.equal(badToken.status, 401, "wrong token is rejected");

    const templates = await api("/api/templates");
    assert.equal(templates.status, 200);
    const templateList = (templates.body as { templates: { id: string }[] }).templates;
    assert.ok(templateList.some((template) => template.id === "tech-brief"));

    const invalid = await api("/api/jobs", {
      method: "POST",
      body: { templateId: "tech-brief" },
    });
    assert.equal(invalid.status, 400, "invalid body is refused");

    const usage = await api("/api/usage");
    assert.equal(usage.status, 200);
    assert.equal(typeof (usage.body as { spentUsd: number }).spentUsd, "number");

    const csv = await fetch(`${BASE}/api/usage.csv`, {
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    assert.equal(csv.status, 200);
    assert.ok(csv.headers.get("content-type")?.includes("text/csv"));
    assert.match(await csv.text(), /^created_at,plan_id,step_id/);
    for (const path of ["/api/webhooks", "/api/webhooks/dead", "/api/usage/invoice"]) {
      assert.equal((await api(path)).status, 404, `retired route: ${path}`);
    }

    const project = await api("/api/projects", {
      method: "POST",
      body: {
        name: "e2e 项目",
        description: "api project",
        instructions: "项目约定：使用中文。",
      },
    });
    assert.equal(project.status, 201);
    const projectId = (project.body as { id: string }).id;

    const created = await api("/api/jobs", {
      method: "POST",
      body: {
        templateId: "tech-brief",
        topic: "Node.js 内置 SQLite",
        projectId,
      },
    });
    assert.equal(created.status, 201);
    const createdBody = created.body as {
      job: { id: string; conversationId: string; projectId: string | null };
      plan: { id: string; steps: unknown[] };
    };
    assert.equal(createdBody.plan.steps.length, 5);
    assert.equal(createdBody.job.projectId, projectId);

    const projectJobs = await api(`/api/jobs?projectId=${encodeURIComponent(projectId)}`);
    assert.equal(projectJobs.status, 200);
    assert.ok(
      (projectJobs.body as { jobs: { id: string }[] }).jobs.some(
        (job) => job.id === createdBody.job.id,
      ),
    );

    const fetched = await api(`/api/jobs/${createdBody.job.id}`);
    assert.equal(fetched.status, 200);
    assert.equal(
      (fetched.body as { job: { id: string } }).job.id,
      createdBody.job.id,
    );

    const listed = await api("/api/jobs");
    assert.equal(listed.status, 200);
    assert.ok(
      (listed.body as { jobs: { id: string }[] }).jobs.some(
        (job) => job.id === createdBody.job.id,
      ),
    );

    const second = await api("/api/jobs", {
      method: "POST",
      body: { templateId: "release-notes", topic: "second" },
    });
    assert.equal(second.status, 201);
    const pageOne = await api("/api/jobs?limit=1&offset=0");
    const pageTwo = await api("/api/jobs?limit=1&offset=1");
    assert.equal((pageOne.body as { jobs: unknown[] }).jobs.length, 1);
    assert.equal((pageTwo.body as { jobs: unknown[] }).jobs.length, 1);
    assert.notEqual(
      (pageOne.body as { jobs: { id: string }[] }).jobs[0]?.id,
      (pageTwo.body as { jobs: { id: string }[] }).jobs[0]?.id,
    );
    assert.ok((pageOne.body as { total: number }).total >= 2);
    const badPage = await api("/api/jobs?limit=0");
    assert.equal(badPage.status, 400);

    const receipt = await api(`/api/jobs/${createdBody.job.id}/receipt`);
    assert.equal(receipt.status, 200);
    assert.ok((receipt.body as { html: string }).html.includes("交付凭证"));

    const earlyAccept = await api(`/api/jobs/${createdBody.job.id}/accept`, {
      method: "POST",
    });
    assert.equal(earlyAccept.status, 409, "a pending job cannot be accepted");

    const schedules = await api("/api/schedules");
    assert.equal(schedules.status, 200);

    const projectList = await api("/api/projects");
    assert.equal(projectList.status, 200);
    assert.ok((projectList.body as { projects: unknown[] }).projects.length >= 1);

    const notifications = await api("/api/notifications");
    assert.equal(notifications.status, 200);
    assert.ok(Array.isArray((notifications.body as { notifications: unknown[] }).notifications));

    const schedule = await api("/api/schedules", {
      method: "POST",
      body: {
        templateId: "release-notes",
        title: "API 定时发布说明",
        topic: "0.2.0",
        frequency: "weekly",
        weekday: 5,
        hour: 18,
        minute: 0,
      },
    });
    assert.equal(schedule.status, 201);
    const scheduleId = (schedule.body as { id: string }).id;
    assert.ok(scheduleId.startsWith("sch_"));

    const run = await api(`/api/schedules/${scheduleId}/run`, { method: "POST" });
    assert.equal(run.status, 202);
    const runJobId = (run.body as { job: { id: string } }).job.id;
    assert.ok(runJobId.startsWith("job_"));

    const paused = await api(`/api/schedules/${scheduleId}/enabled`, {
      method: "POST",
      body: { enabled: false },
    });
    assert.equal(paused.status, 200);
    assert.equal((paused.body as { enabled: boolean }).enabled, false);

    const missing = await api("/api/jobs/job_doesnotexist");
    assert.equal(missing.status, 404);

    log(
      `templates ${templateList.length}, job ${createdBody.job.id}, schedule ${scheduleId}, run ${runJobId}`,
    );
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
    console.error(`[e2e-api] FAIL ${(error as Error).message}`);
    process.exit(1);
  },
);
