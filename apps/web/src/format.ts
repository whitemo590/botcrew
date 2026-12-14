import { RpcCode, RpcError } from "@botcrew/protocol";
import type {
  Acceptance,
  Activity,
  Approval,
  ApprovalDecision,
  Bot,
  Conversation,
  GrantCategory,
  GrantScope,
  Job,
  MemoryLayer,
  MemoryProposal,
  MessageContent,
  Plan,
  PlanStatus,
  StepOwner,
  StepState,
  ToolCallSummary,
} from "@botcrew/protocol";
import type { ConnectionStatus } from "./peer.ts";

/**
 * All user-facing copy lives here: timestamps, enum labels, and the mapping from machine
 * reason codes to a sentence a person can read. Components stay presentational.
 */

function pad2(value: number): string {
  return value < 10 ? `0${value}` : String(value);
}

/** Today shows only the clock; anything older carries the date so a stream stays scannable. */
export function formatTime(ts: number): string {
  const date = new Date(ts);
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  const clock = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  return sameDay ? clock : `${date.getMonth() + 1}月${date.getDate()}日 ${clock}`;
}

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** Calendar days, not 24h buckets: 23:50 yesterday is still "昨天" at 00:10 today. */
function calendarDaysBetween(then: Date, now: Date): number {
  const startOfThen = new Date(then.getFullYear(), then.getMonth(), then.getDate()).getTime();
  const startOfNow = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  return Math.round((startOfNow - startOfThen) / DAY_MS);
}

/**
 * Sidebar timestamps. Deliberately coarse: the list is scanned, not read, and "3 天前" is the
 * comparison a person actually makes. Older than a month degrades to a date, like `formatTime`.
 */
export function relativeTime(ts: number): string {
  const then = new Date(ts);
  const now = new Date();
  const elapsed = Math.max(0, now.getTime() - ts);

  const days = calendarDaysBetween(then, now);
  if (days === 0 && elapsed < MINUTE_MS) return "刚刚";
  if (days === 0 && elapsed < HOUR_MS) return `${String(Math.floor(elapsed / MINUTE_MS))} 分钟前`;
  if (days === 0) return `${String(Math.floor(elapsed / HOUR_MS))} 小时前`;
  if (days === 1) return "昨天";
  if (days < 30) return `${String(days)} 天前`;
  return then.getFullYear() === now.getFullYear()
    ? `${String(then.getMonth() + 1)}月${String(then.getDate())}日`
    : `${String(then.getFullYear())}年${String(then.getMonth() + 1)}月${String(then.getDate())}日`;
}

