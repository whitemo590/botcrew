import type { GrantCategory, GrantScope } from "@botcrew/protocol";
import type { ReasonCode } from "./reason-codes.ts";

export type PermissionLevel = "never" | "ask" | "always";

export interface PermissionLevels {
  read: PermissionLevel;
  write: PermissionLevel;
  command: PermissionLevel;
  web: PermissionLevel;
  mcp: PermissionLevel;
  memory: PermissionLevel;
}

export type PolicyRequest =
  | { kind: "file_read"; path: string }
  | { kind: "dir_list"; path: string }
  | { kind: "file_search"; root: string; query: string }
  | { kind: "file_write"; path: string; bytes: number }
  | { kind: "command"; argv: string[]; cwd: string }
  | { kind: "web_fetch"; url: string }
  | { kind: "mcp_tool"; serverId: string; tool: string; write: boolean }
  | { kind: "memory_write"; scope: "bot" | "group"; ownerId: string }
  | { kind: "plan_dispatch"; planId: string; stepId: string };

export type PolicyStep = { code: string; detail?: string };

export interface PolicyResult {
  decision: "allow" | "ask" | "deny";
  reasonCode: ReasonCode;
  category: GrantCategory;
  /** The full causal chain. A deny is only legitimate if it contains a step with the same code. */
  explanation: PolicyStep[];
  /** What a "remember this" answer would record. Absent means "asking would not help". */
  scopeHint?: GrantScope;
}

export interface PolicyContext {
  /** Real absolute path of the workspace root. */
  workspaceReal: string;
  botId: string;
  conversationId: string;
  levels: PermissionLevels;
  /** Per-run grants: they live in memory and die with the run. */
  runGrants: GrantScope[];
  /** Persisted grants, already filtered to non-revoked ones by the caller. */
  grants: { category: GrantCategory; scope: GrantScope }[];
  /** Programs the operator allowlisted; anything else needs a human. */
  allowedPrograms: string[];
  /** Domains already approved in this conversation. */
  sitesSeen: string[];
  budget: { limitUsd: number; spentUsd: number };
  /** A plan step may only be dispatched after the user confirmed the plan. */
  planConfirmed: boolean;
  /** Narrowing-only switch. It may turn an `ask` into `allow`; it can never create a grant. */
  autoApprove: boolean;
  /**
   * Injected so `evaluate` stays a pure function of its arguments: no fs, no clock, no env.
   * Tests pass a fake resolver; the server passes realpath.
   */
  resolvePath: (p: string) => string;
}

export interface Policy {
  evaluate(request: PolicyRequest, ctx: PolicyContext): PolicyResult;
}
