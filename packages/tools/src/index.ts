import type { ToolSpec } from "./types.ts";
import { listDirTool, readFileTool, searchFilesTool } from "./fs.ts";
import { writeFileTool } from "./write.ts";
import { applyPatchTool } from "./patch.ts";
import { runCommandTool } from "./command.ts";
import { webFetchTool } from "./web.ts";
import { generateIllustrationTool } from "./svg.ts";
import { memoryAddTool, skillListTool, skillReadTool } from "./extra.ts";
import { groupPlanTool } from "./plan.ts";
import { mcpCallTool } from "./mcp.ts";

/**
 * The full tool belt, in a stable order so policy matrices and snapshots stay
 * comparable between runs. Each call returns a fresh array the caller may sort
 * or filter without mutating shared state.
 */
export function createToolDefinitions(): ToolSpec[] {
  return [
    readFileTool,
    listDirTool,
    searchFilesTool,
    writeFileTool,
    applyPatchTool,
    runCommandTool,
    webFetchTool,
    generateIllustrationTool,
    memoryAddTool,
    skillReadTool,
    skillListTool,
    groupPlanTool,
    mcpCallTool,
  ];
}

export * from "./types.ts";
export { applyUnifiedDiff } from "./patch.ts";
export type { ApplyDiffResult } from "./patch.ts";
export { createMcpClient } from "./mcp.ts";
export type { McpClient, McpClientOptions } from "./mcp.ts";
export { renderIllustration } from "./svg.ts";
export { isInside, resolveLexical, resolveWorkspacePath } from "./fs.ts";
