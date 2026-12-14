import { useState } from "react";
import { stepStateLabel } from "../format.ts";
import { openSettings, retryStep, takeOverStep, useStore } from "../store.ts";

interface HandoffCardProps {
  readonly planId: string;
  readonly stepId: string;
  readonly reason: string;
}

type TakeOverAction = "human_will_do" | "skip" | "abandon";

const ACTIONS: readonly { readonly action: TakeOverAction; readonly label: string; readonly className: string }[] = [
  { action: "human_will_do", label: "验收手动提交的文件", className: "btn btn-primary" },
  { action: "skip", label: "跳过这步", className: "btn" },
  { action: "abandon", label: "放弃计划", className: "btn btn-danger" },
];

export function HandoffCard({ planId, stepId, reason }: HandoffCardProps) {
  const plan = useStore((state) => state.plans[planId] ?? null);
  const step = plan?.steps.find((candidate) => candidate.id === stepId) ?? null;
  const [busy, setBusy] = useState(false);

  const blocked = step !== null && step.state === "blocked";

  const missingModel = blocked && step.unmet.some(item => item.startsWith("run_model_unavailable"));
  const configured = useStore(state => state.info?.model.configured === true);

  async function take(currentAction: TakeOverAction): Promise<void> {
    setBusy(true);
    try {
      await takeOverStep(planId, stepId, currentAction);
    } finally {
      setBusy(false);
    }
  }

  async function retry(): Promise<void> {
    setBusy(true);
    try {
      await retryStep(planId, stepId);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card handoff-card" data-handoff-for={`${planId}:${stepId}`}>
      <header className="card-head">
        <span className="card-kicker">{blocked ? "需要你接手" : "处理记录"}</span>
        {step !== null ? (
          <span className={`badge badge-state badge-state-${step.state}`}>
            {stepStateLabel(step.state)}
          </span>
        ) : null}
        {step !== null ? <span className="card-stat">{step.title}</span> : null}
      </header>

      {blocked && <p className="handoff-reason">{missingModel
        ? configured ? "上次执行时未配置模型。现在可以重试这一步。" : "执行这一步需要模型。请先配置模型并保存，再回来重试。"
        : reason}</p>}

      {blocked && !missingModel && step !== null && step.unmet.length > 0 ? (
        <ul className="handoff-unmet">
          {step.unmet.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      ) : null}

      {blocked && step !== null && step.deliverables.length > 0 ? (
        <details className="muted small">
          <summary>手动提交说明</summary>
          交付物路径：{step.deliverables.map((deliverable) => deliverable.path).join("、")}。
          把文件放到工作区对应路径后，点「验收手动提交的文件」。
        </details>
      ) : null}

      {blocked && <div className="card-actions">
        {missingModel && !configured && <button type="button" className="btn btn-primary" onClick={openSettings}>配置模型</button>}
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy || (missingModel && !configured)}
          onClick={() => {
            void retry();
          }}
        >
          重试这一步
        </button>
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
      </div>}

      {step !== null && step.state !== "blocked" ? (
        <p className="muted small">这一步已经处理过了。</p>
      ) : null}
      {plan !== null && plan.status === "abandoned" ? (
        <p className="muted small">计划已放弃。</p>
      ) : null}
    </section>
  );
}
