import assert from "node:assert/strict";
import test from "node:test";
import type { GroupPlanStep, Plan } from "@botcrew/protocol";
import {
  createEngine,
  type AcceptanceVerdict,
  type DispatchFn,
  type OutboxEvent,
  type StepFact,
  type StepOutcome,
  type Store,
  type Tx,
} from "../src/index.ts";

/**
 * The engine is tested against an in-memory store, so the outbox behaviour under test is the
 * real one: unhandled events, one dispatch per attempt, and recovery from a half-written state.
 */

interface FakeEvent extends OutboxEvent {
  handled: boolean;
}

function createFakeStore(): Store & { events: FakeEvent[] } {
  const plans = new Map<string, Plan>();
  const events: FakeEvent[] = [];
  let seq = 0;

  const tx: Tx = {
    savePlan(plan) {
      plans.set(plan.id, structuredClone(plan));
    },
    append(input) {
      seq += 1;
      events.push({
        seq,
        planId: input.planId,
        cycleId: input.cycleId,
        kind: input.kind,
        fact: input.fact,
        runId: null,
        createdAt: 1,
        handled: false,
      });
      return seq;
    },
    markHandled(sequence, runId) {
      const event = events.find((e) => e.seq === sequence);
      if (event !== undefined) {
        event.handled = true;
        event.runId = runId;
      }
    },
  };

  return {
    events,
    transaction<T>(fn: (t: Tx) => T): T {
      return fn(tx);
    },
    loadPlan(planId) {
      return plans.get(planId) ?? null;
    },
    pendingEvents(limit) {
      return events
        .filter((e) => !e.handled)
        .slice(0, limit)
        .map(({ handled, ...rest }) => {
          void handled;
          return rest;
        });
    },
    activePlans(limit) {
      return [...plans.values()]
        .filter((p) => p.status === "pending" || p.status === "started")
        .slice(0, limit);
    },
  };
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 12; i += 1) await new Promise((r) => setImmediate(r));
};

function step(id: string, dependsOn: string[] = []): GroupPlanStep {
  return {
    id,
    title: id,
    owner: { role: "writer" },
    task: `${id} 的任务`,
    dependsOn,
    inputs: [],
    deliverables: [{ id: `d_${id}`, path: `out/${id}.md`, kind: "md" }],
    acceptance: [{ id: `a_${id}`, check: "file_exists", target: `d_${id}` }],
    maxFixRounds: 1,
  };
}

function makePlan(store: Store, steps: GroupPlanStep[]): Plan {
  const engine = createEngine({
    store,
    verifier: { verify: async (): Promise<AcceptanceVerdict> => ({ ok: true, unmet: [] }) },
    dispatch: async () => {
      throw new Error("unused");
    },
    now: () => 1,
  });
  return engine.createPlan({
    conversationId: "conv_0000000000000001",
    originRunId: "run_0000000000000001",
    steps,
    budgetUsd: 0.2,
    userText: "",
    estimatedUsd: 0,
    costThresholdUsd: 1,
    writesOutsideWorkspace: false,
  });
}

test("a step is dispatched only after its dependencies are done", async () => {
  const store = createFakeStore();
  const calls: StepFact[] = [];
  const pending = new Map<string, Deferred<StepOutcome>>();

  const dispatch: DispatchFn = async (fact) => {
    calls.push(fact);
    const d = deferred<StepOutcome>();
    pending.set(fact.stepId, d);
    return { runId: `run_${fact.stepId}_${fact.attempt}`, done: d.promise };
  };

  const engine = createEngine({
    store,
    verifier: { verify: async () => ({ ok: true, unmet: [] }) },
    dispatch,
    now: () => 1,
  });

  const plan = makePlan(store, [step("a"), step("b", ["a"])]);
  await engine.start(plan.id);

  assert.equal(calls.length, 1, "only the dependency-free step runs first");
  assert.equal(calls[0]?.stepId, "a");

  pending.get("a")!.resolve({ ok: true, text: "ok", stop: "done" });
  await flush();

  assert.equal(calls.length, 2, "b is dispatched once a is done");
  assert.equal(calls[1]?.stepId, "b");

  pending.get("b")!.resolve({ ok: true, text: "ok", stop: "done" });
  await flush();

  assert.equal(store.loadPlan(plan.id)?.status, "done");
});

