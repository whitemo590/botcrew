import { useEffect, useState } from "react";
import type { GrantCategory } from "@botcrew/protocol";
import {
  acceptanceText,
  formatUsd,
  planProgress,
  planStatusLabel,
  stepOwnerLabel,
  stepStateLabel,
} from "../format.ts";
import { ensurePlan, openArtifact, resolvePlan, retryStep, useStore } from "../store.ts";

interface PlanCardProps {
  readonly planId: string;
}

const SCOPE_OPTIONS: readonly { id: GrantCategory; label: string; hint: string }[] = [
  { id: "file_write", label: "写文件", hint: "工作区内的写" },
  { id: "web_fetch", label: "联网", hint: "抓取网页" },
  { id: "command", label: "命令", hint: "白名单程序" },
  { id: "mcp_tool", label: "MCP", hint: "MCP 工具" },
];

/**
 * The card is intentionally stateless with respect to the plan: the store keeps the latest
 * `Plan` (seeded by `plans.latest`, patched by `plan.updated`), so re-rendering is just a
 * selector read.
 */
export function PlanCard({ planId }: PlanCardProps) {
  const plan = useStore((state) => state.plans[planId] ?? null);
  const bots = useStore((state) => state.bots);
  const artifacts = useStore((state) => state.artifacts);
  const [expanded, setExpanded] = useState(false);
  const [editingBudget, setEditingBudget] = useState(false);
  const [budgetDraft, setBudgetDraft] = useState("");
  const [budgetError, setBudgetError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [retrying, setRetrying] = useState<string | null>(null);
  const [scopes, setScopes] = useState<GrantCategory[]>([]);

  useEffect(() => {
    if (plan === null) void ensurePlan(planId);
  }, [plan, planId]);

  if (plan === null) {
    return (
      <section className="card card-muted" data-plan-id={planId}>
        计划数据尚未加载（{planId}）。
      </section>
    );
  }

  const progress = planProgress(plan);
  const attention = plan.steps.filter(step => step.state === "blocked" || step.state === "failed");
  const active = plan.steps.filter(step => step.state === "running" || step.state === "verifying");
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
    <section className="card plan-card" data-pending={notStarted} tabIndex={-1} data-plan-id={plan.id}>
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
        <button
          type="button"
          className="link-button card-detail-toggle" aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? "收起详情" : "查看详情"}
        </button>
      </header>

      {plan.requiresConfirmation && !plan.confirmedByUser ? (
        <p className="card-hint">这个计划需要你确认后才会开始执行。</p>
      ) : null}

      <div className="plan-progress" role="progressbar" aria-label="已完成步骤"
        aria-valuemin={0} aria-valuenow={progress.done} aria-valuemax={progress.total}>
        <span
          style={{
            width: `${progress.total === 0 ? 0 : Math.round((progress.done / progress.total) * 100)}%`,
          }}
        />
      </div>

      {attention.length + active.length > 0 && <div role="status" className="plan-focus">
        {attention.length > 0 && <strong>需要处理 · {attention.map(step => step.title).join("、")}</strong>}
        {active.map(step => <span key={step.id}>{stepStateLabel(step.state)} · {step.title}</span>)}
      </div>}
      <ol className="step-list">
        {plan.steps.map((step) => (
          <li key={step.id} className={`step step-${step.state}`}>
            <div className="step-head">
              <span className={`badge badge-state badge-state-${step.state}`}>
                {stepStateLabel(step.state)}
              </span>
              <span className="step-title">{step.title}</span>
              <span className="step-owner">{stepOwnerLabel(step.owner, bots)}</span>
              {step.state === "blocked" || step.state === "failed" ? (
                <button
                  type="button"
                  className="btn btn-small"
                  disabled={retrying !== null}
                  onClick={() => {
                    setRetrying(step.id);
                    void retryStep(plan.id, step.id).finally(() => setRetrying(null));
                  }}
                >
                  {retrying === step.id ? "重试中…" : "重试"}
                </button>
              ) : null}
            </div>

            <div className="step-meta">
              {expanded && step.dependsOn.length > 0 ? (
                <span>
                  依赖：
                  {step.dependsOn
                    .map((stepId) => plan.steps.find((candidate) => candidate.id === stepId)?.title ?? stepId)
                    .join("、")}
                </span>
              ) : null}
              {step.deliverables.length > 0 && <span className="step-files">
                交付物
                {step.deliverables.map((deliverable, index) => {
                  const artifact = artifacts.find(
                    (item) => item.planId === plan.id && item.path === deliverable.path,
                  );
                  return (
                    <span key={deliverable.id}>
                      {index > 0 ? "、" : null}
                      {artifact === undefined ? (
                        <span title={deliverable.path}>{deliverable.path.split("/").pop()}</span>
                      ) : (
                        <button
                          type="button"
                          className="link-button"
                          title={deliverable.path}
                          onClick={() => openArtifact(artifact.id)}
                        >
                          {deliverable.path.split("/").pop()} ↗
                        </button>
                      )}
                    </span>
                  );
                })}
              </span>}
            </div>

            {step.unmet.filter(item => item.startsWith("acc_refs:")).map(item =>
              <p className="step-issue" key={item}>{item.slice(9)}</p>)}
            {step.acceptance.length > 0 && (expanded || step.unmet.length > 0) ? (
              <ul className="acceptance">
                {step.acceptance.map((check) => {
                  const failed =
                    step.unmet.some(reason => reason === check.id || reason.startsWith(check.id + ":")) ||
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

            {step.attempt > 0 ? <p className="step-note">{step.state === "done" ? "返工后已通过" : "已重试"} · {step.attempt} 次</p> : null}
            {expanded ? <p className="step-task">{step.task}</p> : null}
          </li>
        ))}
      </ol>

      {plan.autoApproveScopes.length > 0 ? (
        <p className="card-hint plan-scope-hint">
          本次已授权 {plan.autoApproveScopes.map(id => SCOPE_OPTIONS.find(option => option.id === id)?.label ?? id).join("、")}。危险命令仍会被拒绝。
        </p>
      ) : null}

      {notStarted && !editingBudget ? (
        <div className="card-actions">
          <div className="plan-scope-picker">
            <span className="plan-scope-label">预先授权（未勾选的操作将逐次确认）</span>
            <div className="plan-scope-options">
              {SCOPE_OPTIONS.map((option) => (
                <label key={option.id} className="plan-scope-option" title={option.hint}>
                  <input
                    type="checkbox"
                    checked={scopes.includes(option.id)}
                    onChange={(event) => {
                      setScopes((current) =>
                        event.target.checked
                          ? [...current, option.id]
                          : current.filter((id) => id !== option.id),
                      );
                    }}
                  />
                  {option.label}
                </label>
              ))}
            </div>
          </div>
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy}
            onClick={() => {
              void run(async () => {
                await resolvePlan(plan.id, "start", undefined, scopes);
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
