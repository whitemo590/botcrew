import { PlanStepSpecSchema, type GroupPlanStep } from "@botcrew/protocol";
import { z } from "zod";

/**
 * Twelve rules, each with its own code. The point is not "reject bad plans" — it is that the
 * coordinator gets a precise reason back, and the UI can point at the offending step.
 */

export type PlanInvalidCode =
  | "plan.empty"
  | "plan.duplicate_step_id"
  | "plan.owner_unresolved"
  | "plan.dependency_missing"
  | "plan.cycle_detected"
  | "plan.duplicate_deliverable_path"
  | "plan.deliverable_without_acceptance"
  | "plan.acceptance_unresolved"
  | "plan.max_fix_rounds_range"
  | "plan.budget_not_positive"
  | "plan.path_outside_workspace"
  | "plan.step_limit_exceeded";

export interface PlanInvalid {
  ok: false;
  reasonCode: PlanInvalidCode;
  at: string;
  detail?: string;
}

export interface PlanValid {
  ok: true;
  steps: GroupPlanStep[];
}

export const EMPTY_STEP: GroupPlanStep = {
  id: "x",
  title: "x",
  owner: { role: "coordinator" },
  task: "x",
  dependsOn: [],
  inputs: [],
  deliverables: [{ id: "d", path: "d.md", kind: "md" }],
  acceptance: [],
  maxFixRounds: 0,
};

export function validatePlan(
  raw: { steps: unknown; budgetUsd: unknown },
  resolvable: { botIds: Set<string>; roles: Set<string> },
): PlanValid | PlanInvalid {
  const shape = z.array(PlanStepSpecSchema).safeParse(raw.steps);
  if (!shape.success) {
    // Name the field that failed, so the coordinator knows what to fix rather than "invalid plan".
    const issue = shape.error.issues[0];
    const path = (issue?.path ?? []).join(".");
    if (path.includes("maxFixRounds")) {
      return { ok: false, reasonCode: "plan.max_fix_rounds_range", at: path };
    }
    return { ok: false, reasonCode: "plan.empty", at: path === "" ? "steps" : path, detail: issue?.code };
  }
  const steps = shape.data;

  if (steps.length === 0) return { ok: false, reasonCode: "plan.empty", at: "steps" };
  if (steps.length > 12) {
    return { ok: false, reasonCode: "plan.step_limit_exceeded", at: "steps", detail: String(steps.length) };
  }
  if (typeof raw.budgetUsd !== "number" || !(raw.budgetUsd > 0)) {
    return { ok: false, reasonCode: "plan.budget_not_positive", at: "budgetUsd" };
  }

  const ids = new Set<string>();
  for (const step of steps) {
    if (ids.has(step.id)) {
      return { ok: false, reasonCode: "plan.duplicate_step_id", at: step.id };
    }
    ids.add(step.id);
  }

  for (const step of steps) {
    // owner
    if ("botId" in step.owner) {
      if (!resolvable.botIds.has(step.owner.botId)) {
        return { ok: false, reasonCode: "plan.owner_unresolved", at: step.id, detail: step.owner.botId };
      }
    } else if (!resolvable.roles.has(step.owner.role)) {
      return {
        ok: false,
        reasonCode: "plan.owner_unresolved",
        at: step.id,
        detail: step.owner.role,
      };
    }

    // dependencies
    for (const dep of step.dependsOn) {
      if (!ids.has(dep)) {
        return { ok: false, reasonCode: "plan.dependency_missing", at: step.id, detail: dep };
      }
      if (dep === step.id) {
        return { ok: false, reasonCode: "plan.cycle_detected", at: step.id, detail: "self" };
      }
    }
    for (const input of step.inputs) {
      if (!ids.has(input.stepId)) {
        return {
          ok: false,
          reasonCode: "plan.dependency_missing",
          at: step.id,
          detail: input.stepId,
        };
      }
    }

    // paths must stay inside the workspace
    for (const d of step.deliverables) {
      const p = d.path.replace(/\\/g, "/");
      if (p.startsWith("/") || /^[a-zA-Z]:/.test(p) || p.split("/").includes("..")) {
        return {
          ok: false,
          reasonCode: "plan.path_outside_workspace",
          at: step.id,
          detail: d.path,
        };
      }
    }

    // bounds
    if (!Number.isInteger(step.maxFixRounds) || step.maxFixRounds < 0 || step.maxFixRounds > 2) {
      return {
        ok: false,
        reasonCode: "plan.max_fix_rounds_range",
        at: step.id,
        detail: String(step.maxFixRounds),
      };
    }
  }

  // duplicate deliverable paths across the whole plan
  const paths = new Map<string, string>();
  for (const step of steps) {
    for (const d of step.deliverables) {
      const key = d.path.replace(/\\/g, "/").toLowerCase();
      const owner = paths.get(key);
      if (owner !== undefined) {
        return {
          ok: false,
          reasonCode: "plan.duplicate_deliverable_path",
          at: step.id,
          detail: `${d.path} also written by ${owner}`,
        };
      }
      paths.set(key, step.id);
    }
  }

  // every deliverable needs at least one automatic check, and every check must resolve
  for (const step of steps) {
    const deliverableIds = new Set(step.deliverables.map((d) => d.id));
    const deliverablePaths = new Set(step.deliverables.map((d) => d.path.toLowerCase()));

    for (const d of step.deliverables) {
      const checked = step.acceptance.some(
        (a) => a.target === d.id || a.target.toLowerCase() === d.path.toLowerCase(),
      );
      if (!checked) {
        return {
          ok: false,
          reasonCode: "plan.deliverable_without_acceptance",
          at: step.id,
          detail: d.path,
        };
      }
    }

    for (const a of step.acceptance) {
      const resolved =
        deliverableIds.has(a.target) || deliverablePaths.has(a.target.toLowerCase());
      if (!resolved) {
        return {
          ok: false,
          reasonCode: "plan.acceptance_unresolved",
          at: step.id,
          detail: a.target,
        };
      }
    }
  }

  const cycle = findCycle(steps);
  if (cycle !== null) {
    return { ok: false, reasonCode: "plan.cycle_detected", at: cycle };
  }

  return { ok: true, steps };
}

