/**
 * A closed vocabulary. Reason codes are an API: the UI renders a sentence from them, the audit
 * log stores them, and the matrix test asserts them. Adding one is a deliberate act.
 */
export const REASON = {
  // allow
  allowReadonlyInWorkspace: "allow.readonly_in_workspace",
  allowWorkspaceWrite: "allow.workspace_write",
  allowGrantMatch: "allow.grant_match",
  allowRunGrant: "allow.run_grant",
  allowProgramAllowlisted: "allow.program_allowlisted",
  allowAutoApprove: "allow.auto_approve",
  allowDomainSeen: "allow.domain_seen",
  allowLevelAlways: "allow.level_always",
  allowPlanConfirmed: "allow.plan_confirmed",
  allowPlanSubmit: "allow.plan_submit",
  // ask
  askOutsideWorkspace: "ask.outside_workspace",
  askFirstDomainVisit: "ask.first_domain_visit",
  askCommandUntrusted: "ask.command_untrusted",
  askMcpWrite: "ask.mcp_write",
  askMemoryWrite: "ask.memory_write",
  // deny
  denyProtectedPath: "deny.protected_path",
  denyDangerousCommand: "deny.dangerous_command",
  denyLevelNever: "deny.level_never",
  denyBudgetExceeded: "deny.budget_exceeded",
  denyStepDependencyUnmet: "deny.step_dependency_unmet",
  denyPlanNotConfirmed: "deny.plan_not_confirmed",
  denyCwdOutsideWorkspace: "deny.cwd_outside_workspace",
  denyInvalidUrl: "deny.invalid_url",
  denyPublicDemo: "deny.public_demo",
  denyApprovalMismatch: "deny.approval_mismatch",
} as const;

export type ReasonCode = (typeof REASON)[keyof typeof REASON];

export const ALL_REASON_CODES: ReasonCode[] = Object.values(REASON);

export function isReasonCode(value: string): value is ReasonCode {
  return (ALL_REASON_CODES as string[]).includes(value);
}
