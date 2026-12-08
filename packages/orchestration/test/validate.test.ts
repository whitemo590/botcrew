import assert from "node:assert/strict";
import test from "node:test";
import type { GroupPlanStep } from "@botcrew/protocol";
import { validatePlan } from "../src/index.ts";

const RESOLVABLE = {
  botIds: new Set(["bot_0000000000000001", "bot_0000000000000002"]),
  roles: new Set(["coordinator", "writer", "critic"]),
};

function step(id: string, overrides: Partial<GroupPlanStep> = {}): GroupPlanStep {
  return {
    id,
    title: `步骤 ${id}`,
    owner: { role: "writer" },
    task: "做点事",
    dependsOn: [],
    inputs: [],
    deliverables: [{ id: `d_${id}`, path: `out/${id}.md`, kind: "md" }],
    acceptance: [{ id: `a_${id}`, check: "file_exists", target: `d_${id}` }],
    maxFixRounds: 1,
    ...overrides,
  };
}

function check(steps: GroupPlanStep[], budgetUsd = 0.2) {
  return validatePlan({ steps, budgetUsd }, RESOLVABLE);
}

test("a well-formed plan passes", () => {
  const result = check([step("a"), step("b", { dependsOn: ["a"] })]);
  assert.equal(result.ok, true);
});

test("plan.empty", () => {
  const result = check([]);
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.reasonCode, "plan.empty");
});

test("plan.duplicate_step_id", () => {
  const result = check([step("a"), step("a")]);
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.reasonCode, "plan.duplicate_step_id");
});

test("plan.owner_unresolved", () => {
  const result = check([step("a", { owner: { role: "astronaut" } })]);
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.reasonCode, "plan.owner_unresolved");
});

test("plan.dependency_missing", () => {
  const result = check([step("a", { dependsOn: ["ghost"] })]);
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.reasonCode, "plan.dependency_missing");
});

test("plan.cycle_detected", () => {
  const result = check([
    step("a", { dependsOn: ["b"] }),
    step("b", { dependsOn: ["a"] }),
  ]);
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.reasonCode, "plan.cycle_detected");
});

test("plan.duplicate_deliverable_path", () => {
  const result = check([
    step("a", { deliverables: [{ id: "d_a", path: "out/same.md", kind: "md" }] }),
    step("b", { deliverables: [{ id: "d_b", path: "out/same.md", kind: "md" }] }),
  ]);
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.reasonCode, "plan.duplicate_deliverable_path");
});

test("plan.deliverable_without_acceptance", () => {
  const result = check([step("a", { acceptance: [] })]);
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.reasonCode, "plan.deliverable_without_acceptance");
});

test("plan.acceptance_unresolved", () => {
  const result = check([
    step("a", {
      acceptance: [
        { id: "ok", check: "file_exists", target: "d_a" },
        { id: "bad", check: "file_exists", target: "nope" },
      ],
    }),
  ]);
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.reasonCode, "plan.acceptance_unresolved");
});

test("plan.max_fix_rounds_range", () => {
  const result = check([step("a", { maxFixRounds: 9 as never })]);
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.reasonCode, "plan.max_fix_rounds_range");
});

test("plan.budget_not_positive", () => {
  const result = check([step("a")], 0);
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.reasonCode, "plan.budget_not_positive");
});

test("plan.path_outside_workspace", () => {
  const result = check([
    step("a", { deliverables: [{ id: "d_a", path: "../../etc/passwd", kind: "md" }] }),
  ]);
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.reasonCode, "plan.path_outside_workspace");
});

test("plan.step_limit_exceeded", () => {
  const steps = Array.from({ length: 13 }, (_, i) => step(`s${i}`));
  const result = check(steps);
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.reasonCode, "plan.step_limit_exceeded");
});
