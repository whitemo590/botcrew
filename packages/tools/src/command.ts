import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { promises as fs } from "node:fs";
import { clearTimeout, setTimeout } from "node:timers";
import { z } from "zod";
import type { ToolResult, ToolSpec } from "./types.ts";
import { failure, parseArgs, success } from "./types.ts";
import { resolveWorkspacePath } from "./fs.ts";

const TIMEOUT_MS = 30_000;
const STREAM_CAP = 15 * 1024;
const KILL_GRACE_MS = 5_000;

interface StreamBuffer {
  chunks: Buffer[];
  bytes: number;
  truncated: boolean;
}

function appendCapped(target: StreamBuffer, chunk: Buffer): void {
  const remaining = STREAM_CAP - target.bytes;
  if (chunk.byteLength > remaining) {
    if (remaining > 0) {
      target.chunks.push(chunk.subarray(0, remaining));
      target.bytes += remaining;
    }
    target.truncated = true;
    return;
  }
  target.chunks.push(chunk);
  target.bytes += chunk.byteLength;
}

/**
 * Kill the whole tree, not just the direct child: a build tool that spawns a
 * watcher would otherwise survive the timeout and keep holding files.
 */
function killTree(child: ChildProcess): void {
  const pid = child.pid;
  if (pid === undefined) {
    try {
      child.kill("SIGKILL");
    } catch {
      // Already gone.
    }
    return;
  }
  if (process.platform === "win32") {
    try {
      // /T walks the tree; /F is needed because many Windows CLIs ignore SIGTERM.
      spawn("taskkill", ["/T", "/F", "/PID", String(pid)], {
        stdio: "ignore",
        shell: false,
        windowsHide: true,
      });
    } catch {
      try {
        child.kill("SIGKILL");
      } catch {
        // Already gone.
      }
    }
    return;
  }
  try {
    // Negative pid targets the process group created by detached: true.
    process.kill(-pid, "SIGKILL");
  } catch {
    try {
      child.kill("SIGKILL");
    } catch {
      // Already gone.
    }
  }
}

async function execute(
  argv: string[],
  cwd: string,
  signal: AbortSignal,
): Promise<ToolResult> {
  const file = argv[0];
  if (file === undefined) return failure("invalid_args");
  const started = Date.now();
  const stdout: StreamBuffer = { chunks: [], bytes: 0, truncated: false };
  const stderr: StreamBuffer = { chunks: [], bytes: 0, truncated: false };

  const child = spawn(file, argv.slice(1), {
    cwd,
    // shell:false is the whole point: argv is data, never a command line.
    shell: false,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
    // A new process group on POSIX makes killing descendants possible.
    detached: process.platform !== "win32",
  });

  return await new Promise<ToolResult>((resolve) => {
    let settled = false;
    let timedOut = false;
    let aborted = false;
    let timer: NodeJS.Timeout | undefined;
    let forceTimer: NodeJS.Timeout | undefined;

    const snapshot = (): {
      exitCode: number | null;
      stdout: string;
      stderr: string;
      durationMs: number;
      truncated: boolean;
    } => ({
      exitCode: null,
      stdout: Buffer.concat(stdout.chunks).toString("utf8"),
      stderr: Buffer.concat(stderr.chunks).toString("utf8"),
      durationMs: Date.now() - started,
      truncated: stdout.truncated || stderr.truncated,
    });

    const finish = (result: ToolResult): void => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      if (forceTimer !== undefined) clearTimeout(forceTimer);
      signal.removeEventListener("abort", onAbort);
      resolve(result);
    };

    const armForceTimer = (reason: string): void => {
      if (forceTimer !== undefined) return;
      forceTimer = setTimeout(() => {
        finish(
          failure(reason, snapshot(), "Command did not exit after being killed"),
        );
      }, KILL_GRACE_MS);
      forceTimer.unref();
    };

    const onAbort = (): void => {
      if (settled) return;
      aborted = true;
      killTree(child);
      armForceTimer("aborted");
    };

    child.stdout?.on("data", (chunk: Buffer) => appendCapped(stdout, chunk));
    child.stderr?.on("data", (chunk: Buffer) => appendCapped(stderr, chunk));

    timer = setTimeout(() => {
      if (settled) return;
      timedOut = true;
      killTree(child);
      armForceTimer("timeout");
    }, TIMEOUT_MS);
    timer.unref();

    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();

    child.on("error", (error: Error) => {
      const code =
        typeof error === "object" && error !== null
          ? (error as NodeJS.ErrnoException).code ?? null
          : null;
      finish(failure("spawn_failed", { code }, "Command could not start"));
    });

    child.on("close", (code, signalName) => {
      const snap = snapshot();
      if (timedOut) {
        finish(
          failure(
            "timeout",
            snap,
            `Command timed out after ${TIMEOUT_MS} ms`,
          ),
        );
        return;
      }
      if (aborted) {
        finish(failure("aborted", snap, "Command aborted"));
        return;
      }
      const exitCode = code ?? null;
      if (exitCode === 0) {
        finish(
          success(
            { ...snap, exitCode },
            `Command exited 0 in ${snap.durationMs} ms`,
          ),
        );
        return;
      }
      finish(
        failure(
          "exit_nonzero",
          { ...snap, exitCode, signal: signalName ?? null },
          exitCode === null
            ? `Command stopped by signal ${signalName ?? "unknown"}`
            : `Command exited with code ${exitCode}`,
        ),
      );
    });
  });
}

const RunCommandParams = z.strictObject({
  argv: z.array(z.string().min(1).max(4096)).min(1).max(64),
  cwd: z.string().min(1).max(1024).optional(),
});

export const runCommandTool: ToolSpec = {
  name: "run_command",
  description:
    "Run an executable with an argv array inside the workspace, without a shell.",
  params: RunCommandParams,
  write: true,
  category: "command",
  run: async (ctx, rawArgs) => {
    const parsed = parseArgs(RunCommandParams, rawArgs);
    if (!parsed.ok) return parsed.result;
    if (ctx.signal.aborted) return failure("aborted");

    const resolved = await resolveWorkspacePath(
      ctx.workspace,
      parsed.value.cwd ?? ".",
    );
    if (!resolved.ok) {
      // A cwd escaping the workspace is reported with its own code so policy can
      // tell "bad command" from "bad location".
      return failure("cwd_outside_workspace");
    }

    let stat;
    try {
      stat = await fs.stat(resolved.abs);
    } catch {
      return failure("cwd_not_found");
    }
    if (!stat.isDirectory()) return failure("cwd_not_a_directory");

    return await execute(parsed.value.argv, resolved.abs, ctx.signal);
  },
};
