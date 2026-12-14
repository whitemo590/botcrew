import type { GrantCategory, GrantScope } from "@botcrew/protocol";
import {
  hostCovered,
  isInside,
  isProgramAllowlisted,
  makeDomainScope,
  makeFolderScope,
  makeMcpScope,
  makeProgramScope,
  programName,
  scopeCovers,
} from "./grants.ts";
import { REASON } from "./reason-codes.ts";
import type {
  PermissionLevel,
  Policy,
  PolicyContext,
  PolicyRequest,
  PolicyResult,
  PolicyStep,
} from "./types.ts";

/** Never reachable through a tool, whatever a grant says. */
const PROTECTED_SEGMENTS = [
  ".git",
  ".env",
  ".ssh",
  ".aws",
  ".gnupg",
  "id_rsa",
  "id_ed25519",
  ".npmrc",
  "secrets",
];

/** A shell wrapper hides the real command, so it can never be auto-approved. */
const SHELL_WRAPPERS = ["sh", "bash", "zsh", "cmd", "powershell", "pwsh", "wsl"];

/** ask-codes a narrow "auto approve" switch may turn into an allow. */
const AUTO_APPROVABLE = new Set<string>([
  REASON.askFirstDomainVisit,
  REASON.askCommandUntrusted,
]);

export function categoryOf(request: PolicyRequest): GrantCategory {
  switch (request.kind) {
    case "file_read":
    case "dir_list":
    case "file_search":
      return "file_read";
    case "file_write":
      return "file_write";
    case "command":
      return "command";
    case "web_fetch":
      return "web_fetch";
    case "mcp_tool":
      return "mcp_tool";
    case "memory_write":
      return "memory_write";
    default:
      // plan_dispatch never produces a grant; the value is only a placeholder for the audit row.
      return "file_write";
  }
}

function levelOf(request: PolicyRequest, ctx: PolicyContext): PermissionLevel {
  switch (request.kind) {
    case "file_read":
    case "dir_list":
    case "file_search":
      return ctx.levels.read;
    case "file_write":
      return ctx.levels.write;
    case "command":
      return ctx.levels.command;
    case "web_fetch":
      return ctx.levels.web;
    case "mcp_tool":
      return ctx.levels.mcp;
    case "memory_write":
      return ctx.levels.memory;
    case "plan_dispatch":
      return ctx.levels.write;
    default:
      return "ask";
  }
}

export function hostOf(url: string): string | null {
  try {
    const u = new URL(url);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    return u.hostname.toLowerCase();
  } catch {
    return null;
  }
}

/** A short label when the argv looks destructive, null otherwise. */
export function dangerousCommand(argv: string[]): string | null {
  if (argv.length === 0) return "empty_argv";
  const prog = programName(argv[0]!);
  const lower = argv.map((a) => a.toLowerCase());

  if (["format", "diskpart", "mkfs", "dd", "shutdown", "bcdedit"].includes(prog)) {
    return `program:${prog}`;
  }
  if (prog === "sudo" || prog === "runas" || prog === "doas") return "escalation";
  if (prog === "rm" && lower.some((a) => /^-[a-z]*[rf]/.test(a))) return "recursive_delete";
  if (prog === "del" && lower.some((a) => /^\/[sq]/.test(a))) return "recursive_delete";
  if (prog === "rmdir" && lower.some((a) => /^\/s/.test(a))) return "recursive_delete";
  if (prog === "git" && argv[1] === "push" && lower.includes("--force")) return "force_push";
  return null;
}

function isProtected(resolved: string): string | null {
  const parts = resolved.replace(/\\/g, "/").toLowerCase().split("/");
  for (const seg of PROTECTED_SEGMENTS) {
    if (parts.includes(seg)) return seg;
  }
  return null;
}

interface Facts {
  resolvedPath?: string;
  host?: string;
  argv0?: string;
  cwd?: string;
  serverId?: string;
  write?: boolean;
}

