import { z } from "zod";
import { AuditPageSchema } from "./audit.ts";
import {
  ApprovalSchema,
  BotSchema,
  ConversationSchema,
  GrantSchema,
  McpServerSchema,
  MemoryItemSchema,
  MessageSchema,
} from "./domain.ts";
import { IdSchema } from "./ids.ts";
import { PlanPatchSchema, PlanSchema } from "./plan.ts";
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
  "plans.resolve": {
    params: z.strictObject({
      planId: IdSchema,
      action: z.enum(["start", "start_relaxed", "modify"]),
      patch: PlanPatchSchema.optional(),
    }),
    result: PlanSchema,
  },
  "steps.retry": {
    params: z.strictObject({ planId: IdSchema, stepId: z.string() }),
    result: z.strictObject({ runId: IdSchema }),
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
      scope: z.enum(["bot", "group"]),
      ownerId: IdSchema,
    }),
    result: z.array(MemoryItemSchema),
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
  "mcp.servers.list": {
    params: NoParams,
    result: z.array(McpServerSchema),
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
