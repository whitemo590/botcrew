import type { GroupEventKind, Plan, PlanStepView } from "@botcrew/protocol";

/**
 * Storage boundary for the orchestration engine.
 *
 * The important part is `transaction`: a state change and the event that announces it must
 * commit together, otherwise a crash between them either loses work or does it twice.
 * `markHandled` also lives on the transaction for the same reason — "the event was dealt with"
 * and "the step now has a run id" are one fact, not two.
 */

export interface StepFact {
  planId: string;
  stepId: string;
  botId: string;
  task: string;
  attempt: number;
  /** Manual retry generation; 0 for the original dispatch. */
  retrySeq: number;
  unmet: string[];
}

export interface OutboxEvent {
  seq: number;
  planId: string;
  cycleId: string;
  kind: GroupEventKind;
  fact: Record<string, unknown>;
  runId: string | null;
  createdAt: number;
}

export interface Tx {
  savePlan(plan: Plan): void;
  append(input: {
    planId: string;
    cycleId: string;
    kind: GroupEventKind;
    fact: Record<string, unknown>;
  }): number;
  /** Run id when the event produced a run, otherwise null. Marks the event as dealt with. */
  markHandled(seq: number, runId: string | null): void;
}

export interface Store {
  transaction<T>(fn: (tx: Tx) => T): T;
  loadPlan(planId: string): Plan | null;
  /** Events nobody has handled yet, oldest first — the work the consumer still owes. */
  pendingEvents(limit: number): OutboxEvent[];
  /** Plans that are confirmed and not finished; used by crash recovery. */
  activePlans(limit: number): Plan[];
}

export interface StepOutcome {
  ok: boolean;
  text: string;
  stop: string;
  /** The provider/tool message behind a failed stop; used for the handoff sentence. */
  reason?: string;
}

export type DispatchFn = (fact: StepFact) => Promise<{
  runId: string;
  done: Promise<StepOutcome>;
}>;

export interface AcceptanceVerdict {
  ok: boolean;
  unmet: string[];
}

/** Injected so the engine never touches the filesystem itself. */
export interface Verifier {
  verify(step: PlanStepView): Promise<AcceptanceVerdict>;
}
