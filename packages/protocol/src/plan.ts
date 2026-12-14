import { z } from "zod";
import { IdSchema, SlugSchema } from "./ids.ts";
import { BotRole, GrantCategory } from "./domain.ts";

/**
 * A plan is a data structure, not a conversation. Everything the engine needs to dispatch,
 * verify, budget and retry lives in here, so the model cannot talk its way around it.
 */

export const AcceptanceCheck = z.enum(["file_exists", "min_words", "text_contains", "svg_parses", "task_refs"]);
export type AcceptanceCheck = z.infer<typeof AcceptanceCheck>;

export const AcceptanceSchema = z.strictObject({
  id: SlugSchema,
  check: AcceptanceCheck,
  /** A deliverable id, or a workspace-relative path resolved by the engine. */
  target: z.string().min(1),
  value: z.union([z.string(), z.number()]).optional(),
  /** Human-facing sentence for the handoff card. */
  label: z.string().max(120).optional(),
});
export type Acceptance = z.infer<typeof AcceptanceSchema>;

export const DeliverableSchema = z.strictObject({
  id: SlugSchema,
  /** Workspace-relative. Absolute paths and `..` are rejected by the validator. */
  path: z.string().min(1),
  kind: z.enum(["md", "html", "svg", "json"]),
});
export type Deliverable = z.infer<typeof DeliverableSchema>;

export const StepOwnerSchema = z.union([
  z.strictObject({ botId: IdSchema }),
  z.strictObject({ role: BotRole }),
]);
export type StepOwner = z.infer<typeof StepOwnerSchema>;

export const PlanStepSpecSchema = z.strictObject({
  id: SlugSchema,
  title: z.string().min(1).max(60),
  owner: StepOwnerSchema,
  task: z.string().min(1).max(2000),
  method: z.string().max(40).optional(),
  dependsOn: z.array(SlugSchema).max(12),
  inputs: z.array(z.strictObject({ stepId: SlugSchema, deliverableId: SlugSchema })).max(12),
  deliverables: z.array(DeliverableSchema).min(1).max(6),
  acceptance: z.array(AcceptanceSchema).max(8),
  maxFixRounds: z.number().int().min(0).max(2),
});
export type PlanStepSpec = z.infer<typeof PlanStepSpecSchema>;
/** Alias kept for readability at call sites: a spec is what the coordinator submits. */
export type GroupPlanStep = PlanStepSpec;

export const StepState = z.enum([
  "pending",
  "ready",
  "running",
  "verifying",
  "blocked",
  "done",
  "failed",
  "skipped",
]);
export type StepState = z.infer<typeof StepState>;

export const PlanStepViewSchema = PlanStepSpecSchema.extend({
  state: StepState,
  attempt: z.number().int().min(0),
  /**
   * Manual retries after a block. Part of the dispatch key so a human retry creates a new run
   * instead of colliding with the crashed/failed one (`plan:step:attempt` used to).
   */
  retrySeq: z.number().int().min(0).default(0),
  runId: IdSchema.nullable(),
  /** Filled when acceptance fails; sent back to the owner on the next attempt. */
  unmet: z.array(z.string()).max(8),
});
export type PlanStepView = z.infer<typeof PlanStepViewSchema>;

export const PlanStatus = z.enum([
  "pending",
  "started",
  "done",
  "partial",
  "blocked",
  "abandoned",
]);
export type PlanStatus = z.infer<typeof PlanStatus>;

export const PlanSchema = z.strictObject({
  id: IdSchema,
  conversationId: IdSchema,
  cycleId: IdSchema,
  originRunId: IdSchema,
  budgetUsd: z.number().positive(),
  spentUsd: z.number().nonnegative(),
  requiresConfirmation: z.boolean(),
  confirmedByUser: z.boolean(),
  /** Categories the user pre-approved for this whole plan (never a dangerous command bypass). */
  autoApproveScopes: z.array(GrantCategory).max(5).default([]),
  status: PlanStatus,
  steps: z.array(PlanStepViewSchema),
  createdAt: z.number().int(),
});
export type Plan = z.infer<typeof PlanSchema>;

/** Only these fields may be changed by the "modify" action — never the owner of a done step. */
export const PlanPatchSchema = z.strictObject({
  budgetUsd: z.number().positive().optional(),
  steps: z
    .array(
      z.strictObject({
        id: z.string(),
        task: z.string().min(1).max(2000).optional(),
        maxFixRounds: z.number().int().min(0).max(2).optional(),
      }),
    )
    .optional(),
});
export type PlanPatch = z.infer<typeof PlanPatchSchema>;

/* ----------------------------------------------------- outbox event kinds */

export const GroupEventKind = z.enum([
  "step.started",
  "step.finished",
  "step.blocked",
  "step.recovered",
  "plan.confirmed",
  "plan.finished",
]);
export type GroupEventKind = z.infer<typeof GroupEventKind>;
