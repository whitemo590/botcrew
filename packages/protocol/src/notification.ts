import { z } from "zod";
import { IdSchema } from "./ids.ts";

export const NotificationKind = z.enum([
  "job.done",
  "job.partial",
  "job.blocked",
  "job.failed",
  "approval.pending",
]);
export type NotificationKind = z.infer<typeof NotificationKind>;

export const NotificationSchema = z.strictObject({
  id: IdSchema,
  kind: NotificationKind,
  title: z.string().min(1).max(120),
  body: z.string().max(300),
  conversationId: IdSchema.nullable(),
  jobId: IdSchema.nullable(),
  approvalId: IdSchema.nullable(),
  createdAt: z.number().int(),
  readAt: z.number().int().nullable(),
});
export type Notification = z.infer<typeof NotificationSchema>;
