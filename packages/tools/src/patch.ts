import { promises as fs } from "node:fs";
import { z } from "zod";
import type { ToolSpec } from "./types.ts";
import { failure, parseArgs, success } from "./types.ts";
import { resolveWorkspacePath } from "./fs.ts";
import { writeTextFile } from "./write.ts";

export type ApplyDiffResult =
  | { ok: true; text: string; hunks: number }
  | { ok: false; reason: string; at?: number };

type DiffKind = "context" | "add" | "del";

interface DiffLine {
  kind: DiffKind;
  text: string;
}

interface Hunk {
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  lines: DiffLine[];
}

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

/** Lines that may legitimately sit between hunks; everything else is an error. */
const PREAMBLE =
  /^(diff |index |--- |\+\+\+ |new file mode |deleted file mode |similarity index |rename |Binary files )/;

interface ParsedDiff {
  ok: true;
  hunks: Hunk[];
  noNewlineAtEof: boolean;
}

interface ParseFailure {
  ok: false;
  reason: string;
}

function parseHunks(diff: string): ParsedDiff | ParseFailure {
  const raw = diff.replace(/\r\n/g, "\n").split("\n");
  const hunks: Hunk[] = [];
  let noNewlineAtEof = false;
  let i = 0;

  while (i < raw.length) {
    const line = raw[i] ?? "";

    if (line.startsWith("@@")) {
      const match = HUNK_HEADER.exec(line);
      if (match === null) return { ok: false, reason: "invalid_hunk_header" };

      const oldStart = Number(match[1] ?? "");
      const oldCount = match[2] === undefined ? 1 : Number(match[2]);
      const newStart = Number(match[3] ?? "");
      const newCount = match[4] === undefined ? 1 : Number(match[4]);
      if (
        !Number.isInteger(oldStart) ||
        !Number.isInteger(oldCount) ||
        !Number.isInteger(newStart) ||
        !Number.isInteger(newCount) ||
        oldStart < 0 ||
        oldCount < 0 ||
        newStart < 0 ||
        newCount < 0
      ) {
        return { ok: false, reason: "invalid_hunk_header" };
      }
      // `-0,0` is the only way to say "nothing existed before"; a count with 0 start is malformed.
      if (oldStart === 0 && oldCount !== 0) {
        return { ok: false, reason: "invalid_hunk_header" };
      }

      i += 1;
      const body: DiffLine[] = [];
      let oldSeen = 0;
      let newSeen = 0;

      // Counts govern the body, so a content line that itself starts with "+++"
      // or "---" is never mistaken for a header.
      while (i < raw.length && (oldSeen < oldCount || newSeen < newCount)) {
        const bodyLine = raw[i] ?? "";
        if (bodyLine.startsWith("@@")) {
          return { ok: false, reason: "hunk_truncated" };
        }
        if (bodyLine.startsWith("\\")) {
          noNewlineAtEof = true;
          i += 1;
          continue;
        }
        const marker = bodyLine.length === 0 ? " " : (bodyLine[0] ?? " ");
        const text = bodyLine.length === 0 ? "" : bodyLine.slice(1);
        if (marker === " ") {
          body.push({ kind: "context", text });
          oldSeen += 1;
          newSeen += 1;
        } else if (marker === "-") {
          body.push({ kind: "del", text });
          oldSeen += 1;
        } else if (marker === "+") {
          body.push({ kind: "add", text });
          newSeen += 1;
        } else {
          return { ok: false, reason: "unexpected_diff_line" };
        }
        i += 1;
        if (oldSeen > oldCount || newSeen > newCount) {
          return { ok: false, reason: "hunk_count_mismatch" };
        }
      }

      if (oldSeen !== oldCount || newSeen !== newCount) {
        return { ok: false, reason: "hunk_truncated" };
      }

      hunks.push({ oldStart, oldCount, newStart, newCount, lines: body });
      continue;
    }

    if (line === "") {
      i += 1;
      continue;
    }
    if (line.startsWith("\\")) {
      noNewlineAtEof = true;
      i += 1;
      continue;
    }
    if (PREAMBLE.test(line)) {
      i += 1;
      continue;
    }
    return { ok: false, reason: "unexpected_diff_line" };
  }

  if (hunks.length === 0) return { ok: false, reason: "empty_diff" };
  return { ok: true, hunks, noNewlineAtEof };
}

function splitText(text: string): { lines: string[]; trailingNewline: boolean } {
  if (text === "") return { lines: [], trailingNewline: false };
  const parts = text.replace(/\r\n/g, "\n").split("\n");
  const trailingNewline = parts[parts.length - 1] === "";
  if (trailingNewline) parts.pop();
  return { lines: parts, trailingNewline };
}

/**
 * Strict unified-diff applier. No fuzzy matching and no offset search: a hunk
 * only applies at exactly the line the header names, otherwise nothing is
 * written. All hunks are computed against the original lines in one pass, with
 * a monotonic cursor, so earlier insertions cannot shift later hunk targets.
 */