/** Depth-first cycle hunt over `dependsOn`. Returns the id that closes a loop, or null. */
export function findCycle(steps: GroupPlanStep[]): string | null {
  const graph = new Map<string, string[]>();
  for (const s of steps) graph.set(s.id, s.dependsOn);

  const state = new Map<string, "visiting" | "done">();
  const visit = (id: string): string | null => {
    const mark = state.get(id);
    if (mark === "done") return null;
    if (mark === "visiting") return id;
    state.set(id, "visiting");
    for (const next of graph.get(id) ?? []) {
      const found = visit(next);
      if (found !== null) return found;
    }
    state.set(id, "done");
    return null;
  };

  for (const s of steps) {
    const found = visit(s.id);
    if (found !== null) return found;
  }
  return null;
}

/* ------------------------------------------------------------ confirmation */

export interface ConfirmDecision {
  required: boolean;
  reasons: string[];
}

/**
 * The confirmation gate. Four independent reasons, any one of which is enough.
 * A plan that writes outside the workspace or costs real money never starts on its own.
 */
export function planConfirmationRequired(input: {
  steps: GroupPlanStep[];
  userText: string;
  estimatedUsd: number;
  costThresholdUsd: number;
  writesOutsideWorkspace: boolean;
}): ConfirmDecision {
  const reasons: string[] = [];
  if (asksToConfirm(input.userText)) reasons.push("user_asked");
  if (input.estimatedUsd > input.costThresholdUsd) reasons.push("cost");
  if (input.writesOutsideWorkspace) reasons.push("writes_outside_workspace");
  if (input.steps.length > 3) reasons.push("step_count");
  return { required: reasons.length > 0, reasons };
}

const CONFIRM_HINTS = ["先看看", "先给我看", "确认", "确认一下", "plan first", "先出计划", "给我计划"];

export function asksToConfirm(text: string): boolean {
  const lower = text.toLowerCase();
  return CONFIRM_HINTS.some((h) => lower.includes(h));
}
