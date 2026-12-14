import type { Approval, Artifact, AuditItem, Job, Plan } from "@botcrew/protocol";

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function receiptStatusLabel(status: Job["status"]): string {
  switch (status) {
    case "awaiting_confirmation":
      return "待确认";
    case "running":
      return "进行中";
    case "blocked":
      return "受阻";
    case "done":
      return "已完成";
    case "partial":
      return "部分完成";
    case "abandoned":
      return "已放弃";
    default:
      return "失败";
  }
}

/**
 * A self-contained delivery receipt. It is deliberately plain HTML: the user can print it,
 * send it, or archive it without the app, and every claim points at a hash or an audit row.
 */
export function renderReceiptHtml(
  job: Job,
  plan: Plan | null,
  artifacts: Artifact[],
  approvals: Approval[],
  audits: AuditItem[],
  usage: { model: string; inputTokens: number; outputTokens: number; usd: number; stepId: string | null }[],
): string {
  const time = (ts: number): string => new Date(ts).toLocaleString("zh-CN");
  const artifactRows =
    artifacts.length === 0
      ? '<tr><td colspan="5" class="muted">没有捕获到交付物</td></tr>'
      : artifacts
          .map(
            (artifact) => `<tr>
  <td><code>${escapeHtml(artifact.path)}</code></td>
  <td>${escapeHtml(artifact.kind)}</td>
  <td>${artifact.bytes} B</td>
  <td><code>${escapeHtml(artifact.sha256.slice(0, 16))}…</code></td>
  <td>${artifact.acceptedAt === null ? "未采纳" : time(artifact.acceptedAt)}</td>
</tr>`,
          )
          .join("\n");
  const stepRows =
    plan === null
      ? ""
      : plan.steps
          .map((step) => {
            const state =
              {
                pending: "未开始",
                ready: "待派发",
                running: "进行中",
                verifying: "验收中",
                blocked: "受阻",
                done: "已完成",
                failed: "失败",
                skipped: "已跳过",
              }[step.state] ?? step.state;
            return `<tr>
  <td>${escapeHtml(step.id)}</td>
  <td>${escapeHtml(step.title)}</td>
  <td>${escapeHtml(state)}</td>
  <td>${step.attempt === 0 ? "—" : step.attempt + 1}</td>
  <td>${escapeHtml(step.deliverables.map((d) => d.path).join("、"))}</td>
</tr>`;
          })
          .join("\n");
  const approvalRows =
    approvals.length === 0
      ? '<tr><td colspan="4" class="muted">没有审批记录</td></tr>'
      : approvals
          .map(
            (approval) => `<tr>
  <td>${escapeHtml(approval.question)}</td>
  <td>${escapeHtml(approval.status)}</td>
  <td>${escapeHtml(approval.decision ?? "-")}</td>
  <td>${time(approval.createdAt)}</td>
</tr>`,
          )
          .join("\n");
  const auditRows = audits
    .slice(0, 40)
    .map(
      (item) => `<tr>
  <td>${time(item.ts)}</td>
  <td><code>${escapeHtml(item.kind)}</code></td>
  <td>${escapeHtml(item.summary)}</td>
</tr>`,
    )
    .join("\n");
  const usageRows =
    usage.length === 0
      ? '<tr><td colspan="5" class="muted">没有模型调用记录</td></tr>'
      : usage
          .map(
            (entry) => `<tr>
  <td><code>${escapeHtml(entry.stepId ?? "chat")}</code></td>
  <td><code>${escapeHtml(entry.model)}</code></td>
  <td>${entry.inputTokens}</td>
  <td>${entry.outputTokens}</td>
  <td>$${entry.usd.toFixed(4)}</td>
</tr>`,
          )
          .join("\n");
  const totalIn = usage.reduce((sum, entry) => sum + entry.inputTokens, 0);
  const totalOut = usage.reduce((sum, entry) => sum + entry.outputTokens, 0);
  const totalUsd = usage.reduce((sum, entry) => sum + entry.usd, 0);

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>交付凭证 · ${escapeHtml(job.title)}</title>
<style>
  body { font-family: "Microsoft YaHei", "Segoe UI", sans-serif; color: #0f172a; margin: 40px auto; max-width: 860px; padding: 0 24px; line-height: 1.7; }
  h1 { font-size: 26px; margin: 0 0 4px; }
  h2 { font-size: 15px; margin: 28px 0 8px; padding-bottom: 6px; border-bottom: 1px solid #e2e8f0; }
  .meta { color: #64748b; font-size: 12px; }
  .badge { display: inline-block; padding: 2px 8px; border-radius: 999px; background: #eef2ff; color: #3730a3; font-size: 11px; }
  table { width: 100%; border-collapse: collapse; font-size: 12px; }
  th, td { text-align: left; vertical-align: top; padding: 6px 8px; border-bottom: 1px solid #eef2f7; }
  th { color: #64748b; font-weight: 600; }
  code { font-family: Consolas, monospace; font-size: 11px; }
  .muted { color: #94a3b8; }
  @media screen and (max-width: 620px) {
    body { margin: 16px auto; padding: 0 12px; overflow-wrap: anywhere; }
    h1 { font-size: 19px; }
    table { display: block; overflow-x: auto; }
    th, td { min-width: 58px; padding: 5px; }
  }
  @media print { body { margin: 0; } h2 { break-after: avoid; } }
</style>
</head>
<body>
  <h1>${escapeHtml(job.title)}</h1>
  <p class="meta">交付凭证 · ${escapeHtml(job.id)} · 创建于 ${time(job.createdAt)} · <span class="badge">${escapeHtml(receiptStatusLabel(job.status))}</span></p>
  <p class="meta">花费 ${plan === null ? "$0.00" : `$${plan.spentUsd.toFixed(4)}`}${plan === null ? "" : ` / 预算 $${plan.budgetUsd.toFixed(2)}`} · ${artifacts.length} 个产物版本 · ${approvals.length} 次审批 · ${audits.length} 条审计</p>

  <h2>计划</h2>
  <table>
    <thead><tr><th>步骤</th><th>标题</th><th>状态</th><th>尝试</th><th>交付物</th></tr></thead>
    <tbody>${stepRows || '<tr><td colspan="5" class="muted">还没有计划</td></tr>'}</tbody>
  </table>

  <h2>交付物</h2>
  <table>
    <thead><tr><th>路径</th><th>类型</th><th>大小</th><th>sha256</th><th>采纳</th></tr></thead>
    <tbody>${artifactRows}</tbody>
  </table>

  <h2>审批</h2>
  <table>
    <thead><tr><th>问题</th><th>状态</th><th>决定</th><th>时间</th></tr></thead>
    <tbody>${approvalRows}</tbody>
  </table>

  <h2>模型用量</h2>
  <table>
    <thead><tr><th>步骤</th><th>模型</th><th>输入 tokens</th><th>输出 tokens</th><th>费用</th></tr></thead>
    <tbody>${usageRows}</tbody>
  </table>
  <p class="meta">合计 ${totalIn} 输入 / ${totalOut} 输出 tokens · $${totalUsd.toFixed(4)}</p>

  <h2>审计（最近 40 条）</h2>
  <table>
    <thead><tr><th>时间</th><th>类型</th><th>摘要</th></tr></thead>
    <tbody>${auditRows || '<tr><td colspan="3" class="muted">没有审计记录</td></tr>'}</tbody>
  </table>

  <p class="meta" style="margin-top:32px">由 BotCrew 生成。产物哈希与审计记录可用于核对这一版交付。</p>
</body>
</html>`;
}
