import type { Acceptance, PlanStepView } from "@botcrew/protocol";
import type { AcceptanceVerdict, Verifier } from "./store.ts";

/**
 * Acceptance is decided by a program, never by asking the model "did you do it?".
 *
 * This file is deliberately filesystem-free: the engine orchestrates, the server owns IO. The
 * `FileProbe` seam is what keeps orchestration testable and keeps `node:fs` out of it.
 */

export interface FileProbe {
  exists(relPath: string): boolean;
  read(relPath: string): string;
  bytes(relPath: string): number;
}

export function checkAcceptance(
  acceptance: Acceptance[],
  targetPathFor: (target: string) => string | null,
  probe: FileProbe,
): AcceptanceVerdict {
  const unmet: string[] = [];

  for (const a of acceptance) {
    const relPath = targetPathFor(a.target);
    if (relPath === null) {
      unmet.push(`${a.check}:${a.target}:unresolved`);
      continue;
    }

    switch (a.check) {
      case "file_exists": {
        if (!probe.exists(relPath)) unmet.push(`${a.id}:file_missing:${relPath}`);
        break;
      }
      case "min_words": {
        if (!probe.exists(relPath)) {
          unmet.push(`${a.id}:file_missing:${relPath}`);
          break;
        }
        const words = countWords(probe.read(relPath));
        const need = typeof a.value === "number" ? a.value : Number(a.value ?? 0);
        if (words < need) unmet.push(`${a.id}:words ${words}<${need}`);
        break;
      }
      case "text_contains": {
        if (!probe.exists(relPath)) {
          unmet.push(`${a.id}:file_missing:${relPath}`);
          break;
        }
        const needle = String(a.value ?? "");
        // An empty needle means "the file has any content", which is what a review note needs.
        if (needle === "") {
          if (probe.bytes(relPath) === 0) unmet.push(`${a.id}:empty:${relPath}`);
          break;
        }
        if (!probe.read(relPath).includes(needle)) {
          unmet.push(`${a.id}:missing_text:${needle.slice(0, 30)}`);
        }
        break;
      }
      case "task_refs": {
        if (!probe.exists(relPath)) {
          unmet.push(`${a.id}:file_missing:${relPath}`);
          break;
        }
        const problem = checkTaskReferences(probe.read(relPath), a.value);
        if (problem) unmet.push(`${a.id}:${problem}`);
        break;
      }
      case "svg_parses": {
        if (!probe.exists(relPath)) {
          unmet.push(`${a.id}:file_missing:${relPath}`);
          break;
        }
        const text = probe.read(relPath);
        if (!text.includes("<svg") || !text.trimEnd().endsWith("</svg>")) {
          unmet.push(`${a.id}:svg_invalid:${relPath}`);
        }
        break;
      }
      default: {
        unmet.push(`${a.id}:unknown_check`);
      }
    }
  }

  return { ok: unmet.length === 0, unmet };
}

// An empty snapshot is different from a missing contract. Keep each check to
// one feedback entry so the existing eight-entry limit survives a busy week.
function checkTaskReferences(text: string, value: Acceptance["value"]): string | null {
  if (typeof value !== "string") return "缺少任务快照";
  const allowed = new Map<string, string>();
  const required: string[] = [];
  for (const line of value ? value.split("\n") : []) {
    const match = /^(必引|可选)(【(job_[a-f0-9]{16,32})｜[^【】｜\s]+】)$/u.exec(line);
    if (!match) return "任务快照格式错误";
    const [, rule, marker, id] = match;
    allowed.set(id!, marker!);
    if (rule === "必引") required.push(marker!);
  }
  const mentioned = new Set<string>();
  const errors = new Set<string>();
  for (const match of text.matchAll(/job_[a-z0-9_-]+/gi)) {
    const id = match[0];
    const marker = allowed.get(id);
    if (!marker) errors.add("删除快照外编号 " + id.slice(0, 40));
    else {
      mentioned.add(marker);
      if (!text.startsWith(marker, match.index! - 1)) errors.add("请改为 " + marker);
    }
  }
  for (const marker of required) if (!mentioned.has(marker)) errors.add("请补充 " + marker);
  if (!allowed.size && !text.includes("资料不足")) errors.add("没有项目记录，请写明「资料不足」");
  if (allowed.size && !required.length && !mentioned.size) errors.add("请原样引用至少一条任务标记");
  return errors.size ? [...errors].slice(0, 12).join("；") : null;
}

/** Counts CJK characters one-for-one and whitespace-run latin words. Good enough to gate a draft. */
export function countWords(text: string): number {
  const cjk = (text.match(/[\u4e00-\u9fa5]/g) ?? []).length;
  const latin = (text.replace(/[\u4e00-\u9fa5]/g, " ").match(/[A-Za-z0-9][A-Za-z0-9'-]*/g) ?? [])
    .length;
  return cjk + latin;
}

/** Used by tests and by the server's verifier; kept here so the resolution rule has one home. */
export function resolveTarget(
  step: PlanStepView,
  target: string,
): { ok: true; relPath: string } | { ok: false } {
  const byId = new Map(step.deliverables.map((d) => [d.id, d.path]));
  const byPath = new Map(step.deliverables.map((d) => [d.path.toLowerCase(), d.path]));

  const fromId = byId.get(target);
  if (fromId !== undefined) return { ok: true, relPath: fromId };
  const fromPath = byPath.get(target.toLowerCase());
  if (fromPath !== undefined) return { ok: true, relPath: fromPath };

  // A path-looking target is acceptable only when it stays workspace-relative.
  const normalised = target.replace(/\\/g, "/");
  if (normalised.startsWith("/") || /^[a-zA-Z]:/.test(normalised)) return { ok: false };
  if (normalised.split("/").includes("..")) return { ok: false };
  return { ok: true, relPath: normalised };
}

export type { Verifier };
