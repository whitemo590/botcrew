import { promises as fs } from "node:fs";
import * as path from "node:path";
import { z } from "zod";
import type { ToolSpec } from "./types.ts";
import { failure, parseArgs, success } from "./types.ts";
import { isInside, resolveWorkspacePath } from "./fs.ts";

const MAX_SKILL_BYTES = 64 * 1024;

const MemoryAddParams = z.strictObject({
  text: z.string().min(1).max(600),
  scope: z.enum(["bot", "group"]),
});

export const memoryAddTool: ToolSpec = {
  name: "memory_add",
  description:
    "Propose a memory the user must confirm; nothing is stored until they accept it.",
  params: MemoryAddParams,
  // The callback only creates a pending proposal; the card in the UI, not an
  // approval grant, is where the user accepts it.
  write: false,
  category: "memory_write",
  run: async (ctx, rawArgs) => {
    const parsed = parseArgs(MemoryAddParams, rawArgs);
    if (!parsed.ok) return parsed.result;

    try {
      // Deliberately no direct write: a proposal is the only path into memory,
      // so a bot can never rewrite its own norms or the group's memory silently.
      const proposal = await ctx.onMemoryProposal(
        parsed.value.text,
        parsed.value.scope,
      );
      return success(
        {
          proposalId: proposal.proposalId,
          scope: parsed.value.scope,
          status: "pending",
        },
        `Memory proposal ${proposal.proposalId} awaits user confirmation`,
      );
    } catch {
      return failure("memory_proposal_failed");
    }
  },
};

const SkillReadParams = z.strictObject({
  // The regex is both a schema rule and the traversal guard: no slash, no dot.
  name: z.string().regex(/^[a-z0-9-]{1,40}$/),
});

export const skillReadTool: ToolSpec = {
  name: "skill_read",
  description: "Read one skill markdown file from the configured skill directory.",
  params: SkillReadParams,
  write: false,
  category: "file_read",
  run: async (ctx, rawArgs) => {
    const parsed = parseArgs(SkillReadParams, rawArgs);
    if (!parsed.ok) return parsed.result;
    if (ctx.signal.aborted) return failure("aborted");

    const skillRoot = await resolveWorkspacePath(ctx.workspace, ctx.skillDir);
    if (!skillRoot.ok) return failure(skillRoot.reason);

    const target = path.resolve(skillRoot.abs, `${parsed.value.name}.md`);
    // Defense in depth: the name regex already forbids separators.
    if (!isInside(skillRoot.abs, target)) return failure("skill_not_found");

    const resolved = await resolveWorkspacePath(
      ctx.workspace,
      path.relative(path.resolve(ctx.workspace), target),
    );
    if (!resolved.ok) return failure("skill_not_found");

    try {
      const stat = await fs.stat(resolved.abs);
      if (!stat.isFile()) return failure("skill_not_found");
      const buf = await fs.readFile(resolved.abs);
      const truncated = buf.byteLength > MAX_SKILL_BYTES;
      const text = truncated
        ? `${buf.subarray(0, MAX_SKILL_BYTES).toString("utf8")}\n\n… [truncated] …`
        : buf.toString("utf8");
      return success(
        {
          name: parsed.value.name,
          resolvedPath: resolved.abs,
          text,
          bytes: buf.byteLength,
          truncated,
        },
        `Read skill ${parsed.value.name} (${buf.byteLength} bytes)`,
      );
    } catch {
      return failure("skill_not_found");
    }
  },
};

const AssignTaskParams = z.strictObject({
  stepId: z.string().min(1).max(120),
  botId: z.string().min(1).max(120),
  task: z.string().min(1).max(2000),
  /**
   * The orchestrator and policy gate read the plan id from the call arguments;
   * without it a dispatch cannot be tied to the confirmed plan. The callback
   * itself still receives only stepId/botId/task, as the plan is already in run
   * context.
   */
  planId: z.string().min(1).max(120).optional(),
});

export const assignTaskTool: ToolSpec = {
  name: "assign_task",
  description:
    "Assign a plan step to another bot; rejected while the plan is unconfirmed or the step is blocked.",
  params: AssignTaskParams,
  write: false,
  // Dispatch is not a grant-gated category in policy; it reuses the plan-gate
  // bucket so a tool catalog row always has a valid GrantCategory.
  category: "file_write",
  run: async (ctx, rawArgs) => {
    const parsed = parseArgs(AssignTaskParams, rawArgs);
    if (!parsed.ok) return parsed.result;
    if (ctx.signal.aborted) return failure("aborted");

    try {
      // This is the enforcement point for "no work before the plan is confirmed".
      // The orchestrator decides from plan state and hands back a reason; tools
      // never guess, so a failed assignment is visible instead of silent.
      const result = await ctx.onAssignTask({
        stepId: parsed.value.stepId,
        botId: parsed.value.botId,
        task: parsed.value.task,
      });
      if (result.blockedReason !== undefined && result.blockedReason !== "") {
        return failure(
          "step_blocked",
          {
            stepId: parsed.value.stepId,
            botId: parsed.value.botId,
            blockedReason: result.blockedReason,
          },
          `Assignment blocked: ${result.blockedReason}`,
        );
      }
      if (!result.ok) {
        return failure(
          "assign_failed",
          { stepId: parsed.value.stepId, botId: parsed.value.botId },
          "Assignment failed without a reason",
        );
      }
      return success(
        {
          stepId: parsed.value.stepId,
          botId: parsed.value.botId,
          assigned: true,
        },
        `Assigned step ${parsed.value.stepId} to ${parsed.value.botId}`,
      );
    } catch {
      return failure("assign_failed");
    }
  },
};
