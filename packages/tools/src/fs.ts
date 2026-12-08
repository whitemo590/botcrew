import { promises as fs } from "node:fs";
import * as path from "node:path";
import { z } from "zod";
import type { ToolSpec } from "./types.ts";
import { failure, parseArgs, success } from "./types.ts";

/** Noise that is never worth reading, listing or searching in a demo workspace. */
export const SKIPPED_DIRS: ReadonlySet<string> = new Set([
  ".git",
  "node_modules",
  "out",
  "dist",
]);

/**
 * Containment is decided with path.relative: a string prefix check would accept
 * `C:\ws-evil` as a child of `C:\ws`, and `..\ws\file` after separator games.
 */
export function isInside(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  if (rel === "") return true;
  if (path.isAbsolute(rel)) return false;
  return rel !== ".." && !rel.startsWith(`..${path.sep}`);
}

/** Lexical guard only. Use resolveWorkspacePath when a real file may be touched. */
export function resolveLexical(
  workspace: string,
  input: string,
): { ok: true; abs: string } | { ok: false; reason: string } {
  const root = path.resolve(workspace);
  const abs = path.resolve(root, input);
  if (!isInside(root, abs)) {
    return { ok: false, reason: "path_outside_workspace" };
  }
  return { ok: true, abs };
}

/** realpath returns `\\?\` names on Windows; strip them so relative() stays sane. */
function normalizeRealPath(value: string): string {
  if (value.startsWith("\\\\?\\UNC\\")) return `\\\\${value.slice(8)}`;
  if (value.startsWith("\\\\?\\")) return value.slice(4);
  return value;
}

/**
 * Resolve to the first existing ancestor and realpath that, so a target that
 * does not exist yet is still checked through its (possibly symlinked) parent.
 */
async function realpathNearest(target: string): Promise<string> {
  let current = target;
  const tail: string[] = [];
  for (let i = 0; i < 64; i += 1) {
    try {
      const real = normalizeRealPath(await fs.realpath(current));
      return tail.length > 0 ? path.join(real, ...tail) : real;
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return target;
      tail.unshift(path.basename(current));
      current = parent;
    }
  }
  return target;
}

/**
 * Lexical check plus a realpath check. A symlink or directory junction inside
 * the workspace can point anywhere; the string guard alone cannot see that.
 */
export async function resolveWorkspacePath(
  workspace: string,
  input: string,
): Promise<{ ok: true; abs: string } | { ok: false; reason: string }> {
  const lexical = resolveLexical(workspace, input);
  if (!lexical.ok) return lexical;
  const rootReal = await realpathNearest(path.resolve(workspace));
  const targetReal = await realpathNearest(lexical.abs);
  if (!isInside(rootReal, targetReal)) {
    return { ok: false, reason: "path_outside_workspace" };
  }
  return { ok: true, abs: lexical.abs };
}

/** Workspace-relative, forward-slash path for audit output and search hits. */
export function toWorkspacePath(root: string, abs: string): string {
  const rel = path.relative(path.resolve(root), abs);
  return rel === "" ? "." : rel.split(path.sep).join("/");
}

function isBinary(buf: Uint8Array): boolean {
  const probe = buf.subarray(0, Math.min(buf.byteLength, 8192));
  return probe.indexOf(0) !== -1;
}

/** A cut through a multi-byte character leaves U+FFFD at the cut edge only. */
function trimReplacement(text: string, edge: "start" | "end"): string {
  return edge === "start"
    ? text.replace(/^\uFFFD+/, "")
    : text.replace(/\uFFFD+$/, "");
}

const READ_INLINE_LIMIT = 64 * 1024;
const READ_EDGE_BYTES = 16 * 1024;

const ReadFileParams = z.strictObject({
  path: z.string().min(1).max(1024),
});

