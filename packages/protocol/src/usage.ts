import { z } from "zod";
import { IdSchema, TimestampSchema } from "./ids.ts";

/**
 * One model call's billable facts. Kept as an append-only event log rather than a running total:
 * a retry, a failed step and two parallel steps all need to be visible separately in a receipt.
 */
export const UsageEventSchema = z.strictObject({
  id: IdSchema,
  runId: IdSchema.nullable(),
  conversationId: IdSchema,
  planId: IdSchema.nullable(),
  apiKeyId: IdSchema.nullable(),
  stepId: z.string().max(24).nullable(),
  botId: IdSchema.nullable(),
  model: z.string().max(120),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  usd: z.number().nonnegative(),
  createdAt: TimestampSchema,
});
export type UsageEvent = z.infer<typeof UsageEventSchema>;

/** Today's spend against the optional daily cap. A zero limit means "no cap". */
export const UsageSummarySchema = z.strictObject({
  since: TimestampSchema,
  resetsAt: TimestampSchema,
  limitUsd: z.number().min(0),
  spentUsd: z.number().min(0),
  remainingUsd: z.number().min(0).nullable(),
  calls: z.number().int().nonnegative(),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
});
export type UsageSummary = z.infer<typeof UsageSummarySchema>;

export const UsageExportSchema = z.strictObject({
  filename: z.string().min(1).max(120),
  csv: z.string(),
  count: z.number().int().nonnegative(),
});
export type UsageExport = z.infer<typeof UsageExportSchema>;
