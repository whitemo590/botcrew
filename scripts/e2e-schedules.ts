import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { createPeer, Events, Methods, type Peer, type Port } from "@botcrew/protocol";

/**
 * Schedules are a small state machine: create → due/run → next time; pause/resume/delete.
 * This checks the API and the manual "run now" path without waiting for the 30s worker.
 */

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PORT = 8822;
const DATA_DIR = join(ROOT, ".data", "e2e-schedules");
const WORKSPACE = join(DATA_DIR, "workspace");

function log(line: string): void {
  console.log(`[e2e-schedules] ${line}`);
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

    await assert.rejects(
      client.call("schedules.create", {
        templateId: "missing",
        title: "x",
        topic: "x",
        frequency: "daily",
        hour: 9,
        minute: 0,
      }),
      /template\.not_found|not_found/i,
      "unknown template is refused",
    );

    const schedule = (await client.call("schedules.create", {
      templateId: "tech-brief",
      title: "每周技术简报",
      topic: "Node.js 内置 SQLite",
      frequency: "weekly",
      weekday: 1,
      hour: 9,
      minute: 30,
    })) as {
      id: string;
      enabled: boolean;
      nextRunAt: number;
      weekday: number | null;
    };
    assert.equal(schedule.enabled, true);
    assert.equal(schedule.weekday, 1);
    assert.ok(schedule.nextRunAt > Date.now(), "next run is in the future");

    const list = (await client.call("schedules.list", {})) as { id: string }[];
    assert.ok(list.some((item) => item.id === schedule.id));

    const run = (await client.call("schedules.runNow", { scheduleId: schedule.id })) as {
      job: { id: string; conversationId: string };
      plan: { id: string };
    };
    assert.ok(run.job.id.startsWith("job_"));
    const afterRun = (await client.call("schedules.list", {})) as {
      id: string;
      lastJobId: string | null;
      lastRunAt: number | null;
    }[];
    const row = afterRun.find((item) => item.id === schedule.id);
    assert.equal(row?.lastJobId, run.job.id, "manual run records the job");
    assert.equal(typeof row?.lastRunAt, "number");

    const paused = (await client.call("schedules.setEnabled", {
      scheduleId: schedule.id,
      enabled: false,
    })) as { enabled: boolean };
    assert.equal(paused.enabled, false);
    const resumed = (await client.call("schedules.setEnabled", {
      scheduleId: schedule.id,
      enabled: true,
    })) as { enabled: boolean };
    assert.equal(resumed.enabled, true);

    const deleted = (await client.call("schedules.delete", {
      scheduleId: schedule.id,
    })) as { removed: boolean };
    assert.equal(deleted.removed, true);
    const empty = (await client.call("schedules.list", {})) as { id: string }[];
    assert.equal(empty.length, 0);

    const project = await client.call("projects.create", {name:"Weekly",description:"",instructions:""}) as {id:string};
    const other = await client.call("projects.create", {name:"Other",description:"",instructions:""}) as {id:string};
    for (const p of [project,other]) {
      await client.call("jobs.create", {projectId:p.id,templateId:"tech-brief",topic:"sample",title:p.id===project.id?"include-me":"exclude-me"});
    }
    const weekly = await client.call("schedules.create", {
      projectId:project.id, templateId:"project-weekly", title:"Weekly", topic:"risks",
      frequency:"weekly",weekday:5,hour:17,minute:0,
    }) as {id:string;projectId:string};
    assert.equal(weekly.projectId,project.id);
    const report=await client.call("schedules.runNow",{scheduleId:weekly.id}) as {job:{projectId:string};plan:unknown};
    assert.equal(report.job.projectId,project.id);
    assert.match(JSON.stringify(report.plan),/include-me/);
    assert.match(JSON.stringify(report.plan),/首次整理/);
    assert.doesNotMatch(JSON.stringify(report.plan),/最多10条|未收录|上次采纳周报记录的状态/);
    assert.doesNotMatch(JSON.stringify(report.plan),/exclude-me/);
    await client.call("schedules.delete",{scheduleId:weekly.id});
    log(`schedule ${schedule.id}: created, ran ${run.job.id}, paused/resumed, deleted`);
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
    console.error(`[e2e-schedules] FAIL ${(error as Error).message}`);
    process.exit(1);
  },
);
