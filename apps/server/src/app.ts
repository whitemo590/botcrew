import { createScheduler } from "./schedules.ts";
import { createSkillReader } from "./skills.ts";
import { renderReceiptHtml } from "./receipt.ts";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { promises as fs } from "node:fs";
import { join, dirname } from "node:path";
import { newId } from "@botcrew/protocol";
import type {
  ApiKey,
  ApiKeyCreated,
  Approval,
  Artifact,
  ArtifactRead,
  Bot,
  Conversation,
  Grant,
  GrantCategory,
  GrantScope,
  GroupPlanStep,
  Job,
  JobCreateResult,
  JobReceipt,
  JobView,
  Message,
  MessageContent,
  McpToolInfo,
  Notification,
  Plan,
  PlanStepView,
  Project,
  RunStatus,
  SkillContent,
  SkillInfo,
  Template,
  TemplateExport,
  UsageSummary,
  UsageExport,
} from "@botcrew/protocol";
import {
  createEngine,
  validatePlan,
  type Engine,
  type StepFact,
  type StepOutcome,
} from "@botcrew/orchestration";
import {
  createPolicy,
  questionFor,
  type PermissionLevels,
  type PolicyContext,
  type PolicyRequest,
} from "@botcrew/policy";
import {
  buildPrompt,
  runTurn,
  type SessionEvent,
  type StopReason,
  type ToolCall,
} from "@botcrew/runtime";
import type { ToolContext, ToolResult, ToolSpec } from "@botcrew/tools";
import { createMcpClient, resolveWorkspacePath, type McpClient } from "@botcrew/tools";
import { renderKbHits, searchKnowledgeBase, selectForPrompt } from "@botcrew/memory";
import type { ModelTestResult, SettingsPatch, SettingsView } from "@botcrew/protocol";
import { PlanStepSpecSchema } from "@botcrew/protocol";
import type { Db } from "./db.ts";
import type { ModelSource } from "./settings.ts";
import { describeModelError } from "./settings.ts";
import { createStore, type Store } from "./store.ts";
import { createWorkspaceVerifier } from "./verifier.ts";
import {
  findTemplate as findBuiltinTemplate,
  listTemplates as listBuiltinTemplates,
} from "./templates.ts";

/**
 * The application layer. Everything that needs to see policy + approvals + plans + the model
 * at once lives here; nothing else in the server does.
 */

export interface AppConfig {
  workspace: string;
  skillDir: string;
  budgetUsd: number;
  confirmCostUsd: number;
  dailyBudgetUsd: number;
  allowedPrograms: string[];
  levels: PermissionLevels;
  approvalTtlMs: number;
  isolationNote: string;
  sandbox: "whitelist" | "docker";
  /**
   * Set when the app is reachable by strangers. Two consequences: no subprocesses at all, and
   * `settings.update` is refused — otherwise the first visitor can point the instance at their
   * own provider and store their key in the owner's database.
   */
  publicDemo: boolean;
  /**
   * Separate from `publicDemo` on purpose: a tunnel owner may want to configure the model
   * themselves while the instance is still reachable by strangers.
   */
  lockSettings: boolean;
  /** HMAC key for read-only receipt links. Empty disables sharing. */
  shareSecret: string;
}

export type Emit = (event: string, payload: unknown) => void;

export interface App extends ReturnType<typeof createScheduler> {
  store: Store;
  engine: Engine;
  config: AppConfig;
  emit: Emit;
  setEmit(fn: Emit): void;
  sendMessage(conversationId: string, text: string): Promise<{ runIds: string[] }>;
  resolveApproval(approvalId: string, decision: "once" | "run" | "always" | "deny"): Promise<{
    grantId: string | null;
    decision: string;
  }>;
  confirmPlan(
    planId: string,
    action: "start" | "start_relaxed" | "modify",
    patch?: unknown,
    autoApproveScopes?: GrantCategory[],
  ): Promise<Plan>;
  abort(runId: string): boolean;
  recover(): Promise<void>;
  /** Settings are read from the model source, so a save takes effect on the next run. */
  getSettings(): SettingsView;
  updateSettings(patch: SettingsPatch): SettingsView;
  testModel(): Promise<ModelTestResult>;
  /** Releases MCP child processes; whoever spawned them must also close them. */
  dispose(): void;
  injectDemoPlan(conversationId: string): Promise<Plan>;
  /** Capture whatever the step's deliverables now contain. Safe to call more than once. */
  recordArtifacts(planId: string, stepId: string): Promise<void>;
  readArtifact(artifactId: string): Promise<ArtifactRead>;
  writeArtifact(artifactId: string, content: string): Promise<ArtifactRead>;
  acceptArtifact(artifactId: string): Artifact;

  listTemplates(): Template[];
  importTemplate(input: {
    name: string;
    description: string;
    topicLabel: string;
    defaultTitle: string;
    budgetUsd: number;
    steps: unknown[];
  }): Template;
  exportTemplate(templateId: string): TemplateExport;
  deleteTemplate(templateId: string): boolean;
  listBots(): Bot[];
  createBot(input: { name: string; role: Bot["role"]; model?: string; norms?: string }): Bot;
  updateBot(
    botId: string,
    input: { name?: string; role?: Bot["role"]; model?: string; norms?: string },
  ): Bot;
  setBotArchived(botId: string, archived: boolean): Bot;
  listJobs(limit?: number, offset?: number, apiKeyId?: string | null, projectId?: string | null): Job[];
  getJob(jobId: string): JobView | null;
  listProjects(includeArchived?: boolean): Project[];
  createProject(input: {
    name: string;
    description?: string;
    instructions?: string;
  }): Project;
  updateProject(
    projectId: string,
    input: { name?: string; description?: string; instructions?: string; archived?: boolean },
  ): Project;
  listNotifications(limit?: number, unreadOnly?: boolean): Notification[];
  markNotificationRead(id: string): Notification;
  markAllNotificationsRead(): number;
  createJob(input: {
    templateId: string;
    title?: string;
    topic: string;
    projectId?: string | null;
    apiKeyId?: string | null;
  }): Promise<JobCreateResult>;
  acceptJob(jobId: string): Job;
  jobReceipt(jobId: string): JobReceipt;
  shareJob(jobId: string): { path: string };
  /** Null when the token is wrong or sharing is disabled; the HTML otherwise. */
  readSharedReceipt(jobId: string, token: string): string | null;

  usageSummary(now?: number, apiKeyId?: string | null): UsageSummary;
  exportUsage(apiKeyId?: string | null, since?: number, until?: number): UsageExport;
  listApiKeys(): ApiKey[];
  createApiKey(name: string, dailyBudgetUsd: number): ApiKeyCreated;
  revokeApiKey(keyId: string): boolean;
  listSkills(): Promise<SkillInfo[]>;
  readSkill(name: string): Promise<SkillContent>;
  listMcpTools(serverId: string): Promise<McpToolInfo[]>;
}

interface RunControl {
  abort: () => void;
}

/** A delivered file bigger than this is not something the UI should preview. */
const MAX_ARTIFACT_CAPTURE_BYTES = 8 * 1024 * 1024;
const MAX_ARTIFACT_READ_BYTES = 8 * 1024 * 1024;
const MAX_ARTIFACT_TEXT_CHARS = 400_000;

