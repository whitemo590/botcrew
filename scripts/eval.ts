import { DatabaseSync } from "node:sqlite";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { createPeer, Events, Methods, type Peer, type Port } from "@botcrew/protocol";

/**
 * A repeatable eval baseline for the delivery engine. It uses a deterministic mock model, so it
 * measures orchestration/acceptance/capture, not real-model quality; the point is to fail CI when
 * a template stops reaching "done" or stops capturing its deliverables.
 *
 * Run: `npm run eval`
 * Output: `.data/eval/<timestamp>.jsonl` (one row per template) + a summary line.
 */

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const MOCK_PORT = 8812;
const APP_PORT = 8829;
const DATA_DIR = join(ROOT, ".data", "eval-run");
const OUTPUT_DIR = join(ROOT, ".data", "eval");
const WORKSPACE = join(DATA_DIR, "workspace");
const TEMPLATES = ["tech-brief", "competitor-weekly", "release-notes", "project-weekly"] as const;

function log(line: string): void {
  console.log(`[eval] ${line}`);
}

function sse(chunk: unknown): string {
  return `data: ${JSON.stringify(chunk)}\n\n`;
}

function mockContent(path: string): string {
  if (path.endsWith(".svg")) {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="#eef2ff"/><text x="20" y="60" font-size="20">Mock</text></svg>`;
  }
  if (path.endsWith(".html")) {
    return `<!doctype html><html lang="zh-CN"><body><h1>Mock</h1><svg xmlns="http://www.w3.org/2000/svg" width="120" height="60"></svg><p>${"这是 mock 页面内容。".repeat(8)}</p></body></html>`;
  }
  if (path.endsWith(".json")) return JSON.stringify({ mock: true });
  return `# Mock\n\n${"这是 mock 模型写下的内容，用于验证产物捕获与验收流程。".repeat(24)}`;
}

async function waitHealth(): Promise<void> {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${APP_PORT}/health`);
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
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  mkdirSync(OUTPUT_DIR, { recursive: true });
  const output = join(OUTPUT_DIR, `${stamp}.jsonl`);

  const mock = createServer(async (req, res) => {
    if (req.method !== "POST" || !(req.url ?? "").endsWith("/chat/completions")) {
      res.writeHead(404).end();
      return;
    }
    let raw = "";
    for await (const chunk of req) raw += String(chunk);
    const body = JSON.parse(raw) as {
      messages?: { role?: string; content?: string }[];
      tools?: { function?: { name?: string } }[];
    };
    const system = (body.messages ?? []).find((m) => m.role === "system")?.content ?? "";
    res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      connection: "keep-alive",
    });

    if (system.includes("角色是 coordinator")) {
      res.write(
        sse({
          choices: [
            {
              index: 0,
              delta: {
                role: "assistant",
                tool_calls: [
                  {
                    index: 0,
                    id: "call_plan",
                    type: "function",
                    function: {
                      name: "group_plan",
                      arguments: JSON.stringify({
                        steps: [
                          {
                            id: "research",
                            title: "调研",
                            owner: { role: "researcher" },
                            task: "把要点写入 out/eval.md",
                            dependsOn: [],
                            inputs: [],
                            deliverables: [{ id: "notes", path: "out/eval.md", kind: "md" }],
                            acceptance: [{ id: "a", check: "file_exists", target: "notes" }],
                            maxFixRounds: 1,
                          },
                        ],
                        budgetUsd: 0.05,
                      }),
                    },
                  },
                ],
              },
              finish_reason: null,
            },
          ],
        }),
      );
      res.write(sse({ choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] }));
      res.write(sse({ choices: [], usage: { prompt_tokens: 100, completion_tokens: 50 } }));
      res.write("data: [DONE]\n\n");
      res.end();
      return;
    }

    const alreadyWrote = (body.messages ?? []).some((m) => m.role === "tool");
    if (alreadyWrote) {
      res.write(
        sse({
          choices: [
            {
              index: 0,
              delta: { role: "assistant", content: "已完成。" },
              finish_reason: "stop",
            },
          ],
        }),
      );
      res.write(sse({ choices: [], usage: { prompt_tokens: 60, completion_tokens: 10 } }));
      res.write("data: [DONE]\n\n");
      res.end();
      return;
    }

    const user = [...(body.messages ?? [])].reverse().find((m) => m.role === "user")?.content ?? "";
    const paths = [...user.matchAll(/out\/[a-z0-9_\/-]+\.(?:md|html|svg|json)/g)].map((m) => m[0]!);
    const svgPath = paths.find((candidate) => candidate.endsWith(".svg"));
    if (user.includes("generate_illustration") && svgPath !== undefined) {
      res.write(
        sse({
          choices: [
            {
              index: 0,
              delta: {
                role: "assistant",
                tool_calls: [
                  {
                    index: 0,
                    id: "call_svg",
                    type: "function",
                    function: {
                      name: "generate_illustration",
                      arguments: JSON.stringify({
                        path: svgPath,
                        title: "Mock eval",
                        bullets: ["one", "two", "three"],
                      }),
                    },
                  },
                ],
              },
              finish_reason: null,
            },
          ],
        }),
      );
      res.write(sse({ choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] }));
      res.write(sse({ choices: [], usage: { prompt_tokens: 80, completion_tokens: 30 } }));
      res.write("data: [DONE]\n\n");
      res.end();
      return;
    }

    const path = paths[paths.length - 1] ?? "out/eval.md";
    let content = mockContent(path);
    if (user.includes("当前引用标记")) {
      const markers = [...new Set(user.match(/【job_[a-f0-9]{16,32}｜[^】]+】/gu))];
      content = user.includes("删除快照外编号") && !user.includes("persistent-invalid-fixture")
        ? "项目任务状态如下，请按当前状态跟进。\n" + markers.join("\n")
        : "项目所有工作都已完成，无需任何跟进。【job_000000000000000000000000｜已完成】";
    }
    res.write(
      sse({
        choices: [
          {
            index: 0,
            delta: {
              role: "assistant",
              tool_calls: [
                {
                  index: 0,
                  id: "call_write",
                  type: "function",
                  function: {
                    name: "write_file",
                    arguments: JSON.stringify({ path, content }),
                  },
                },
              ],
            },
            finish_reason: null,
          },
        ],
      }),
    );
    res.write(sse({ choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] }));
    res.write(sse({ choices: [], usage: { prompt_tokens: 80, completion_tokens: 30 } }));
    res.write("data: [DONE]\n\n");
    res.end();
  });
  await new Promise<void>((ok) => mock.listen(MOCK_PORT, "127.0.0.1", () => ok()));

  const child = spawn(
    process.execPath,
    ["--experimental-strip-types", "--no-warnings", "apps/server/src/main.ts"],
    {
      cwd: ROOT,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        PORT: String(APP_PORT),
        HOST: "127.0.0.1",
        DATA_DIR,
        WORKSPACE,
        MODEL_PROVIDER: "openai",
        MODEL_NAME: "mock-eval",
        API_BASE: `http://127.0.0.1:${MOCK_PORT}`,
        API_KEY: "mock",
        MODEL_PRICE_IN: "0",
        MODEL_PRICE_OUT: "0",
        PERMISSION_PROFILE: "open",
        BUDGET_USD: "0.5",
        DEV_PLAN_INJECT: "0",
        SEED_DEMO_PLAN: "0",
      },
    },
  );
  const serverLog: string[] = [];
  child.stdout?.on("data", (b: Buffer) => serverLog.push(String(b)));
  child.stderr?.on("data", (b: Buffer) => serverLog.push(String(b)));

  let peer: Peer | null = null;
  try {
    await waitHealth();
    const ws = new WebSocket(`ws://127.0.0.1:${APP_PORT}/rpc`);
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

    const rows: Record<string, unknown>[] = [];
    for (const templateId of TEMPLATES) {
      const started = Date.now();
      const created = (await client.call("jobs.create", {
        templateId,
        topic: `eval ${templateId}`,
      })) as {
        job: { id: string; conversationId: string };
        plan: { id: string; steps: { state: string }[] };
      };
      await client.call("plans.resolve", { planId: created.plan.id, action: "start" });

      const deadline = Date.now() + 60_000;
      let view = (await client.call("jobs.get", { jobId: created.job.id })) as {
        job: { status: string };
        plan: { status: string; spentUsd: number; steps: { state: string }[] } | null;
      } | null;
      while (Date.now() < deadline) {
        view = (await client.call("jobs.get", { jobId: created.job.id })) as typeof view;
        if (view?.plan !== null && ["done", "blocked", "partial", "abandoned"].includes(view?.plan?.status ?? "")) {
          break;
        }
        await new Promise((r) => setTimeout(r, 250));
      }

      const artifacts = (await client.call("artifacts.list", {
        conversationId: created.job.conversationId,
        planId: created.plan.id,
      })) as { path: string }[];
      const row = {
        templateId,
        jobId: created.job.id,
        status: view?.plan?.status ?? "unknown",
        steps: view?.plan?.steps.length ?? 0,
        doneSteps: (view?.plan?.steps ?? []).filter((s) => s.state === "done").length,
        artifacts: artifacts.length,
        usd: view?.plan?.spentUsd ?? 0,
        durationMs: Date.now() - started,
      };
      rows.push(row);
      writeFileSync(output, rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
      log(`${templateId}: ${row.status} ${row.doneSteps}/${row.steps} steps, ${row.artifacts} artifacts, ${row.durationMs}ms`);
    }

    // Run the actual scheduler and model adapter against the fixture. Only adoption advances the baseline.
    const project = await client.call("projects.create",{name:"Weekly fixture",description:"",instructions:""}) as {id:string};
    await client.call("jobs.create",{templateId:"tech-brief",topic:"fixture",projectId:project.id});
    const schedule = await client.call("schedules.create",{
      templateId:"project-weekly",title:"Weekly",topic:"risks",projectId:project.id,
      frequency:"weekly",weekday:5,hour:17,minute:0,
    }) as {id:string};
    for (let index=0;index<4;index++) {
      const current = index===3 ? await client.call("schedules.create",{
        templateId:"project-weekly",title:"Invalid",topic:"persistent-invalid-fixture",projectId:project.id,
        frequency:"weekly",weekday:5,hour:17,minute:0,
      }) as {id:string} : schedule;
      const result = await client.call("schedules.runNow",{scheduleId:current.id}) as {job:{id:string};plan:unknown};
      const first = JSON.stringify(result.plan).includes("首次整理");
      if (first !== (index!==2)) throw new Error("wrong weekly comparison baseline");
      const jobId = result.job.id;
      const until = Date.now()+15000;
      while (true) {
        const view = await client.call("jobs.get",{jobId}) as {job:{status:string};plan:{steps:{attempt:number;unmet:string[]}[]}};
        if (["done","blocked","failed"].includes(view.job.status)) {
          const step = view.plan.steps[0]!;
          if (step.attempt!==1 || view.job.status!==(index===3?"blocked":"done") ||
              (index===3 && !step.unmet.some(reason=>reason.startsWith("acc_refs:")))) {
            throw new Error(JSON.stringify({status:view.job.status,attempt:step.attempt,unmet:step.unmet}));
          }
          break;
        }
        if (Date.now()>until) throw new Error("weekly fixture timeout: "+view.job.status);
        await new Promise(resolve=>setTimeout(resolve,100));
      }
      if (index===1) await client.call("jobs.accept",{jobId});
    }
    log("weekly: repair and retry limit verified, unaccepted draft ignored, adopted baseline reused");
    if (process.env["EVAL_TIMER"] === "1") {
      const db = new DatabaseSync(join(DATA_DIR,"botcrew.db"));
      try {
        const changed = await client.call("schedules.create",{
          templateId:"project-weekly",title:"First timer",topic:"risks",projectId:project.id,
          frequency:"weekly",weekday:5,hour:17,minute:0,
        }) as {id:string};
        const read = db.prepare("SELECT next_run_at,last_job_id FROM schedules WHERE id=?");
        const previous = read.get(schedule.id)?.["last_job_id"];
        db.prepare("UPDATE schedules SET next_run_at=1 WHERE id IN (?,?)").run(schedule.id,changed.id);
        const deadline = Date.now()+40000;
        while (Date.now()<deadline && (!read.get(changed.id)?.["last_job_id"] || read.get(schedule.id)?.["next_run_at"]===1)) {
          await new Promise(resolve=>setTimeout(resolve,250));
        }
        if (!read.get(changed.id)?.["last_job_id"] || read.get(schedule.id)?.["last_job_id"]!==previous ||
          Number(read.get(schedule.id)?.["next_run_at"])<=Date.now()) throw new Error("weekly timer failed");
        log("timer: new delegation dispatched, unchanged baseline skipped");
      } finally { db.close(); }
    }
    const passed = rows.filter((row) => row["status"] === "done").length;
    const summary = {
      total: rows.length,
      passed,
      failed: rows.length - passed,
      passRate: rows.length === 0 ? 0 : passed / rows.length,
      output,
    };
    writeFileSync(`${output}.summary.json`, JSON.stringify(summary, null, 2));
    log(`summary: ${passed}/${rows.length} templates done; ${output}`);
    ws.close();
    if (passed !== rows.length) process.exitCode = 1;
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
  () => process.exit(process.exitCode ?? 0),
  (error) => {
    console.error(`[eval] FAIL ${(error as Error).message}`);
    process.exit(1);
  },
);
