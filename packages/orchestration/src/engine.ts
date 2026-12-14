import {
  newId,
  type GroupPlanStep,
  type Plan,
  type PlanPatch,
  type PlanStepView,
} from "@botcrew/protocol";
import { planConfirmationRequired } from "./validate.ts";
import type { DispatchFn, StepOutcome, Store, Verifier } from "./store.ts";

/**
 * The plan engine.
 *
 * Two properties it must keep:
 *  1. a step is dispatched only after its dependencies are done, and only once per attempt
 *  2. a state change and the event announcing it commit together (see `Store.transaction`)
 *
 * Dispatch goes through the outbox rather than being called inline. That costs one indirection
 * and buys crash recovery: an unhandled `step.started` event is work still owed, and any process
 * that starts can pick it up. Re-dispatch is safe because the attempt number is part of the fact,
 * so the dispatcher can key on (planId, stepId, attempt) and return the existing run.
 */

export interface EngineDeps {
  store: Store;
  verifier: Verifier;
  dispatch: DispatchFn;
  now: () => number;
  /** Keep provider pressure bounded; ready steps beyond this stay pending for the next tick. */
  maxParallel?: number;
  onOutcomeSaved?: (plan: Plan) => void;
  onBlocked?: (planId: string, stepId: string, reason: string) => void;
}

export type TakeOverAction = "human_will_do" | "skip" | "abandon";

export interface Engine {
  createPlan(input: {
    conversationId: string;
    originRunId: string;
    steps: GroupPlanStep[];
    budgetUsd: number;
    userText: string;
    estimatedUsd: number;
    costThresholdUsd: number;
    writesOutsideWorkspace: boolean;
  }): Plan;
  confirm(planId: string, patch?: PlanPatch): Plan;
  start(planId: string): Promise<Plan>;
  takeOver(planId: string, stepId: string, action: TakeOverAction): Promise<Plan>;
  /** A human decided to try a blocked/failed step again. New run, fresh retry budget. */
  retryStep(planId: string, stepId: string): Promise<Plan>;
  /** Drains unhandled events. Safe to call from anywhere, any number of times. */
  pump(): Promise<void>;
  /** After a run finishes: verify, retry or block, then schedule what became ready. */
  onOutcome(planId: string, stepId: string, outcome: StepOutcome): Promise<void>;
  recover(): Promise<void>;
}

