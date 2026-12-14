import { z } from "zod";
import { IdSchema, TimestampSchema } from "./ids.ts";

/* ------------------------------------------------------------------ bots */

export const BotRole = z.enum([
  "coordinator",
  "researcher",
  "writer",
  "designer",
  "critic",
  "builder",
]);
export type BotRole = z.infer<typeof BotRole>;

export const BotSchema = z.strictObject({
  id: IdSchema,
  name: z.string().min(1).max(40),
  role: BotRole,
  /** Empty means "inherit the server's configured model". */
  model: z.string().max(120),
  /** Persona text. Program-authored only — never built from user input at runtime. */
  norms: z.string().max(2000),
  createdAt: TimestampSchema,
  /** Archived bots stay in history and plans but are not offered to new work. */
  archived: z.boolean().default(false),
});
export type Bot = z.infer<typeof BotSchema>;

/* ---------------------------------------------------------- conversations */

export const ConversationSchema = z.strictObject({
  id: IdSchema,
  kind: z.enum(["direct", "group"]),
  title: z.string().min(1).max(80),
  createdAt: TimestampSchema,
  /** 群聊：群内 bot；单聊：恰好一个 bot。空数组视为「全部 bot」（兼容旧数据）。 */
  members: z.array(IdSchema).max(20),
});
export type Conversation = z.infer<typeof ConversationSchema>;

/* ----------------------------------------------------------------- grants */

export const GrantCategory = z.enum([
  "file_read",
  "file_write",
  "command",
  "web_fetch",
  "mcp_tool",
  "memory_write",
]);
export type GrantCategory = z.infer<typeof GrantCategory>;

/**
 * A grant is a structured scope, never "remember that dialog". The `category` scope is the
 * plan-level opt-in: the user approved a whole action kind for this plan, and dangerous
 * commands are still denied earlier in the policy pipeline.
 */
export const GrantScopeSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("folder"), path: z.string().min(1) }),
  z.strictObject({ kind: z.literal("workplace"), root: z.string().min(1) }),
  z.strictObject({
    kind: z.literal("programs"),
    root: z.string().min(1),
    programs: z.array(z.string().min(1)).min(1),
  }),
  z.strictObject({ kind: z.literal("domain"), host: z.string().min(1) }),
  z.strictObject({
    kind: z.literal("mcp_server"),
    serverId: IdSchema,
    write: z.boolean(),
  }),
  z.strictObject({ kind: z.literal("category"), category: GrantCategory }),
]);
export type GrantScope = z.infer<typeof GrantScopeSchema>;

/** conversationId === null means "for this bot", otherwise "for this conversation". */
export const GrantSchema = z.strictObject({
  id: IdSchema,
  botId: IdSchema,
  conversationId: IdSchema.nullable(),
  category: GrantCategory,
  scope: GrantScopeSchema,
  createdAt: TimestampSchema,
  revokedAt: TimestampSchema.nullable(),
});
export type Grant = z.infer<typeof GrantSchema>;

/* --------------------------------------------------------------- approvals */

export const ApprovalDecision = z.enum(["once", "run", "always", "deny"]);
export type ApprovalDecision = z.infer<typeof ApprovalDecision>;

export const PolicyStepSchema = z.strictObject({
  /** reason code of the step, so a UI can render "which rule asked" without a translation table */
  code: z.string().min(1),
  detail: z.string().max(300).optional(),
});
export type PolicyStep = z.infer<typeof PolicyStepSchema>;

export const ApprovalSchema = z.strictObject({
  id: IdSchema,
  runId: IdSchema.nullable(),
  botId: IdSchema,
  conversationId: IdSchema.nullable(),
  category: GrantCategory,
  /** What the card says in one sentence, generated from the reason code (not from the model). */
  question: z.string().min(1).max(300),
  /** The tool and a redacted argument summary, so the user can see what will happen. */
  tool: z.string().max(60).optional(),
  argsSummary: z.string().max(300).optional(),
  reasonCode: z.string().min(1),
  steps: z.array(PolicyStepSchema).max(12),
  /** Binds the approval to the facts the user saw; if facts change, the ticket dies. */
  factsHash: z.string().min(8),
  scopeHint: GrantScopeSchema.nullable(),
  status: z.enum(["pending", "allowed", "denied", "expired"]),
  decision: ApprovalDecision.nullable(),
  createdAt: TimestampSchema,
  expiresAt: TimestampSchema,
  decidedAt: TimestampSchema.nullable(),
});
export type Approval = z.infer<typeof ApprovalSchema>;

/* -------------------------------------------------------------------- runs */