export const readFileTool: ToolSpec = {
  name: "read_file",
  description:
    "Read a UTF-8 text file inside the workspace; files over 64KB return only head and tail.",
  params: ReadFileParams,
  write: false,
  category: "file_read",
  run: async (ctx, rawArgs) => {
    const parsed = parseArgs(ReadFileParams, rawArgs);
    if (!parsed.ok) return parsed.result;
    if (ctx.signal.aborted) return failure("aborted");

    const resolved = await resolveWorkspacePath(ctx.workspace, parsed.value.path);
    if (!resolved.ok) return failure(resolved.reason);

    let stat;
    try {
      stat = await fs.stat(resolved.abs);
    } catch {
      return failure("not_found", {}, `Not found: ${parsed.value.path}`);
    }
    if (stat.isDirectory()) return failure("is_directory");
    if (!stat.isFile()) return failure("not_a_file");

    try {
      if (stat.size <= READ_INLINE_LIMIT) {
        const buf = await fs.readFile(resolved.abs);
        if (isBinary(buf)) return failure("binary_file");
        return success(
          {
            resolvedPath: resolved.abs,
            bytes: buf.byteLength,
            text: buf.toString("utf8"),
            truncated: false,
          },
          `Read ${buf.byteLength} bytes`,
        );
      }

      // Large file: never load it whole, just the two edges the model can use.
      const handle = await fs.open(resolved.abs, "r");
      try {
        const headBuf = Buffer.alloc(READ_EDGE_BYTES);
        const tailBuf = Buffer.alloc(READ_EDGE_BYTES);
        const headRead = await handle.read(headBuf, 0, READ_EDGE_BYTES, 0);
        const tailRead = await handle.read(
          tailBuf,
          0,
          READ_EDGE_BYTES,
          stat.size - READ_EDGE_BYTES,
        );
        const headBytes = headBuf.subarray(0, headRead.bytesRead);
        const tailBytes = tailBuf.subarray(0, tailRead.bytesRead);
        if (isBinary(headBytes)) return failure("binary_file");

        const head = trimReplacement(headBytes.toString("utf8"), "end");
        const tail = trimReplacement(tailBytes.toString("utf8"), "start");
        const omitted =
          stat.size - headBytes.byteLength - tailBytes.byteLength;
        const text = `${head}\n\n… [truncated: ${omitted} bytes omitted] …\n\n${tail}`;
        return success(
          {
            resolvedPath: resolved.abs,
            bytes: stat.size,
            text,
            truncated: true,
            headBytes: headBytes.byteLength,
            tailBytes: tailBytes.byteLength,
            omittedBytes: omitted,
          },
          `Read head and tail of ${stat.size} bytes (${omitted} bytes omitted)`,
        );
      } finally {
        await handle.close();
      }
    } catch {
      return failure("read_failed");
    }
  },
};

const LIST_ENTRY_LIMIT = 1000;

interface DirEntry {
  name: string;
  kind: "file" | "dir" | "symlink" | "other";
  size: number;
}

const ListDirParams = z.strictObject({
  path: z.string().min(1).max(1024).default("."),
  depth: z.number().int().min(0).max(2).default(1),
});

function byName(a: { name: string }, b: { name: string }): number {
  if (a.name < b.name) return -1;
  if (a.name > b.name) return 1;
  return 0;
}

export const listDirTool: ToolSpec = {
  name: "list_dir",
  description:
    "List workspace entries up to depth 2, skipping .git, node_modules, out and dist.",
  params: ListDirParams,
  write: false,
  category: "file_read",
  run: async (ctx, rawArgs) => {
    const parsed = parseArgs(ListDirParams, rawArgs);
    if (!parsed.ok) return parsed.result;
    if (ctx.signal.aborted) return failure("aborted");

    const resolved = await resolveWorkspacePath(ctx.workspace, parsed.value.path);
    if (!resolved.ok) return failure(resolved.reason);

    let rootStat;
    try {
      rootStat = await fs.stat(resolved.abs);
    } catch {
      return failure("not_found", {}, `Not found: ${parsed.value.path}`);
    }
    if (!rootStat.isDirectory()) return failure("not_a_directory");

    const entries: DirEntry[] = [];
    let truncated = false;

    const walk = async (
      dirAbs: string,
      rel: string,
      level: number,
    ): Promise<void> => {
      if (level > parsed.value.depth || truncated) return;
      let dirents;
      try {
        dirents = await fs.readdir(dirAbs, { withFileTypes: true });
      } catch {
        return;
      }
      dirents.sort(byName);
      for (const dirent of dirents) {
        if (entries.length >= LIST_ENTRY_LIMIT) {
          truncated = true;
          return;
        }
        const childAbs = path.join(dirAbs, dirent.name);
        const childRel = rel === "" ? dirent.name : `${rel}/${dirent.name}`;
        if (dirent.isDirectory()) {
          if (SKIPPED_DIRS.has(dirent.name)) continue;
          entries.push({ name: childRel, kind: "dir", size: 0 });
          await walk(childAbs, childRel, level + 1);
          continue;
        }
        if (dirent.isSymbolicLink()) {
          // Reported but not followed: following could leave the workspace and loop.
          entries.push({ name: childRel, kind: "symlink", size: 0 });
          continue;
        }
        if (dirent.isFile()) {
          let size = 0;
          try {
            size = (await fs.stat(childAbs)).size;
          } catch {
            size = 0;
          }
          entries.push({ name: childRel, kind: "file", size });
          continue;
        }
        entries.push({ name: childRel, kind: "other", size: 0 });
      }
    };

    await walk(resolved.abs, "", 1);
    return success(
      { entries, truncated },
      `Listed ${entries.length} entries under ${parsed.value.path}`,
    );
  },
};