export function createEngine(deps: EngineDeps): Engine {
  const { store, verifier, dispatch, now } = deps;
  const maxParallel = Math.max(1, deps.maxParallel ?? 2);

  function requirePlan(planId: string): Plan {
    const plan = store.loadPlan(planId);
    if (plan === null) throw new Error(`plan.not_found:${planId}`);
    return plan;
  }

  function createPlan(input: Parameters<Engine["createPlan"]>[0]): Plan {
    const decision = planConfirmationRequired({
      steps: input.steps,
      userText: input.userText,
      estimatedUsd: input.estimatedUsd,
      costThresholdUsd: input.costThresholdUsd,
      writesOutsideWorkspace: input.writesOutsideWorkspace,
    });

    const steps: PlanStepView[] = input.steps.map((s) => ({
      ...s,
      state: "pending",
      attempt: 0,
      retrySeq: 0,
      runId: null,
      unmet: [],
    }));

    const plan: Plan = {
      id: newId("plan"),
      conversationId: input.conversationId,
      cycleId: newId("cycl"),
      originRunId: input.originRunId,
      budgetUsd: input.budgetUsd,
      spentUsd: 0,
      requiresConfirmation: decision.required,
      confirmedByUser: !decision.required,
      autoApproveScopes: [],
      status: "pending",
      steps,
      createdAt: now(),
    };

    store.transaction((tx) => {
      tx.savePlan(plan);
      tx.append({
        planId: plan.id,
        cycleId: plan.cycleId,
        kind: "plan.confirmed",
        fact: { reasons: decision.reasons, auto: !decision.required },
      });
    });

    return plan;
  }

  function confirm(planId: string, patch?: PlanPatch): Plan {
    return store.transaction((tx) => {
      const plan = requirePlan(planId);
      if (plan.status !== "pending") throw new Error(`plan.not_pending:${plan.status}`);

      const next: Plan = {
        ...plan,
        confirmedByUser: true,
        budgetUsd: patch?.budgetUsd ?? plan.budgetUsd,
        steps: plan.steps.map((s) => {
          const change = patch?.steps?.find((p) => p.id === s.id);
          if (!change) return s;
          return {
            ...s,
            task: change.task ?? s.task,
            maxFixRounds: change.maxFixRounds ?? s.maxFixRounds,
          };
        }),
      };
      tx.savePlan(next);
      tx.append({
        planId,
        cycleId: next.cycleId,
        kind: "plan.confirmed",
        fact: { reasons: ["manual"], auto: false },
      });
      return next;
    });
  }

  async function start(planId: string): Promise<Plan> {
    store.transaction((tx) => {
      const current = requirePlan(planId);
      if (!current.confirmedByUser) throw new Error("plan.not_confirmed");
      if (current.status !== "pending") throw new Error(`plan.not_startable:${current.status}`);
      tx.savePlan({ ...current, status: "started" });
    });

    await schedule(planId);
    await pump();
    return requirePlan(planId);
  }

  /**
   * Marks every step whose dependencies are done as ready and appends one `step.started` event
   * per step. The attempt number is part of the fact — that is what makes re-dispatch idempotent.
   */
  async function schedule(planId: string): Promise<void> {
    store.transaction((tx) => {
      const plan = requirePlan(planId);
      if (plan.status !== "started" && plan.status !== "pending") return;
      // The confirmation gate is checked here too, not only in `start`. Crash recovery and the
      // retry path both call `schedule`, and neither may bypass a plan the user has not seen.
      if (!plan.confirmedByUser) return;

      const byId = new Map(plan.steps.map((s) => [s.id, s]));
      const running = plan.steps.filter((s) => s.state === "running").length;
      let slots = Math.max(0, maxParallel - running);
      let changed = false;

      const nextSteps = plan.steps.map((step) => {
        if (step.state !== "pending") return step;
        const depsDone = step.dependsOn.every((d) => byId.get(d)?.state === "done");
        const inputsDone = step.inputs.every((i) => byId.get(i.stepId)?.state === "done");
        if (!depsDone || !inputsDone) return step;
        if (slots <= 0) return step;
        slots -= 1;

        changed = true;
        // Attempt is only bumped when a retry is *decided* (see onOutcome). A crash marks the
        // step interrupted instead of re-running it; a manual retry bumps retrySeq, which is
        // part of the dispatch key.
        tx.append({
          planId,
          cycleId: plan.cycleId,
          kind: "step.started",
          fact: {
            planId,
            stepId: step.id,
            botId: "botId" in step.owner ? step.owner.botId : "",
            task: step.task,
            attempt: step.attempt,
            retrySeq: step.retrySeq ?? 0,
            unmet: step.unmet,
          },
        });
        return { ...step, state: "ready" as const };
      });

      if (changed) tx.savePlan({ ...plan, steps: nextSteps });
    });
  }

  let pumping = false;
  async function pump(): Promise<void> {
    // One consumer only. Two concurrent pumps used to read the same pending batch and each
    // dispatch, which produced duplicate outcomes and duplicate verification.
    if (pumping) return;
    pumping = true;
    try {
      const events = store.pendingEvents(20);
      for (const event of events) {
      if (event.kind !== "step.started") {
        store.transaction((tx) => {
          tx.markHandled(event.seq, null);
        });
        continue;
      }

      const plan = store.loadPlan(event.planId);
      const stepId = String(event.fact["stepId"] ?? "");
      const step = plan?.steps.find((s) => s.id === stepId);
      if (plan === null || step === undefined) {
        store.transaction((tx) => {
          tx.markHandled(event.seq, null);
        });
        continue;
      }

      // Already dispatched: a previous pump got past the dispatch but not past the write.
      if (step.runId !== null) {
        store.transaction((tx) => {
          tx.markHandled(event.seq, step.runId);
        });
        continue;
      }

      const { runId, done } = await dispatch({
        planId: plan.id,
        stepId: step.id,
        botId: "botId" in step.owner ? step.owner.botId : "",
        task: step.task,
        attempt: Number(event.fact["attempt"] ?? step.attempt),
        retrySeq: Number(event.fact["retrySeq"] ?? step.retrySeq ?? 0),
        unmet: step.unmet,
      });

      store.transaction((tx) => {
        const fresh = requirePlan(plan.id);
        const updated = fresh.steps.map((s) =>
          s.id === stepId ? { ...s, state: "running" as const, runId } : s,
        );
        tx.savePlan({ ...fresh, steps: updated });
        tx.markHandled(event.seq, runId);
      });

      void done
        .then((outcome) => engine.onOutcome(plan.id, stepId, outcome))
        .then(() => pump());
      }
    } finally {
      pumping = false;
    }
  }

  async function onOutcome(planId: string, stepId: string, outcome: StepOutcome): Promise<void> {
    const plan = requirePlan(planId);
    const step = plan.steps.find((s) => s.id === stepId);
    if (step === undefined) return;
    // A late outcome must not revive a step the user skipped/abandoned, or a plan already
    // finished. But a plan can be `blocked` because a *sibling* failed while this step is still
    // running; that outcome is legitimate and must be recorded, not dropped.
    if (step.state !== "running") return;
    if (plan.status === "abandoned" || plan.status === "done" || plan.status === "partial") {
      return;
    }

    const verdict = outcome.ok
      ? await verifier.verify(step)
      : { ok: false, unmet: [`run_${outcome.reason ?? outcome.stop}`] };

    const held: { blocked: string | null } = { blocked: null };

    store.transaction((tx) => {
      const fresh = requirePlan(planId);
      const current = fresh.steps.find((s) => s.id === stepId);
      if (current === undefined) return;

      if (verdict.ok) {
        const steps = fresh.steps.map((s) =>
          s.id === stepId ? { ...s, state: "done" as const, unmet: [] } : s,
        );
        tx.savePlan(finalize({ ...fresh, steps }));
        tx.append({ planId, cycleId: fresh.cycleId, kind: "step.finished", fact: { stepId } });
        return;
      }

      // `attempt` is the number of the attempt that just ran, counting from 0.
      // A user abort, an unconfigured model or an exhausted budget is not a bad answer to
      // retry — burning another attempt would spend money on a decision the user already made.
      const nonRetryable =
        outcome.stop === "aborted" ||
        outcome.stop === "model_unavailable" ||
        outcome.stop === "budget";
      if (!nonRetryable && current.attempt < current.maxFixRounds) {
        const steps = fresh.steps.map((s) =>
          s.id === stepId
            ? {
                ...s,
                state: "pending" as const,
                runId: null,
                attempt: current.attempt + 1,
                unmet: verdict.unmet,
              }
            : s,
        );
        tx.savePlan({ ...fresh, steps });
        tx.append({
          planId,
          cycleId: fresh.cycleId,
          kind: "step.recovered",
          fact: { stepId, retry: true, attempt: current.attempt, unmet: verdict.unmet },
        });
        return;
      }

      held.blocked = verdict.unmet[0] ?? "acceptance_failed";
      const steps = fresh.steps.map((s) =>
        s.id === stepId ? { ...s, state: "blocked" as const, unmet: verdict.unmet } : s,
      );
      tx.savePlan(finalize({ ...fresh, steps }));
      tx.append({
        planId,
        cycleId: fresh.cycleId,
        kind: "step.blocked",
        fact: { stepId, unmet: verdict.unmet },
      });
    });

    deps.onOutcomeSaved?.(requirePlan(planId));
    if (held.blocked !== null) deps.onBlocked?.(planId, stepId, held.blocked);

    await schedule(planId);
    await pump();
  }

  async function takeOver(
    planId: string,
    stepId: string,
    action: TakeOverAction,
  ): Promise<Plan> {
    const plan = requirePlan(planId);
    const step = plan.steps.find((candidate) => candidate.id === stepId);
    if (step === undefined) throw new Error(`step.not_found:${stepId}`);

    if (action === "abandon") {
      return store.transaction((tx) => {
        const fresh = requirePlan(planId);
        const steps = fresh.steps.map((s) =>
          s.state === "done" ? s : { ...s, state: "skipped" as const },
        );
        const abandoned: Plan = { ...fresh, steps, status: "abandoned" };
        tx.savePlan(abandoned);
        tx.append({
          planId,
          cycleId: fresh.cycleId,
          kind: "plan.finished",
          fact: { abandoned: true },
        });
        return abandoned;
      });
    }

    if (action === "skip") {
      store.transaction((tx) => {
        const fresh = requirePlan(planId);
        const steps = fresh.steps.map((s) =>
          s.id === stepId ? { ...s, state: "skipped" as const, unmet: [] } : s,
        );
        const updated = finalize({ ...fresh, steps });
        tx.savePlan(updated);
        tx.append({
          planId,
          cycleId: fresh.cycleId,
          kind: "step.finished",
          fact: { stepId, takenOver: action },
        });
      });
      await schedule(planId);
      await pump();
      return requirePlan(planId);
    }

    // "I'll do it" is only true if the deliverable is actually there. Marking a step done
    // without verification is how a plan ends up green with an empty file.
    const verdict = await verifier.verify(step);
    if (!verdict.ok) {
      const updated = store.transaction((tx) => {
        const fresh = requirePlan(planId);
        const steps = fresh.steps.map((s) =>
          s.id === stepId ? { ...s, state: "blocked" as const, unmet: verdict.unmet } : s,
        );
        const next = finalize({ ...fresh, steps });
        tx.savePlan(next);
        tx.append({
          planId,
          cycleId: fresh.cycleId,
          kind: "step.blocked",
          fact: { stepId, unmet: verdict.unmet, takenOver: "human_will_do" },
        });
        return next;
      });
      deps.onBlocked?.(planId, stepId, verdict.unmet[0] ?? "human_acceptance_failed");
      return updated;
    }

    store.transaction((tx) => {
      const fresh = requirePlan(planId);
      const steps = fresh.steps.map((s) =>
        s.id === stepId ? { ...s, state: "done" as const, unmet: [] } : s,
      );
      const updated = finalize({ ...fresh, steps });
      tx.savePlan(updated);
      tx.append({
        planId,
        cycleId: fresh.cycleId,
        kind: "step.finished",
        fact: { stepId, takenOver: "human_will_do" },
      });
    });
    await schedule(planId);
    await pump();
    return requirePlan(planId);
  }

  async function retryStep(planId: string, stepId: string): Promise<Plan> {
    const plan = requirePlan(planId);
    const step = plan.steps.find((candidate) => candidate.id === stepId);
    if (step === undefined) throw new Error(`step.not_found:${stepId}`);
    if (step.state !== "blocked" && step.state !== "failed") {
      throw new Error(`step.not_retryable:${step.state}`);
    }

    const nextSeq = (step.retrySeq ?? 0) + 1;
    store.transaction((tx) => {
      const fresh = requirePlan(planId);
      const steps = fresh.steps.map((s) =>
        s.id === stepId
          ? {
              ...s,
              state: "pending" as const,
              attempt: 0,
              retrySeq: nextSeq,
              runId: null,
              unmet: [],
            }
          : s,
      );
      tx.savePlan({ ...fresh, steps, status: "started" });
      tx.append({
        planId,
        cycleId: fresh.cycleId,
        kind: "step.recovered",
        fact: { stepId, manual: true, retrySeq: nextSeq },
      });
    });

    await schedule(planId);
    await pump();
    return requirePlan(planId);
  }

  /**
   * Startup recovery. A step that was `running` when the process died may have written half a
   * file, so it is marked blocked (the user decides whether to retry) instead of being called a
   * success. Steps that never started are safe to dispatch.
   */
  async function recover(): Promise<void> {
    const interrupted: { planId: string; stepId: string }[] = [];

    for (const plan of store.activePlans(50)) {
      if (plan.status !== "started") continue;
      const changed = store.transaction((tx) => {
        const fresh = requirePlan(plan.id);
        let touched = false;
        const steps = fresh.steps.map((s) => {
          if (s.state !== "running" && s.state !== "ready") return s;
          touched = true;
          return { ...s, state: "blocked" as const, unmet: ["run_interrupted"] };
        });
        if (!touched) return false;
        const updated = finalize({ ...fresh, steps });
        tx.savePlan(updated);
        for (const step of steps) {
          if (step.state === "blocked" && step.unmet.includes("run_interrupted")) {
            tx.append({
              planId: plan.id,
              cycleId: fresh.cycleId,
              kind: "step.blocked",
              fact: { stepId: step.id, unmet: ["run_interrupted"] },
            });
          }
        }
        return true;
      });

      if (changed) {
        const fresh = requirePlan(plan.id);
        for (const step of fresh.steps) {
          if (step.unmet.includes("run_interrupted")) {
            interrupted.push({ planId: plan.id, stepId: step.id });
          }
        }
      } else {
        await schedule(plan.id);
      }
    }
    await pump();
    for (const item of interrupted) deps.onBlocked?.(item.planId, item.stepId, "run_interrupted");
  }

  const engine: Engine = {
    createPlan,
    confirm,
    start,
    takeOver,
    retryStep,
    pump,
    onOutcome,
    recover,
  };
  return engine;
}

/** Recomputes plan status from step states. Pure, so it can run inside a transaction. */
export function finalize(plan: Plan): Plan {
  const states = plan.steps.map((s) => s.state);
  if (states.some((s) => s === "blocked" || s === "failed")) {
    return { ...plan, status: "blocked" };
  }
  if (states.every((s) => s === "done" || s === "skipped")) {
    const anySkipped = states.some((s) => s === "skipped");
    return { ...plan, status: anySkipped ? "partial" : "done" };
  }
  return { ...plan, status: plan.status === "pending" ? "pending" : "started" };
}
