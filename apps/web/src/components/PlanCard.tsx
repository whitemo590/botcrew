import { useState } from "react";
import {
  acceptanceText,
  formatUsd,
  planProgress,
  planStatusLabel,
  stepOwnerLabel,
  stepStateLabel,
} from "../format.ts";
import { resolvePlan, useStore } from "../store.ts";

interface PlanCardProps {
  readonly planId: string;
}

/**
 * The card is intentionally stateless with respect to the plan: the store keeps the latest
 * `Plan` (seeded by `plans.latest`, patched by `plan.updated`), so re-rendering is just a
 * selector read.
 */
export function PlanCard({ planId }: PlanCardProps) {
  const plan = useStore((state) => state.plans[planId] ?? null);
  const bots = useStore((state) => state.bots);
  const [expanded, setExpanded] = useState(false);
  const [editingBudget, setEditingBudget] = useState(false);
  const [budgetDraft, setBudgetDraft] = useState("");
  const [budgetError, setBudgetError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (plan === null) {
    return (
      <section className="card card-muted" data-plan-id={planId}>
        计划数据尚未加载（{planId}）。
      </section>
    );
  }

  const progress = planProgress(plan);
  const notStarted = plan.status === "pending";

  async function run(action: () => Promise<void>): Promise<void> {
    setBusy(true);
    try {
      await action();
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card plan-card" data-plan-id={plan.id}>
      <header className="card-head">
        <span className="card-kicker">执行计划</span>
        <span className={`badge badge-plan badge-plan-${plan.status}`}>
          {planStatusLabel(plan.status)}
        </span>
        <span className="card-stat">
          {progress.done}/{progress.total} 步
        </span>
        <span className="card-stat">预算 {formatUsd(plan.budgetUsd)}</span>
        <span className="card-stat">已花费 {formatUsd(plan.spentUsd)}</span>
      </header>

      {plan.requiresConfirmation && !plan.confirmedByUser ? (
        <p className="card-hint">这个计划需要你确认后才会开始执行。</p>
      ) : null}

      <div className="plan-progress" aria-hidden="true">
        <span
          style={{
            width: `${progress.total === 0 ? 0 : Math.round((progress.done / progress.total) * 100)}%`,
          }}
        />
      </div>

      <ol className="step-list">
        {plan.steps.map((step) => (
          <li key={step.id} className={`step step-${step.state}`}>
            <div className="step-head">
              <span className={`badge badge-state badge-state-${step.state}`}>
                {stepStateLabel(step.state)}
              </span>
              <span className="step-title">{step.title}</span>
              <span className="step-owner">{stepOwnerLabel(step.owner, bots)}</span>
            </div>

            <div className="step-meta">
              {step.dependsOn.length > 0 ? (
                <span>
                  依赖：
                  {step.dependsOn
                    .map((stepId) => plan.steps.find((candidate) => candidate.id === stepId)?.title ?? stepId)
                    .join("、")}
                </span>
              ) : null}
              <span>交付：{step.deliverables.map((deliverable) => deliverable.path).join("、")}</span>
            </div>

            {step.acceptance.length > 0 ? (
              <ul className="acceptance">
                {step.acceptance.map((check) => {
                  const failed =
                    step.unmet.includes(check.id) ||
                    (check.label !== undefined && step.unmet.includes(check.label));
                  return (
                    <li key={check.id} className={failed ? "check check-failed" : "check"}>
                      {acceptanceText(check)}
                      {failed ? "（未通过）" : ""}
                    </li>
                  );
                })}
              </ul>
            ) : null}

            {step.attempt > 0 ? <p className="step-note">已重试 {step.attempt} 次</p> : null}
            {expanded ? <p className="step-task">{step.task}</p> : null}
          </li>
        ))}
      </ol>

      {notStarted && !editingBudget ? (
        <div className="card-actions">
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy}
            onClick={() => {
              void run(async () => {
                await resolvePlan(plan.id, "start");
              });
            }}
          >
            开始
          </button>
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => {
              setBudgetDraft(String(plan.budgetUsd));
              setBudgetError(null);
              setEditingBudget(true);
            }}
          >
            修改预算
          </button>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => setExpanded((value) => !value)}
          >
            {expanded ? "收起详情" : "查看详情"}
          </button>
          {busy ? <span className="muted small">正在提交…</span> : null}
        </div>
      ) : null}

      {notStarted && editingBudget ? (
        <div className="budget-editor">
          <label htmlFor={`budget-${plan.id}`}>新预算（美元）</label>
          <input
            id={`budget-${plan.id}`}
            type="number"
            min="0.01"
            step="0.01"
            value={budgetDraft}
            onChange={(event) => setBudgetDraft(event.target.value)}
          />
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy}
            onClick={() => {
              const value = Number(budgetDraft);
              if (!Number.isFinite(value) || value <= 0) {
                setBudgetError("预算必须大于 0");
                return;
              }
              setBudgetError(null);
              void run(async () => {
                await resolvePlan(plan.id, "modify", { budgetUsd: value });
                setEditingBudget(false);
              });
            }}
          >
            保存
          </button>
          <button
            type="button"
            className="btn btn-ghost"
            disabled={busy}
            onClick={() => {
              setEditingBudget(false);
              setBudgetError(null);
            }}
          >
            取消
          </button>
          {budgetError !== null ? <span className="field-error">{budgetError}</span> : null}
        </div>
      ) : null}
    </section>
  );
}
