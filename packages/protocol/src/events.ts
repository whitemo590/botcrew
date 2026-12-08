import { z } from "zod";
import { AuditItemSchema } from "./audit.ts";
import {
  ActivitySchema,
  ApprovalSchema,
  ConversationSchema,
  MemoryProposalSchema,
} from "./domain.ts";
import { IdSchema } from "./ids.ts";
import { PlanSchema } from "./plan.ts";
import { SettingsViewSchema } from "./settings.ts";

export const Events = {
  "chat.delta": z.strictObject({
    runId: IdSchema,
    messageId: IdSchema,
    text: z.string(),
  }),
  "chat.runState": z.strictObject({
    runId: IdSchema,
    status: z.string(),
    activity: ActivitySchema.nullable(),
  }),
  "approvals.changed": z.strictObject({ approval: ApprovalSchema }),
  /** A conversation was created or renamed; every client can patch its list in place. */
  "conversations.changed": z.strictObject({ conversation: ConversationSchema }),
  "plan.updated": z.strictObject({ plan: PlanSchema }),
  "grants.changed": z.strictObject({ botId: IdSchema }),
  "audit.appended": z.strictObject({ item: AuditItemSchema }),
  "memory.proposed": z.strictObject({ proposal: MemoryProposalSchema }),
  /** Broadcast so every open client sees the new model without asking again. */
  "settings.changed": z.strictObject({ settings: SettingsViewSchema }),
} as const;

export type EventName = keyof typeof Events;
export type EventPayload<K extends EventName> = z.infer<(typeof Events)[K]>;
