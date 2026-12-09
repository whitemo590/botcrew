import { newId } from "@botcrew/protocol";
import type {
  Approval,
  Bot,
  Grant,
  GrantCategory,
  GrantScope,
  Message,
  MessageContent,
  Plan,
  PlanStepView,
  RunStatus,
} from "@botcrew/protocol";
import {
  createEngine,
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
  type ModelPort,
  type SessionEvent,
  type StopReason,
  type ToolCall,
} from "@botcrew/runtime";
import type { ToolContext, ToolResult, ToolSpec } from "@botcrew/tools";
import { createMcpClient, type McpClient } from "@botcrew/tools";
import type { ModelTestResult, SettingsPatch, SettingsView } from "@botcrew/protocol";
import type { Db } from "./db.ts";
import type { ModelSource } from "./settings.ts";
import { createStore, type Store } from "./store.ts";
import { createWorkspaceVerifier } from "./verifier.ts";

/**
 * The application layer. Everything that needs to see policy + approvals + plans + the model
 * at once lives here; nothing else in the server does.
 */

export interface AppConfig {
  workspace: string;
  skillDir: string;
  budgetUsd: number;
  confirmCostUsd: number;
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
}

export type Emit = (event: string, payload: unknown) => void;

export interface App {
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
  confirmPlan(planId: string, action: "start" | "start_relaxed" | "modify", patch?: unknown): Promise<Plan>;
  abort(runId: string): boolean;
  recover(): Promise<void>;
  /** Settings are read from the model source, so a save takes effect on the next run. */
  getSettings(): SettingsView;
  updateSettings(patch: SettingsPatch): SettingsView;
  testModel(): Promise<ModelTestResult>;
  /** Releases MCP child processes; whoever spawned them must also close them. */
  dispose(): void;
  injectDemoPlan(conversationId: string): Promise<Plan>;
}

