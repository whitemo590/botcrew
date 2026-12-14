import { z } from "zod";
import { IdSchema, TimestampSchema } from "./ids.ts";

/**
 * A recurring job. Times are server-local wall-clock; the worker computes `nextRunAt` after every
 * run, so a missed tick (downtime) results in one catch-up run rather than a burst.
 */
export const ScheduleFrequency = z.enum(["daily", "weekly"]);
export type ScheduleFrequency = z.infer<typeof ScheduleFrequency>;

export const ScheduleSchema = z.strictObject({
  id: IdSchema,
  projectId: IdSchema.nullable().optional(),
  templateId: z.string().min(1).max(40),
  title: z.string().min(1).max(80),
  topic: z.string().min(1).max(200),
  frequency: ScheduleFrequency,
  hour: z.number().int().min(0).max(23),
  minute: z.number().int().min(0).max(59),
  /** 0 = Sunday; null for daily schedules. */
  weekday: z.number().int().min(0).max(6).nullable(),
  enabled: z.boolean(),
  nextRunAt: TimestampSchema,
  lastRunAt: TimestampSchema.nullable(),
  lastJobId: IdSchema.nullable(),
  createdAt: TimestampSchema,
});
export type Schedule = z.infer<typeof ScheduleSchema>;

export const ScheduleInputSchema = ScheduleSchema.pick({
  templateId: true, title: true, topic: true, frequency: true, hour: true, minute: true,
}).extend({
  projectId: IdSchema.optional(),
  weekday: ScheduleSchema.shape.weekday.unwrap().optional(),
});
export type ScheduleInput = z.infer<typeof ScheduleInputSchema>;
