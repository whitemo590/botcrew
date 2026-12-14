import type { IncomingMessage, ServerResponse } from "node:http";
import { createHash, timingSafeEqual } from "node:crypto";
import type { App } from "./app.ts";

/**
 * A small, explicit HTTP API for the things that are useful without a browser: create a job,
 * read it, accept it, and manage schedules. It shares the same App methods as the WebSocket RPC,
 * so validation, policy and audit are not duplicated.
 *
 * Authentication is deliberately boring:
 *  - `AUTH_TOKEN` set  → every API request needs `Authorization: Bearer <token>`
 *  - no token, local  → loopback requests are allowed (dev convenience)
 *  - public demo      → a token is required; otherwise 403
 */

export interface ApiOptions {
  readonly app: App;
  readonly authToken: string;
  readonly publicDemo: boolean;
  readonly allowedOrigins: readonly string[];
}

const MAX_BODY_BYTES = 64 * 1024;

interface AuthContext {
  readonly admin: boolean;
  readonly apiKeyId: string | null;
}

function authenticate(req: IncomingMessage, options: ApiOptions): AuthContext | null {
  const header = req.headers.authorization ?? "";
  const bearer = header.startsWith("Bearer ") ? header.slice("Bearer ".length).trim() : "";
  if (bearer !== "") {
    if (options.authToken !== "" && bearer.length === options.authToken.length) {
      try {
        if (timingSafeEqual(Buffer.from(bearer), Buffer.from(options.authToken))) {
          return { admin: true, apiKeyId: null };
        }
      } catch {
        // Fall through to API keys.
      }
    }
    const hash = createHash("sha256").update(bearer).digest("hex");
    const key = options.app.store.apiKeyByHash(hash);
    if (key !== null && key.enabled) {
      options.app.store.touchApiKey(key.id, Date.now());
      return { admin: false, apiKeyId: key.id };
    }
    return null;
  }
  if (options.authToken !== "" || options.publicDemo) return null;
  const address = req.socket.remoteAddress ?? "";
  if (address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1") {
    return { admin: true, apiKeyId: null };
  }
  return null;
}

function ownsJob(jobApiKeyId: string | null, auth: AuthContext): boolean {
  return auth.admin || jobApiKeyId === auth.apiKeyId;
}

