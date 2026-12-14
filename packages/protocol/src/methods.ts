import { z } from "zod";
import { AuditPageSchema } from "./audit.ts";
import { ArtifactReadSchema, ArtifactSchema } from "./artifact.ts";
import {
  ApprovalSchema,
  BotRole,
  BotSchema,
  ConversationSchema,
  GrantCategory,
  GrantSchema,
  McpServerSchema,
  McpToolInfoSchema,
  MemoryItemSchema,
  MemoryLayer,
  MemoryScope,
  MessageSchema,
} from "./domain.ts";
import { IdSchema } from "./ids.ts";
import { NotificationSchema } from "./notification.ts";
import { PlanPatchSchema, PlanSchema } from "./plan.ts";
import { ProjectSchema } from "./project.ts";
import {
  JobCreateResultSchema,
  JobReceiptSchema,
  JobSchema,
  JobViewSchema,
  TemplateExportSchema,
  TemplateSchema,
} from "./job.ts";
import { ScheduleInputSchema, ScheduleSchema } from "./schedule.ts";
import { SkillContentSchema, SkillInfoSchema } from "./skill.ts";
import { UsageExportSchema, UsageSummarySchema } from "./usage.ts";
import { ApiKeyCreatedSchema, ApiKeySchema } from "./apiKey.ts";
import {
  ModelTestResultSchema,
  SettingsPatchSchema,
  SettingsViewSchema,
} from "./settings.ts";

/**
 * The table IS the contract. Adding a method means adding one row here and one handler —
 * there is no second place where the types are written by hand.
 */

export const AppInfoSchema = z.strictObject({
  name: z.string(),
  version: z.string(),
  workspace: z.string(),
  model: z.strictObject({
    provider: z.string(),
    name: z.string(),
    configured: z.boolean(),
  }),
  sandbox: z.enum(["whitelist", "docker"]),
  /** Surfaced in the UI so nobody believes Windows has OS-level command isolation. */
  isolationNote: z.string(),
});
export type AppInfo = z.infer<typeof AppInfoSchema>;

export const NoParams = z.strictObject({});

