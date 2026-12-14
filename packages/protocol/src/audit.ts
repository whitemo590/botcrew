import { z } from "zod";
import { IdSchema, TimestampSchema } from "./ids.ts";

/**
 * Audit stores facts, never outcomes: no file contents, no prompts, no model output.
 * The bounded field list below is the whole point — an unbounded `detail` would rot.
 */
export const AuditKind = z.enum([
  "run.started",
  "run.finished",
  "run.aborted",
  "policy.allowed",
  "policy.denied",
  "approval.requested",
  "approval.resolved",
  "approval.expired",
  "grant.created",
  "grant.revoked",
  "exec.started",
  "exec.finished",
  "tool.failed",
  "file.written",
  "web.fetched",
  "mcp.called",
  "plan.created",
  "plan.confirmed",
  "plan.finished",
  "job.created",
  "job.accepted",
  "bot.created",
  "bot.updated",
  "bot.archived",
  "schedule.created",
  "schedule.toggled",
  "schedule.deleted",
  "schedule.ran",
  // Historical audit rows must still decode after delivery support was removed.
  "webhook.delivered",
  "webhook.failed",
  "webhook.created",
  "webhook.removed",
  "api_key.created",
  "api_key.revoked",
  "template.imported",
  "template.deleted",
  "project.created",
  "project.updated",
  "step.started",
  "step.finished",
  "step.blocked",
  "artifact.accepted",
  "artifact.edited",
  "memory.confirmed",
  "memory.forgotten",
]);
export type AuditKind = z.infer<typeof AuditKind>;

export const AuditDetailSchema = z
  .strictObject({
    path: z.string().max(300).optional(),
    host: z.string().max(200).optional(),
    tool: z.string().max(60).optional(),
    serverId: z.string().max(60).optional(),
    argv0: z.string().max(60).optional(),
    exitCode: z.number().int().optional(),
    bytes: z.number().int().nonnegative().optional(),
    words: z.number().int().nonnegative().optional(),
    durationMs: z.number().int().nonnegative().optional(),
    usd: z.number().nonnegative().optional(),
    budgetUsd: z.number().nonnegative().optional(),
    estimatedUsd: z.number().nonnegative().optional(),
    reasonCode: z.string().max(60).optional(),
    policySteps: z.array(z.string().max(60)).max(12).optional(),
    decision: z.string().max(20).optional(),
    planId: IdSchema.optional(),
    jobId: IdSchema.optional(),
    templateId: z.string().max(40).optional(),
    scheduleId: IdSchema.optional(),
    stepId: z.string().max(24).optional(),
  })
  .optional();
export type AuditDetail = z.infer<typeof AuditDetailSchema>;

export const AuditOrigin = z.enum(["user", "system", "plan"]);

export const AuditItemSchema = z.strictObject({
  id: IdSchema,
  ts: TimestampSchema,
  kind: AuditKind,
  origin: AuditOrigin,
  botId: IdSchema.nullable(),
  runId: IdSchema.nullable(),
  conversationId: IdSchema.nullable(),
  /** One short sentence, already redacted. */
  summary: z.string().max(300),
  detail: AuditDetailSchema,
});
export type AuditItem = z.infer<typeof AuditItemSchema>;

export const AuditPageSchema = z.strictObject({
  items: z.array(AuditItemSchema),
  nextCursor: z.string().nullable(),
});
export type AuditPage = z.infer<typeof AuditPageSchema>;