const SEARCH_FILE_LIMIT = 1024 * 1024;
const SEARCH_HIT_LIMIT = 100;
const SEARCH_LINE_LIMIT = 300;

const SearchFilesParams = z.strictObject({
  root: z.string().min(1).max(1024),
  query: z.string().min(1).max(200),
  glob: z.string().min(1).max(200).optional(),
});

interface CompiledGlob {
  regex: RegExp;
  /** A bare "*.ts" should match at any depth, not only at the root. */
  baseNameOnly: boolean;
}

function compileGlob(pattern: string): CompiledGlob {
  let regex = "";
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i] ?? "";
    if (ch === "*") {
      if (pattern[i + 1] === "*") {
        if (pattern[i + 2] === "/") {
          regex += "(?:[^/]+/)*";
          i += 2;
        } else {
          regex += ".*";
          i += 1;
        }
      } else {
        regex += "[^/]*";
      }
    } else if (ch === "?") {
      regex += "[^/]";
    } else {
      regex += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }
  return {
    regex: new RegExp(`^${regex}$`),
    baseNameOnly: !pattern.includes("/"),
  };
}

export const searchFilesTool: ToolSpec = {
  name: "search_files",
  description:
    "Recursively search workspace text files for a substring, optionally filtered by glob.",
  params: SearchFilesParams,
  write: false,
  category: "file_read",
  run: async (ctx, rawArgs) => {
    const parsed = parseArgs(SearchFilesParams, rawArgs);
    if (!parsed.ok) return parsed.result;
    if (ctx.signal.aborted) return failure("aborted");

    const resolved = await resolveWorkspacePath(ctx.workspace, parsed.value.root);
    if (!resolved.ok) return failure(resolved.reason);

    let rootStat;
    try {
      rootStat = await fs.stat(resolved.abs);
    } catch {
      return failure("not_found", {}, `Not found: ${parsed.value.root}`);
    }
    if (!rootStat.isDirectory()) return failure("not_a_directory");

    const queryLower = parsed.value.query.toLowerCase();
    const matcher =
      parsed.value.glob === undefined ? null : compileGlob(parsed.value.glob);
    const hits: { path: string; line: number; text: string }[] = [];
    let truncated = false;
    let filesScanned = 0;
    let aborted = false;

    const matches = (relPath: string): boolean => {
      if (matcher === null) return true;
      const subject = matcher.baseNameOnly
        ? path.posix.basename(relPath)
        : relPath;
      return matcher.regex.test(subject);
    };

    const visit = async (dirAbs: string, rel: string): Promise<void> => {
      if (truncated || aborted) return;
      if (ctx.signal.aborted) {
        aborted = true;
        return;
      }
      let dirents;
      try {
        dirents = await fs.readdir(dirAbs, { withFileTypes: true });
      } catch {
        return;
      }
      dirents.sort(byName);
      for (const dirent of dirents) {
        if (truncated || aborted) return;
        if (ctx.signal.aborted) {
          aborted = true;
          return;
        }
        const childAbs = path.join(dirAbs, dirent.name);
        const childRel = rel === "" ? dirent.name : `${rel}/${dirent.name}`;
        if (dirent.isDirectory()) {
          if (SKIPPED_DIRS.has(dirent.name)) continue;
          await visit(childAbs, childRel);
          continue;
        }
        // Symlinks are skipped: search must not read through them to outside the workspace.
        if (!dirent.isFile()) continue;
        if (!matches(childRel)) continue;

        let stat;
        try {
          stat = await fs.stat(childAbs);
        } catch {
          continue;
        }
        if (stat.size > SEARCH_FILE_LIMIT) {
          filesScanned += 1;
          continue;
        }

        let buf;
        try {
          buf = await fs.readFile(childAbs);
        } catch {
          continue;
        }
        filesScanned += 1;
        if (isBinary(buf)) continue;

        const lines = buf.toString("utf8").split(/\r?\n/);
        for (let n = 0; n < lines.length; n += 1) {
          const line = lines[n] ?? "";
          if (!line.toLowerCase().includes(queryLower)) continue;
          if (hits.length >= SEARCH_HIT_LIMIT) {
            truncated = true;
            return;
          }
          hits.push({
            path: toWorkspacePath(ctx.workspace, childAbs),
            line: n + 1,
            text: line.trim().slice(0, SEARCH_LINE_LIMIT),
          });
        }
      }
    };

    await visit(resolved.abs, "");
    if (aborted) return failure("aborted");

    return success(
      { hits, truncated, filesScanned },
      `Found ${hits.length} hit(s) in ${filesScanned} file(s)${truncated ? ", truncated" : ""}`,
    );
  },
};
