import { useState } from "react";
import { stepStateLabel } from "../format.ts";
import { takeOverStep, useStore } from "../store.ts";

interface HandoffCardProps {
  readonly planId: string;
  readonly stepId: string;
  readonly reason: string;
}

type TakeOverAction = "human_will_do" | "skip" | "abandon";

const ACTIONS: readonly { readonly action: TakeOverAction; readonly label: string; readonly className: string }[] = [
  { action: "human_will_do", label: "我来做", className: "btn btn-primary" },
  { action: "skip", label: "跳过这步", className: "btn" },
  { action: "abandon", label: "放弃计划", className: "btn btn-danger" },
];

export function HandoffCard({ planId, stepId, reason }: HandoffCardProps) {
  const plan = useStore((state) => state.plans[planId] ?? null);
  const step = plan?.steps.find((candidate) => candidate.id === stepId) ?? null;
  const [busy, setBusy] = useState(false);

  const blocked = step !== null && step.state === "blocked";

  async function take(currentAction: TakeOverAction): Promise<void> {
    setBusy(true);
    try {
      await takeOverStep(planId, stepId, currentAction);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card handoff-card" data-handoff-for={`${planId}:${stepId}`}>
      <header className="card-head">
        <span className="card-kicker">需要你接手</span>
        {step !== null ? (
          <span className={`badge badge-state badge-state-${step.state}`}>
            {stepStateLabel(step.state)}
          </span>
        ) : null}
        {step !== null ? <span className="card-stat">{step.title}</span> : null}
      </header>

      <p className="handoff-reason">{reason}</p>

      <div className="card-actions">
        {ACTIONS.map((entry) => (
          <button
            key={entry.action}
            type="button"
            className={entry.className}
            disabled={!blocked || busy}
            onClick={() => {
              void take(entry.action);
            }}
          >
            {entry.label}
          </button>
        ))}
        {busy ? <span className="muted small">正在提交…</span> : null}
      </div>

      {step !== null && step.state !== "blocked" ? (
        <p className="muted small">这一步已经处理过了。</p>
      ) : null}
      {plan !== null && plan.status === "abandoned" ? (
        <p className="muted small">计划已放弃。</p>
      ) : null}
    </section>
  );
}
