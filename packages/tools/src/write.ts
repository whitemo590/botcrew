import { promises as fs } from "node:fs";
import * as path from "node:path";
import { z } from "zod";
import type { ToolSpec } from "./types.ts";
import { failure, parseArgs, success } from "./types.ts";
import { resolveWorkspacePath } from "./fs.ts";

/**
 * Shared by write_file, apply_patch and generate_illustration so every write
 * creates its parents and reports the same `created` flag.
 */
export async function writeTextFile(
  abs: string,
  text: string,
): Promise<{ bytes: number; created: boolean }> {
  const bytes = Buffer.byteLength(text, "utf8");
  let created = false;
  try {
    await fs.stat(abs);
  } catch {
    created = true;
  }
  if (created) {
    await fs.mkdir(path.dirname(abs), { recursive: true });
  }
  await fs.writeFile(abs, text, { encoding: "utf8" });
  return { bytes, created };
}

const WriteFileParams = z.strictObject({
  path: z.string().min(1).max(1024),
  content: z.string(),
});

export const writeFileTool: ToolSpec = {
  name: "write_file",
  description:
    "Write UTF-8 text to a workspace file, creating parent directories as needed.",
  params: WriteFileParams,
  write: true,
  category: "file_write",
  run: async (ctx, rawArgs) => {
    const parsed = parseArgs(WriteFileParams, rawArgs);
    if (!parsed.ok) return parsed.result;
    if (ctx.signal.aborted) return failure("aborted");

    const resolved = await resolveWorkspacePath(ctx.workspace, parsed.value.path);
    if (!resolved.ok) return failure(resolved.reason);

    try {
      const stat = await fs.stat(resolved.abs);
      if (stat.isDirectory()) return failure("is_directory");
    } catch {
      // Missing target is the normal create path.
    }

    try {
      const written = await writeTextFile(resolved.abs, parsed.value.content);
      return success(
        {
          resolvedPath: resolved.abs,
          bytes: written.bytes,
          created: written.created,
        },
        `${written.created ? "Created" : "Overwrote"} ${written.bytes} bytes`,
      );
    } catch (error) {
      const code =
        typeof error === "object" && error !== null
          ? (error as NodeJS.ErrnoException).code
          : undefined;
      return failure(code === "EISDIR" ? "is_directory" : "write_failed");
    }
  },
};