export async function createApp(input: {
  db: Db;
  config: AppConfig;
  tools: ToolSpec[];
  modelSource: ModelSource;
}): Promise<App> {
  const store = createStore(input.db);
  const policy = createPolicy();
  const { config } = input;
  const verifier = createWorkspaceVerifier(config.workspace);
  // Resolved per run: a settings change applies to the next run, not to one already in flight.
  const modelSource = input.modelSource;

  let emit: Emit = () => {};
  const controls = new Map<string, RunControl>();
  const waiting = new Map<string, (d: "once" | "run" | "always" | "deny") => void>();

  /**
   * MCP processes are owned here, not by the tools package: a tool call may address a server id,
   * but it can never name a binary. One process per configured server, reused across runs.
   */
  const mcpClients = new Map<string, McpClient>();

  function mcpClientFor(serverId: string): McpClient | null {
    const existing = mcpClients.get(serverId);
    if (existing !== undefined) return existing;
    const server = store.mcpServers().find((s) => s.id === serverId);
    if (server === undefined) return null;
    const client = createMcpClient({
      command: server.command,
      args: server.args,
      cwd: config.workspace,
    });
    mcpClients.set(serverId, client);
    audit({
      kind: "mcp.called",
      origin: "system",
      summary: `启动 MCP server：${server.name}`,
      detail: { serverId, tool: "spawn" },
    });
    return client;
  }

  async function listMcpTools(serverId: string): Promise<McpToolInfo[]> {
    // Listing spawns the configured process; a public visitor must not trigger that.
    if (config.publicDemo) throw new Error("mcp.public_demo_disabled");
    const client = mcpClientFor(serverId);
    if (client === null) throw new Error("mcp.unknown_server");
    const tools = await client.listTools();
    return tools.slice(0, 100).map((tool) => ({
      name: tool.name.slice(0, 120),
      ...(tool.description === undefined
        ? {}
        : { description: tool.description.slice(0, 500) }),
    }));
  }

  function notify(input: {
    dedupeKey: string;
    kind: Notification["kind"];
    title: string;
    body: string;
    conversationId: string | null;
    jobId: string | null;
    approvalId: string | null;
  }): void {
    try {
      const notification = store.insertNotification(
        {
          id: newId("ntf"),
          kind: input.kind,
          title: input.title,
          body: input.body.slice(0, 300),
          conversationId: input.conversationId,
          jobId: input.jobId,
          approvalId: input.approvalId,
          createdAt: Date.now(),
          readAt: null,
        },
        input.dedupeKey,
      );
      if (notification !== null) emit("notifications.changed", { notification });
    } catch {
      // A notification is an affordance, never a reason to fail the actual job.
    }
  }

  function notifyJob(job: Job, status: Plan["status"]): void {
    if (status !== "done" && status !== "partial" && status !== "blocked") return;
    const labels = {
      done: ["任务完成", "所有步骤已完成，可以查看交付凭证。"],
      partial: ["任务部分完成", "有步骤被跳过，请查看交付凭证。"],
      blocked: ["任务被阻断", "有步骤失败或待处理，请打开任务处理。"],
    } as const;
    const [title, body] = labels[status];
    notify({
      dedupeKey: `job:${job.id}:${status}`,
      kind: `job.${status}`,
      title,
      body: `${job.title} · ${body}`,
      conversationId: job.conversationId,
      jobId: job.id,
      approvalId: null,
    });
  }

  function syncJobNotifications(): void {
    for (const job of store.jobs(200, 0, null, null)) {
      const plan = job.planId && store.planById(job.planId);
      if (plan) notifyJob(job, plan.status);
    }
  }

  function publishPlan(plan: Plan): void {
    emit("plan.updated", { plan });
    const job = store.jobByPlanId(plan.id);
    if (job) notifyJob(job, plan.status);
  }

  /* ------------------------------------------------------------- audit */

  function audit(input: {
    kind: Parameters<Store["appendAudit"]>[0]["kind"];
    origin: "user" | "system" | "plan";
    summary: string;
    botId?: string | null;
    runId?: string | null;
    conversationId?: string | null;
    detail?: Parameters<Store["appendAudit"]>[0]["detail"];
  }): void {
    const item = {
      id: newId("evt"),
      ts: Date.now(),
      kind: input.kind,
      origin: input.origin,
      botId: input.botId ?? null,
      runId: input.runId ?? null,
      conversationId: input.conversationId ?? null,
      summary: input.summary.slice(0, 300),
      detail: input.detail,
    };
    store.appendAudit(item);
    emit("audit.appended", { item });
  }

  /* ------------------------------------------------------- messages */

  function postMessage(input: {
    conversationId: string;
    runId: string | null;
    role: "user" | "bot" | "system";
    authorId: string | null;
    content: MessageContent;
  }): Message {
    const message: Message = {
      id: newId("msg"),
      conversationId: input.conversationId,
      runId: input.runId,
      role: input.role,
      authorId: input.authorId,
      content: input.content,
      createdAt: Date.now(),
    };
    store.insertMessage(message);
    emit("message.created", { message });
    return message;
  }

  /* -------------------------------------------------------- policy gate */

  function toPolicyRequest(tool: string, args: Record<string, unknown>): PolicyRequest | null {
    switch (tool) {
      case "read_file":
        return { kind: "file_read", path: String(args["path"] ?? "") };
      case "list_dir":
        return { kind: "dir_list", path: String(args["path"] ?? ".") };
      case "search_files":
        return { kind: "file_search", root: String(args["root"] ?? "."), query: String(args["query"] ?? "") };
      case "write_file":
      case "apply_patch":
        return { kind: "file_write", path: String(args["path"] ?? ""), bytes: 0 };
      case "generate_illustration":
        // Writes one SVG into the workspace, so it is a write for policy purposes.
        return { kind: "file_write", path: String(args["path"] ?? ""), bytes: 0 };
      case "skill_read":
        // Skills live under <workspace>/skills, so the read is expressed in workspace terms.
        return { kind: "file_read", path: `skills/${String(args["name"] ?? "")}.md` };
      case "skill_list":
        // Directory metadata only; same read-only bucket as skill_read.
        return { kind: "file_read", path: "skills" };
      case "run_command": {
        const argv = Array.isArray(args["argv"]) ? (args["argv"] as string[]) : [];
        return { kind: "command", argv, cwd: String(args["cwd"] ?? ".") };
      }
      case "web_fetch":
        return { kind: "web_fetch", url: String(args["url"] ?? "") };
      case "mcp_call":
        return {
          kind: "mcp_tool",
          serverId: String(args["serverId"] ?? ""),
          tool: String(args["tool"] ?? ""),
          write: args["write"] === true,
        };
      case "memory_add":
        return { kind: "memory_write", scope: "group", ownerId: "" };
      case "group_plan":
        return { kind: "plan_dispatch", planId: "", stepId: "" };
      default:
        return null;
    }
  }

  function policyContext(input: {
    botId: string;
    conversationId: string;
    runId: string;
    planConfirmed: boolean;
    runGrants: GrantScope[];
    budgetLimit: number;
    budgetSpent: number;
  }): PolicyContext {
    const grants: { category: GrantCategory; scope: GrantScope }[] = store
      .activeGrants(input.botId, input.conversationId)
      .map((g) => ({ category: g.category, scope: g.scope }));

    return {
      workspaceReal: config.workspace,
      botId: input.botId,
      conversationId: input.conversationId,
      levels: config.levels,
      runGrants: input.runGrants,
      grants,
      allowedPrograms: config.allowedPrograms,
      sitesSeen: store.sitesSeen(input.conversationId),
      budget: { limitUsd: input.budgetLimit, spentUsd: input.budgetSpent },
      planConfirmed: input.planConfirmed,
      autoApprove: false,
      resolvePath: (p) => realpathish(config.workspace, p),
    };
  }

  async function authorize(input: {
    botId: string;
    conversationId: string;
    runId: string;
    tool: string;
    args: Record<string, unknown>;
    planConfirmed: boolean;
    runGrants: GrantScope[];
    budgetLimit: number;
    budgetSpent: number;
    /** Aborting the run while an approval card is open must end the wait, not leave it hanging. */
    signal?: AbortSignal;
  }): Promise<{ allowed: boolean; reasonCode: string }> {
    // A public instance must never execute a program or an MCP command. This is a hard deny,
    // not an "ask": the person clicking the card would be a stranger, so asking is a trap.
    if (config.publicDemo && (input.tool === "run_command" || input.tool === "mcp_call")) {
      audit({
        kind: "policy.denied",
        origin: "system",
        summary: `${input.tool} 被拒绝（公开演示禁用执行）`,
        botId: input.botId,
        runId: input.runId,
        conversationId: input.conversationId,
        detail: { tool: input.tool, reasonCode: "deny.public_demo" },
      });
      return { allowed: false, reasonCode: "deny.public_demo" };
    }

    const request = toPolicyRequest(input.tool, input.args);
    if (request === null) return { allowed: false, reasonCode: "policy.unknown_tool" };

    if (request.kind === "memory_write") request.ownerId = input.conversationId;

    const ctx = policyContext(input);
    const result = policy.evaluate(request, ctx);

    if (result.decision === "allow") {
      audit({
        kind: "policy.allowed",
        origin: "system",
        summary: `${input.tool} 放行（${result.reasonCode}）`,
        botId: input.botId,
        runId: input.runId,
        conversationId: input.conversationId,
        detail: { tool: input.tool, reasonCode: result.reasonCode },
      });
      return { allowed: true, reasonCode: result.reasonCode };
    }

    if (result.decision === "deny") {
      audit({
        kind: "policy.denied",
        origin: "system",
        summary: `${input.tool} 被拒绝（${result.reasonCode}）`,
        botId: input.botId,
        runId: input.runId,
        conversationId: input.conversationId,
        detail: {
          tool: input.tool,
          reasonCode: result.reasonCode,
          policySteps: result.explanation.map((s) => s.code),
        },
      });
      return { allowed: false, reasonCode: result.reasonCode };
    }

    // ask
    const approval = createApproval({
      botId: input.botId,
      conversationId: input.conversationId,
      runId: input.runId,
      category: result.category,
      question: questionFor(result.reasonCode, result.category),
      tool: input.tool,
      argsSummary: describeApprovalCall(input.tool, input.args),
      reasonCode: result.reasonCode,
      steps: result.explanation,
      scopeHint: result.scopeHint ?? null,
      factsHash: factsHash(input.tool, input.args),
    });

    const decision = await waitForDecision(approval.id, input.signal);
    if (decision === "deny") return { allowed: false, reasonCode: "policy.denied_by_user" };

    // The card was rendered from a fact hash; the call about to run must still match it.
    if (factsHash(input.tool, input.args) !== approval.factsHash) {
      store.decideApproval(approval.id, "denied", null);
      const denied = store.approvalById(approval.id);
      if (denied !== null) emit("approvals.changed", { approval: denied });
      audit({
        kind: "policy.denied",
        origin: "system",
        summary: `${input.tool} 被拒绝（审批事实不一致）`,
        botId: input.botId,
        runId: input.runId,
        conversationId: input.conversationId,
        detail: { tool: input.tool, reasonCode: "deny.approval_mismatch" },
      });
      return { allowed: false, reasonCode: "deny.approval_mismatch" };
    }

    if (decision === "run") {
      if (result.scopeHint !== undefined) input.runGrants.push(result.scopeHint);
    } else if (decision === "always" && result.scopeHint !== undefined) {
      const grant: Grant = {
        id: newId("grt"),
        botId: input.botId,
        conversationId: null,
        category: result.category,
        scope: result.scopeHint,
        createdAt: Date.now(),
        revokedAt: null,
      };
      store.insertGrant(grant);
      emit("grants.changed", { botId: input.botId });
      audit({
        kind: "grant.created",
        origin: "user",
        summary: `保存了一条授权（${grant.category}）`,
        botId: input.botId,
        runId: input.runId,
        conversationId: input.conversationId,
        detail: { reasonCode: result.reasonCode },
      });
    }

    if (request.kind === "web_fetch") {
      try {
        store.addSiteSeen(input.conversationId, new URL(request.url).hostname.toLowerCase());
      } catch {
        // A malformed URL never reaches here: policy denies it earlier.
      }
    }

    return { allowed: true, reasonCode: "approval.granted" };
  }

  function createApproval(input: {
    botId: string;
    conversationId: string;
    runId: string;
    category: GrantCategory;
    question: string;
    tool?: string;
    argsSummary?: string;
    reasonCode: string;
    steps: { code: string; detail?: string }[];
    scopeHint: GrantScope | null;
    factsHash: string;
  }): Approval {
    const now = Date.now();
    const approval: Approval = {
      id: newId("apv"),
      runId: input.runId,
      botId: input.botId,
      conversationId: input.conversationId,
      category: input.category,
      question: input.question,
      ...(input.tool === undefined ? {} : { tool: input.tool }),
      ...(input.argsSummary === undefined || input.argsSummary === ""
        ? {}
        : { argsSummary: input.argsSummary }),
      reasonCode: input.reasonCode,
      steps: input.steps,
      factsHash: input.factsHash,
      scopeHint: input.scopeHint,
      status: "pending",
      decision: null,
      createdAt: now,
      expiresAt: now + config.approvalTtlMs,
      decidedAt: null,
    };
    store.insertApproval(approval);
    notify({
      dedupeKey: `approval:${approval.id}`,
      kind: "approval.pending",
      title: "有一步需要你确认",
      body: approval.question,
      conversationId: approval.conversationId,
      jobId: null,
      approvalId: approval.id,
    });
    postMessage({
      conversationId: input.conversationId,
      runId: input.runId,
      role: "bot",
      authorId: input.botId,
      content: { kind: "approval_card", approvalId: approval.id },
    });
    emit("approvals.changed", { approval });
    audit({
      kind: "approval.requested",
      origin: "system",
      summary: `请求审批：${approval.question}`,
      botId: input.botId,
      runId: input.runId,
      conversationId: input.conversationId,
      detail: { reasonCode: input.reasonCode, decision: "pending" },
    });
    return approval;
  }

  function waitForDecision(
    approvalId: string,
    signal?: AbortSignal,
  ): Promise<"once" | "run" | "always" | "deny"> {
    return new Promise((resolve) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;

      const finish = (decision: "once" | "run" | "always" | "deny"): void => {
        if (settled) return;
        settled = true;
        if (timer !== undefined) clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        waiting.delete(approvalId);
        resolve(decision);
      };

      const onAbort = (): void => {
        if (settled) return;
        store.decideApproval(approvalId, "denied", null);
        const updated = store.approvalById(approvalId);
        if (updated !== null) {
          emit("approvals.changed", { approval: updated });
          audit({
            kind: "approval.resolved",
            origin: "user",
            summary: "审批已取消：运行被停止",
            botId: updated.botId,
            runId: updated.runId,
            conversationId: updated.conversationId,
            detail: { decision: "aborted", reasonCode: updated.reasonCode },
          });
        }
        finish("deny");
      };

      if (signal?.aborted === true) {
        onAbort();
        return;
      }
      signal?.addEventListener("abort", onAbort, { once: true });
      waiting.set(approvalId, finish);

      // Nobody is obliged to answer; the card expires and the run stops cleanly.
      timer = setTimeout(() => {
        if (settled) return;
        store.decideApproval(approvalId, "expired", null);
        const updated = store.approvalById(approvalId);
        if (updated !== null) {
          emit("approvals.changed", { approval: updated });
          audit({
            kind: "approval.expired",
            origin: "system",
            summary: `审批超时：${updated.question}`,
            botId: updated.botId,
            runId: updated.runId,
            conversationId: updated.conversationId,
            detail: { reasonCode: updated.reasonCode, decision: "expired" },
          });
        }
        finish("deny");
      }, config.approvalTtlMs);
    });
  }

  /* ------------------------------------------------------------ tools */

  async function executeTool(req: {
    call: ToolCall;
    bot: Bot;
    conversationId: string;
    runId: string;
    planConfirmed: boolean;
    planId: string | null;
    runGrants: GrantScope[];
    /** The user's turn text, used by the confirmation gate when a plan is submitted. */
    userText: string;
    /** The run's abort signal, so a stop reaches the tool, not just the model loop. */
    signal: AbortSignal;
  }): Promise<ToolResult> {
    const args = (req.call.input ?? {}) as Record<string, unknown>;

    // Only the coordinator may turn a conversation into a plan; a member bot that calls this is
    // almost certainly confused, and a nested plan would be a second source of truth.
    if (req.call.name === "group_plan" && req.bot.role !== "coordinator") {
      return { ok: false, data: null, summary: "只有协调者可以提交计划" };
    }

    const spec = input.tools.find((t) => t.name === req.call.name);
    if (spec === undefined) return { ok: false, data: null, summary: `unknown_tool:${req.call.name}` };

    const ctx: ToolContext = {
      workspace: config.workspace,
      signal: req.signal,
      mcp: {
        listTools: async (serverId: string) => {
          const client = mcpClientFor(serverId);
          return client === null ? [] : client.listTools();
        },
        call: async (serverId: string, tool: string, args: unknown) => {
          const client = mcpClientFor(serverId);
          if (client === null) throw new Error("mcp.unknown_server");
          const result = await client.call(tool, args);
          audit({
            kind: "mcp.called",
            origin: "system",
            summary: `调用 MCP 工具 ${tool}`,
            botId: req.bot.id,
            runId: req.runId,
            conversationId: req.conversationId,
            detail: { serverId, tool },
          });
          return result;
        },
      },
      onMemoryProposal: async (text, scope) => {
        const proposalId = newId("mem");
        store.insertProposal({
          id: proposalId,
          scope,
          ownerId: req.conversationId,
          text,
          layer: "resident",
          reason: "bot_proposed",
        });
        postMessage({
          conversationId: req.conversationId,
          runId: req.runId,
          role: "bot",
          authorId: req.bot.id,
          content: { kind: "memory_card", proposalId },
        });
        emit("memory.proposed", {
          proposal: {
            id: proposalId,
            scope,
            ownerId: req.conversationId,
            text,
            layer: "resident",
            reason: "bot_proposed",
            status: "pending",
          },
        });
        return { proposalId };
      },
      onSubmitPlan: async (planInput) =>
        submitPlan({
          conversationId: req.conversationId,
          originRunId: req.runId,
          userText: req.userText,
          steps: planInput.steps,
          ...(planInput.budgetUsd === undefined ? {} : { budgetUsd: planInput.budgetUsd }),
          ...(planInput.estimatedUsd === undefined ? {} : { estimatedUsd: planInput.estimatedUsd }),
        }),
      skillDir: config.skillDir,
    };

    return spec.run(ctx, args);
  }

  function postToolCall(input: {
    conversationId: string;
    runId: string;
    botId: string;
    tool: string;
    inputSummary: string;
    status: string;
    resultSummary?: string;
  }): void {
    const allowed = ["allowed", "asked", "denied", "ok", "failed"] as const;
    const status = (allowed as readonly string[]).includes(input.status)
      ? (input.status as (typeof allowed)[number])
      : input.status === "ok"
        ? "ok"
        : "failed";
    // A plan's arguments are a wall of JSON; the plan card is the readable representation.
    const displayInput = input.tool === "group_plan" ? "提交执行计划" : input.inputSummary;
    postMessage({
      conversationId: input.conversationId,
      runId: input.runId,
      role: "bot",
      authorId: input.botId,
      content: {
        kind: "tool_call",
        call: {
          tool: input.tool,
          argsSummary: displayInput.slice(0, 200),
          status,
          ...(input.resultSummary === undefined
            ? {}
            : { resultSummary: input.resultSummary.slice(0, 200) }),
        },
      },
    });
  }

  /* --------------------------------------------------------- plans */

  async function submitPlan(input: {
    conversationId: string;
    originRunId: string;
    userText: string;
    steps: unknown[];
    budgetUsd?: number;
    estimatedUsd?: number;
  }): Promise<ToolResult> {
    const { validatePlan } = await import("@botcrew/orchestration");
    const bots = store.activeBots();
    const verdict = validatePlan(
      { steps: input.steps, budgetUsd: input.budgetUsd ?? config.budgetUsd },
      {
        botIds: new Set(bots.map((b) => b.id)),
        roles: new Set(bots.map((b) => b.role as string)),
      },
    );
    if (!verdict.ok) {
      return { ok: false, data: verdict, summary: `${verdict.reasonCode} @ ${verdict.at}` };
    }

    // The model does not get to set its own spending limit, and its cost estimate is only a
    // hint. The server clamps the budget to its own cap and estimates from step count.
    const budgetUsd = Math.min(
      Math.max(input.budgetUsd ?? config.budgetUsd, 0.01),
      config.budgetUsd,
    );
    const estimatedUsd = Math.max(0.02 * verdict.steps.length, 0.01);

    const plan = engine.createPlan({
      conversationId: input.conversationId,
      originRunId: input.originRunId,
      steps: verdict.steps,
      budgetUsd,
      userText: input.userText,
      estimatedUsd,
      costThresholdUsd: config.confirmCostUsd,
      writesOutsideWorkspace: false,
    });

    postPlanCard(input.conversationId, plan.id, input.originRunId);
    audit({
      kind: "plan.created",
      origin: "plan",
      summary: `计划已生成：${plan.steps.length} 步，预算 $${budgetUsd}`,
      botId: null,
      runId: input.originRunId,
      conversationId: input.conversationId,
      detail: { planId: plan.id, budgetUsd, estimatedUsd },
    });
    publishPlan(plan);
    return {
      ok: true,
      data: { planId: plan.id },      summary: `计划已生成，${plan.steps.length} 步，等待用户确认`,
      stopAfter: true,
    };
  }

  function postPlanCard(conversationId: string, planId: string, runId: string): void {
    postMessage({
      conversationId,
      runId,
      role: "bot",
      authorId: null,
      content: { kind: "plan_card", planId },
    });
  }

  /* ------------------------------------------------------ step dispatch */

  const engine: Engine = createEngine({
    store,
    verifier,
    now: () => Date.now(),
    dispatch: dispatchStep,
    onOutcomeSaved: publishPlan,
    onBlocked: (planId, stepId, reason) => {
      const plan = store.loadPlan(planId);
      if (plan === null) return;
      postMessage({
        conversationId: plan.conversationId,
        runId: null,
        role: "bot",
        authorId: null,
        content: {
          kind: "handoff_card",
          planId,
          stepId,
          reason: blockedReasonText(reason).slice(0, 200),
        },
      });
    },
  });

  async function dispatchStep(fact: StepFact): Promise<{ runId: string; done: Promise<StepOutcome> }> {
    // A manual retry needs a distinct key; otherwise the crashed/failed run with the same
    // (plan, step, attempt) would be returned as if the work were already in flight.
    const key = `${fact.planId}:${fact.stepId}:${fact.attempt}:${fact.retrySeq ?? 0}`;
    const existing = store.runByDispatchKey(key);
    if (existing !== null) {
      // The same dispatch key never starts a second run. If the old run is dead (process
      // restart), recovery has already marked the step interrupted; reporting success here is
      // what used to turn "never ran" into "done".
      return {
        runId: existing.id,
        done: Promise.resolve({ ok: false, text: "", stop: "run_interrupted" }),
      };
    }

    const plan = store.loadPlan(fact.planId);
    if (plan === null) throw new Error("plan.not_found");
    const step = plan.steps.find((s) => s.id === fact.stepId);
    if (step === undefined) throw new Error("step.not_found");

    const bot = resolveOwner(step);
    if (bot === null) throw new Error("owner.unresolved");

    const runId = newId("run");
    store.createRun({
      id: runId,
      conversationId: plan.conversationId,
      botId: bot.id,
      kind: "step",
      planId: plan.id,
      stepId: step.id,
      dispatchKey: key,
      status: "running",
      errorCode: null,
      startedAt: Date.now(),
      finishedAt: null,
    });
    emit("chat.runState", { runId, status: "running", activity: null });
    audit({
      kind: "run.started",
      origin: "plan",
      summary: `${bot.name} 开始执行步骤 ${step.id}`,
      botId: bot.id,
      runId,
      conversationId: plan.conversationId,
      detail: { planId: plan.id, stepId: step.id },
    });

    const done = runStep({ plan, step, bot, runId });
    return { runId, done };
  }

  function resolveOwner(step: PlanStepView): Bot | null {
    if ("botId" in step.owner) return store.botById(step.owner.botId);
    return store.botByRole(step.owner.role);
  }

  function usageSummary(now: number = Date.now(), apiKeyId: string | null = null): UsageSummary {
    const today = new Date(now);
    today.setHours(0, 0, 0, 0);
    const tomorrow = new Date(today);
    tomorrow.setDate(today.getDate() + 1);
    const since = today.getTime();
    const resetsAt = tomorrow.getTime();
    const key = apiKeyId === null ? null : store.apiKeyById(apiKeyId);
    const totals = store.usageSince(since, apiKeyId);
    const limitUsd = key === null ? config.dailyBudgetUsd : key.dailyBudgetUsd;
    return {
      since,
      resetsAt,
      limitUsd,
      spentUsd: totals.usd,
      remainingUsd: limitUsd === 0 ? null : Math.max(0, limitUsd - totals.usd),
      calls: totals.calls,
      inputTokens: totals.inputTokens,
      outputTokens: totals.outputTokens,
    };
  }

  function exportUsage(
    apiKeyId: string | null = null,
    since?: number,
    until?: number,
  ): UsageExport {
    const now = Date.now();
    const defaultSince = new Date();
    defaultSince.setDate(1);
    defaultSince.setHours(0, 0, 0, 0);
    const start = since ?? defaultSince.getTime();
    const end = until ?? now;
    if (!Number.isFinite(start) || !Number.isFinite(end) || start > end) {
      throw new Error("usage.invalid_range");
    }
    if (end - start > 366 * 24 * 60 * 60 * 1000) {
      throw new Error("usage.range_too_large");
    }
    const rows = store.usageEvents(start, end, apiKeyId);
    const escape = (value: string): string =>
      /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
    const lines = [
      "created_at,plan_id,step_id,bot_id,api_key_id,model,input_tokens,output_tokens,usd",
      ...rows.map((row) =>
        [
          new Date(row.createdAt).toISOString(),
          row.planId ?? "",
          row.stepId ?? "",
          row.botId ?? "",
          row.apiKeyId ?? "",
          escape(row.model),
          String(row.inputTokens),
          String(row.outputTokens),
          row.usd.toFixed(6),
        ].join(","),
      ),
    ];
    return {
      filename: `botcrew-usage-${new Date(end).toISOString().slice(0, 10)}.csv`,
      csv: `${lines.join("\n")}\n`,
      count: rows.length,
    };
  }

  function dailyBudgetExceeded(now: number = Date.now(), apiKeyId: string | null = null): boolean {
    if (config.dailyBudgetUsd > 0 && usageSummary(now).spentUsd >= config.dailyBudgetUsd) {
      return true;
    }
    if (apiKeyId !== null) {
      const key = store.apiKeyById(apiKeyId);
      if (key !== null && key.dailyBudgetUsd > 0) {
        if (usageSummary(now, apiKeyId).spentUsd >= key.dailyBudgetUsd) return true;
      }
    }
    return false;
  }

  function assertApiKeyQuota(apiKeyId: string): void {
    const key = store.apiKeyById(apiKeyId);
    if (key === null || !key.enabled) throw new Error("api_key.invalid");
    if (key.dailyBudgetUsd > 0) {
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      if (store.usageSince(today.getTime(), apiKeyId).usd >= key.dailyBudgetUsd) {
        throw new Error("api_key.quota_exceeded");
      }
    }
  }

  function listApiKeys(): ApiKey[] {
    return store.apiKeys();
  }

  function createApiKey(name: string, dailyBudgetUsd: number): ApiKeyCreated {
    const trimmed = name.trim();
    if (trimmed === "") throw new Error("api_key.name_required");
    const secret = randomBytes(24).toString("base64url");
    const key: ApiKey = {
      id: newId("key"),
      name: trimmed.slice(0, 40),
      prefix: secret.slice(0, 8),
      dailyBudgetUsd: Math.max(0, Math.min(1000, dailyBudgetUsd)),
      enabled: true,
      createdAt: Date.now(),
      lastUsedAt: null,
    };
    store.insertApiKey(key, createHash("sha256").update(secret).digest("hex"));
    audit({
      kind: "api_key.created",
      origin: "user",
      summary: `新建 API key：${key.name}`,
      botId: null,
      runId: null,
      conversationId: null,
      detail: { decision: key.prefix },
    });
    return { key, secret };
  }

  function revokeApiKey(keyId: string): boolean {
    const key = store.apiKeyById(keyId);
    if (key === null) return false;
    const revoked = store.revokeApiKey(keyId);
    if (revoked !== null) {
      audit({
        kind: "api_key.revoked",
        origin: "user",
        summary: `撤销 API key：${key.name}`,
        botId: null,
        runId: null,
        conversationId: null,
        detail: { decision: key.prefix },
      });
    }
    return revoked !== null;
  }

  async function runStep(input: {
    plan: Plan;
    step: PlanStepView;
    bot: Bot;
    runId: string;
  }): Promise<StepOutcome> {
    const { plan, step, bot, runId } = input;
    const requestedModel = bot.model.trim();
    const model =
      requestedModel === "" ? modelSource.current() : modelSource.forModel(requestedModel);
    const modelName =
      requestedModel === "" ? modelSource.settings().model.model : requestedModel;

    if (model === null) {
      store.finishRun(runId, "failed", "model.unavailable");
      audit({
        kind: "run.finished",
        origin: "system",
        summary: `步骤 ${step.id} 未执行：模型未配置`,
        botId: bot.id,
        runId,
        conversationId: plan.conversationId,
        detail: { planId: plan.id, stepId: step.id, reasonCode: "model.unavailable" },
      });
      emit("chat.runState", { runId, status: "failed", activity: null });
      return { ok: false, text: "", stop: "model_unavailable" };
    }

    const apiKeyId = store.jobByPlanId(plan.id)?.apiKeyId ?? null;
    if (dailyBudgetExceeded(Date.now(), apiKeyId)) {
      store.finishRun(runId, "failed", "budget.daily_exceeded");
      audit({
        kind: "run.finished",
        origin: "system",
        summary: `步骤 ${step.id} 未执行：今日预算已用完`,        botId: bot.id,
        runId,
        conversationId: plan.conversationId,
        detail: { planId: plan.id, stepId: step.id, reasonCode: "budget.daily_exceeded" },
      });
      emit("chat.runState", { runId, status: "failed", activity: null });
      return { ok: false, text: "", stop: "budget" };
    }

    const upstream = collectUpstreamNotes(plan, step);
    const job = store.jobByPlanId(plan.id);
    const context = promptContext(bot, plan.conversationId, step.task, job?.projectId ?? null);
    const prompt = buildPrompt({
      bot,
      toolCatalog: toolCatalog(),
      team: store.activeBots().map((member) => ({ name: member.name, role: member.role })),
      task: step.task,
      stepContext: step,
      upstreamNotes: upstream,
      unmet: step.unmet,
      ...(context.memoryBlock === undefined ? {} : { memoryBlock: context.memoryBlock }),
      ...(context.kbBlock === undefined ? {} : { kbBlock: context.kbBlock }),
    });

    const controller = new AbortController();
    controls.set(runId, { abort: () => controller.abort() });
    const runGrants: GrantScope[] = plan.autoApproveScopes.map((category) => ({
      kind: "category" as const,
      category,
    }));
    // One budget object per run: the session accumulates into it and `finally` writes it back
    // to the plan. A fresh literal at every call site meant the spend was computed then lost.
    const budget = { limitUsd: plan.budgetUsd, spentUsd: plan.spentUsd };
    const startingSpent = plan.spentUsd;

    const emitDelta = (text: string): void => {
      emit("chat.delta", { runId, messageId: runId, text });
    };

    let text = "";
    let finalStatus: RunStatus = "failed";
    try {
      const result = await runTurn({
        prompt,
        signal: controller.signal,
        deps: {
          model,
          tools: toolsForModel(),
          strictPrompt: true,
          budget,
          emit: (event: SessionEvent) => {
            if (event.kind === "delta") emitDelta(event.text);
            if (event.kind === "activity") {
              emit("chat.runState", { runId, status: "running", activity: event });
            }
            if (event.kind === "tool") {
              postToolCall({
                conversationId: plan.conversationId,
                runId,
                botId: bot.id,
                tool: event.call.tool,
                inputSummary: event.call.inputSummary,
                status: event.call.status,
                ...(event.call.resultSummary === undefined
                  ? {}
                  : { resultSummary: event.call.resultSummary }),
              });
            }
            if (event.kind === "usage") {
              store.insertUsage({
                id: newId("use"),
                runId,
                conversationId: plan.conversationId,
                planId: plan.id,
                apiKeyId,
                stepId: step.id,
                botId: bot.id,
                model: modelName,
                inputTokens: event.inputTokens,
                outputTokens: event.outputTokens,
                usd: event.usd,
                createdAt: Date.now(),
              });
            }
          },
          authorize: async (call, meta) =>
            authorize({
              botId: bot.id,
              conversationId: plan.conversationId,
              runId,
              tool: call.name,
              args: (call.input ?? {}) as Record<string, unknown>,
              planConfirmed: plan.confirmedByUser,
              runGrants,
              budgetLimit: budget.limitUsd,
              budgetSpent: budget.spentUsd,
              signal: controller.signal,
              ...(meta.write ? {} : {}),
            }),
          execute: (call) =>
            executeTool({
              call,
              bot,
              conversationId: plan.conversationId,
              runId,
              planConfirmed: plan.confirmedByUser,
              planId: plan.id,
              runGrants,
              userText: step.task,
              signal: controller.signal,
            }),
        },
      });
      text = result.text;
      finalStatus =
        result.stop === "done" ? "done" : result.stop === "aborted" ? "aborted" : "failed";
      store.finishRun(runId, finalStatus, finalStatus === "failed" ? result.stop : null);
      if (text.trim() !== "") {
        postMessage({
          conversationId: plan.conversationId,
          runId,
          role: "bot",
          authorId: bot.id,
          content: { kind: "text", text },
        });
      }
      return {
        ok: finalStatus === "done",
        text,
        stop: result.stop satisfies StopReason,
        ...(result.reason === undefined ? {} : { reason: result.reason }),
      };
    } catch (error) {
      finalStatus = "failed";
      store.finishRun(runId, "failed", "internal");
      return { ok: false, text, stop: "error", reason: (error as Error).message };
    } finally {
      await recordArtifacts(plan.id, step.id).catch(() => undefined);
      addSpend(plan.id, budget.spentUsd - startingSpent);
      controls.delete(runId);
      emit("chat.runState", { runId, status: finalStatus, activity: null });
    }
  }

  /**
   * Add one run's spend to its plan. Additive, not "max": parallel steps each start from the
   * same snapshot, so writing the larger snapshot silently lost the other run's cost.
   */
  function addSpend(planId: string, deltaUsd: number): void {
    if (!(deltaUsd > 0)) return;
    const updated = store.transaction((tx) => {
      const current = store.loadPlan(planId);
      if (current === null) return null;
      const next = {
        ...current,
        spentUsd: Math.round((current.spentUsd + deltaUsd) * 1e6) / 1e6,
      };
      tx.savePlan(next);
      return next;
    });
    if (updated !== null) publishPlan(updated);
  }

  /* -------------------------------------------------------- artifacts */

  /**
   * Capture the files a step declared. Called after the step's run finishes and after a human
   * takeover, so the artifact list reflects what is actually on disk — including a failed
   * attempt that wrote something the acceptance later rejected.
   */
  async function recordArtifacts(planId: string, stepId: string): Promise<void> {
    const plan = store.loadPlan(planId);
    if (plan === null) return;
    const step = plan.steps.find((candidate) => candidate.id === stepId);
    if (step === undefined) return;

    let changed = false;
    for (const deliverable of step.deliverables) {
      const resolved = await resolveWorkspacePath(config.workspace, deliverable.path);
      if (!resolved.ok) continue;
      try {
        const stat = await fs.stat(resolved.abs);
        if (!stat.isFile() || stat.size > MAX_ARTIFACT_CAPTURE_BYTES) continue;
        const bytes = await fs.readFile(resolved.abs);
        const sha256 = createHash("sha256").update(bytes).digest("hex");
        const inserted = store.insertArtifact({
          id: newId("art"),
          conversationId: plan.conversationId,
          planId: plan.id,
          stepId: step.id,
          runId: step.runId,
          path: deliverable.path.replace(/\\/g, "/"),
          kind: deliverable.kind,
          bytes: bytes.byteLength,
          sha256,
          createdAt: Date.now(),
          acceptedAt: null,
        });
        changed = changed || inserted;
      } catch {
        // Missing/unreadable: acceptance is the thing that reports it, not this helper.
      }
    }

    if (changed) {
      emit("artifacts.changed", { conversationId: plan.conversationId });
      audit({
        kind: "file.written",
        origin: "plan",
        summary: `捕获交付物：${step.deliverables.map((d) => d.path).join("、")}`,
        botId: null,
        runId: step.runId,
        conversationId: plan.conversationId,
        detail: { planId: plan.id, stepId: step.id },
      });
    }
  }

  async function readArtifact(artifactId: string): Promise<ArtifactRead> {
    const artifact = store.artifactById(artifactId);
    if (artifact === null) throw new Error("artifact.not_found");

    const version = store.artifactVersion(artifactId);
    if (version !== null) {
      return {
        artifact,
        text: version.content,
        truncated: false,
        stale: version.sha256 !== artifact.sha256,
      };
    }

    const resolved = await resolveWorkspacePath(config.workspace, artifact.path);
    if (!resolved.ok) throw new Error("artifact.outside_workspace");
    let stat;
    try {
      stat = await fs.stat(resolved.abs);
    } catch {
      throw new Error("artifact.missing");
    }
    if (!stat.isFile()) throw new Error("artifact.not_a_file");
    if (stat.size > MAX_ARTIFACT_READ_BYTES) throw new Error("artifact.too_large");

    const bytes = await fs.readFile(resolved.abs);
    const stale = createHash("sha256").update(bytes).digest("hex") !== artifact.sha256;
    const textual =
      artifact.kind === "md" ||
      artifact.kind === "html" ||
      artifact.kind === "svg" ||
      artifact.kind === "json";

    if (!textual) {
      return { artifact, base64: bytes.toString("base64"), truncated: false, stale };
    }
    const text = bytes.toString("utf8");
    if (text.length > MAX_ARTIFACT_TEXT_CHARS) {
      return {
        artifact,
        text: text.slice(0, MAX_ARTIFACT_TEXT_CHARS),
        truncated: true,
        stale,
      };
    }
    return { artifact, text, truncated: false, stale };
  }

  async function writeArtifact(artifactId: string, content: string): Promise<ArtifactRead> {
    const artifact = store.artifactById(artifactId);
    if (artifact === null) throw new Error("artifact.not_found");
    const current = await readArtifact(artifactId);
    if (current.text === undefined) throw new Error("artifact.binary_not_editable");
    if (content.length > MAX_ARTIFACT_TEXT_CHARS) throw new Error("artifact.too_large");
    const currentSha = createHash("sha256").update(current.text, "utf8").digest("hex");
    store.saveArtifactVersion(artifact.id, current.text, currentSha, Date.now());
    const resolved = await resolveWorkspacePath(config.workspace, artifact.path);
    if (!resolved.ok) throw new Error("artifact.outside_workspace");
    await fs.mkdir(dirname(resolved.abs), { recursive: true });
    await fs.writeFile(resolved.abs, content, "utf8");
    const bytes = Buffer.byteLength(content, "utf8");
    const sha256 = createHash("sha256").update(content, "utf8").digest("hex");
    const next: Artifact = {
      ...artifact,
      id: newId("art"),
      runId: null,
      bytes,
      sha256,
      createdAt: Date.now(),
      acceptedAt: null,
    };
    store.insertArtifact(next);
    store.saveArtifactVersion(next.id, content, sha256, next.createdAt);
    audit({
      kind: "artifact.edited",
      origin: "user",
      summary: `编辑交付物：${artifact.path}`,
      botId: null,
      runId: null,
      conversationId: artifact.conversationId,
      detail: { path: artifact.path.slice(0, 300), planId: artifact.planId, decision: "edited" },
    });
    emit("artifacts.changed", { conversationId: artifact.conversationId });
    const persisted =
      store.artifactById(next.id) ??
      store
        .artifacts(artifact.conversationId, artifact.planId)
        .find((candidate) => candidate.path === artifact.path && candidate.sha256 === sha256);
    if (persisted === undefined) throw new Error("artifact.write_failed");
    return readArtifact(persisted.id);
  }

  function acceptArtifact(artifactId: string): Artifact {
    const updated = store.acceptArtifact(artifactId);
    if (updated === null) throw new Error("artifact.not_found");
    audit({
      kind: "artifact.accepted",
      origin: "user",
      summary: `采纳交付物：${updated.path}`,
      botId: null,
      runId: updated.runId,
      conversationId: updated.conversationId,
      detail: { path: updated.path.slice(0, 300), planId: updated.planId },
    });
    emit("artifacts.changed", { conversationId: updated.conversationId });
    return updated;
  }

  /* ------------------------------------------------------------- jobs */

  function jobStatus(plan: Plan | null): Job["status"] {
    if (plan === null) return "awaiting_confirmation";
    switch (plan.status) {
      case "pending":
        return "awaiting_confirmation";
      case "started":
        return "running";
      case "blocked":
        return "blocked";
      case "done":
        return "done";
      case "partial":
        return "partial";
      case "abandoned":
        return "abandoned";
      default:
        return "awaiting_confirmation";
    }
  }

  function withJobStatus(job: Job): Job {
    return { ...job, status: jobStatus(job.planId === null ? null : store.planById(job.planId)) };
  }

  function listBots(): Bot[] {
    return store.bots();
  }

  function ensureBotName(name: string, exceptId: string | null): string {
    const trimmed = name.trim();
    if (trimmed === "") throw new Error("bot.name_required");
    const taken = store
      .bots()
      .some((bot) => bot.id !== exceptId && bot.name.toLowerCase() === trimmed.toLowerCase());
    if (taken) throw new Error("bot.name_taken");
    return trimmed;
  }

  function createBot(input: {
    name: string;
    role: Bot["role"];
    model?: string;
    norms?: string;
  }): Bot {
    const bot: Bot = {
      id: newId("bot"),
      name: ensureBotName(input.name, null),
      role: input.role,
      model: input.model?.trim() ?? "",
      norms: input.norms ?? "",
      archived: false,
      createdAt: Date.now(),
    };
    store.insertBot(bot);
    audit({
      kind: "bot.created",
      origin: "user",
      summary: `新建 Bot：${bot.name}`,
      botId: bot.id,
      runId: null,
      conversationId: null,
      detail: { decision: bot.role },
    });
    emit("bots.changed", { bot });
    return bot;
  }

  function updateBot(
    botId: string,
    input: { name?: string; role?: Bot["role"]; model?: string; norms?: string },
  ): Bot {
    const current = store.botById(botId);
    if (current === null) throw new Error("bot.not_found");
    const nextRole = input.role ?? current.role;
    if (
      current.role === "coordinator" &&
      nextRole !== "coordinator" &&
      store.activeBots().filter((bot) => bot.role === "coordinator").length <= 1
    ) {
      throw new Error("bot.last_coordinator");
    }
    const bot: Bot = {
      ...current,
      name: input.name === undefined ? current.name : ensureBotName(input.name, botId),
      role: nextRole,
      model: input.model === undefined ? current.model : input.model.trim(),
      norms: input.norms === undefined ? current.norms : input.norms,
    };
    store.updateBot(bot);
    audit({
      kind: "bot.updated",
      origin: "user",
      summary: `更新 Bot：${bot.name}`,
      botId: bot.id,
      runId: null,
      conversationId: null,
      detail: { decision: bot.role },
    });
    emit("bots.changed", { bot });
    return bot;
  }

  function setBotArchived(botId: string, archived: boolean): Bot {
    const bot = store.botById(botId);
    if (bot === null) throw new Error("bot.not_found");
    if (archived) {
      const active = store.activeBots();
      if (active.length <= 1) throw new Error("bot.last_bot");
      if (bot.role === "coordinator" && active.filter((b) => b.role === "coordinator").length <= 1) {
        throw new Error("bot.last_coordinator");
      }
    }
    const updated = store.setBotArchived(botId, archived);
    if (updated === null) throw new Error("bot.not_found");
    audit({
      kind: "bot.archived",
      origin: "user",
      summary: `${archived ? "归档" : "恢复"} Bot：${updated.name}`,
      botId: updated.id,
      runId: null,
      conversationId: null,
      detail: { decision: archived ? "archived" : "active" },
    });
    emit("bots.changed", { bot: updated });
    return updated;
  }

  function listTemplates(): Template[] {
    return [
      ...listBuiltinTemplates(),
      ...store.customTemplates().map(({ steps: _steps, createdAt: _createdAt, ...meta }) => meta),
    ];
  }

  function fillTemplate(value: unknown, topic: string, dir: string): unknown {
    if (typeof value === "string") {
      return value.replaceAll("{{topic}}", topic).replaceAll("{{dir}}", dir);
    }
    if (Array.isArray(value)) return value.map((item) => fillTemplate(item, topic, dir));
    if (typeof value === "object" && value !== null) {
      return Object.fromEntries(
        Object.entries(value).map(([key, item]) => [key, fillTemplate(item, topic, dir)]),
      );
    }
    return value;
  }

  function resolveTemplate(
    templateId: string,
  ): { meta: Template; steps: (topic: string, dir: string) => GroupPlanStep[] } | null {
    const builtin = findBuiltinTemplate(templateId);
    if (builtin !== null) return { meta: builtin.meta, steps: builtin.steps };
    const custom = store.customTemplateById(templateId);
    if (custom === null) return null;
    return {
      meta: {
        id: custom.id,
        name: custom.name,
        description: custom.description,
        topicLabel: custom.topicLabel,
        defaultTitle: custom.defaultTitle,
        budgetUsd: custom.budgetUsd,
        source: "custom",
      },
      steps: (topic, dir) => fillTemplate(custom.steps, topic, dir) as GroupPlanStep[],
    };
  }

  function importTemplate(input: {
    name: string;
    description: string;
    topicLabel: string;
    defaultTitle: string;
    budgetUsd: number;
    steps: unknown[];
  }): Template {
    let steps: GroupPlanStep[];
    try {
      steps = input.steps.map((step) => PlanStepSpecSchema.parse(step)) as GroupPlanStep[];
    } catch {
      throw new Error("template.invalid_steps");
    }
    const name = input.name.trim();
    if (name === "") throw new Error("template.name_required");
    if (listTemplates().some((template) => template.name === name)) {
      throw new Error("template.name_taken");
    }
    const bots = store.activeBots();
    const verdict = validatePlan(
      {
        steps: fillTemplate(steps, "topic", "out/import-check") as GroupPlanStep[],
        budgetUsd: input.budgetUsd,
      },
      { botIds: new Set(bots.map((bot) => bot.id)), roles: new Set(bots.map((bot) => bot.role)) },
    );
    if (!verdict.ok) throw new Error(`template.invalid_plan:${verdict.reasonCode}`);
    const slug = name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 24);
    const base = `custom-${slug === "" ? "template" : slug}`;
    let id = base;
    let suffix = 1;
    while (resolveTemplate(id) !== null) {
      id = `${base.slice(0, 32)}-${suffix}`;
      suffix += 1;
    }
    const template: Template = {
      id,
      name,
      description: input.description,
      topicLabel: input.topicLabel,
      defaultTitle: input.defaultTitle,
      budgetUsd: input.budgetUsd,
      source: "custom",
    };
    store.insertCustomTemplate({
      ...template,
      steps,
      createdAt: Date.now(),
    });
    audit({
      kind: "template.imported",
      origin: "user",
      summary: `导入模板：${name}`,
      botId: null,
      runId: null,
      conversationId: null,
      detail: { templateId: id },
    });
    return template;
  }

  function exportTemplate(templateId: string): TemplateExport {
    const custom = store.customTemplateById(templateId);
    if (custom === null) throw new Error("template.not_found");
    return {
      id: custom.id,
      name: custom.name,
      description: custom.description,
      topicLabel: custom.topicLabel,
      defaultTitle: custom.defaultTitle,
      budgetUsd: custom.budgetUsd,
      steps: custom.steps as TemplateExport["steps"],
    };
  }

  function deleteTemplate(templateId: string): boolean {
    if (findBuiltinTemplate(templateId) !== null) throw new Error("template.builtin_locked");
    const removed = store.deleteCustomTemplate(templateId);
    if (removed) {
      audit({
        kind: "template.deleted",
        origin: "user",
        summary: `删除模板：${templateId}`,
        botId: null,
        runId: null,
        conversationId: null,
        detail: { templateId },
      });
    }
    return removed;
  }

  function listJobs(
    limit = 50,
    offset = 0,
    apiKeyId: string | null = null,
    projectId: string | null = null,
  ): Job[] {
    return store.jobs(limit, offset, apiKeyId, projectId).map(withJobStatus);
  }

  function getJob(jobId: string): JobView | null {
    const job = store.jobById(jobId);
    if (job === null) return null;
    return {
      job: withJobStatus(job),
      plan: job.planId === null ? null : store.planById(job.planId),
    };
  }

  function listProjects(includeArchived = false): Project[] {
    return store.projects(includeArchived);
  }

  function createProject(input: {
    name: string;
    description?: string;
    instructions?: string;
  }): Project {
    const name = input.name.trim();
    if (name === "") throw new Error("project.name_required");
    if (store.projects(true).some((project) => project.name === name)) {
      throw new Error("project.name_taken");
    }
    const now = Date.now();
    const project: Project = {
      id: newId("proj"),
      name,
      description: (input.description ?? "").trim(),
      instructions: (input.instructions ?? "").trim(),
      archived: false,
      createdAt: now,
      updatedAt: now,
    };
    store.insertProject(project);
    void fs.mkdir(join(config.workspace, "projects", project.id, "kb"), { recursive: true }).catch(
      () => undefined,
    );
    audit({
      kind: "project.created",
      origin: "user",
      summary: `新建项目：${project.name}`,
      botId: null,
      runId: null,
      conversationId: null,
      detail: { decision: project.id },
    });
    return project;
  }

  function updateProject(
    projectId: string,
    input: { name?: string; description?: string; instructions?: string; archived?: boolean },
  ): Project {
    if (input.name !== undefined) {
      const name = input.name.trim();
      if (name === "") throw new Error("project.name_required");
      if (
        store
          .projects(true)
          .some((project) => project.id !== projectId && project.name === name)
      ) {
        throw new Error("project.name_taken");
      }
    }
    const updated = store.updateProject(
      projectId,
      {
        ...(input.name === undefined ? {} : { name: input.name.trim() }),
        ...(input.description === undefined ? {} : { description: input.description.trim() }),
        ...(input.instructions === undefined
          ? {}
          : { instructions: input.instructions.trim() }),
        ...(input.archived === undefined ? {} : { archived: input.archived }),
      },
      Date.now(),
    );
    if (updated === null) throw new Error("project.not_found");
    audit({
      kind: "project.updated",
      origin: "user",
      summary: `更新项目：${updated.name}`,
      botId: null,
      runId: null,
      conversationId: null,
      detail: { decision: updated.archived ? "archived" : "active" },
    });
    return updated;
  }

  async function createJob(input: {
    weeklyRefs?: string;
    templateId: string;
    title?: string;
    topic: string;
    projectId?: string | null;
    apiKeyId?: string | null;
  }): Promise<JobCreateResult> {
    const template = resolveTemplate(input.templateId);
    if (template === null) throw new Error("template.not_found");
    const topic = input.topic.trim();
    if (topic === "") throw new Error("job.topic_required");
    const apiKeyId = input.apiKeyId ?? null;
    const projectId = input.projectId ?? null;
    const project = projectId === null ? null : store.projectById(projectId);
    if (projectId !== null && (project === null || project.archived)) {
      throw new Error("project.not_found");
    }
    if (apiKeyId !== null) assertApiKeyQuota(apiKeyId);

    const bots = store.activeBots();
    if (bots.length === 0) throw new Error("no_bot");

    const jobId = newId("job");
    const title = (input.title?.trim() || `${template.meta.defaultTitle}：${topic}`).slice(0, 80);
    const conversationId = newId("conv");
    const conversation: Conversation = {
      id: conversationId,
      kind: "group",
      title,
      members: bots.map((bot) => bot.id),
      createdAt: Date.now(),
    };
    store.insertConversation(conversation);

    const dir = `out/${jobId.slice(-8)}`;
    const rawSteps = template.steps(topic, dir);
    // Only a scheduled report has an authoritative project snapshot. Keep the rule
    // on the plan so retries and recovery verify against the same input.
    if (input.templateId === "project-weekly" && input.weeklyRefs !== undefined) {
      const report = rawSteps.find(step => step.id === "weekly");
      if (!report) throw new Error("template.invalid_steps");
      report.acceptance.push({
        id: "acc_refs", check: "task_refs", target: "weekly", value: input.weeklyRefs,
        label: "核对项目编号、当前状态和必引任务",
      });
    }
    const verdict = validatePlan(
      { steps: rawSteps, budgetUsd: template.meta.budgetUsd },
      { botIds: new Set(bots.map((bot) => bot.id)), roles: new Set(bots.map((bot) => bot.role)) },
    );
    if (!verdict.ok) throw new Error(`plan.invalid:${verdict.reasonCode}`);

    const budgetUsd = Math.min(template.meta.budgetUsd, config.budgetUsd);
    const plan = engine.createPlan({
      conversationId,
      originRunId: newId("run"),
      steps: verdict.steps,
      budgetUsd,
      userText: topic,
      estimatedUsd: Math.max(0.02 * verdict.steps.length, 0.01),
      costThresholdUsd: config.confirmCostUsd,
      writesOutsideWorkspace: false,
    });

    store.insertJob({
      id: jobId,
      conversationId,
      planId: plan.id,
      apiKeyId,
      projectId,
      title,
      templateId: template.meta.id,
      status: "awaiting_confirmation",
      createdAt: Date.now(),
      updatedAt: Date.now(),
      acceptedAt: null,
    });

    postPlanCard(conversationId, plan.id, plan.originRunId);
    audit({
      kind: "job.created",
      origin: "user",
      summary: `新建任务：${title}`,
      botId: null,
      runId: null,
      conversationId,
      detail: { jobId, planId: plan.id, templateId: template.meta.id },
    });
    publishPlan(plan);
    emit("conversations.changed", { conversation });
    emit("jobs.changed", { job: withJobStatus(store.jobById(jobId)!) });
    return { job: withJobStatus(store.jobById(jobId)!), plan };
  }

  function acceptJob(jobId: string): Job {
    const job = store.jobById(jobId);
    if (job === null) throw new Error("job.not_found");
    const plan = job.planId === null ? null : store.planById(job.planId);
    if (plan === null || (plan.status !== "done" && plan.status !== "partial")) {
      throw new Error("job.not_done");
    }
    const updated = store.acceptJob(jobId);
    if (updated === null) throw new Error("job.not_found");
    audit({
      kind: "job.accepted",
      origin: "user",
      summary: `采纳任务：${updated.title}`,
      botId: null,
      runId: null,
      conversationId: updated.conversationId,
      detail: { jobId: updated.id, planId: updated.planId ?? undefined },
    });
    const accepted = withJobStatus(updated);
    emit("jobs.changed", { job: accepted });
    emit("artifacts.changed", { conversationId: updated.conversationId });
    return accepted;
  }

  function jobReceipt(jobId: string): JobReceipt {
    const job = store.jobById(jobId);
    if (job === null) throw new Error("job.not_found");
    const plan = job.planId === null ? null : store.planById(job.planId);
    const artifacts = plan === null ? [] : store.artifacts(job.conversationId, plan.id);
    const approvals = store
      .approvals("all")
      .filter(
        (approval) =>
          approval.conversationId === job.conversationId &&
          approval.createdAt >= job.createdAt,
      );
    const audits = store.auditForConversation(job.conversationId, 120);
    const usage = plan === null ? [] : store.usageForPlan(plan.id);
    const html = renderReceiptHtml(
      withJobStatus(job),
      plan,
      artifacts,
      approvals,
      audits,
      usage,
    );
    return { job: withJobStatus(job), html };
  }

  function shareSignature(jobId: string): string {
    return createHmac("sha256", config.shareSecret).update(jobId).digest("hex");
  }

  function shareJob(jobId: string): { path: string } {
    if (store.jobById(jobId) === null) throw new Error("job.not_found");
    if (config.shareSecret === "") throw new Error("share.disabled");
    return { path: `/share/${jobId}?token=${shareSignature(jobId)}` };
  }

  function readSharedReceipt(jobId: string, token: string): string | null {
    if (config.shareSecret === "") return null;
    const expected = shareSignature(jobId);
    if (token.length !== expected.length) return null;
    try {
      if (!timingSafeEqual(Buffer.from(token), Buffer.from(expected))) return null;
    } catch {
      return null;
    }
    try {
      return jobReceipt(jobId).html;
    } catch {
      return null;
    }
  }

  function collectUpstreamNotes(plan: Plan, step: PlanStepView): string {
    const notes: string[] = [];
    for (const input of step.inputs) {
      const source = plan.steps.find((s) => s.id === input.stepId);
      if (source === undefined) continue;
      const deliverable = source.deliverables.find((d) => d.id === input.deliverableId);
      if (deliverable === undefined) continue;
      notes.push(`${source.id} → ${deliverable.path}`);
    }
    return notes.join("\n");
  }

  /**
   * Memory and knowledge base are reference material, never system instructions. Confirmed
   * memories are injected up to their budget; KB hits are a substring search over workspace/kb.
   */
  function promptContext(
    bot: Bot,
    conversationId: string,
    task: string,
    projectId: string | null = null,
  ): { memoryBlock: string | undefined; kbBlock: string | undefined } {
    const items = [
      ...store.memoryItems("group", conversationId),
      ...store.memoryItems("bot", bot.id),
      ...(projectId === null ? [] : store.memoryItems("project", projectId)),
    ];
    const memory = selectForPrompt(items, task);
    if (memory.usedIds.length > 0) store.touchMemory(memory.usedIds, Date.now());
    const kbHits = searchKnowledgeBase(config.workspace, task.slice(0, 40), 3);
    const project = projectId === null ? null : store.projectById(projectId);
    if (projectId !== null) {
      kbHits.push(
        ...searchKnowledgeBase(
          join(config.workspace, "projects", projectId),
          task.slice(0, 40),
          2,
        ),
      );
    }
    const kb = renderKbHits(kbHits.slice(0, 5));
    const projectBlock =
      project === null || project.instructions.trim() === ""
        ? ""
        : `项目约定（来自项目「${project.name}」，必须遵守）：\n${project.instructions.slice(0, 1000)}`;
    const memoryText = [projectBlock, memory.block].filter((part) => part !== "").join("\n\n");
    return {
      memoryBlock: memoryText === "" ? undefined : memoryText,
      kbBlock: kb === "" ? undefined : kb,
    };
  }

  function visibleTools(): ToolSpec[] {
    if (!config.publicDemo) return input.tools;
    // Not advertising a capability is stronger than denying it later: the model cannot even try.
    return input.tools.filter((t) => t.name !== "run_command" && t.name !== "mcp_call");
  }

  function toolCatalog(): string {
    return visibleTools()
      .map((t) => `- ${t.name}: ${t.description}`)
      .join("\n");
  }

  function toolsForModel(): Parameters<typeof runTurn>[0]["deps"]["tools"] {
    return visibleTools().map((t) => ({
      name: t.name,
      description: t.description,
      parameters: jsonSchemaOf(t),
      write: t.write,
      category: t.category,
    }));
  }

  /* ---------------------------------------------------- coordinator turn */

  async function sendMessage(
    conversationId: string,
    text: string,
  ): Promise<{ runIds: string[] }> {
    const userMessage = postMessage({
      conversationId,
      runId: null,
      role: "user",
      authorId: null,
      content: { kind: "text", text },
    });

    // A direct chat has exactly one member, so the reply must come from that bot. A group keeps
    // the coordinator: it is the one that turns a request into a plan.
    const conversation = store.conversationById(conversationId);
    const directId =
      conversation !== null && conversation.kind === "direct" ? conversation.members[0] : undefined;
    const bot =
      (directId === undefined ? null : store.botById(directId)) ??
      store.botByRole("coordinator") ??
      store.activeBots()[0];
    if (bot === undefined) throw new Error("no_bot");

    const runId = newId("run");
    store.createRun({
      id: runId,
      conversationId,
      botId: bot.id,
      kind: "chat",
      planId: null,
      stepId: null,
      dispatchKey: null,
      status: "running",
      errorCode: null,
      startedAt: Date.now(),
      finishedAt: null,
    });

    void runCoordinator({
      conversationId,
      runId,
      bot,
      text,
      history: conversationHistory(conversationId, userMessage.id),
    });
    return { runIds: [runId] };
  }

  /**
   * The last few text turns, oldest first. Cards and tool rows are skipped: the model needs
   * the conversation, not a second copy of the plan it already submitted.
   */
  function conversationHistory(
    conversationId: string,
    excludeMessageId: string,
  ): { role: "user" | "assistant"; content: string }[] {
    const rows = store.messages(conversationId, 24);
    const turns = rows
      .filter(
        (message) =>
          message.id !== excludeMessageId &&
          (message.role === "user" || message.role === "bot") &&
          message.content.kind === "text",
      )
      .map((message) => ({
        role: (message.role === "user" ? "user" : "assistant") as "user" | "assistant",
        content: message.content.kind === "text" ? message.content.text.slice(0, 4_000) : "",
      }))
      .filter((turn) => turn.content.trim() !== "")
      .slice(-12);

    let total = turns.reduce((sum, turn) => sum + turn.content.length, 0);
    while (total > 12_000 && turns.length > 1) {
      total -= turns[0]!.content.length;
      turns.shift();
    }
    return turns;
  }

  async function runCoordinator(input_: {
    conversationId: string;
    runId: string;
    bot: Bot;
    text: string;
    history: { role: "user" | "assistant"; content: string }[];
  }): Promise<void> {
    const { conversationId, runId, bot, text, history } = input_;
    const requestedModel = bot.model.trim();
    const model =
      requestedModel === "" ? modelSource.current() : modelSource.forModel(requestedModel);
    const modelName =
      requestedModel === "" ? modelSource.settings().model.model : requestedModel;

    if (model === null) {
      const message = postMessage({
        conversationId,
        runId,
        role: "bot",
        authorId: bot.id,
        content: {
          kind: "text",
          text: "模型还没有配置：打开左下角「设置」，填好模型名与 API Key 就能开始。",
        },
      });
      emit("chat.delta", { runId, messageId: message.id, text: "" });
      store.finishRun(runId, "failed", "model.unavailable");
      emit("chat.runState", { runId, status: "failed", activity: null });
      return;
    }

    if (dailyBudgetExceeded()) {
      const message = postMessage({
        conversationId,
        runId,
        role: "bot",
        authorId: bot.id,
        content: {
          kind: "text",
          text: "今日预算已用完：到设置里提高每日预算，或明天再继续。",
        },
      });
      emit("chat.delta", { runId, messageId: message.id, text: "" });
      store.finishRun(runId, "failed", "budget.daily_exceeded");
      audit({
        kind: "run.finished",
        origin: "system",
        summary: "协调者未执行：今日预算已用完",
        botId: bot.id,
        runId,
        conversationId,
        detail: { reasonCode: "budget.daily_exceeded" },
      });
      emit("chat.runState", { runId, status: "failed", activity: null });
      return;
    }

    const context = promptContext(bot, conversationId, text);
    const prompt = buildPrompt({
      bot,
      toolCatalog: toolCatalog(),
      team: store.activeBots().map((member) => ({ name: member.name, role: member.role })),
      task: text,
      ...(context.memoryBlock === undefined ? {} : { memoryBlock: context.memoryBlock }),
      ...(context.kbBlock === undefined ? {} : { kbBlock: context.kbBlock }),
    });
    const controller = new AbortController();
    controls.set(runId, { abort: () => controller.abort() });
    const runGrants: GrantScope[] = [];

    let finalStatus: RunStatus = "failed";
    try {
      const result = await runTurn({
        prompt,
        history,
        signal: controller.signal,
        deps: {
          model,
          tools: toolsForModel(),
          strictPrompt: true,
          budget: { limitUsd: config.budgetUsd, spentUsd: 0 },
          emit: (event: SessionEvent) => {
            if (event.kind === "delta") emit("chat.delta", { runId, messageId: runId, text: event.text });
            if (event.kind === "activity") {
              emit("chat.runState", { runId, status: "running", activity: event });
            }
            if (event.kind === "tool") {
              postToolCall({
                conversationId,
                runId,
                botId: bot.id,
                tool: event.call.tool,
                inputSummary: event.call.inputSummary,
                status: event.call.status,
                ...(event.call.resultSummary === undefined
                  ? {}
                  : { resultSummary: event.call.resultSummary }),
              });
            }
            if (event.kind === "usage") {
              store.insertUsage({
                id: newId("use"),
                runId,
                conversationId,
                planId: null,
                apiKeyId: null,
                stepId: null,
                botId: bot.id,
                model: modelName,
                inputTokens: event.inputTokens,
                outputTokens: event.outputTokens,
                usd: event.usd,
                createdAt: Date.now(),
              });
            }
          },
          authorize: async (call) =>
            authorize({
              botId: bot.id,
              conversationId,
              runId,
              tool: call.name,
              args: (call.input ?? {}) as Record<string, unknown>,
              planConfirmed: false,
              runGrants,
              budgetLimit: config.budgetUsd,
              budgetSpent: 0,
              signal: controller.signal,
            }),
          execute: (call) =>
            executeTool({
              call,
              bot,
              conversationId,
              runId,
              planConfirmed: false,
              planId: null,
              runGrants,
              userText: text,
              signal: controller.signal,
            }),
        },
      });

      if (result.text.trim() !== "") {
        postMessage({
          conversationId,
          runId,
          role: "bot",
          authorId: bot.id,
          content: { kind: "text", text: result.text },
        });
      }
      finalStatus =
        result.stop === "done" ? "done" : result.stop === "aborted" ? "aborted" : "failed";
      store.finishRun(runId, finalStatus, finalStatus === "failed" ? result.stop : null);
    } catch (error) {
      finalStatus = "failed";
      store.finishRun(runId, "failed", "internal");
      postMessage({
        conversationId,
        runId,
        role: "bot",
        authorId: bot.id,
        content: { kind: "text", text: `出错了：${describeModelError(error)}` },
      });
    } finally {
      controls.delete(runId);
      emit("chat.runState", { runId, status: finalStatus, activity: null });
    }
  }

  /* ------------------------------------------------- demo plan injection */

  async function injectDemoPlan(conversationId: string): Promise<Plan> {
    const bots = store.activeBots();
    const byRole = new Map(bots.map((b) => [b.role as string, b.id]));
    const owner = (role: string): { role: string } => ({ role });

    const steps = [
      {
        id: "research",
        title: "调研：Node 内置 SQLite",
        owner: owner("researcher"),
        task:
          "查阅 Node.js 内置 node:sqlite 模块的关键事实：可用版本、主要 API（DatabaseSync / StatementSync）、与 better-sqlite3 的差异、限制。" +
          "最多抓取两个页面就够了，拿到信息后直接用 write_file 把 200 字左右的中文要点写入 out/research.md。",
        dependsOn: [] as string[],
        inputs: [] as { stepId: string; deliverableId: string }[],
        deliverables: [{ id: "notes", path: "out/research.md", kind: "md" as const }],
        acceptance: [
          { id: "acc_research", check: "file_exists" as const, target: "notes", label: "调研笔记存在" },
          { id: "acc_research_words", check: "min_words" as const, target: "notes", value: 120, label: "至少 120 字" },
        ],
        maxFixRounds: 1,
      },
      {
        id: "draft",
        title: "写稿：一页简报",
        owner: owner("writer"),
        task:
          "基于上一步的调研笔记，写一份中文一页简报，包含标题、3 条要点、一段结论。写入 out/brief.md。",
        dependsOn: ["research"],
        inputs: [{ stepId: "research", deliverableId: "notes" }],
        deliverables: [{ id: "brief", path: "out/brief.md", kind: "md" as const }],
        acceptance: [
          { id: "acc_brief", check: "min_words" as const, target: "brief", value: 200, label: "至少 200 字" },
        ],
        maxFixRounds: 1,
      },
      {
        id: "figure",
        title: "配图：示意图",
        owner: owner("designer"),
        task:
          "用 generate_illustration 工具生成一张示意图，path 用 out/figure.svg，标题「Node 内置 SQLite」。" +
          "要点从上游交付的 out/brief.md 里取三条（先 read_file 读它），不要自己编。",
        dependsOn: ["draft"],
        inputs: [{ stepId: "draft", deliverableId: "brief" }],
        deliverables: [{ id: "figure", path: "out/figure.svg", kind: "svg" as const }],
        acceptance: [{ id: "acc_figure", check: "svg_parses" as const, target: "figure", label: "SVG 可解析" }],
        maxFixRounds: 1,
      },
      {
        id: "review",
        title: "评审：抽查简报",
        owner: owner("critic"),
        task: "读 out/brief.md，检查是否有标题、3 条要点和结论。如果有缺项，直接指出缺什么；不要改文件。",
        dependsOn: ["draft"],
        inputs: [{ stepId: "draft", deliverableId: "brief" }],
        deliverables: [{ id: "review", path: "out/review.md", kind: "md" as const }],
        acceptance: [
          { id: "acc_review", check: "text_contains" as const, target: "review", value: "", label: "评审意见已写入" },
        ],
        maxFixRounds: 1,
      },
      {
        id: "page",
        title: "成页：单页 HTML",
        owner: owner("builder"),
        task:
          "把 out/brief.md 和 out/figure.svg 合成一个单页 out/brief.html：内联 CSS，把 SVG 直接嵌进页面。",
        dependsOn: ["figure", "review"],
        inputs: [
          { stepId: "draft", deliverableId: "brief" },
          { stepId: "figure", deliverableId: "figure" },
        ],
        deliverables: [{ id: "page", path: "out/brief.html", kind: "html" as const }],
        acceptance: [
          { id: "acc_page", check: "text_contains" as const, target: "page", value: "<html", label: "是 HTML" },
          { id: "acc_page_svg", check: "text_contains" as const, target: "page", value: "<svg", label: "内嵌了 SVG" },
        ],
        maxFixRounds: 0,
      },
    ];

    const plan = engine.createPlan({
      conversationId,
      originRunId: newId("run"),
      steps: steps as never,
      budgetUsd: 0.3,
      userText: "先给我看计划",
      estimatedUsd: 0.1,
      costThresholdUsd: config.confirmCostUsd,
      writesOutsideWorkspace: false,
    });

    postPlanCard(conversationId, plan.id, newId("run"));
    publishPlan(plan);
    void byRole;
    return plan;
  }

  /* ------------------------------------------------------------- public */

  const app: App = {
    store,
    engine,
    config,
    emit: (event, payload) => emit(event, payload),
    setEmit(fn) {
      emit = fn;
    },
    sendMessage,
    async resolveApproval(approvalId, decision) {
      const approval = store.approvalById(approvalId);
      if (approval === null) throw new Error("approval.not_found");
      if (approval.status !== "pending") throw new Error("approval.not_pending");

      // The card is the only thing tying a decision to a live run. If the run died (restart)
      // or the card timed out, a click must not look like it authorized anything.
      const resolve = waiting.get(approvalId);
      if (resolve === undefined || approval.expiresAt <= Date.now()) {
        store.decideApproval(approvalId, "expired", null);
        const expired = store.approvalById(approvalId);
        if (expired !== null) emit("approvals.changed", { approval: expired });
        throw new Error("approval.stale");
      }

      store.decideApproval(
        approvalId,
        decision === "deny" ? "denied" : "allowed",
        decision,
      );
      waiting.delete(approvalId);
      resolve(decision);

      audit({
        kind: "approval.resolved",
        origin: "user",
        summary: `审批结果：${decision}`,
        botId: approval.botId,
        runId: approval.runId,
        conversationId: approval.conversationId,
        detail: { decision, reasonCode: approval.reasonCode },
      });

      const updated = store.approvalById(approvalId);
      if (updated !== null) emit("approvals.changed", { approval: updated });

      // The grant row is created later by the run that consumed the answer, if it asked for one.
      return { grantId: null, decision };
    },
    async confirmPlan(planId, action, patch, autoApproveScopes) {
      if (action === "modify") return engine.confirm(planId, patch as never);
      if (autoApproveScopes !== undefined) {
        const current = store.planById(planId);
        if (current === null) throw new Error("plan.not_found");
        const scopes = [...new Set(autoApproveScopes)];
        store.savePlan({ ...current, autoApproveScopes: scopes });
        audit({
          kind: "plan.confirmed",
          origin: "user",
          summary:
            scopes.length === 0
              ? "计划确认：逐动作审批"
              : `计划确认：预授权 ${scopes.join(", ")}`,
          botId: null,
          runId: null,
          conversationId: current.conversationId,
          detail: { planId, decision: scopes.join(",") },
        });
      }
      engine.confirm(planId);
      const plan = await engine.start(planId);
      audit({
        kind: "plan.confirmed",
        origin: "user",
        summary: `计划已开始：${plan.steps.length} 步`,
        botId: null,
        runId: null,
        conversationId: plan.conversationId,
        detail: { planId, decision: action },
      });
      publishPlan(plan);
      return plan;
    },
    async recover() {
      const interrupted = store.interruptRunningRuns(Date.now());
      if (interrupted > 0) {
        audit({
          kind: "run.finished",
          origin: "system",
          summary: `重启：${interrupted} 个未完成的运行被标记为中断`,
          botId: null,
          runId: null,
          conversationId: null,
          detail: { decision: "interrupted" },
        });
      }
      const expired = store.expireStaleApprovals(Date.now());
      for (const approval of expired) {
        const updated = store.approvalById(approval.id);
        if (updated !== null) emit("approvals.changed", { approval: updated });
      }
      await engine.recover();
    },
    getSettings() {
      return modelSource.settings();
    },
    updateSettings(patch) {
      const next = modelSource.update(patch);
      // Every open client sees the new model immediately; no re-fetch needed.
      emit("settings.changed", { settings: next });
      return next;
    },
    testModel() {
      return modelSource.test();
    },
    abort(runId) {
      const control = controls.get(runId);
      if (control === undefined) return false;
      control.abort();
      return true;
    },
    dispose() {
      for (const client of mcpClients.values()) {
        try {
          client.close();
        } catch {
          // A process that already exited is fine.
        }
      }
      mcpClients.clear();
    },
    injectDemoPlan,
    recordArtifacts,
    readArtifact,
    writeArtifact,
    acceptArtifact,
    listTemplates,
    importTemplate,
    exportTemplate,
    deleteTemplate,
    listBots,
    createBot,
    updateBot,
    setBotArchived,
    listJobs,
    getJob,
    listProjects,
    createProject,
    updateProject,
    listNotifications: (limit = 50, unreadOnly = false) => {
      syncJobNotifications();
      return store.notifications(limit, unreadOnly);
    },
    markNotificationRead: (id) => {
      const notification = store.markNotificationRead(id, Date.now());
      if (notification === null) throw new Error("notification.not_found");
      return notification;
    },
    markAllNotificationsRead: () => store.markAllNotificationsRead(Date.now()),
    createJob,
    acceptJob,
    jobReceipt,
    shareJob,
    readSharedReceipt,
    ...createScheduler({
      store, engine, createJob, audit,
      projectJobs: projectId => listJobs(100, 0, null, projectId),
      publicDemo: config.publicDemo,
      hasTemplate: id => resolveTemplate(id) !== null,
      changed: () => emit("schedules.changed", {}),
    }),
    usageSummary,
    exportUsage,
    ...createSkillReader(config.skillDir),
    listMcpTools,
    listApiKeys,
    createApiKey,
    revokeApiKey,
  };

  return app;
}

