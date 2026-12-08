import { readFileSync, statSync } from "node:fs";
import { isAbsolute, join, normalize, relative } from "node:path";
import type { PlanStepView } from "@botcrew/protocol";
import { checkAcceptance, resolveTarget, type AcceptanceVerdict, type Verifier } from "@botcrew/orchestration";

/**
 * The filesystem-backed verifier lives here, not in the orchestration package: the engine
 * decides *when* to verify, the server decides *how* to read a file. Path escapes are refused
 * rather than clamped — silently rewriting a plan's path would hide a bad plan.
 */
export function createWorkspaceVerifier(workspace: string): Verifier {
  const abs = (relPath: string): string => normalize(join(workspace, relPath));

  return {
    async verify(step: PlanStepView): Promise<AcceptanceVerdict> {
      return checkAcceptance(
        step.acceptance,
        (target) => {
          const resolved = resolveTarget(step, target);
          if (!resolved.ok) return null;
          const rel = relative(workspace, abs(resolved.relPath));
          if (rel.startsWith("..") || isAbsolute(rel)) return null;
          return resolved.relPath;
        },
        {
          exists(relPath) {
            try {
              return statSync(abs(relPath)).isFile();
            } catch {
              return false;
            }
          },
          read(relPath) {
            try {
              return readFileSync(abs(relPath), "utf8");
            } catch {
              return "";
            }
          },
          bytes(relPath) {
            try {
              return statSync(abs(relPath)).size;
            } catch {
              return 0;
            }
          },
        },
      );
    },
  };
}
