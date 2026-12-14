import { z } from "zod";
import { IdSchema, TimestampSchema } from "./ids.ts";
import { PlanSchema, PlanStepSpecSchema } from "./plan.ts";

/**
 * A job is the product's unit of work: one intent, one conversation, one current plan, and a
 * set of delivered artifacts. A conversation is where it happens; the job is what the user
 * actually wants to finish.
 */

export const JobStatus = z.enum([
  "awaiting_confirmation",
  "running",
  "blocked",
  "done",
  "partial",
  "abandoned",
  "failed",
]);
export type JobStatus = z.infer<typeof JobStatus>;

export const JobSchema = z.strictObject({
  id: IdSchema,
  conversationId: IdSchema,
  planId: IdSchema.nullable(),
  apiKeyId: IdSchema.nullable(),
  projectId: IdSchema.nullable(),
  title: z.string().min(1).max(80),
  templateId: z.string().min(1).max(40).nullable(),
  status: JobStatus,
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
  acceptedAt: TimestampSchema.nullable(),
});
export type Job = z.infer<typeof JobSchema>;

/** UI-facing template metadata; the step skeleton stays server-side. */
export const TemplateSchema = z.strictObject({
  id: z.string().min(1).max(40),
  name: z.string().min(1).max(40),
  description: z.string().min(1).max(200),
  topicLabel: z.string().min(1).max(40),
  defaultTitle: z.string().min(1).max(80),
  budgetUsd: z.number().positive(),
  source: z.enum(["builtin", "custom"]).default("builtin"),
});
export type Template = z.infer<typeof TemplateSchema>;

export const TemplateExportSchema = z.strictObject({
  id: z.string().min(1).max(40),
  name: z.string().min(1).max(40),
  description: z.string().min(1).max(200),
  topicLabel: z.string().min(1).max(40),
  defaultTitle: z.string().min(1).max(80),
  budgetUsd: z.number().positive(),
  steps: z.array(PlanStepSpecSchema).min(1).max(12),
});
export type TemplateExport = z.infer<typeof TemplateExportSchema>;

export const JobViewSchema = z.strictObject({
  job: JobSchema,
  plan: PlanSchema.nullable(),
});
export type JobView = z.infer<typeof JobViewSchema>;

export const JobCreateResultSchema = z.strictObject({
  job: JobSchema,
  plan: PlanSchema,
});
export type JobCreateResult = z.infer<typeof JobCreateResultSchema>;

export const JobReceiptSchema = z.strictObject({
  job: JobSchema,
  html: z.string(),
});
export type JobReceipt = z.infer<typeof JobReceiptSchema>;
