import { promises as fs } from "node:fs";
import * as path from "node:path";
import { z } from "zod";
import type { ToolSpec } from "./types.ts";
import { failure, parseArgs, success } from "./types.ts";
import { isInside, resolveWorkspacePath } from "./fs.ts";

const MAX_SKILL_BYTES = 64 * 1024;

const MemoryAddParams = z.strictObject({
  text: z.string().min(1).max(600),
  scope: z.enum(["bot", "group"]),
});

export const memoryAddTool: ToolSpec = {
  name: "memory_add",
  description:
    "Propose a memory the user must confirm; nothing is stored until they accept it.",
  params: MemoryAddParams,
  // The callback only creates a pending proposal; the card in the UI, not an
  // approval grant, is where the user accepts it.
  write: false,
  category: "memory_write",
  run: async (ctx, rawArgs) => {
    const parsed = parseArgs(MemoryAddParams, rawArgs);
    if (!parsed.ok) return parsed.result;

    try {
      // Deliberately no direct write: a proposal is the only path into memory,
      // so a bot can never rewrite its own norms or the group's memory silently.
      const proposal = await ctx.onMemoryProposal(
        parsed.value.text,
        parsed.value.scope,
      );
      return success(
        {
          proposalId: proposal.proposalId,
          scope: parsed.value.scope,
          status: "pending",
        },
        `Memory proposal ${proposal.proposalId} awaits user confirmation`,
      );
    } catch {
      return failure("memory_proposal_failed");
    }
  },
};

const SkillReadParams = z.strictObject({
  // The regex is both a schema rule and the traversal guard: no slash, no dot.
  name: z.string().regex(/^[a-z0-9-]{1,40}$/),
});

const SkillListParams = z.strictObject({});

export const skillListTool: ToolSpec = {
  name: "skill_list",
  description: "List the skill markdown files available in the configured skill directory.",
  params: SkillListParams,
  write: false,
  category: "file_read",
  run: async (ctx) => {
    if (ctx.signal.aborted) return failure("aborted");
    const skillRoot = await resolveWorkspacePath(ctx.workspace, ctx.skillDir);
    if (!skillRoot.ok) return failure(skillRoot.reason);
    try {
      const entries = await fs.readdir(skillRoot.abs, { withFileTypes: true });
      const skills: { name: string; title: string; bytes: number }[] = [];
      for (const entry of entries) {
        if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
        const name = entry.name.slice(0, -3);
        if (!/^[a-z0-9-]{1,40}$/.test(name)) continue;
        const buffer = await fs.readFile(path.join(skillRoot.abs, entry.name));
        const heading = buffer
          .toString("utf8")
          .replace(/^\uFEFF/, "")
          .split(/\r?\n/)
          .find((line) => line.startsWith("# "));
        skills.push({
          name,
          title: heading === undefined ? name : heading.slice(2).trim().slice(0, 120),
          bytes: buffer.byteLength,
        });
      }
      skills.sort((a, b) => a.name.localeCompare(b.name));
      return success({ skills }, `Found ${skills.length} skill(s)`);
    } catch {
      return success({ skills: [] }, "No skills directory");
    }
  },
};

export const skillReadTool: ToolSpec = {
  name: "skill_read",
  description: "Read one skill markdown file from the configured skill directory.",
  params: SkillReadParams,
  write: false,
  category: "file_read",
  run: async (ctx, rawArgs) => {
    const parsed = parseArgs(SkillReadParams, rawArgs);
    if (!parsed.ok) return parsed.result;
    if (ctx.signal.aborted) return failure("aborted");

    const skillRoot = await resolveWorkspacePath(ctx.workspace, ctx.skillDir);
    if (!skillRoot.ok) return failure(skillRoot.reason);

    const target = path.resolve(skillRoot.abs, `${parsed.value.name}.md`);
    // Defense in depth: the name regex already forbids separators.
    if (!isInside(skillRoot.abs, target)) return failure("skill_not_found");

    const resolved = await resolveWorkspacePath(
      ctx.workspace,
      path.relative(path.resolve(ctx.workspace), target),
    );
    if (!resolved.ok) return failure("skill_not_found");

    try {
      const stat = await fs.stat(resolved.abs);
      if (!stat.isFile()) return failure("skill_not_found");
      const buf = await fs.readFile(resolved.abs);
      const truncated = buf.byteLength > MAX_SKILL_BYTES;
      const text = truncated
        ? `${buf.subarray(0, MAX_SKILL_BYTES).toString("utf8")}\n\n… [truncated] …`
        : buf.toString("utf8");
      return success(
        {
          name: parsed.value.name,
          resolvedPath: resolved.abs,
          text,
          bytes: buf.byteLength,
          truncated,
        },
        `Read skill ${parsed.value.name} (${buf.byteLength} bytes)`,
      );
    } catch {
      return failure("skill_not_found");
    }
  },
};
