import type { z } from "zod";

/** One tool as advertised by an MCP server; schema stays opaque to this package. */
export interface McpToolInfo {
  name: string;
  description?: string;
  inputSchema?: unknown;
}

/**
 * The host owns MCP processes; tools only address them by server id.
 * Keeping process lifecycle out of here means a tool call can never spawn an
 * arbitrary binary just because the model named a server.
 */
export interface McpHost {
  listTools(serverId: string): Promise<McpToolInfo[]>;
  call(serverId: string, tool: string, args: unknown): Promise<unknown>;
}

export interface ToolContext {
  /** Absolute path. Every filesystem tool resolves against it and refuses to leave it. */
  workspace: string;
  signal: AbortSignal;
  mcp: McpHost;
  /** Creates a pending proposal only; the caller persists it after the user confirms. */
  onMemoryProposal: (
    text: string,
    scope: "bot" | "group",
  ) => Promise<{ proposalId: string }>;
  /**
   * Persist a plan submitted by the coordinator. The server validates the plan and returns a
   * tool result; the tool never touches the store itself.
   */
  onSubmitPlan: (input: {
    steps: unknown[];
    budgetUsd?: number | undefined;
    estimatedUsd?: number | undefined;
  }) => Promise<ToolResult>;
  /** Relative to workspace, e.g. "skills". */
  skillDir: string;
}

export interface ToolResult {
  ok: boolean;
  data: unknown;
  summary: string;
  /**
   * Same value as `data.reason` for failures, duplicated at the top level so
   * policy/audit code can branch on a code without narrowing `unknown`.
   */
  reason?: string;
  /**
   * A successful call that ends the turn. Submitting a plan is the only current use: the next
   * actor is the user (confirm), not another model round.
   */
  stopAfter?: boolean;
}

export type ToolCategory =
  | "file_read"
  | "file_write"
  | "command"
  | "web_fetch"
  | "mcp_tool"
  | "memory_write";

export interface ToolSpec {
  name: string;
  description: string;
  params: z.ZodType;
  /** Might change disk or external state; policy uses it for a cheap pre-check. */
  write: boolean;
  /** Grant bucket this tool belongs to, kept in sync with protocol's GrantCategory. */
  category: ToolCategory;
  run(ctx: ToolContext, args: unknown): Promise<ToolResult>;
}

export function success(data: unknown, summary: string): ToolResult {
  return { ok: true, data, summary };
}

/**
 * Every expected failure (bad input, denied path, missing file) comes back as a
 * value. Throwing is reserved for real programming errors, so a model mistake
 * never turns into an unhandled rejection in the runtime.
 */
export function failure(
  reason: string,
  extra: Record<string, unknown> = {},
  summary?: string,
): ToolResult {
  return {
    ok: false,
    reason,
    data: { reason, ...extra },
    summary: summary ?? `Failed: ${reason}`,
  };
}

export type ParsedArgs<S extends z.ZodType> =
  | { ok: true; value: z.output<S> }
  | { ok: false; result: ToolResult };

/**
 * Validate model-provided arguments before a tool touches anything.
 * The issue list is shortened to the first problem so a malformed call cannot
 * dump a whole schema into the conversation.
 */
export function parseArgs<S extends z.ZodType>(
  schema: S,
  args: unknown,
): ParsedArgs<S> {
  const parsed = schema.safeParse(args);
  if (parsed.success) {
    return { ok: true, value: parsed.data };
  }
  const first = parsed.error.issues[0];
  const where =
    first !== undefined && first.path.length > 0
      ? first.path.join(".")
      : "args";
  const detail =
    first !== undefined ? `${where}: ${first.message}` : "invalid arguments";
  return {
    ok: false,
    result: failure(
      "invalid_args",
      { detail },
      `Invalid arguments (${detail})`,
    ),
  };
}
