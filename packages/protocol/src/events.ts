import { z } from "zod";
import { AuditItemSchema } from "./audit.ts";
import {
  ActivitySchema,
  ApprovalSchema,
  BotSchema,
  ConversationSchema,
  MemoryProposalSchema,
  MessageSchema,
} from "./domain.ts";
import { IdSchema } from "./ids.ts";
import { NotificationSchema } from "./notification.ts";
import { PlanSchema } from "./plan.ts";
import { JobSchema } from "./job.ts";
import { SettingsViewSchema } from "./settings.ts";

export const Events = {
  "chat.delta": z.strictObject({
    runId: IdSchema,
    messageId: IdSchema,
    text: z.string(),
  }),
  /** A persisted message. Without this the plan card only appeared after a reload. */
  "message.created": z.strictObject({ message: MessageSchema }),
  "chat.runState": z.strictObject({
    runId: IdSchema,
    status: z.string(),
    activity: ActivitySchema.nullable(),
  }),
  "approvals.changed": z.strictObject({ approval: ApprovalSchema }),
  /** A conversation was created or renamed; every client can patch its list in place. */
  "conversations.changed": z.strictObject({ conversation: ConversationSchema }),
  "plan.updated": z.strictObject({ plan: PlanSchema }),
  /** New artifacts were captured; clients re-read the list rather than patching a version diff. */
  "artifacts.changed": z.strictObject({ conversationId: IdSchema }),
  /** A job was created or accepted; the sidebar re-reads the list. */
  "jobs.changed": z.strictObject({ job: JobSchema }),
  /** A schedule was created/toggled/deleted/run; clients re-read the schedule list. */
  "schedules.changed": z.strictObject({}),
  /** A bot was created/updated/archived; clients re-read the crew. */
  "bots.changed": z.strictObject({ bot: BotSchema }),
  "grants.changed": z.strictObject({ botId: IdSchema }),
  "audit.appended": z.strictObject({ item: AuditItemSchema }),
  "memory.proposed": z.strictObject({ proposal: MemoryProposalSchema }),
  "notifications.changed": z.strictObject({ notification: NotificationSchema }),
  /** Broadcast so every open client sees the new model without asking again. */
  "settings.changed": z.strictObject({ settings: SettingsViewSchema }),
} as const;

export type EventName = keyof typeof Events;
export type EventPayload<K extends EventName> = z.infer<(typeof Events)[K]>;