export function evaluate(request: PolicyRequest, ctx: PolicyContext): PolicyResult {
  const steps: PolicyStep[] = [];
  const category = categoryOf(request);
  const add = (code: string, detail?: string): void => {
    steps.push(detail === undefined ? { code } : { code, detail });
  };

  /**
   * Every exit goes through here and appends its own reason code to the chain. That is what makes
   * "a deny must be able to prove itself" a checkable property instead of a wish.
   */
  const end = (
    decision: PolicyResult["decision"],
    code: PolicyResult["reasonCode"],
    scopeHint?: GrantScope,
  ): PolicyResult => {
    add(code);
    return scopeHint === undefined
      ? { decision, reasonCode: code, category, explanation: steps }
      : { decision, reasonCode: code, category, explanation: steps, scopeHint };
  };

  // ---------------- stage 1: intrinsic. No path resolution, no levels: this is never fine.
  if (request.kind === "command") {
    const danger = dangerousCommand(request.argv);
    if (danger !== null) {
      add("intrinsic.dangerous_command", danger);
      return end("deny", REASON.denyDangerousCommand);
    }
  }

  if (request.kind === "plan_dispatch" && !ctx.planConfirmed && request.planId !== "") {
    add("intrinsic.plan_state", "plan_not_confirmed");
    return end("deny", REASON.denyPlanNotConfirmed);
  }

  if (ctx.budget.spentUsd >= ctx.budget.limitUsd) {
    add("intrinsic.budget", `${ctx.budget.spentUsd}/${ctx.budget.limitUsd}`);
    return end("deny", REASON.denyBudgetExceeded);
  }

  if (request.kind === "web_fetch" && hostOf(request.url) === null) {
    add("intrinsic.url", "invalid");
    return end("deny", REASON.denyInvalidUrl);
  }

  // ---------------- stage 2: levels. `never` is absolute; `always` still respects stage 1.
  const level = levelOf(request, ctx);
  if (level === "never") {
    add("level", "never");
    return end("deny", REASON.denyLevelNever);
  }

  // ---------------- stage 3: facts. Anywhere we need the real path or the grant table.
  let facts: Facts = {};
  try {
    facts = collectFacts(request, ctx, add);
  } catch (error) {
    add("facts.resolve_failed", (error as Error).name);
    return end("deny", REASON.denyProtectedPath);
  }

  if (facts.resolvedPath !== undefined) {
    const prot = isProtected(facts.resolvedPath);
    if (prot !== null) {
      add("facts.protected", prot);
      return end("deny", REASON.denyProtectedPath);
    }
  }
  if (facts.cwd !== undefined && !isInside(ctx.workspaceReal, facts.cwd)) {
    add("facts.cwd_outside", "cwd");
    return end("deny", REASON.denyCwdOutsideWorkspace);
  }

  const scopeHint = hintFor(request, facts, ctx);

  // Persisted grants win first, then per-run grants. A grant is the strongest evidence we have.
  for (const g of ctx.grants) {
    if (scopeCovers(g.scope, category, facts, ctx.allowedPrograms)) {
      add("grant", g.scope.kind);
      return end("allow", REASON.allowGrantMatch);
    }
  }
  for (const g of ctx.runGrants) {
    if (scopeCovers(g, category, facts, ctx.allowedPrograms)) {
      add("run_grant", g.kind);
      return end("allow", REASON.allowRunGrant);
    }
  }

  const insideWorkspace =
    facts.resolvedPath !== undefined && isInside(ctx.workspaceReal, facts.resolvedPath);

  /** Stage 4 lives here: the only place `autoApprove` is read, and it can never mint a grant. */
  const ask = (code: PolicyResult["reasonCode"], hint?: GrantScope): PolicyResult => {
    if (ctx.autoApprove && AUTO_APPROVABLE.has(code)) {
      add("auto_approve");
      return {
        decision: "allow",
        reasonCode: REASON.allowAutoApprove,
        category,
        explanation: steps,
      };
    }
    return end("ask", code, hint);
  };

  switch (request.kind) {
    case "file_read":
    case "dir_list":
    case "file_search": {
      if (insideWorkspace) return end("allow", REASON.allowReadonlyInWorkspace);
      if (level === "always") return end("allow", REASON.allowLevelAlways);
      add("outside", "workspace");
      return ask(REASON.askOutsideWorkspace, scopeHint);
    }
    case "file_write": {
      if (insideWorkspace) return end("allow", REASON.allowWorkspaceWrite);
      if (level === "always") return end("allow", REASON.allowLevelAlways);
      add("outside", "workspace");
      return ask(REASON.askOutsideWorkspace, scopeHint);
    }
    case "command": {
      const program = programName(request.argv[0] ?? "");
      if (level === "always") return end("allow", REASON.allowLevelAlways);
      if (SHELL_WRAPPERS.includes(program)) {
        add("program.shell_wrapper", program);
        return ask(REASON.askCommandUntrusted, scopeHint);
      }
      if (!isProgramAllowlisted(program, ctx.allowedPrograms)) {
        add("program.not_allowlisted", program);
        return ask(REASON.askCommandUntrusted, scopeHint);
      }
      add("program", program);
      return end("allow", REASON.allowProgramAllowlisted);
    }
    case "web_fetch": {
      const host = facts.host ?? "";
      if (level === "always") return end("allow", REASON.allowLevelAlways);
      if (ctx.sitesSeen.some((s) => hostCovered(s, host))) {
        add("site.seen", host);
        return end("allow", REASON.allowDomainSeen);
      }
      add("site.first_visit", host);
      return ask(REASON.askFirstDomainVisit, scopeHint);
    }
    case "mcp_tool": {
      if (level === "always") return end("allow", REASON.allowLevelAlways);
      add("mcp", `${request.serverId}/${request.tool}`);
      return ask(REASON.askMcpWrite, scopeHint);
    }
    case "memory_write": {
      // Deliberately never auto-approved: what the bot remembers about you is not a convenience.
      add("memory.scope", request.scope);
      return end("ask", REASON.askMemoryWrite);
    }
    case "plan_dispatch": {
      // An empty plan id means "submit a new plan", not "dispatch work on an existing one".
      // Submitting only creates data the user still has to confirm, so it never needs a grant.
      return request.planId === ""
        ? end("allow", REASON.allowPlanSubmit)
        : end("allow", REASON.allowPlanConfirmed);
    }
    default: {
      add("unknown_request");
      return end("deny", REASON.denyLevelNever);
    }
  }
}