export function applyUnifiedDiff(
  original: string,
  diff: string,
): ApplyDiffResult {
  const parsed = parseHunks(diff);
  if (!parsed.ok) return { ok: false, reason: parsed.reason };

  const hadCrLf = original.includes("\r\n");
  const source = splitText(original);
  const out: string[] = [];
  let cursor = 0;

  for (const hunk of parsed.hunks) {
    const target = hunk.oldStart === 0 ? 0 : hunk.oldStart - 1;
    if (target < cursor) return { ok: false, reason: "hunks_out_of_order" };
    if (target > source.lines.length) {
      // Hunk starts past EOF: the first line it asks for simply is not there.
      return {
        ok: false,
        reason: "context_mismatch",
        at: Math.min(target + 1, source.lines.length + 1),
      };
    }

    for (let k = cursor; k < target; k += 1) out.push(source.lines[k] ?? "");
    cursor = target;

    for (const diffLine of hunk.lines) {
      if (diffLine.kind === "add") {
        out.push(diffLine.text);
        continue;
      }
      const actual = source.lines[cursor];
      if (actual !== diffLine.text) {
        return { ok: false, reason: "context_mismatch", at: cursor + 1 };
      }
      if (diffLine.kind === "context") out.push(actual);
      cursor += 1;
    }
  }

  for (let k = cursor; k < source.lines.length; k += 1) {
    out.push(source.lines[k] ?? "");
  }

  const addedAny = parsed.hunks.some((hunk) =>
    hunk.lines.some((line) => line.kind === "add"),
  );
  // A brand-new file built only from '+' lines should end with a newline unless
  // the diff explicitly carries the "\ No newline at end of file" marker.
  const trailing = parsed.noNewlineAtEof
    ? false
    : source.trailingNewline || (source.lines.length === 0 && addedAny);

  let text = out.join("\n") + (trailing ? "\n" : "");
  if (hadCrLf) text = text.replace(/\n/g, "\r\n");
  return { ok: true, text, hunks: parsed.hunks.length };
}

/** File must not exist yet, so only `-0,0` hunks made purely of additions are legal. */
function isPureAddition(diff: string): boolean {
  const lines = diff.replace(/\r\n/g, "\n").split("\n");
  let sawHunk = false;
  for (const line of lines) {
    if (line.startsWith("@@")) {
      sawHunk = true;
      if (!/^@@ -0,0 \+\d+(?:,\d+)? @@/.test(line)) return false;
      continue;
    }
    if (
      line === "" ||
      line.startsWith("\\") ||
      line.startsWith("--- ") ||
      line.startsWith("+++ ") ||
      line.startsWith("diff ") ||
      line.startsWith("index ") ||
      line.startsWith("new file mode ")
    ) {
      continue;
    }
    if (line.startsWith("+")) continue;
    return false;
  }
  return sawHunk;
}

const ApplyPatchParams = z.strictObject({
  path: z.string().min(1).max(1024),
  unifiedDiff: z.string().min(1).max(1_000_000),
});

export const applyPatchTool: ToolSpec = {
  name: "apply_patch",
  description:
    "Apply a unified diff to one workspace file; context lines must match exactly or nothing changes.",
  params: ApplyPatchParams,
  write: true,
  category: "file_write",
  run: async (ctx, rawArgs) => {
    const parsed = parseArgs(ApplyPatchParams, rawArgs);
    if (!parsed.ok) return parsed.result;
    if (ctx.signal.aborted) return failure("aborted");

    const resolved = await resolveWorkspacePath(ctx.workspace, parsed.value.path);
    if (!resolved.ok) return failure(resolved.reason);

    let original = "";
    let exists = true;
    try {
      const stat = await fs.stat(resolved.abs);
      if (stat.isDirectory()) return failure("is_directory");
      original = await fs.readFile(resolved.abs, "utf8");
    } catch (error) {
      const code =
        typeof error === "object" && error !== null
          ? (error as NodeJS.ErrnoException).code
          : undefined;
      if (code !== "ENOENT") return failure("read_failed");
      exists = false;
      original = "";
    }

    if (!exists && !isPureAddition(parsed.value.unifiedDiff)) {
      return failure("file_not_found", { applied: false });
    }

    const result = applyUnifiedDiff(original, parsed.value.unifiedDiff);
    if (!result.ok) {
      return failure(
        result.reason,
        result.at === undefined ? { applied: false } : { applied: false, at: result.at },
        `Patch not applied: ${result.reason}${result.at === undefined ? "" : ` at line ${result.at}`}`,
      );
    }

    try {
      const written = await writeTextFile(resolved.abs, result.text);
      return success(
        {
          applied: true,
          resolvedPath: resolved.abs,
          hunks: result.hunks,
          bytes: written.bytes,
          created: written.created,
        },
        `Applied ${result.hunks} hunk(s), ${written.bytes} bytes`,
      );
    } catch {
      return failure("write_failed", { applied: false });
    }
  },
};
