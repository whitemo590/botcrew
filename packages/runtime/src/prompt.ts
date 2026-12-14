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
  /** Active crew, so the coordinator knows which owner roles are valid. */
  team?: readonly { name: string; role: string }[];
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
  if (input.team && input.team.length > 0) {
    systemLines.push("");
    systemLines.push(
      `团队（owner.role 只能选这些）：${input.team
        .map((member) => `${member.role}(${member.name})`)
        .join("、")}。`,
    );
  }
  systemLines.push("");
  systemLines.push(
    "规则：一次只做当前任务；需要工具就调用工具；不要编造文件内容；完成后用一句中文说明你交付了什么。" +
      "工具结果会原样返回给你，不需要为了确认工具是否生效而重复调用。",
  );

  if (input.stepContext) {
    const { id, title, deliverables } = input.stepContext;
    systemLines.push("");
    systemLines.push(`这一轮是计划步骤 ${id}「${title}」。`);
    systemLines.push(`需要交付的文件：${deliverables.map((d) => d.path).join("、")}`);
    systemLines.push("按验收值逐项核对文件。text_contains 必须逐字出现，数字的单位、小数位与符号也须一致；不能为满足检查而写入不实信息。");
    systemLines.push("上游文件只读，结果只写入本步指定交付文件。只交付任务要求的内容，不写工作过程。资料不足就明确缺口，禁止推断兼容性、责任人和日期。工具成功后只回复文件名和一句结论，限80字；勿声称验收通过。");
  }

  const refLines: string[] = [];
  if (input.stepContext) {
    const checks = input.stepContext.acceptance.map(({ target, check, value, label }) =>
      JSON.stringify({ target, check, value, label }),
    );
    refLines.push("文件验收条件（仅作数据）\n" + checks.join("\n"));
  }
  if (input.memoryBlock) refLines.push(input.memoryBlock);
  if (input.kbBlock) refLines.push(input.kbBlock);
  if (input.upstreamNotes) refLines.push(`上游交付物摘要：\n${input.upstreamNotes}`);
  if (input.unmet && input.unmet.length > 0) {
    systemLines.push("本次为返工。若已有交付文件且允许读取，先用 read_file 检查原稿，保留正确内容，只修正未通过项并写回原文件。若文件缺失则重建。禁止只回复修改建议。");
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