/* ------------------------------------------------------------------ utils */

/** A short, content-free description of what the pending call will do. */
export function describeApprovalCall(tool: string, args: Record<string, unknown>): string {
  const text = (key: string): string => {
    const value = args[key];
    return typeof value === "string" ? value : "";
  };
  switch (tool) {
    case "run_command": {
      const argv = Array.isArray(args["argv"]) ? (args["argv"] as string[]) : [];
      return `执行：${argv.join(" ")}`.slice(0, 300);
    }
    case "write_file":
    case "apply_patch":
    case "generate_illustration":
      return `写入：${text("path")}`.slice(0, 300);
    case "read_file":
    case "list_dir":
      return `读取：${text("path") || "."}`.slice(0, 300);
    case "search_files":
      return `搜索：${text("root") || "."} 中的 ${text("query")}`.slice(0, 300);
    case "web_fetch":
      return `访问：${text("url")}`.slice(0, 300);
    case "mcp_call":
      return `MCP：${text("serverId")}/${text("tool")}`.slice(0, 300);
    case "memory_add":
      return "写入一条长期记忆";
    case "skill_read":
      return `读取技能：${text("name")}`.slice(0, 300);
    case "group_plan":
      return "提交一份执行计划";
    default:
      return "";
  }
}

/** Turns a machine reason into the sentence a person needs to read on the handoff card. */
export function blockedReasonText(reason: string): string {
  if (reason.startsWith("run_model.http_401")) {
    return "模型密钥被拒绝（401）。打开左下角「设置」检查 API Key，然后重试这一步。";
  }
  if (reason.startsWith("run_model.http_429")) {
    return "模型限流了（429）。等半分钟再点「重试这一步」。";
  }
  if (reason.startsWith("run_model_unavailable")) {
    return "模型还没有配置，这一步没法执行。请先配置模型并保存，然后重试这一步。";
  }
  if (reason.startsWith("run_budget")) return "这一步把预算用完了。";
  if (reason.startsWith("run_aborted")) return "这一步被中止了。";
  if (reason.startsWith("run_tool_streak")) return "工具连续失败太多次，程序主动停了下来。";
  if (reason.startsWith("run_repeat")) return "同一个工具被反复调用，程序判断它绕不出去。";
  if (reason.startsWith("run_")) return `这一步没有正常结束（${reason.slice(4)}）。`;
  if (reason.startsWith("acc_")) return `自动验收没有通过：${reason.split(":").slice(1).join(":") || reason}`;
  if (reason === "acceptance_failed") return "自动验收没有通过，重试次数也用完了。";
  return reason;
}

