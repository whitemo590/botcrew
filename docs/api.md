# BotCrew HTTP API

> 兼容性说明：已移除 Webhook 投递、月度账单及相关 HTTP、RPC 和 SDK 方法。旧调用会返回 404 或方法不存在。请使用站内通知、任务查询和用量 CSV。SDK 仅构建 ESM。历史审计记录保留。

同一套 `App` 方法，WebSocket RPC 和 HTTP API 都走；API 只是给脚本/CI/外部系统一个入口，不复制校验、策略和审计。

默认地址：`http://127.0.0.1:8787/api`

## 认证

| 情况 | 行为 |
|---|---|
| 设置了 `AUTH_TOKEN` | `AUTH_TOKEN` 或一个有效的 API key 都可以；API key 由 `/api/keys` 创建 |
| 没有 `AUTH_TOKEN`，本机访问 | 允许（`127.0.0.1` / `::1`），视为 admin |
| `PUBLIC_DEMO=1` | 必须带 `AUTH_TOKEN` 或有效 API key；否则 401 |

API key 只能看到自己创建的任务；`/api/keys`、`/api/mcp/*`、`/api/schedules*` 仅 admin。

```bash
export BOTCREW_TOKEN=your-token
curl -H "Authorization: Bearer $BOTCREW_TOKEN" \
  http://127.0.0.1:8787/api/templates
```

> 不要把没有 `AUTH_TOKEN` 的 API 暴露到公网。公网演示请同时设置 `AUTH_TOKEN` 和 `PUBLIC_DEMO=1`。
>
> 浏览器跨域调用：设置 `ALLOWED_ORIGINS=https://your.app`（逗号分隔），API 会响应 `OPTIONS` 并返回对应 `Access-Control-Allow-*`；未列出的 Origin 不返回 CORS 头。

## 模板

```http
GET /api/templates
POST /api/templates/import
GET /api/templates/{id}/export
DELETE /api/templates/{id}
```

自定义模板是校验过的 JSON，steps 用 `{{topic}}` / `{{dir}}` 占位；导入是 admin-only，内置模板不可删。`GET /api/templates/{id}/export` 返回可再次导入的 JSON。

## 项目

```http
GET   /api/projects
POST  /api/projects
PATCH /api/projects/{id}
```

项目字段：`name`（唯一）、`description`、`instructions`（最多 2000 字）、`archived`。
任务创建可带 `projectId`；`GET /api/jobs?projectId=` 只返回该项目任务。项目指令与项目记忆只在该项目的任务里注入。

## 任务

### 创建

```http
POST /api/jobs
Content-Type: application/json

{
  "templateId": "tech-brief",
  "topic": "Node.js 内置 SQLite",
  "title": "可选标题",
  "projectId": "可选项目 id"
}
```

返回 `201`：

```json
{
  "job": { "id": "job_...", "status": "awaiting_confirmation", ... },
  "plan": { "id": "plan_...", "status": "pending", "steps": [...] }
}
```

创建**不会自动执行**：计划停在待确认。需要执行时，在 UI 点「开始」，或（有模型时）用计划 RPC；这是刻意的安全边界。

### 列表 / 详情

```http
GET /api/jobs?limit=50&offset=0
GET /api/jobs/{jobId}
```

列表返回 `{ jobs, limit, offset, total }`；`limit` 1–200，默认 50；非法分页返回 `400 invalid_pagination`。

### 通知

```http
GET  /api/notifications?limit=50&unread=1
POST /api/notifications/{id}/read
POST /api/notifications/read-all
```

任务 done/partial/blocked 与待审批会生成通知。

### 用量 / 配额

```http
GET /api/usage
```

```json
{
  "since": 1797091200000,
  "resetsAt": 1797177600000,
  "limitUsd": 0.5,
  "spentUsd": 0.016,
  "remainingUsd": 0.484,
  "calls": 2,
  "inputTokens": 110,
  "outputTokens": 50
}
```

`limitUsd` 为 0 表示不设每日上限。超过上限后，下一步会 blocked（`budget.daily_exceeded`），不会静默继续花钱；`remainingUsd` 在无上限时为 `null`。

导出（默认本月，最多 366 天，按 API key 过滤）：

```http
GET /api/usage.csv?since=1797091200000&until=1797177600000
```

