import { z } from "zod";
import { PlanStepSpecSchema } from "@botcrew/protocol";
import type { ToolContext, ToolSpec } from "./types.ts";
import { parseArgs } from "./types.ts";

/**
 * The one tool that turns a conversation into a plan.
 *
 * It used to be a string special-case in the server that no model could ever reach, because the
 * tool was never advertised. Making it a real `ToolSpec` does two things at once: the model sees
 * the exact step schema (via `toJSONSchema`), and the call goes through the same catalog, policy
 * and audit path as every other tool.
 */

const GroupPlanParams = z.strictObject({
  steps: z.array(PlanStepSpecSchema).min(1).max(12),
  /** Soft cap; the server clamps it to its own hard budget. */
  budgetUsd: z.number().positive().max(10).optional(),
  /** Coordinator's own estimate, used only for the confirmation gate. */
  estimatedUsd: z.number().nonnegative().max(10).optional(),
});

export type GroupPlanArgs = z.infer<typeof GroupPlanParams>;

export const groupPlanTool: ToolSpec = {
  name: "group_plan",
  description:
    "Submit an executable plan for the user's request. Use this instead of doing the work " +
    "yourself. Every step needs: id, title, owner (role or botId), task, dependsOn, inputs, " +
    "deliverables (id/path/kind), acceptance (at least one check per deliverable), maxFixRounds. " +
    "Paths are workspace-relative. After submitting, stop and wait for the user to confirm.",
  params: GroupPlanParams,
  // Creating a plan changes no file and no external state; policy treats it as a plan submission.
  write: false,
  category: "file_write",
  run: async (ctx: ToolContext, rawArgs: unknown) => {
    const parsed = parseArgs(GroupPlanParams, rawArgs);
    if (!parsed.ok) return parsed.result;
    return ctx.onSubmitPlan(parsed.value);
  },
};