export const Methods = {
  "app.getInfo": {
    params: NoParams,
    result: AppInfoSchema,
  },
  "bots.list": {
    params: NoParams,
    result: z.array(BotSchema),
  },
  "bots.create": {
    params: z.strictObject({
      name: z.string().min(1).max(40),
      role: BotRole,
      model: z.string().max(120).optional(),
      norms: z.string().max(2000).optional(),
    }),
    result: BotSchema,
  },
  "bots.update": {
    params: z.strictObject({
      botId: IdSchema,
      name: z.string().min(1).max(40).optional(),
      role: BotRole.optional(),
      model: z.string().max(120).optional(),
      norms: z.string().max(2000).optional(),
    }),
    result: BotSchema,
  },
  "bots.archive": {
    params: z.strictObject({ botId: IdSchema, archived: z.boolean() }),
    result: BotSchema,
  },
  "conversations.list": {
    params: NoParams,
    result: z.array(ConversationSchema),
  },
  "conversations.open": {
    params: z.strictObject({
      id: IdSchema.optional(),
      kind: z.enum(["direct", "group"]).default("group"),
      title: z.string().max(80).optional(),
    }),
    result: ConversationSchema,
  },
  "conversations.create": {
    params: z.strictObject({
      kind: z.enum(["direct", "group"]),
      title: z.string().min(1).max(80).optional(),
      members: z.array(IdSchema).min(1).max(20).optional(),
    }),
    result: ConversationSchema,
  },
  "conversations.rename": {
    params: z.strictObject({ id: IdSchema, title: z.string().min(1).max(80) }),
    result: ConversationSchema,
  },
  "conversations.messages": {
    params: z.strictObject({
      conversationId: IdSchema,
      cursor: z.string().optional(),
      limit: z.number().int().min(1).max(200).default(80),
    }),
    result: z.strictObject({
      messages: z.array(MessageSchema),
      nextCursor: z.string().nullable(),
    }),
  },
  "chat.send": {
    params: z.strictObject({
      conversationId: IdSchema,
      text: z.string().min(1).max(4000),
      clientMsgId: z.string().max(64).optional(),
    }),
    result: z.strictObject({ runIds: z.array(IdSchema) }),
    /** A chat turn can sit behind a plan and an approval, so allow more than the default. */
    timeoutMs: 120_000,
  },
  "chat.abort": {
    params: z.strictObject({ runId: IdSchema }),
    result: z.strictObject({ aborted: z.boolean() }),
  },
  "approvals.list": {
    params: z.strictObject({
      status: z.enum(["pending", "all"]).default("pending"),
    }),
    result: z.array(ApprovalSchema),
  },
  "approvals.resolve": {
    params: z.strictObject({
      approvalId: IdSchema,
      decision: z.enum(["once", "run", "always", "deny"]),
    }),
    result: z.strictObject({
      grantId: IdSchema.nullable(),
      decision: z.string(),
    }),
  },
  "grants.list": {
    params: z.strictObject({
      botId: IdSchema,
      includeRevoked: z.boolean().default(false),
    }),
    result: z.array(GrantSchema),
  },
  "grants.revoke": {
    params: z.strictObject({ grantId: IdSchema }),
    result: z.strictObject({ revoked: z.boolean() }),
  },
  "plans.latest": {
    params: z.strictObject({ conversationId: IdSchema }),
    result: PlanSchema.nullable(),
  },
  "plans.get": {
    params: z.strictObject({ planId: IdSchema }),
    result: PlanSchema.nullable(),
  },
  "plans.resolve": {
    params: z.strictObject({
      planId: IdSchema,
      action: z.enum(["start", "start_relaxed", "modify"]),
      patch: PlanPatchSchema.optional(),
      autoApproveScopes: z.array(GrantCategory).max(5).optional(),
    }),
    result: PlanSchema,
  },
  "steps.retry": {
    params: z.strictObject({ planId: IdSchema, stepId: z.string() }),
    result: PlanSchema,
  },
  "steps.takeOver": {
    params: z.strictObject({
      planId: IdSchema,
      stepId: z.string(),
      action: z.enum(["human_will_do", "skip", "abandon"]),
    }),
    result: PlanSchema,
  },
  "memory.list": {
    params: z.strictObject({
      scope: MemoryScope,
      ownerId: IdSchema,
    }),
    result: z.array(MemoryItemSchema),
  },
  "memory.add": {
    params: z.strictObject({
      scope: MemoryScope,
      ownerId: IdSchema,
      text: z.string().min(1).max(600),
      layer: MemoryLayer.optional(),
      expiresAt: z.number().int().positive().nullable().optional(),
    }),
    result: MemoryItemSchema,
  },
  "memory.update": {
    params: z.strictObject({
      id: IdSchema,
      text: z.string().min(1).max(600).optional(),
      layer: MemoryLayer.optional(),
      expiresAt: z.number().int().positive().nullable().optional(),
    }),
    result: MemoryItemSchema,
  },
  "memory.resolve": {
    params: z.strictObject({
      proposalId: IdSchema,
      action: z.enum(["accept", "reject"]),
    }),
    result: z.strictObject({ id: IdSchema.nullable() }),
  },
  "memory.forget": {
    params: z.strictObject({ id: IdSchema }),
    result: z.strictObject({ removed: z.boolean() }),
  },
  "audit.list": {
    params: z.strictObject({
      botId: IdSchema.optional(),
      kind: z.string().max(40).optional(),
      cursor: z.string().optional(),
      limit: z.number().int().min(1).max(200).default(50),
    }),
    result: AuditPageSchema,
  },
  "templates.list": {
    params: NoParams,
    result: z.array(TemplateSchema),
  },
  "templates.import": {
    params: z.strictObject({
      name: z.string().min(1).max(40),
      description: z.string().min(1).max(200),
      topicLabel: z.string().min(1).max(40),
      defaultTitle: z.string().min(1).max(80),
      budgetUsd: z.number().positive().max(100),
      steps: z.array(z.unknown()).min(1).max(12),
    }),
    result: TemplateSchema,
    timeoutMs: 30_000,
  },
  "templates.export": {
    params: z.strictObject({ templateId: z.string().min(1).max(40) }),
    result: TemplateExportSchema,
  },
  "templates.delete": {
    params: z.strictObject({ templateId: z.string().min(1).max(40) }),
    result: z.strictObject({ removed: z.boolean() }),
  },
  "projects.list": {
    params: NoParams,
    result: z.array(ProjectSchema),
  },
  "projects.create": {
    params: z.strictObject({
      name: z.string().min(1).max(40),
      description: z.string().max(200).default(""),
      instructions: z.string().max(2000).default(""),
    }),
    result: ProjectSchema,
  },
  "projects.update": {
    params: z.strictObject({
      projectId: IdSchema,
      name: z.string().min(1).max(40).optional(),
      description: z.string().max(200).optional(),
      instructions: z.string().max(2000).optional(),
      archived: z.boolean().optional(),
    }),
    result: ProjectSchema,
  },

  "notifications.list": {
    params: z.strictObject({
      limit: z.number().int().min(1).max(200).default(50),
      unreadOnly: z.boolean().default(false),
    }),
    result: z.array(NotificationSchema),
  },
  "notifications.markRead": {
    params: z.strictObject({ id: IdSchema }),
    result: NotificationSchema,
  },
  "notifications.markAllRead": {
    params: NoParams,
    result: z.strictObject({ updated: z.number().int().nonnegative() }),
  },

  "jobs.list": {
    params: z.strictObject({
      limit: z.number().int().min(1).max(200).default(50),
      offset: z.number().int().min(0).default(0),
      projectId: IdSchema.optional(),
    }),
    result: z.array(JobSchema),
  },
  "jobs.get": {
    params: z.strictObject({ jobId: IdSchema }),
    result: JobViewSchema.nullable(),
  },
  "jobs.create": {
    params: z.strictObject({
      templateId: z.string().min(1).max(40),
      title: z.string().min(1).max(80).optional(),
      topic: z.string().min(1).max(200),
      projectId: IdSchema.optional(),
    }),
    result: JobCreateResultSchema,
    timeoutMs: 60_000,
  },
  "jobs.accept": {
    params: z.strictObject({ jobId: IdSchema }),
    result: JobSchema,
  },
  "jobs.receipt": {
    params: z.strictObject({ jobId: IdSchema }),
    result: JobReceiptSchema,
    timeoutMs: 30_000,
  },
  "jobs.share": {
    params: z.strictObject({ jobId: IdSchema }),
    result: z.strictObject({ path: z.string().min(1) }),
  },
  "schedules.list": {
    params: NoParams,
    result: z.array(ScheduleSchema),
  },
  "schedules.create": {
    params: ScheduleInputSchema,
    result: ScheduleSchema,
  },
  "schedules.setEnabled": {
    params: z.strictObject({ scheduleId: IdSchema, enabled: z.boolean() }),
    result: ScheduleSchema,
  },
  "schedules.delete": {
    params: z.strictObject({ scheduleId: IdSchema }),
    result: z.strictObject({ removed: z.boolean() }),
  },
  "schedules.runNow": {
    params: z.strictObject({ scheduleId: IdSchema }),
    result: JobCreateResultSchema,
    timeoutMs: 60_000,
  },
  "usage.summary": {
    params: NoParams,
    result: UsageSummarySchema,
  },
  "usage.export": {
    params: z.strictObject({
      since: z.number().int().nonnegative().optional(),
      until: z.number().int().nonnegative().optional(),
    }),
    result: UsageExportSchema,
  },
  "skills.list": {
    params: NoParams,
    result: z.array(SkillInfoSchema),
  },
  "skills.read": {
    params: z.strictObject({ name: z.string().regex(/^[a-z0-9-]{1,40}$/) }),
    result: SkillContentSchema,
  },
  "apiKeys.list": {
    params: NoParams,
    result: z.array(ApiKeySchema),
  },
  "apiKeys.create": {
    params: z.strictObject({
      name: z.string().min(1).max(40),
      dailyBudgetUsd: z.number().min(0).max(1000).default(0),
    }),
    result: ApiKeyCreatedSchema,
  },
  "apiKeys.revoke": {
    params: z.strictObject({ keyId: IdSchema }),
    result: z.strictObject({ revoked: z.boolean() }),
  },
  "artifacts.list": {
    params: z.strictObject({
      conversationId: IdSchema,
      planId: IdSchema.optional(),
    }),
    result: z.array(ArtifactSchema),
  },
  "artifacts.read": {
    params: z.strictObject({ artifactId: IdSchema }),
    result: ArtifactReadSchema,
    /** Reading a large HTML/MD file is not a local-only operation. */
    timeoutMs: 30_000,
  },
  "artifacts.write": {
    params: z.strictObject({
      artifactId: IdSchema,
      content: z.string().max(512_000),
    }),
    result: ArtifactReadSchema,
    timeoutMs: 30_000,
  },
  "artifacts.accept": {
    params: z.strictObject({ artifactId: IdSchema }),
    result: ArtifactSchema,
  },
  "mcp.servers.list": {
    params: NoParams,
    result: z.array(McpServerSchema),
  },
  "mcp.tools.list": {
    params: z.strictObject({ serverId: IdSchema }),
    result: z.array(McpToolInfoSchema),
    timeoutMs: 30_000,
  },
  "mcp.servers.add": {
    params: z.strictObject({
      name: z.string().min(1).max(40),
      command: z.string().min(1),
      args: z.array(z.string()).max(8),
      readOnlyTools: z.array(z.string()).max(32).default([]),
    }),
    result: z.strictObject({ id: IdSchema }),
  },
  "mcp.servers.remove": {
    params: z.strictObject({ id: IdSchema }),
    result: z.strictObject({ removed: z.boolean() }),
  },
  "settings.get": {
    params: NoParams,
    result: SettingsViewSchema,
  },
  "settings.update": {
    params: SettingsPatchSchema,
    result: SettingsViewSchema,
  },
  "settings.testModel": {
    params: NoParams,
    result: ModelTestResultSchema,
    /** A real round trip to the provider; give it more room than a local call. */
    timeoutMs: 45_000,
  },
  /**
   * Dev-only affordance: build a plan without a model so the engine, approvals and UI can be
   * exercised with no API key. Registered only when DEV_PLAN_INJECT=1.
   */
  "dev.injectPlan": {
    params: z.strictObject({
      conversationId: IdSchema,
      reason: z.string().max(200).default("dev"),
    }),
    result: PlanSchema,
  },
} as const;

export type MethodName = keyof typeof Methods;
export type MethodParams<K extends MethodName> = z.infer<(typeof Methods)[K]["params"]>;
export type MethodResults<K extends MethodName> = z.infer<(typeof Methods)[K]["result"]>;

export type MethodParamsMap = { [K in MethodName]: MethodParams<K> };
export type MethodResultsMap = { [K in MethodName]: MethodResults<K> };