function collectFacts(
  request: PolicyRequest,
  ctx: PolicyContext,
  add: (code: string, detail?: string) => void,
): Facts {
  switch (request.kind) {
    case "file_read":
    case "dir_list":
    case "file_write": {
      const resolved = ctx.resolvePath(request.path);
      add("facts.resolved", "path");
      return { resolvedPath: resolved };
    }
    case "file_search": {
      const resolved = ctx.resolvePath(request.root);
      add("facts.resolved", "root");
      return { resolvedPath: resolved };
    }
    case "command": {
      const cwd = ctx.resolvePath(request.cwd);
      add("facts.resolved", "cwd");
      return { argv0: request.argv[0], cwd };
    }
    case "web_fetch": {
      const host = hostOf(request.url);
      add("facts.host", host ?? "invalid");
      return host === null ? {} : { host };
    }
    case "mcp_tool":
      return { serverId: request.serverId, write: request.write };
    default:
      return {};
  }
}

function hintFor(
  request: PolicyRequest,
  facts: Facts,
  ctx: PolicyContext,
): GrantScope | undefined {
  switch (request.kind) {
    case "file_write":
      if (facts.resolvedPath === undefined) return undefined;
      return isInside(ctx.workspaceReal, facts.resolvedPath)
        ? { kind: "workplace", root: ctx.workspaceReal }
        : makeFolderScope(dirOf(facts.resolvedPath));
    case "command":
      return makeProgramScope(ctx.workspaceReal, [programName(request.argv[0] ?? "")]);
    case "web_fetch":
      return facts.host === undefined ? undefined : makeDomainScope(facts.host);
    case "mcp_tool":
      return makeMcpScope(request.serverId, request.write);
    default:
      return undefined;
  }
}

function dirOf(p: string): string {
  const norm = p.replace(/\\/g, "/");
  const idx = norm.lastIndexOf("/");
  return idx <= 0 ? norm : norm.slice(0, idx);
}

export function createPolicy(): Policy {
  return { evaluate };
}
