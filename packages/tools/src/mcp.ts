import { spawn } from "node:child_process";
import { clearTimeout, setTimeout } from "node:timers";
import { z } from "zod";
import type { McpToolInfo, ToolSpec } from "./types.ts";
import { failure, parseArgs, success } from "./types.ts";

export interface McpClientOptions {
  command: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
  timeoutMs?: number;
}

export interface McpClient {
  readonly pid: number | undefined;
  listTools(): Promise<McpToolInfo[]>;
  call(tool: string, args: unknown): Promise<unknown>;
  close(): void;
}

const PROTOCOL_VERSION = "2024-11-05";
const DEFAULT_TIMEOUT_MS = 10_000;

interface Pending {
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer: NodeJS.Timeout;
}

function clientError(code: string, message: string): Error {
  const error = new Error(message) as Error & { code?: string };
  error.name = "McpError";
  error.code = code;
  return error;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * Minimal MCP stdio client: newline-delimited JSON-RPC, one request at a time
 * matched by id. A server dying rejects every pending call so a run can fail
 * fast instead of hanging on a 10s timeout.
 */
export function createMcpClient(options: McpClientOptions): McpClient {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const child = spawn(options.command, options.args ?? [], {
    cwd: options.cwd,
    env:
      options.env === undefined
        ? process.env
        : { ...process.env, ...options.env },
    stdio: ["pipe", "pipe", "pipe"],
    shell: false,
    windowsHide: true,
  });

  const pending = new Map<number, Pending>();
  let nextId = 1;
  let buffer = "";
  let closed = false;
  let markReady = (): void => {};
  let markFailed = (_error: Error): void => {};

  const ready = new Promise<void>((resolve, reject) => {
    markReady = () => resolve();
    markFailed = (error) => reject(error);
  });
  // Callers may never await ready (e.g. they close first); do not leak a rejection.
  ready.catch(() => undefined);

  function send(message: unknown): boolean {
    if (closed) return false;
    try {
      child.stdin?.write(`${JSON.stringify(message)}\n`);
      return true;
    } catch {
      return false;
    }
  }

  function request(method: string, params: unknown): Promise<unknown> {
    if (closed) {
      return Promise.reject(
        clientError("mcp_closed", "MCP client is closed"),
      );
    }
    const id = nextId;
    nextId += 1;
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(clientError("mcp_timeout", "MCP request timed out"));
      }, timeoutMs);
      timer.unref();
      pending.set(id, { resolve, reject, timer });
      if (!send({ jsonrpc: "2.0", id, method, params })) {
        clearTimeout(timer);
        pending.delete(id);
        reject(clientError("mcp_closed", "MCP process is not writable"));
      }
    });
  }

  function failAll(error: Error): void {
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
    pending.clear();
  }

  function handleLine(line: string): void {
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      // Some servers log to stdout; only JSON-RPC lines are meaningful here.
      return;
    }
    const record = asRecord(message);
    if (record === null) return;
    const id = typeof record.id === "number" ? record.id : null;
    if (id === null) return;
    const entry = pending.get(id);
    if (entry === undefined) return;
    pending.delete(id);
    clearTimeout(entry.timer);

    const error = asRecord(record.error);
    if (error !== null) {
      const text =
        typeof error.message === "string"
          ? error.message.slice(0, 300)
          : "MCP request failed";
      entry.reject(clientError("mcp_error", text));
      return;
    }
    entry.resolve(record.result);
  }

  child.stdout?.setEncoding("utf8");
  child.stdout?.on("data", (chunk: string) => {
    buffer += chunk;
    let index = buffer.indexOf("\n");
    while (index >= 0) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (line !== "") handleLine(line);
      index = buffer.indexOf("\n");
    }
  });

  // stderr must be consumed or a chatty server blocks on a full pipe. Keep only
  // a short tail and never surface it (it may contain host paths).
  const stderrTail: string[] = [];
  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", (chunk: string) => {
    stderrTail.push(chunk);
    if (stderrTail.length > 8) stderrTail.shift();
  });

  child.on("error", () => {
    closed = true;
    const error = clientError("mcp_spawn_failed", "MCP process could not start");
    failAll(error);
    markFailed(error);
  });

  child.on("exit", () => {
    closed = true;
    const error = clientError("mcp_closed", "MCP process exited");
    failAll(error);
    markFailed(error);
  });

  async function listTools(): Promise<McpToolInfo[]> {
    await ready;
    const result = asRecord(await request("tools/list", {}));
    const rawTools = result !== null && Array.isArray(result.tools) ? result.tools : [];
    const tools: McpToolInfo[] = [];
    for (const raw of rawTools) {
      const record = asRecord(raw);
      if (record === null || typeof record.name !== "string") continue;
      tools.push({
        name: record.name,
        description:
          typeof record.description === "string"
            ? record.description.slice(0, 300)
            : undefined,
        inputSchema: record.inputSchema,
      });
    }
    return tools;
  }

  async function call(tool: string, args: unknown): Promise<unknown> {
    await ready;
    return await request("tools/call", { name: tool, arguments: args ?? {} });
  }

  function close(): void {
    if (closed) return;
    closed = true;
    failAll(clientError("mcp_closed", "MCP client closed"));
    try {
      child.stdin?.end();
    } catch {
      // Already closed.
    }
    try {
      child.kill("SIGTERM");
    } catch {
      // Already gone.
    }
    const force = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // Already gone.
      }
    }, 1000);
    force.unref();
  }

  // Handshake is the only request allowed to run before `ready` resolves.
  request("initialize", {
    protocolVersion: PROTOCOL_VERSION,
    capabilities: {},
    clientInfo: { name: "botcrew-tools", version: "0.1.0" },
  })
    .then(() => {
      if (closed) return;
      send({ jsonrpc: "2.0", method: "notifications/initialized" });
      markReady();
    })
    .catch((error: unknown) => {
      markFailed(
        error instanceof Error
          ? error
          : clientError("mcp_init_failed", "MCP initialize failed"),
      );
    });

  return {
    get pid() {
      return child.pid;
    },
    listTools,
    call,
    close,
  };
}

const McpCallParams = z.strictObject({
  serverId: z.string().min(1).max(120),
  tool: z.string().min(1).max(120),
  args: z.record(z.string(), z.unknown()).optional(),
  /**
   * Policy reads this flag from the call arguments; omitting it keeps a call
   * read-only. It is not forwarded to the server.
   */
  write: z.boolean().optional(),
});

export const mcpCallTool: ToolSpec = {
  name: "mcp_call",
  description:
    "Call a tool on a configured MCP server; pass write:true when it can change external state.",
  params: McpCallParams,
  // Conservative for the catalog: the per-call `write` argument is what policy
  // actually evaluates, but a caller must not forget that MCP tools can mutate.
  write: true,
  category: "mcp_tool",
  run: async (ctx, rawArgs) => {
    const parsed = parseArgs(McpCallParams, rawArgs);
    if (!parsed.ok) return parsed.result;
    if (ctx.signal.aborted) return failure("aborted");

    const write = parsed.value.write === true;
    try {
      const result = await ctx.mcp.call(
        parsed.value.serverId,
        parsed.value.tool,
        parsed.value.args ?? {},
      );
      return success(
        {
          serverId: parsed.value.serverId,
          tool: parsed.value.tool,
          write,
          result,
        },
        `Called ${parsed.value.tool} on ${parsed.value.serverId}${write ? " (write)" : ""}`,
      );
    } catch (error) {
      const detail =
        error instanceof Error ? error.message.slice(0, 200) : "unknown error";
      return failure("mcp_tool_failed", { detail });
    }
  },
};

