import { z } from "zod";
import { IdSchema, TimestampSchema } from "./ids.ts";

export const ApiKeySchema = z.strictObject({
  id: IdSchema,
  name: z.string().min(1).max(40),
  prefix: z.string().min(4).max(16),
  dailyBudgetUsd: z.number().min(0).max(1000),
  enabled: z.boolean(),
  createdAt: TimestampSchema,
  lastUsedAt: TimestampSchema.nullable(),
});
export type ApiKey = z.infer<typeof ApiKeySchema>;

export const ApiKeyCreatedSchema = z.strictObject({
  key: ApiKeySchema,
  secret: z.string().min(16),
});
export type ApiKeyCreated = z.infer<typeof ApiKeyCreatedSchema>;
