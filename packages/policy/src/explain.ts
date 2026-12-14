import type { GrantCategory } from "@botcrew/protocol";
import { REASON, type ReasonCode } from "./reason-codes.ts";

/**
 * One sentence per reason code, in the user's language. Deliberately a plain switch: the copy
 * lives next to the codes it explains, so adding a code without copy is a visible omission.
 */
export function questionFor(code: ReasonCode, category: GrantCategory): string {
  switch (code) {
    case REASON.askOutsideWorkspace:
      return category === "file_write"
        ? "这个 Bot 想写入工作文件夹以外的文件"
        : "这个 Bot 想读取工作文件夹以外的文件";
    case REASON.askFirstDomainVisit:
      return "这个 Bot 想访问一个它还没访问过的网站";
    case REASON.askCommandUntrusted:
      return "这个 Bot 想运行一条不在白名单里的命令";
    case REASON.askMcpWrite:
      return "这个外部工具想通过 MCP 执行一次调用";
    case REASON.askMemoryWrite:
      return "这个 Bot 想记住一条关于你的信息";
    case REASON.denyProtectedPath:
      return "目标位置属于受保护路径（.git / .env / 密钥），不能访问";
    case REASON.denyDangerousCommand:
      return "这条命令属于危险操作，已被直接拒绝";
    case REASON.denyLevelNever:
      return "你在权限设置里把这一类操作设成了「不允许」";
    case REASON.denyBudgetExceeded:
      return "这个计划的预算已经用完了";
    case REASON.denyPlanNotConfirmed:
      return "计划还没有确认，不能派活";
    case REASON.denyStepDependencyUnmet:
      return "上游步骤还没完成";
    case REASON.denyCwdOutsideWorkspace:
      return "命令的工作目录在工作文件夹以外";
    case REASON.denyPublicDemo:
      return "这是公开演示实例，执行命令和外部工具已被禁用";
    case REASON.denyApprovalMismatch:
      return "审批时看到的事实和即将执行的不一致，已拒绝";
    default:
      return "这一步不需要你确认";
  }
}

/** Short label for the audit list and the card header. */
export function labelFor(code: string): string {
  switch (code) {
    case REASON.allowReadonlyInWorkspace:
      return "工作区内只读";
    case REASON.allowWorkspaceWrite:
      return "工作区内写入";
    case REASON.allowGrantMatch:
      return "命中已保存的授权";
    case REASON.allowRunGrant:
      return "本轮已授权";
    case REASON.allowProgramAllowlisted:
      return "白名单程序";
    case REASON.allowAutoApprove:
      return "自动批准放行";
    case REASON.allowDomainSeen:
      return "本对话已访问过该网站";
    case REASON.allowPlanSubmit:
      return "提交计划（尚未执行）";
    case REASON.allowPlanConfirmed:
      return "计划已确认";
    case REASON.askOutsideWorkspace:
      return "工作区外访问";
    case REASON.askFirstDomainVisit:
      return "首次访问网站";
    case REASON.askCommandUntrusted:
      return "非白名单命令";
    case REASON.askMcpWrite:
      return "MCP 调用";
    case REASON.askMemoryWrite:
      return "写入记忆";
    case REASON.denyProtectedPath:
      return "受保护路径";
    case REASON.denyDangerousCommand:
      return "危险命令";
    case REASON.denyLevelNever:
      return "权限等级禁止";
    case REASON.denyBudgetExceeded:
      return "超出预算";
    case REASON.denyPlanNotConfirmed:
      return "计划未确认";
    case REASON.denyStepDependencyUnmet:
      return "依赖未满足";
    case REASON.denyCwdOutsideWorkspace:
      return "工作目录越界";
    case REASON.denyPublicDemo:
      return "公开演示禁用执行";
    case REASON.denyApprovalMismatch:
      return "审批事实不一致";
    default:
      return code;
  }
}
