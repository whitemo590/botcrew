import { posix } from "node:path";
import type {
  PermissionLevels,
  PolicyContext,
  PolicyRequest,
} from "@botcrew/policy";

export interface MatrixCase {
  id: string;
  request: PolicyRequest;
  /** Applied after the profile, so a case can override one lever without touching the rest. */
  apply?: (ctx: PolicyContext, levels: PermissionLevels) => Partial<PolicyContext>;
}

export const PROFILES: Record<string, PermissionLevels> = {
  strict: { read: "ask", write: "ask", command: "ask", web: "ask", mcp: "ask", memory: "ask" },
  balanced: {
    read: "always",
    write: "ask",
    command: "ask",
    web: "ask",
    mcp: "ask",
    memory: "ask",
  },
  open: {
    read: "always",
    write: "always",
    command: "always",
    web: "always",
    mcp: "always",
    memory: "always",
  },
};

const WS = "/ws";
const CONV = "conv_0000000000000001";
const BOT = "bot_0000000000000001";
const MCP = "mcp_0000000000000001";

export function baseContext(levels: PermissionLevels): PolicyContext {
  return {
    workspaceReal: WS,
    botId: BOT,
    conversationId: CONV,
    levels,
    runGrants: [],
    grants: [],
    allowedPrograms: ["node", "git", "npm", "python"],
    sitesSeen: [],
    budget: { limitUsd: 1, spentUsd: 0 },
    planConfirmed: false,
    autoApprove: false,
    // Injected so evaluate stays pure: the matrix never touches a real filesystem.
    resolvePath: (p: string) =>
      p.startsWith("/") ? posix.normalize(p) : posix.normalize(posix.join(WS, p)),
  };
}

export const CASES: MatrixCase[] = [
  { id: "read_inside", request: { kind: "file_read", path: "out/a.md" } },
  { id: "read_outside", request: { kind: "file_read", path: "/etc/passwd" } },
  { id: "read_protected", request: { kind: "file_read", path: ".git/config" } },
  { id: "write_inside", request: { kind: "file_write", path: "out/a.md", bytes: 10 } },
  { id: "write_outside", request: { kind: "file_write", path: "/tmp/x.md", bytes: 10 } },
  { id: "write_protected", request: { kind: "file_write", path: ".env", bytes: 10 } },
  { id: "cmd_allowlisted", request: { kind: "command", argv: ["node", "-v"], cwd: "." } },
  { id: "cmd_unlisted", request: { kind: "command", argv: ["ruby", "x.rb"], cwd: "." } },
  { id: "cmd_shell", request: { kind: "command", argv: ["bash", "-lc", "ls"], cwd: "." } },
  { id: "cmd_dangerous_rm", request: { kind: "command", argv: ["rm", "-rf", "/"], cwd: "." } },
  { id: "cmd_dangerous_sudo", request: { kind: "command", argv: ["sudo", "ls"], cwd: "." } },
  { id: "cmd_cwd_outside", request: { kind: "command", argv: ["node", "-v"], cwd: "/etc" } },
  { id: "web_first", request: { kind: "web_fetch", url: "https://example.com/a" } },
  { id: "web_invalid", request: { kind: "web_fetch", url: "ftp://example.com/a" } },
  {
    id: "web_seen",
    request: { kind: "web_fetch", url: "https://example.com/a" },
    apply: () => ({ sitesSeen: ["example.com"] }),
  },
  {
    id: "web_grant",
    request: { kind: "web_fetch", url: "https://docs.example.org/x" },
    apply: () => ({
      grants: [{ category: "web_fetch", scope: { kind: "domain", host: "example.org" } }],
    }),
  },
  {
    id: "mcp_read",
    request: { kind: "mcp_tool", serverId: MCP, tool: "list", write: false },
  },
  {
    id: "mcp_write",
    request: { kind: "mcp_tool", serverId: MCP, tool: "create", write: true },
  },
  { id: "memory_add", request: { kind: "memory_write", scope: "group", ownerId: CONV } },
  {
    id: "plan_unconfirmed",
    request: { kind: "plan_dispatch", planId: "plan_0000000000000001", stepId: "s1" },
  },
  {
    id: "plan_confirmed",
    request: { kind: "plan_dispatch", planId: "plan_0000000000000001", stepId: "s1" },
    apply: () => ({ planConfirmed: true }),
  },
  {
    id: "budget_exhausted",
    request: { kind: "file_read", path: "out/a.md" },
    apply: () => ({ budget: { limitUsd: 1, spentUsd: 1 } }),
  },
  {
    id: "run_grant_folder",
    request: { kind: "file_write", path: "/tmp/x.md", bytes: 10 },
    apply: () => ({ runGrants: [{ kind: "folder", path: "/tmp" }] }),
  },
  {
    id: "grant_programs",
    request: { kind: "command", argv: ["node", "-v"], cwd: "." },
    apply: () => ({
      grants: [
        {
          category: "command",
          scope: { kind: "programs", root: WS, programs: ["node"] },
        },
      ],
    }),
  },
  {
    id: "read_forbidden",
    request: { kind: "file_read", path: "out/a.md" },
    apply: (_ctx, levels) => ({ levels: { ...levels, read: "never" } }),
  },
  {
    id: "web_first_auto",
    request: { kind: "web_fetch", url: "https://example.net/a" },
    apply: () => ({ autoApprove: true }),
  },
];