CSV 列：`created_at,plan_id,step_id,bot_id,api_key_id,model,input_tokens,output_tokens,usd`。

### 凭证

```http
GET /api/jobs/{jobId}/receipt
```

返回 `{ "job": ..., "html": "<!doctype html>..." }`。HTML 是自包含的，可保存/打印/分享。

### 采纳

```http
POST /api/jobs/{jobId}/accept
```

只有计划 `done` 或 `partial` 才能采纳；否则 `409`（`job.not_done`）。采纳会写审计。

## 技能

```http
GET /api/skills
GET /api/skills/{name}
```

`GET /api/skills` 返回 `{ "skills": [{ "name": "demo", "title": "Demo", "bytes": 123, "updatedAt": ... }] }`。
内容来自 `workspace/skills/<name>.md`；`GET /api/skills/{name}` 返回 `{ name, title, text, bytes, truncated }`。

## API Keys

```http
GET    /api/keys
POST   /api/keys          { "name": "ci", "dailyBudgetUsd": 0.5 }
DELETE /api/keys/{id}
```

创建返回 `{ "key": { ... }, "secret": "..." }`，secret 只显示一次。用 `Authorization: Bearer <secret>` 调用其他端点；该 key 的任务/用量自动隔离，并有独立每日预算。

## 定时任务

```http
GET  /api/schedules
POST /api/schedules
POST /api/schedules/{id}/run
POST /api/schedules/{id}/enabled
```创建：

```json
{
  "templateId": "release-notes",
  "title": "每周发布说明",
  "topic": "weekly",
  "frequency": "weekly",
  "weekday": 5,
  "hour": 18,
  "minute": 0
}
```

`frequency` 是 `daily` 或 `weekly`；`weekday` 0=周日。创建即预授权，到点自动创建并开始任务。`run` 立即执行一次；`enabled` 传 `{ "enabled": false }` 暂停。

## 错误

| 状态 | 含义 |
|---|---|
| `400 invalid_body` | 请求体不合法 |
| `401 unauthorized` | 缺失/错误 token |
| `403` | 公网/分享被禁用 |
| `404 *.not_found` | 对象不存在 |
| `409 job.not_done` | 任务还没完成，不能采纳 |
| `413 body_too_large` | 请求体超过 64 KiB |
| `500 internal` | 未预期错误（不返回堆栈） |

错误体只有 `{ "error": "code" }`，不返回路径、prompt 或文件内容。

## TypeScript SDK

仓库内 `@botcrew/sdk`（`packages/sdk`）是同一组端点的类型化客户端：

```ts
import { BotCrewClient, BotCrewApiError } from "@botcrew/sdk";

const client = new BotCrewClient({
  baseUrl: "http://127.0.0.1:8787/api",
  token: process.env.BOTCREW_TOKEN,
});

const { job, plan } = await client.createJob({
  templateId: "tech-brief",
  topic: "Node.js 内置 SQLite",
});

const view = await client.job(job.id);
const receipt = await client.receipt(job.id);
const usage = await client.usage();
const page = await client.jobsPage({ limit: 20, offset: 0 });
const keys = await client.apiKeys();
const csv = await client.usageCsv();
const templates = await client.templates();
const projects = await client.projects();
const notifications = await client.notifications({ unreadOnly: true });
const skills = await client.skills();
const skill = await client.skill("demo");
console.log(usage.spentUsd, usage.remainingUsd, page.total, skills.length, skill.title);

try {
  await client.acceptJob(job.id);
} catch (error) {
  if (error instanceof BotCrewApiError && error.code === "job.not_done") {
    console.log("还没跑完");
  }
}
```

SDK 不隐藏重试：请求失败就是失败，调用方能看见 status/code。

## 最小 TypeScript 客户端（无 SDK）

```ts
const base = "http://127.0.0.1:8787/api";
const headers = {
  "content-type": "application/json",
  authorization: `Bearer ${process.env.BOTCREW_TOKEN}`,
};

const created = await fetch(`${base}/jobs`, {
  method: "POST",
  headers,
  body: JSON.stringify({ templateId: "tech-brief", topic: "Node.js 内置 SQLite" }),
}).then((r) => r.json());

const view = await fetch(`${base}/jobs/${created.job.id}`, { headers }).then((r) =>
  r.json(),
);
```

## 还没做