export function formatUsd(value: number): string {
  return `$${value.toFixed(2)}`;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function artifactKindLabel(kind: string): string {
  switch (kind) {
    case "md":
      return "MD";
    case "html":
      return "HTML";
    case "svg":
      return "SVG";
    case "json":
      return "JSON";
    default:
      return "FILE";
  }
}

export function shorten(text: string, max = 60): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/**
 * One line that stands in for a message in a conversation list. Cards have no text of their
 * own, so each kind gets the sentence a person would use to describe it — never an empty row.
 */
export function previewText(content: MessageContent): string {
  switch (content.kind) {
    case "text":
      return content.text;
    case "tool_call":
      return `调用工具 ${content.call.tool}`;
    case "plan_card":
      return "生成了一份计划";
    case "approval_card":
      return "有一步操作等你确认";
    case "handoff_card":
      return "把一步交给了你";
    case "memory_card":
      return "有一条记忆等你确认";
    default:
      return "新消息";
  }
}

/* --------------------------------------------------------------- enum labels */

const STEP_STATE_TEXT: Record<StepState, string> = {
  pending: "待开始",
  ready: "就绪",
  running: "进行中",
  verifying: "验收中",
  blocked: "受阻",
  done: "已完成",
  failed: "失败",
  skipped: "已跳过",
};

export function stepStateLabel(state: StepState): string {
  return STEP_STATE_TEXT[state];
}

const PLAN_STATUS_TEXT: Record<PlanStatus, string> = {
  pending: "未开始",
  started: "进行中",
  done: "已完成",
  partial: "部分完成",
  blocked: "受阻",
  abandoned: "已放弃",
};

export function planStatusLabel(status: PlanStatus): string {
  return PLAN_STATUS_TEXT[status];
}

const JOB_STATUS_TEXT: Record<Job["status"], string> = {
  awaiting_confirmation: "待确认",
  running: "进行中",
  blocked: "受阻",
  done: "已完成",
  partial: "部分完成",
  abandoned: "已放弃",
  failed: "失败",
};

export function jobStatusLabel(status: Job["status"]): string {
  return JOB_STATUS_TEXT[status];
}

const APPROVAL_STATUS_TEXT: Record<Approval["status"], string> = {
  pending: "待处理",
  allowed: "已允许",
  denied: "已拒绝",
  expired: "已过期",
};

export function approvalStatusLabel(status: Approval["status"]): string {
  return APPROVAL_STATUS_TEXT[status];
}

const DECISION_TEXT: Record<ApprovalDecision, string> = {
  once: "仅本次",
  run: "这一轮都允许",
  always: "一直允许",
  deny: "拒绝",
};

export function approvalDecisionLabel(decision: ApprovalDecision): string {
  return DECISION_TEXT[decision];
}

const GRANT_CATEGORY_TEXT: Record<GrantCategory, string> = {
  file_read: "读取文件",
  file_write: "写入文件",
  command: "执行命令",
  web_fetch: "访问网络",
  mcp_tool: "MCP 工具",
  memory_write: "写入记忆",
};

export function grantCategoryLabel(category: GrantCategory): string {
  return GRANT_CATEGORY_TEXT[category];
}

const ROLE_TEXT: Record<string, string> = {
  coordinator: "协调者",
  researcher: "研究员",
  writer: "撰稿人",
  designer: "设计师",
  critic: "评审",
  builder: "构建者",
};

/** Roles arrive as free strings on plan steps, so unknown ones fall back to the raw value. */
export function roleLabel(role: string): string {
  return ROLE_TEXT[role] ?? role;
}

const LAYER_TEXT: Record<MemoryLayer, string> = {
  resident: "常驻记忆",
  reference: "参考记忆",
};

export function memoryLayerLabel(layer: MemoryLayer): string {
  return LAYER_TEXT[layer];
}

export function memoryScopeLabel(scope: MemoryProposal["scope"]): string {
  if (scope === "bot") return "这个 Bot";
  if (scope === "project") return "这个项目";
  return "这个群";
}

const TOOL_STATUS_TEXT: Record<ToolCallSummary["status"], string> = {
  allowed: "已允许",
  asked: "待确认",
  denied: "已拒绝",
  ok: "成功",
  failed: "失败",
};

export function toolStatusLabel(status: ToolCallSummary["status"]): string {
  return TOOL_STATUS_TEXT[status];
}

/** `chat.runState.status` is a free string, so this table is keyed by string on purpose. */
const RUN_STATUS_TEXT: Readonly<Record<string, string>> = {
  queued: "排队中",
  running: "运行中",
  waiting_approval: "等待审批",
  blocked: "受阻",
  done: "已完成",
  failed: "失败",
  aborted: "已中止",
};

export function runStatusLabel(status: string): string {
  return RUN_STATUS_TEXT[status] ?? status;
}

const CONNECTION_TEXT: Record<ConnectionStatus, string> = {
  connecting: "正在连接",
  online: "已连接",
  reconnecting: "正在重连",
};

export function connectionLabel(status: ConnectionStatus): string {
  return CONNECTION_TEXT[status];
}

export function conversationKindLabel(kind: Conversation["kind"]): string {
  return kind === "group" ? "群聊" : "单聊";
}

/* ------------------------------------------------------------------- activity */

export function activityLabel(activity: Activity | null): string | null {
  if (activity === null) return null;
  switch (activity.kind) {
    case "waiting_model":
      return activity.characters === undefined
        ? "模型正在思考…"
        : `模型正在生成（已 ${activity.characters} 字）`;
    case "preparing_tool":
      return activity.tool === undefined ? "正在准备工具" : `正在准备工具 ${activity.tool}`;
    case "idle":
      return "空闲";
    default:
      return null;
  }
}

/* ------------------------------------------------------- approvals and scopes */

/**
 * Reason codes are the contract with the policy engine; this table only *explains* them.
 * Unknown codes degrade to the server-provided detail or a neutral sentence, never to a crash
 * or to raw policy internals.
 */
const REASON_TEXT: Record<string, string> = {
  "policy.denied": "策略引擎判定这次操作超出已允许的范围。",
  "approval.required": "这一步需要你本人确认后才能继续。",
  "tool.not_authorized": "这个工具还没有获得你的授权。",
  "file.write_outside_workspace": "写入目标位于工作区之外，可能会改到你的其它文件。",
  "file.outside_workspace": "目标文件位于工作区之外。",
  "web.fetch_new_domain": "这是第一次访问该域名，数据会离开本机。",
  "command.run_program": "需要在本机运行一个程序。",
  "mcp.write_tool": "需要调用 MCP 服务器上的写操作。",
  "memory.write": "这条信息会被写入长期记忆，之后参与对话。",
  "budget.exceeded": "这一步会超出当前计划的预算。",
  "step.blocked": "当前步骤被阻塞，需要你决定怎么继续。",
};

export function reasonCodeSentence(code: string, detail?: string): string {
  const known = REASON_TEXT[code];
  if (known !== undefined) return known;
  if (detail !== undefined && detail.trim().length > 0) return detail;
  return `触发规则「${code}」，需要你确认这一步。`;
}

export function scopeLabel(scope: GrantScope): string {
  switch (scope.kind) {
    case "folder":
      return `文件夹 ${scope.path}`;
    case "workplace":
      return `工作区 ${scope.root}`;
    case "programs":
      return `${scope.root} 下的程序：${scope.programs.join("、")}`;
    case "domain":
      return `域名 ${scope.host}`;
    case "mcp_server":
      return `MCP 服务器 ${scope.serverId}（${scope.write ? "可写" : "只读"}）`;
    default:
      return "未知范围";
  }
}

export function approvalResultText(approval: Approval): string {
  if (approval.status === "pending") return "等待你的决定";
  if (approval.status === "expired") return "已过期：这次操作不会执行";
  if (approval.status === "allowed") {
    return approval.decision === null
      ? "已允许"
      : `已允许（${approvalDecisionLabel(approval.decision)}）`;
  }
  return approval.decision === null ? "已拒绝" : `已拒绝（${approvalDecisionLabel(approval.decision)}）`;
}

/* ------------------------------------------------------------------ plan bits */

export function acceptanceText(acceptance: Acceptance): string {
  if (acceptance.label !== undefined) return acceptance.label;
  switch (acceptance.check) {
    case "file_exists":
      return `文件存在：${acceptance.target}`;
    case "min_words":
      return `至少 ${String(acceptance.value ?? 0)} 字`;
    case "text_contains":
      return `包含「${String(acceptance.value ?? "")}」`;
    case "task_refs":
      return "核对任务编号与状态";
    case "svg_parses":
      return `SVG 可解析：${acceptance.target}`;
    default:
      return acceptance.target;
  }
}

export function stepOwnerLabel(owner: StepOwner, bots: Bot[]): string {
  if ("botId" in owner) {
    const bot = bots.find((candidate) => candidate.id === owner.botId);
    return bot?.name ?? owner.botId;
  }
  return roleLabel(owner.role);
}

export function planProgress(plan: Plan): { readonly done: number; readonly total: number } {
  let done = 0;
  for (const step of plan.steps) {
    if (step.state === "done") done += 1;
  }
  return { done, total: plan.steps.length };
}

export function botName(bots: Bot[], botId: string | null): string {
  if (botId === null) return "系统";
  return bots.find((bot) => bot.id === botId)?.name ?? botId;
}

/* --------------------------------------------------------------------- misc */

/** Audit noise (policy decisions, tool runs, run lifecycle) is hidden until asked for. */
export function isInternalAuditKind(kind: string): boolean {
  return kind.startsWith("policy.") || kind.startsWith("tool.") || kind.startsWith("run.");
}

const RPC_TEXT: Record<number, string> = {
  [RpcCode.parseError]: "请求格式有误。",
  [RpcCode.methodNotFound]: "服务端不支持这个操作。",
  [RpcCode.invalidParams]: "请求参数不合法。",
  [RpcCode.internal]: "服务端内部错误。",
  [RpcCode.timeout]: "请求超时，请稍后重试。",
  [RpcCode.closed]: "与服务端的连接已断开，正在尝试重连。",
  [RpcCode.resumeUnavailable]: "断线期间的事件已无法补齐，正在重新同步。",
  [RpcCode.policyDenied]: "策略引擎拒绝了这次操作。",
  [RpcCode.approvalPending]: "这一步仍在等待你的审批。",
  [RpcCode.modelUnavailable]: "模型当前不可用，请检查模型配置。",
  [RpcCode.planInvalid]: "计划内容不合法，无法执行。",
  [RpcCode.stepBlocked]: "步骤被阻塞，需要你决定后续处理。",
  [RpcCode.budgetExceeded]: "已超出计划预算，请调整预算或结束计划。",
};

export function describeRpcError(error: unknown): string {
  if (error instanceof RpcError) {
    // A locked instance is not a policy refusal; saying "策略引擎拒绝了" here is actively
    // misleading, because the user's own action was refused for a different reason.
    if (error.message === "settings.locked") {
      return "这个实例的配置是只读的（公开演示模式）。设置被锁定，避免访客改动模型或写入自己的密钥。";
    }
    const known = RPC_TEXT[error.code];
    if (known !== undefined) return known;
    return `请求失败（${error.code}）：${error.message}`;
  }
  if (error instanceof Error) return error.message;
  return "发生了未知错误。";
}