export const RunStatus = z.enum([
  "queued",
  "running",
  "waiting_approval",
  "blocked",
  "done",
  "failed",
  "aborted",
]);
export type RunStatus = z.infer<typeof RunStatus>;

export const RunSchema = z.strictObject({
  id: IdSchema,
  conversationId: IdSchema,
  botId: IdSchema,
  kind: z.enum(["chat", "step"]),
  planId: IdSchema.nullable(),
  stepId: z.string().nullable(),
  status: RunStatus,
  errorCode: z.string().nullable(),
  startedAt: TimestampSchema,
  finishedAt: TimestampSchema.nullable(),
});
export type Run = z.infer<typeof RunSchema>;

/* ---------------------------------------------------------------- messages */

/** What a run is doing right now. Reports structure only — never the tool arguments themselves. */
export const ActivitySchema = z.strictObject({
  kind: z.enum(["waiting_model", "preparing_tool", "idle"]),
  tool: z.string().max(60).optional(),
  characters: z.number().int().nonnegative().optional(),
});
export type Activity = z.infer<typeof ActivitySchema>;

export const ToolCallSummarySchema = z.strictObject({
  tool: z.string().min(1),
  argsSummary: z.string().max(200),
  status: z.enum(["allowed", "asked", "denied", "ok", "failed"]),
  resultSummary: z.string().max(200).optional(),
});
export type ToolCallSummary = z.infer<typeof ToolCallSummarySchema>;

export const MessageContentSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("text"), text: z.string() }),
  z.strictObject({ kind: z.literal("tool_call"), call: ToolCallSummarySchema }),
  z.strictObject({ kind: z.literal("plan_card"), planId: IdSchema }),
  z.strictObject({ kind: z.literal("approval_card"), approvalId: IdSchema }),
  z.strictObject({
    kind: z.literal("handoff_card"),
    planId: IdSchema,
    stepId: z.string(),
    reason: z.string().max(300),
  }),
  z.strictObject({ kind: z.literal("memory_card"), proposalId: IdSchema }),
]);
export type MessageContent = z.infer<typeof MessageContentSchema>;

export const MessageSchema = z.strictObject({
  id: IdSchema,
  conversationId: IdSchema,
  runId: IdSchema.nullable(),
  role: z.enum(["user", "bot", "system"]),
  authorId: IdSchema.nullable(),
  content: MessageContentSchema,
  createdAt: TimestampSchema,
});
export type Message = z.infer<typeof MessageSchema>;

/* ------------------------------------------------------------------ memory */

export const MemoryLayer = z.enum(["resident", "reference"]);
export type MemoryLayer = z.infer<typeof MemoryLayer>;

export const MemoryScope = z.enum(["bot", "group", "project"]);
export type MemoryScope = z.infer<typeof MemoryScope>;

export const MemoryItemSchema = z.strictObject({
  id: IdSchema,
  scope: MemoryScope,
  ownerId: IdSchema,
  layer: MemoryLayer,
  text: z.string().min(1).max(600),
  source: z.string().max(120),
  /** Nothing reaches a prompt before the user confirmed it. */
  confirmed: z.boolean(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
  /** null means "no expiry"; a timestamp hides the item from prompts after it. */
  expiresAt: TimestampSchema.nullable(),
  lastUsedAt: TimestampSchema.nullable(),
});
export type MemoryItem = z.infer<typeof MemoryItemSchema>;

export const MemoryProposalSchema = z.strictObject({
  id: IdSchema,
  scope: MemoryScope,
  ownerId: IdSchema,
  text: z.string().min(1).max(600),
  layer: MemoryLayer,
  reason: z.string().max(200),
  status: z.enum(["pending", "accepted", "rejected"]),
});
export type MemoryProposal = z.infer<typeof MemoryProposalSchema>;

/* --------------------------------------------------------------------- mcp */

export const McpServerSchema = z.strictObject({
  id: IdSchema,
  name: z.string().min(1).max(40),
  transport: z.literal("stdio"),
  command: z.string().min(1),
  args: z.array(z.string()),
  enabled: z.boolean(),
  /** Declared by the operator, never guessed from the tool name. */
  readOnlyTools: z.array(z.string()),
});
export type McpServer = z.infer<typeof McpServerSchema>;

/** Discovery result; the input schema can be large, so it is not sent to the UI. */
export const McpToolInfoSchema = z.strictObject({
  name: z.string().min(1).max(120),
  description: z.string().max(500).optional(),
});
export type McpToolInfo = z.infer<typeof McpToolInfoSchema>;
