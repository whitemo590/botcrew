import { useState } from "react";
import type { Approval, ApprovalDecision } from "@botcrew/protocol";
import {
  approvalResultText,
  approvalStatusLabel,
  botName,
  formatTime,
  grantCategoryLabel,
  reasonCodeSentence,
  scopeLabel,
} from "../format.ts";
import { resolveApproval, useStore } from "../store.ts";

interface ApprovalCardProps {
  readonly approvalId: string;
}

interface DecisionAction {
  readonly decision: ApprovalDecision;
  readonly label: string;
  readonly className: string;
}

const ACTIONS: readonly DecisionAction[] = [
  { decision: "deny", label: "拒绝", className: "btn btn-danger" },
  { decision: "once", label: "仅本次", className: "btn" },
  { decision: "run", label: "这一轮都允许", className: "btn" },
  { decision: "always", label: "一直允许", className: "btn btn-primary" },
];

export function ApprovalCard({ approvalId }: ApprovalCardProps) {
  const approval = useStore((state) => state.approvals[approvalId] ?? null);
  const bots = useStore((state) => state.bots);
  const [whyOpen, setWhyOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  if (approval === null) {
    return (
      <section className="card card-muted" data-approval-id={approvalId}>
        审批数据尚未加载（{approvalId}）。
      </section>
    );
  }

  const pending = approval.status === "pending";

  async function decide(current: Approval, decision: ApprovalDecision): Promise<void> {
    setBusy(true);
    try {
      await resolveApproval(current.id, decision);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card approval-card" data-approval-id={approval.id}>
      <header className="card-head">
        <span className="card-kicker">需要你确认</span>
        <span className="badge badge-category">{grantCategoryLabel(approval.category)}</span>
        <span className={`badge badge-approval badge-approval-${approval.status}`}>
          {approvalStatusLabel(approval.status)}
        </span>
        {approval.scopeHint !== null ? (
          <span className="card-stat">{scopeLabel(approval.scopeHint)}</span>
        ) : null}
      </header>

      <p className="approval-question">{approval.question}</p>
      <p className="approval-context">
        {botName(bots, approval.botId)} · {formatTime(approval.createdAt)}
      </p>

      <button
        type="button"
        className="link-button"
        aria-expanded={whyOpen}
        onClick={() => setWhyOpen((value) => !value)}
      >
        {whyOpen ? "▾ 收起原因" : "▸ 为什么要问"}
      </button>

      {whyOpen ? (
        <div className="approval-why">
          <p className="muted small">这次询问来自以下策略规则：</p>
          {approval.steps.length === 0 ? (
            <p className="muted small">策略引擎没有提供更多细节。</p>
          ) : (
            <ul>
              {approval.steps.map((step, index) => (
                <li key={`${step.code}-${index}`}>
                  <code className="reason-code">{step.code}</code>
                  <span>{step.detail ?? reasonCodeSentence(step.code)}</span>
                </li>
              ))}
            </ul>
          )}
          <p className="muted small">
            触发原因：{reasonCodeSentence(approval.reasonCode)}
          </p>
        </div>
      ) : null}

      <div className="card-actions">
        {ACTIONS.map((action) => (
          <button
            key={action.decision}
            type="button"
            className={action.className}
            disabled={!pending || busy}
            onClick={() => {
              void decide(approval, action.decision);
            }}
          >
            {action.label}
          </button>
        ))}
        {busy ? <span className="muted small">正在提交…</span> : null}
      </div>

      {!pending ? (
        <p className={`approval-result approval-result-${approval.status}`}>
          {approvalResultText(approval)}
        </p>
      ) : null}
    </section>
  );
}