export async function handleApi(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  options: ApiOptions,
): Promise<boolean> {
  if (!url.pathname.startsWith("/api/")) return false;

  const origin = req.headers.origin ?? "";
  if (origin !== "" && options.allowedOrigins.includes(origin)) {
    res.setHeader("access-control-allow-origin", origin);
    res.setHeader("vary", "Origin");
    res.setHeader("access-control-allow-methods", "GET,POST,DELETE,OPTIONS");
    res.setHeader("access-control-allow-headers", "authorization,content-type");
    res.setHeader("access-control-max-age", "600");
  }
  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return true;
  }

  try {
    const auth = authenticate(req, options);
    if (auth === null) {
      json(res, 401, { error: "unauthorized" });
      return true;
    }

    if (url.pathname.startsWith("/api/keys") && !auth.admin) {
      json(res, 403, { error: "forbidden" });
      return true;
    }

    if (req.method === "GET" && url.pathname === "/api/keys") {
      json(res, 200, { keys: options.app.listApiKeys() });
      return true;
    }

    if (req.method === "POST" && url.pathname === "/api/keys") {
      const body = await readJson(req);
      if (typeof body !== "object" || body === null) {
        json(res, 400, { error: "invalid_body" });
        return true;
      }
      const record = body as { name?: unknown; dailyBudgetUsd?: unknown };
      if (typeof record.name !== "string" || record.name.trim() === "") {
        json(res, 400, { error: "invalid_body" });
        return true;
      }
      const budget =
        typeof record.dailyBudgetUsd === "number" && record.dailyBudgetUsd >= 0
          ? record.dailyBudgetUsd
          : 0;
      json(res, 201, options.app.createApiKey(record.name, budget));
      return true;
    }

    const keyMatch = /^\/api\/keys\/([^/]+)$/.exec(url.pathname);
    if (req.method === "DELETE" && keyMatch !== null) {
      const keyId = decodeURIComponent(keyMatch[1] ?? "");
      json(res, 200, { revoked: options.app.revokeApiKey(keyId) });
      return true;
    }

    if (req.method === "GET" && url.pathname === "/api/templates") {
      json(res, 200, { templates: options.app.listTemplates() });
      return true;
    }

    if (url.pathname.startsWith("/api/templates") && req.method !== "GET" && !auth.admin) {
      json(res, 403, { error: "forbidden" });
      return true;
    }

    if (req.method === "POST" && url.pathname === "/api/templates/import") {
      const body = await readJson(req);
      if (typeof body !== "object" || body === null) {
        json(res, 400, { error: "invalid_body" });
        return true;
      }
      const record = body as {
        name?: unknown;
        description?: unknown;
        topicLabel?: unknown;
        defaultTitle?: unknown;
        budgetUsd?: unknown;
        steps?: unknown;
      };
      if (
        typeof record.name !== "string" ||
        typeof record.description !== "string" ||
        typeof record.topicLabel !== "string" ||
        typeof record.defaultTitle !== "string" ||
        typeof record.budgetUsd !== "number" ||
        !Array.isArray(record.steps)
      ) {
        json(res, 400, { error: "invalid_body" });
        return true;
      }
      json(
        res,
        201,
        options.app.importTemplate({
          name: record.name,
          description: record.description,
          topicLabel: record.topicLabel,
          defaultTitle: record.defaultTitle,
          budgetUsd: record.budgetUsd,
          steps: record.steps,
        }),
      );
      return true;
    }

    const templateExport = /^\/api\/templates\/([^/]+)\/export$/.exec(url.pathname);
    if (req.method === "GET" && templateExport !== null) {
      json(res, 200, options.app.exportTemplate(decodeURIComponent(templateExport[1] ?? "")));
      return true;
    }

    const templateDelete = /^\/api\/templates\/([^/]+)$/.exec(url.pathname);
    if (req.method === "DELETE" && templateDelete !== null) {
      json(res, 200, {
        removed: options.app.deleteTemplate(decodeURIComponent(templateDelete[1] ?? "")),
      });
      return true;
    }

    if (req.method === "GET" && url.pathname === "/api/usage") {
      json(res, 200, options.app.usageSummary(undefined, auth.apiKeyId));
      return true;
    }

    if (req.method === "GET" && url.pathname === "/api/usage.csv") {
      const since = url.searchParams.has("since")
        ? Number(url.searchParams.get("since"))
        : undefined;
      const until = url.searchParams.has("until")
        ? Number(url.searchParams.get("until"))
        : undefined;
      if (
        (since !== undefined && !Number.isFinite(since)) ||
        (until !== undefined && !Number.isFinite(until))
      ) {
        json(res, 400, { error: "invalid_range" });
        return true;
      }
      const report = options.app.exportUsage(auth.apiKeyId, since, until);
      res.writeHead(200, {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="${report.filename}"`,
        "cache-control": "no-store",
      });
      res.end(report.csv);
      return true;
    }

    if (req.method === "GET" && url.pathname === "/api/notifications") {
      const limit = Number(url.searchParams.get("limit") ?? 50);
      const unreadOnly = url.searchParams.get("unread") === "1";
      if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
        json(res, 400, { error: "invalid_limit" });
        return true;
      }
      json(res, 200, { notifications: options.app.listNotifications(limit, unreadOnly) });
      return true;
    }

    if (req.method === "POST" && url.pathname === "/api/notifications/read-all") {
      json(res, 200, { updated: options.app.markAllNotificationsRead() });
      return true;
    }

    const notificationRead = /^\/api\/notifications\/([^/]+)\/read$/.exec(url.pathname);
    if (req.method === "POST" && notificationRead !== null) {
      json(res, 200, options.app.markNotificationRead(decodeURIComponent(notificationRead[1] ?? "")));
      return true;
    }

    if (req.method === "GET" && url.pathname === "/api/projects") {
      json(res, 200, { projects: options.app.listProjects(true) });
      return true;
    }

    if (req.method === "POST" && url.pathname === "/api/projects") {
      const body = await readJson(req);
      if (typeof body !== "object" || body === null) {
        json(res, 400, { error: "invalid_body" });
        return true;
      }
      const record = body as {
        name?: unknown;
        description?: unknown;
        instructions?: unknown;
      };
      if (typeof record.name !== "string" || record.name.length === 0 || record.name.length > 40) {
        json(res, 400, { error: "invalid_body" });
        return true;
      }
      json(
        res,
        201,
        options.app.createProject({
          name: record.name,
          ...(typeof record.description === "string" ? { description: record.description } : {}),
          ...(typeof record.instructions === "string"
            ? { instructions: record.instructions }
            : {}),
        }),
      );
      return true;
    }

    const projectMatch = /^\/api\/projects\/([^/]+)$/.exec(url.pathname);
    if (req.method === "PATCH" && projectMatch !== null) {
      const body = await readJson(req);
      if (typeof body !== "object" || body === null) {
        json(res, 400, { error: "invalid_body" });
        return true;
      }
      const record = body as {
        name?: unknown;
        description?: unknown;
        instructions?: unknown;
        archived?: unknown;
      };
      json(
        res,
        200,
        options.app.updateProject(decodeURIComponent(projectMatch[1] ?? ""), {
          ...(typeof record.name === "string" ? { name: record.name } : {}),
          ...(typeof record.description === "string"
            ? { description: record.description }
            : {}),
          ...(typeof record.instructions === "string"
            ? { instructions: record.instructions }
            : {}),
          ...(typeof record.archived === "boolean" ? { archived: record.archived } : {}),
        }),
      );
      return true;
    }

    if (req.method === "GET" && url.pathname === "/api/jobs") {
      const limit = Number(url.searchParams.get("limit") ?? 50);
      const offset = Number(url.searchParams.get("offset") ?? 0);
      if (
        !Number.isInteger(limit) ||
        limit < 1 ||
        limit > 200 ||
        !Number.isInteger(offset) ||
        offset < 0
      ) {
        json(res, 400, { error: "invalid_pagination" });
        return true;
      }
      json(res, 200, {
        jobs: options.app.listJobs(
          limit,
          offset,
          auth.apiKeyId,
          url.searchParams.get("projectId"),
        ),
        limit,
        offset,
        total: options.app.store.countJobs(auth.apiKeyId),
      });
      return true;
    }

    if (req.method === "POST" && url.pathname === "/api/jobs") {
      const body = await readJson(req);
      const input = jobInput(body);
      if (input === null) {
        json(res, 400, { error: "invalid_body" });
        return true;
      }
      json(res, 201, await options.app.createJob({ ...input, apiKeyId: auth.apiKeyId }));
      return true;
    }

    const jobMatch = /^\/api\/jobs\/([^/]+)(?:\/(accept|receipt))?$/.exec(url.pathname);
    if (jobMatch !== null) {
      const jobId = decodeURIComponent(jobMatch[1] ?? "");
      const job = options.app.store.jobById(jobId);
      if (job === null || !ownsJob(job.apiKeyId, auth)) {
        json(res, 404, { error: "job.not_found" });
        return true;
      }
      const action = jobMatch[2];
      if (req.method === "GET" && action === undefined) {
        const view = options.app.getJob(jobId);
        if (view === null) json(res, 404, { error: "job.not_found" });
        else json(res, 200, view);
        return true;
      }
      if (req.method === "POST" && action === "accept") {
        json(res, 200, options.app.acceptJob(jobId));
        return true;
      }
      if (req.method === "GET" && action === "receipt") {
        json(res, 200, options.app.jobReceipt(jobId));
        return true;
      }
    }

    if (
      (url.pathname.startsWith("/api/mcp/") ||
        url.pathname.startsWith("/api/schedules")) &&
      !auth.admin
    ) {
      json(res, 403, { error: "forbidden" });
      return true;
    }

    if (req.method === "GET" && url.pathname === "/api/skills") {
      json(res, 200, { skills: await options.app.listSkills() });
      return true;
    }

    if (req.method === "GET" && url.pathname === "/api/mcp/servers") {
      json(res, 200, { servers: options.app.store.mcpServers() });
      return true;
    }

    const mcpToolsMatch = /^\/api\/mcp\/servers\/([^/]+)\/tools$/.exec(url.pathname);
    if (req.method === "GET" && mcpToolsMatch !== null) {
      const serverId = decodeURIComponent(mcpToolsMatch[1] ?? "");
      json(res, 200, { tools: await options.app.listMcpTools(serverId) });
      return true;
    }

    const skillMatch = /^\/api\/skills\/([^/]+)$/.exec(url.pathname);
    if (req.method === "GET" && skillMatch !== null) {
      const name = decodeURIComponent(skillMatch[1] ?? "");
      json(res, 200, await options.app.readSkill(name));
      return true;
    }

    if (req.method === "GET" && url.pathname === "/api/schedules") {
      json(res, 200, { schedules: options.app.listSchedules() });
      return true;
    }

    if (req.method === "POST" && url.pathname === "/api/schedules") {
      const body = await readJson(req);
      const input = scheduleInput(body);
      if (input === null) {
        json(res, 400, { error: "invalid_body" });
        return true;
      }
      json(res, 201, options.app.createSchedule(input));
      return true;
    }

    const scheduleMatch = /^\/api\/schedules\/([^/]+)(?:\/(run|enabled))?$/.exec(url.pathname);
    if (scheduleMatch !== null) {
      const scheduleId = decodeURIComponent(scheduleMatch[1] ?? "");
      const action = scheduleMatch[2];
      if (req.method === "POST" && action === "run") {
        json(res, 202, await options.app.runScheduleNow(scheduleId));
        return true;
      }
      if (req.method === "POST" && action === "enabled") {
        const body = await readJson(req);
        const enabled =
          typeof body === "object" && body !== null && "enabled" in body
            ? (body as { enabled?: unknown }).enabled
            : undefined;
        if (typeof enabled !== "boolean") {
          json(res, 400, { error: "invalid_body" });
          return true;
        }
        json(res, 200, options.app.setScheduleEnabled(scheduleId, enabled));
        return true;
      }
    }

    json(res, 404, { error: "not_found" });
    return true;
  } catch (error) {
    const message = error instanceof Error ? error.message : "internal";
    json(res, statusFor(message), { error: publicMessage(message) });
    return true;
  }
}

function jobInput(body: unknown):
  | { templateId: string; topic: string; title?: string; projectId?: string }
  | null {
  if (typeof body !== "object" || body === null) return null;
  const record = body as Record<string, unknown>;
  const templateId = record["templateId"];
  const topic = record["topic"];
  const title = record["title"];
  const projectId = record["projectId"];
  if (typeof templateId !== "string" || templateId.length === 0 || templateId.length > 40) {
    return null;
  }
  if (typeof topic !== "string" || topic.trim().length === 0 || topic.length > 200) {
    return null;
  }
  if (title !== undefined && (typeof title !== "string" || title.length > 80)) return null;
  if (projectId !== undefined && (typeof projectId !== "string" || projectId.length > 40)) {
    return null;
  }
  return {
    templateId,
    topic,
    ...(typeof title === "string" ? { title } : {}),
    ...(typeof projectId === "string" ? { projectId } : {}),
  };
}

function scheduleInput(body: unknown):
  | {
      templateId: string;
      title: string;
      topic: string;
      frequency: "daily" | "weekly";
      hour: number;
      minute: number;
      weekday?: number;
    }
  | null {
  if (typeof body !== "object" || body === null) return null;
  const record = body as Record<string, unknown>;
  const templateId = record["templateId"];
  const title = record["title"];
  const topic = record["topic"];
  const frequency = record["frequency"];
  const hour = record["hour"];
  const minute = record["minute"];
  const weekday = record["weekday"];
  if (
    typeof templateId !== "string" ||
    templateId.length === 0 ||
    typeof title !== "string" ||
    title.trim().length === 0 ||
    typeof topic !== "string" ||
    topic.trim().length === 0 ||
    (frequency !== "daily" && frequency !== "weekly") ||
    typeof hour !== "number" ||
    !Number.isInteger(hour) ||
    hour < 0 ||
    hour > 23 ||
    typeof minute !== "number" ||
    !Number.isInteger(minute) ||
    minute < 0 ||
    minute > 59
  ) {
    return null;
  }
  if (weekday !== undefined && (typeof weekday !== "number" || !Number.isInteger(weekday))) {
    return null;
  }
  return {
    templateId,
    title,
    topic,
    frequency,
    hour,
    minute,
    ...(typeof weekday === "number" ? { weekday } : {}),
  };
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.byteLength;
    if (size > MAX_BODY_BYTES) throw new Error("body_too_large");
    chunks.push(buffer);
  }
  if (size === 0) return null;
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
}

function json(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  res.end(text);
}

function publicMessage(message: string): string {
  if (message === "body_too_large") return "body_too_large";
  if (message.startsWith("job.") || message.startsWith("schedule.") || message.startsWith("bot.")) {
    return message.slice(0, 120);
  }
  if (message.startsWith("skill.")) return message.slice(0, 120);
  if (message.startsWith("mcp.")) return message.slice(0, 120);
  if (message.startsWith("api_key.")) return message.slice(0, 120);
  if (message.startsWith("usage.")) return message.slice(0, 120);
  if (message.startsWith("project.") || message.startsWith("notification.") || message.startsWith("template.") || message.startsWith("plan.") || message === "no_bot") {
    return message.slice(0, 120);
  }
  return "internal";
}

function statusFor(message: string): number {
  if (message === "body_too_large") return 413;
  if (message === "api_key.quota_exceeded") return 429;
  if (message === "api_key.invalid") return 401;
  if (message.startsWith("usage.")) return 400;
  if (message.startsWith("notification.")) return 404;
  if (message.includes("not_found")) return 404;
  if (message.includes("not_done")) return 409;  if (message.startsWith("schedule.public_demo") || message.startsWith("share.disabled")) return 403;
  if (message.startsWith("mcp.public_demo")) return 403;
  if (
    message.startsWith("job.") ||
    message.startsWith("schedule.") ||
    message.startsWith("bot.") ||
    message.startsWith("project.") ||
    message.startsWith("template.") ||
    message.startsWith("plan.") ||
    message === "no_bot" ||
    message === "invalid_body"
  ) {
    return 400;
  }
  return 500;
}