test("failed acceptance retries up to maxFixRounds, then blocks", async () => {
  const store = createFakeStore();
  const calls: StepFact[] = [];
  const pending = new Map<string, Deferred<StepOutcome>>();

  const dispatch: DispatchFn = async (fact) => {
    calls.push(fact);
    const d = deferred<StepOutcome>();
    pending.set(`${fact.stepId}#${fact.attempt}`, d);
    return { runId: `run_${fact.stepId}_${fact.attempt}`, done: d.promise };
  };

  const engine = createEngine({
    store,
    verifier: { verify: async () => ({ ok: false, unmet: ["acc_words:words 20<200"] }) },
    dispatch,
    now: () => 1,
  });

  const plan = makePlan(store, [step("a")]);
  await engine.start(plan.id);

  pending.get("a#0")!.resolve({ ok: true, text: "wrote", stop: "done" });
  await flush();

  assert.equal(calls.length, 2, "one retry is allowed (maxFixRounds = 1)");
  assert.equal(calls[1]?.attempt, 1);

  pending.get("a#1")!.resolve({ ok: true, text: "wrote", stop: "done" });
  await flush();

  assert.equal(calls.length, 2, "no third attempt");
  const final = store.loadPlan(plan.id);
  assert.equal(final?.status, "blocked");
  assert.equal(final?.steps[0]?.state, "blocked");
  assert.deepEqual(final?.steps[0]?.unmet, ["acc_words:words 20<200"]);
});

test("every outbox event is handled exactly once", async () => {
  const store = createFakeStore();
  const dispatch: DispatchFn = async (fact) => ({
    runId: `run_${fact.stepId}`,
    done: Promise.resolve({ ok: true, text: "", stop: "done" } as StepOutcome),
  });

  const engine = createEngine({
    store,
    verifier: { verify: async () => ({ ok: true, unmet: [] }) },
    dispatch,
    now: () => 1,
  });

  const plan = makePlan(store, [step("a")]);
  await engine.start(plan.id);
  await flush();

  const unhandled = store.events.filter((e) => !e.handled);
  assert.deepEqual(unhandled, [], "the outbox must drain");
  assert.equal(store.loadPlan(plan.id)?.status, "done");
});

test("recovery never dispatches a plan the user has not confirmed", async () => {
  const store = createFakeStore();
  const calls: StepFact[] = [];
  const dispatch: DispatchFn = async (fact) => {
    calls.push(fact);
    return {
      runId: `run_${fact.stepId}`,
      done: Promise.resolve({ ok: true, text: "", stop: "done" } as StepOutcome),
    };
  };

  const engine = createEngine({
    store,
    verifier: { verify: async () => ({ ok: true, unmet: [] }) },
    dispatch,
    now: () => 1,
  });

  // Four steps is above the confirmation threshold, so this plan must wait for a human.
  const plan = makePlan(store, [step("a"), step("b", ["a"]), step("c", ["b"]), step("d", ["c"])]);
  assert.equal(plan.requiresConfirmation, true);
  assert.equal(plan.confirmedByUser, false);

  await engine.recover();
  await flush();
  assert.equal(calls.length, 0, "recovery must not bypass the confirmation gate");

  await engine.start(plan.id).catch(() => undefined);
  await flush();
  assert.equal(calls.length, 0, "nor may start() on an unconfirmed plan");

  engine.confirm(plan.id);
  await engine.start(plan.id);
  assert.equal(calls.length, 1, "once confirmed, exactly one step is dispatched");
  assert.equal(calls[0]?.stepId, "a");
});

test("recovery re-dispatches the same attempt instead of creating a second run", async () => {
  const store = createFakeStore();
  const seen: string[] = [];
  const longRunning = deferred<StepOutcome>();

  const dispatch: DispatchFn = async (fact) => {
    const key = `${fact.planId}:${fact.stepId}:${fact.attempt}`;
    seen.push(key);
    // Mirrors the real dispatcher: the same key returns the same run id.
    return { runId: key, done: longRunning.promise };
  };

  const engineA = createEngine({
    store,
    verifier: { verify: async () => ({ ok: true, unmet: [] }) },
    dispatch,
    now: () => 1,
  });

  const plan = makePlan(store, [step("a")]);
  await engineA.start(plan.id);
  assert.equal(seen.length, 1);

  // Simulate a crash: the process dies with the step in `running` and the run id persisted.
  const runIdBefore = store.loadPlan(plan.id)?.steps[0]?.runId;
  assert.equal(typeof runIdBefore, "string");

  const engineB = createEngine({
    store,
    verifier: { verify: async () => ({ ok: true, unmet: [] }) },
    dispatch,
    now: () => 2,
  });
  await engineB.recover();
  await flush();

  assert.equal(seen.length, 2, "recovery re-dispatched once");
  assert.equal(seen[0], seen[1], "and it asked for the very same attempt, so the key is stable");
  assert.equal(store.loadPlan(plan.id)?.steps[0]?.attempt, 0, "a crash never burns a retry");
});