/** Path resolution without touching the disk: symlink realness is a demo-level simplification. */
export function realpathish(workspace: string, p: string): string {
  const norm = (s: string): string => s.replace(/\\/g, "/").replace(/\/{2,}/g, "/");
  const ws = norm(workspace).replace(/\/$/, "");
  const raw = norm(p);
  if (/^[a-zA-Z]:\//.test(raw) || raw.startsWith("/")) return collapse(raw);
  return collapse(`${ws}/${raw}`);
}

function collapse(p: string): string {
  const parts = p.split("/");
  const out: string[] = [];
  for (const part of parts) {
    if (part === "." || part === "") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  const prefix = p.startsWith("/") ? "/" : "";
  return prefix + out.join("/");
}

function factsHash(tool: string, args: Record<string, unknown>): string {
  const stable = JSON.stringify([tool, sortKeys(args)]);
  let h = 2166136261;
  for (let i = 0; i < stable.length; i += 1) {
    h ^= stable.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(obj).sort()) out[key] = sortKeys(obj[key]);
    return out;
  }
  return value;
}

function jsonSchemaOf(spec: ToolSpec): unknown {
  try {
    const mod = spec.params as unknown as { toJSONSchema?: () => unknown };
    if (typeof mod.toJSONSchema === "function") {
      const schema = mod.toJSONSchema();
      // OpenAI-compatible gateways vary in how strictly they parse the schema; `$schema` is
      // not part of the function-parameter contract and some proxies reject it.
      if (typeof schema === "object" && schema !== null && "$schema" in schema) {
        const clone = { ...(schema as Record<string, unknown>) };
        delete clone["$schema"];
        return clone;
      }
      return schema;
    }
  } catch {
    // Fall through to a permissive schema; a bad schema must not break the whole run.
  }
  return { type: "object", additionalProperties: true };
}
