import type { Bot, PlanStepView } from "@botcrew/protocol";

/**
 * Prompt layering. The rule that buys both safety and money:
 *
 *   [system]   program-authored text only   → stable prefix, cacheable, cannot be spoofed
 *   [ref]      memory / kb / upstream files → reference messages, clearly labelled as data
 *   [tail]     this step's runtime state    → last, so the prefix above stays cacheable
 *
 * Anything volatile that leaks into the system block silently destroys the cache and, worse,
 * makes user text look like instructions.
 */

export interface PromptParts {
  system: string;
  reference: string;
  user: string;
}

export interface BuildPromptInput {
  bot: Bot;
  toolCatalog: string;
  task: string;
  stepContext?: Pick<PlanStepView, "id" | "title" | "deliverables" | "acceptance"> | undefined;
  memoryBlock?: string;
  kbBlock?: string;
  upstreamNotes?: string;
  unmet?: string[];
}

export function buildPrompt(input: BuildPromptInput): PromptParts {
  const systemLines: string[] = [];
  systemLines.push(`你是 ${input.bot.name}，角色是 ${input.bot.role}。`);
  if (input.bot.norms.trim() !== "") systemLines.push(input.bot.norms.trim());
  systemLines.push("");
  systemLines.push("可用工具：");
  systemLines.push(input.toolCatalog);
  systemLines.push("");
  systemLines.push(
    "规则：一次只做当前任务；需要工具就调用工具；不要编造文件内容；完成后用一句中文说明你交付了什么。" +
      "工具结果会原样返回给你，不需要为了确认工具是否生效而重复调用。",
  );

  if (input.stepContext) {
    const { id, title, deliverables, acceptance } = input.stepContext;
    systemLines.push("");
    systemLines.push(`这一轮是计划步骤 ${id}「${title}」。`);
    systemLines.push(`需要交付的文件：${deliverables.map((d) => d.path).join("、")}`);
    systemLines.push(`验收项：${acceptance.map((a) => `${a.check}:${a.target}`).join("、")}`);
  }

  const refLines: string[] = [];
  if (input.memoryBlock) refLines.push(input.memoryBlock);
  if (input.kbBlock) refLines.push(input.kbBlock);
  if (input.upstreamNotes) refLines.push(`上游交付物摘要：\n${input.upstreamNotes}`);
  if (input.unmet && input.unmet.length > 0) {
    refLines.push(`上一次没通过的验收项，请重点处理：\n${input.unmet.map((u) => `- ${u}`).join("\n")}`);
  }

  return {
    system: systemLines.join("\n"),
    reference: refLines.join("\n\n"),
    user: input.task,
  };
}

const VOLATILE_PATTERNS: { name: string; re: RegExp }[] = [
  { name: "timestamp", re: /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/ },
  { name: "uuid", re: /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}/i },
  { name: "long_hex_id", re: /\b[0-9a-f]{20,}\b/ },
];

/**
 * A guard, not a lint rule: it runs in dev and in tests, so "the system prompt got a timestamp
 * injected somewhere" fails loudly instead of quietly costing money forever.
 */
export function assertStablePrefix(system: string, userText: string): void {
  for (const { name, re } of VOLATILE_PATTERNS) {
    if (re.test(system)) throw new Error(`prompt.unstable_system:${name}`);
  }
  const trimmed = userText.trim();
  if (trimmed.length >= 8 && system.includes(trimmed)) {
    throw new Error("prompt.user_text_in_system");
  }
}