interface RunControl {
  abort: () => void;
}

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
      case "assign_task":
        return { kind: "plan_dispatch", planId: String(args["planId"] ?? ""), stepId: String(args["stepId"] ?? "") };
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
  }): Promise<{ allowed: boolean; reasonCode: string }> {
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
      reasonCode: result.reasonCode,
      steps: result.explanation,
      scopeHint: result.scopeHint ?? null,
      factsHash: factsHash(input.tool, input.args),
    });

    const decision = await waitForDecision(approval.id);
    if (decision === "deny") return { allowed: false, reasonCode: "policy.denied_by_user" };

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

  function waitForDecision(approvalId: string): Promise<"once" | "run" | "always" | "deny"> {
    return new Promise((resolve) => {
      waiting.set(approvalId, resolve);
      // Nobody is obliged to answer; the card expires and the run stops cleanly.
      setTimeout(() => {
        const pending = waiting.get(approvalId);
        if (pending === undefined) return;
        waiting.delete(approvalId);
        store.decideApproval(approvalId, "expired", null);
        resolve("deny");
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
  }): Promise<ToolResult> {
    const args = (req.call.input ?? {}) as Record<string, unknown>;

    if (req.call.name === "group_plan") {
      return submitPlan(req.conversationId, req.runId, args);
    }
    if (req.call.name === "assign_task") {
      // Program-side guard: a plan that is not confirmed cannot dispatch work.
      const planId = String(args["planId"] ?? req.planId ?? "");
      const plan = planId === "" ? null : store.loadPlan(planId);
      if (plan === null) return { ok: false, data: null, summary: "plan.not_found" };
      if (!plan.confirmedByUser) {
        return { ok: false, data: null, summary: "计划还没有确认，不能派活" };
      }
      return { ok: true, data: { accepted: true }, summary: "计划已确认，等待引擎派发" };
    }

    const spec = input.tools.find((t) => t.name === req.call.name);
    if (spec === undefined) return { ok: false, data: null, summary: `unknown_tool:${req.call.name}` };

    const ctx: ToolContext = {
      workspace: config.workspace,
      signal: new AbortController().signal,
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
      onAssignTask: async () => {
        const plan = store.loadPlan(req.planId ?? "");
        if (plan === null || !plan.confirmedByUser) {
          return { ok: false, blockedReason: "plan_not_confirmed" };
        }
        return { ok: true };
      },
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
    postMessage({
      conversationId: input.conversationId,
      runId: input.runId,
      role: "bot",
      authorId: input.botId,
      content: {
        kind: "tool_call",
        call: {
          tool: input.tool,
          argsSummary: input.inputSummary.slice(0, 200),
          status,
          ...(input.resultSummary === undefined
            ? {}
            : { resultSummary: input.resultSummary.slice(0, 200) }),
        },
      },
    });
  }

  /* --------------------------------------------------------- plans */

  async function submitPlan(
    conversationId: string,
    originRunId: string,
    args: Record<string, unknown>,
  ): Promise<ToolResult> {
    const rawSteps = args["steps"];
    const rawBudget = args["budgetUsd"];

    const { validatePlan } = await import("@botcrew/orchestration");
    const bots = store.bots();
    const verdict = validatePlan(
      { steps: rawSteps, budgetUsd: typeof rawBudget === "number" ? rawBudget : 0.2 },
      {
        botIds: new Set(bots.map((b) => b.id)),
        roles: new Set(bots.map((b) => b.role as string)),
      },
    );
    if (!verdict.ok) {
      return { ok: false, data: verdict, summary: `${verdict.reasonCode} @ ${verdict.at}` };
    }

    const plan = engine.createPlan({
      conversationId,
      originRunId,
      steps: verdict.steps,
      budgetUsd: typeof rawBudget === "number" ? rawBudget : 0.2,
      userText: "",
      estimatedUsd: Number(args["estimatedUsd"] ?? 0),
      costThresholdUsd: config.confirmCostUsd,
      writesOutsideWorkspace: false,
    });

    postPlanCard(conversationId, plan.id, originRunId);
    audit({
      kind: "plan.created",
      origin: "plan",
      summary: `计划已生成：${plan.steps.length} 步`,
      botId: null,
      runId: originRunId,
      conversationId,
      detail: { planId: plan.id },
    });
    emit("plan.updated", { plan });
    return { ok: true, data: { planId: plan.id }, summary: `计划已生成，${plan.steps.length} 步` };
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
    const key = `${fact.planId}:${fact.stepId}:${fact.attempt}`;
    const existing = store.runByDispatchKey(key);
    if (existing !== null) {
      // Re-dispatch after a crash: hand back the same run, never a second one.
      return { runId: existing.id, done: Promise.resolve({ ok: true, text: "", stop: "recovered" }) };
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

  async function runStep(input: {
    plan: Plan;
    step: PlanStepView;
    bot: Bot;
    runId: string;
  }): Promise<StepOutcome> {
    const { plan, step, bot, runId } = input;
    const model = modelSource.current();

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
      return { ok: false, text: "", stop: "model_unavailable" };
    }

    const upstream = collectUpstreamNotes(plan, step);
    const prompt = buildPrompt({
      bot,
      toolCatalog: toolCatalog(),
      task: step.task,
      stepContext: step,
      upstreamNotes: upstream,
      unmet: step.unmet,
    });

    const controller = new AbortController();
    controls.set(runId, { abort: () => controller.abort() });
    const runGrants: GrantScope[] = [];
    // One budget object per run: the session accumulates into it and `finally` writes it back
    // to the plan. A fresh literal at every call site meant the spend was computed then lost.
    const budget = { limitUsd: plan.budgetUsd, spentUsd: plan.spentUsd };

    const emitDelta = (text: string): void => {
      emit("chat.delta", { runId, messageId: runId, text });
    };

    let text = "";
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
            }),
        },
      });
      text = result.text;
      store.finishRun(runId, "done", null);
      postMessage({
        conversationId: plan.conversationId,
        runId,
        role: "bot",
        authorId: bot.id,
        content: { kind: "text", text },
      });
      return { ok: result.stop === "done", text, stop: result.stop satisfies StopReason };
    } catch (error) {
      store.finishRun(runId, "failed", "internal");
      return { ok: false, text, stop: (error as Error).message };
    } finally {
      persistSpend(plan.id, budget.spentUsd);
      controls.delete(runId);
      emit("chat.runState", { runId, status: "done", activity: null });
    }
  }

  /** Writes a run's spend back to its plan; no-op when nothing was added. */
  function persistSpend(planId: string, spentUsd: number): void {
    const updated = store.transaction((tx) => {
      const current = store.loadPlan(planId);
      if (current === null || spentUsd <= current.spentUsd) return null;
      const next = { ...current, spentUsd: Math.round(spentUsd * 1e6) / 1e6 };
      tx.savePlan(next);
      return next;
    });
    if (updated !== null) emit("plan.updated", { plan: updated });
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

  function toolCatalog(): string {
    return input.tools
      .map((t) => `- ${t.name}: ${t.description}`)
      .join("\n");
  }

  function toolsForModel(): Parameters<typeof runTurn>[0]["deps"]["tools"] {
    return input.tools.map((t) => ({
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
    postMessage({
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
      store.bots()[0];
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

    void runCoordinator({ conversationId, runId, bot, text });
    return { runIds: [runId] };
  }

  async function runCoordinator(input_: {
    conversationId: string;
    runId: string;
    bot: Bot;
    text: string;
  }): Promise<void> {
    const { conversationId, runId, bot, text } = input_;
    const model = modelSource.current();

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
      return;
    }

    const prompt = buildPrompt({
      bot,
      toolCatalog: toolCatalog(),
      task: text,
    });
    const controller = new AbortController();
    controls.set(runId, { abort: () => controller.abort() });
    const runGrants: GrantScope[] = [];

    try {
      const result = await runTurn({
        prompt,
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
      store.finishRun(runId, "done", null);
    } catch (error) {
      store.finishRun(runId, "failed", "internal");
      postMessage({
        conversationId,
        runId,
        role: "bot",
        authorId: bot.id,
        content: { kind: "text", text: `出错了：${(error as Error).message}` },
      });
    } finally {
      controls.delete(runId);
    }
  }

  /* ------------------------------------------------- demo plan injection */

  async function injectDemoPlan(conversationId: string): Promise<Plan> {
    const bots = store.bots();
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
    emit("plan.updated", { plan });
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

      store.decideApproval(
        approvalId,
        decision === "deny" ? "denied" : "allowed",
        decision,
      );
      const resolve = waiting.get(approvalId);
      waiting.delete(approvalId);
      resolve?.(decision);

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
    async confirmPlan(planId, action, patch) {
      if (action === "modify") return engine.confirm(planId, patch as never);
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
      emit("plan.updated", { plan });
      return plan;
    },
    async recover() {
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
  };

  return app;
}

/* ------------------------------------------------------------------ utils */

/** Turns a machine reason into the sentence a person needs to read on the handoff card. */
export function blockedReasonText(reason: string): string {
  if (reason.startsWith("run_model_unavailable")) {
    return "模型还没有配置，这一步没法执行。打开左下角「设置」，填好模型名与 API Key 就能重试。";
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
    if (typeof mod.toJSONSchema === "function") return mod.toJSONSchema();
  } catch {
    // Fall through to a permissive schema; a bad schema must not break the whole run.
  }
  return { type: "object", additionalProperties: true };
}
