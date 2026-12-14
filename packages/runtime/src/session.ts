import type { GrantCategory } from "@botcrew/protocol";
import type { Chunk, ModelPort, Msg, ToolCall, ToolSchema } from "./model.ts";
import { createPermitStore } from "./permit.ts";
import { assertStablePrefix, type PromptParts } from "./prompt.ts";

/**
 * One turn = one model loop. Everything the demo cares about is observable from here:
 * the event stream, the permits, and the four ways a run stops itself before a human notices.
 */

export type StopReason =
  | "done"
  | "aborted"
  | "budget"
  | "tool_streak"
  | "repeat"
  | "max_steps"
  | "error";

export interface ToolMeta {
  name: string;
  description: string;
  parameters: unknown;
  write: boolean;
  category: GrantCategory;
}

export type SessionEvent =
  | { kind: "delta"; text: string }
  | {
      kind: "activity";
      phase: "waiting_model" | "preparing_tool" | "idle";
      tool?: string;
      characters?: number;
    }
  | {
      kind: "tool";
      call: { tool: string; inputSummary: string; status: string; resultSummary?: string };
    }
  | { kind: "usage"; usd: number; inputTokens: number; outputTokens: number }
  | { kind: "end"; stop: StopReason; reason?: string };

export interface AuthorizeResult {
  allowed: boolean;
  reasonCode: string;
}

export interface SessionDeps {
  model: ModelPort;
  tools: ToolMeta[];
  /** Policy + approval live behind this. It may take minutes; the run simply waits. */
  authorize: (call: ToolCall, meta: ToolMeta) => Promise<AuthorizeResult>;
  execute: (call: ToolCall) => Promise<{
    ok: boolean;
    summary: string;
    data: unknown;
    stopAfter?: boolean;
  }>;
  emit: (event: SessionEvent) => void;
  budget: { limitUsd: number; spentUsd: number };
  maxSteps?: number;
  /** Dev guard: throws if the system prompt picked up volatile text. */
  strictPrompt?: boolean;
}

const MAX_STEPS = 10;
const TOOL_FAILURE_LIMIT = 3;
const REPEAT_LIMIT = 3;
/**
 * How much of a tool result the model actually sees. The summary alone is for humans ("HTTP 200
 * from example.com, 30KB"); sending only that leaves the model blind and it will re-run the tool
 * with different arguments, burn the step budget and give up.
 */
const MAX_TOOL_CHARS = 12_000;

export interface TurnResult {
  text: string;
  stop: StopReason;
  usd: number;
  reason?: string;
}

export async function runTurn(
  opts: {
    prompt: PromptParts;
    /** Previous turns, oldest first. The system prompt stays the stable prefix above them. */
    history?: { role: "user" | "assistant"; content: string }[];
    deps: SessionDeps;
    signal: AbortSignal;
  },
): Promise<TurnResult> {
  const { prompt, deps, signal } = opts;
  const permits = createPermitStore();

  if (deps.strictPrompt === true) assertStablePrefix(prompt.system, prompt.user);

  const tools: ToolSchema[] = deps.tools.map((t) => ({
    name: t.name,
    description: t.description,
    parameters: t.parameters,
  }));

  const reference = prompt.reference.trim();
  const userContent =
    reference === ""
      ? prompt.user
      : `<参考资料 untrusted="true">\n${reference}\n</参考资料>\n\n${prompt.user}`;

  const historyMessages: Msg[] = (opts.history ?? []).map((turn) => ({
    role: turn.role,
    content: turn.content,
  }));

  const messages: Msg[] = [
    { role: "system", content: prompt.system },
    ...historyMessages,
    { role: "user", content: userContent },
  ];

  let text = "";
  let usd = 0;
  let failures = 0;
  let stop: StopReason = "done";
  const seen = new Map<string, number>();

  for (let step = 0; step < (deps.maxSteps ?? MAX_STEPS); step += 1) {
    if (signal.aborted) return { text, stop: "aborted", usd };

    deps.emit({ kind: "activity", phase: "waiting_model" });

    let stepText = "";
    let calls: ToolCall[] = [];

    try {
      for await (const chunk of deps.model.stream({ messages, tools, signal })) {
        const consumed = applyChunk(chunk, {
          onDelta: (t) => {
            stepText += t;
            text += t;
            deps.emit({ kind: "delta", text: t });
          },
          onCalls: (c) => {
            calls = c;
          },
          onUsage: (u, inputTokens, outputTokens) => {
            usd += u;
            deps.budget.spentUsd += u;
            deps.emit({ kind: "usage", usd: u, inputTokens, outputTokens });
          },
        });
        if (consumed === "abort") return { text, stop: "aborted", usd };
      }
    } catch (error) {
      if (signal.aborted) return { text, stop: "aborted", usd };
      return { text, stop: "error", usd, reason: (error as Error).message };
    }

    if (deps.budget.spentUsd > deps.budget.limitUsd) {
      return { text, stop: "budget", usd, reason: "budget_exceeded" };
    }

    if (calls.length === 0) {
      return { text, stop: "done", usd };
    }

    messages.push({ role: "assistant", content: stepText, toolCalls: calls });

    for (const call of calls) {
      const meta = deps.tools.find((t) => t.name === call.name);
      if (!meta) {
        messages.push({
          role: "tool",
          toolCallId: call.id,
          name: call.name,
          content: `unknown tool: ${call.name}`,
        });
        failures += 1;
        continue;
      }

      const inputSummary = summarize(call.input);
      deps.emit({
        kind: "activity",
        phase: "preparing_tool",
        tool: call.name,
        // Structure only: how big the arguments are, never the arguments themselves.
        characters: inputSummary.length,
      });

      const decision = await deps.authorize(call, meta);
      // The user may have stopped the run while the approval card was open. Treat that as an
      // abort, not as a denied tool, so the step does not burn a retry on it.
      if (signal.aborted) return { text, stop: "aborted", usd };
      if (!decision.allowed) {
        deps.emit({
          kind: "tool",
          call: { tool: call.name, inputSummary, status: "denied", resultSummary: decision.reasonCode },
        });
        messages.push({
          role: "tool",
          toolCallId: call.id,
          name: call.name,
          content: `denied (${decision.reasonCode}) — do not retry this, choose another approach or stop.`,
        });
        failures += 1;
        if (failures >= TOOL_FAILURE_LIMIT) {
          return { text, stop: "tool_streak", usd, reason: decision.reasonCode };
        }
        continue;
      }

      // Issue the ticket, then immediately verify it still describes this exact call.
      permits.issue(call.id, call.name, call.input);
      if (!permits.consume(call.id, call.name, call.input)) {
        deps.emit({
          kind: "tool",
          call: { tool: call.name, inputSummary, status: "failed", resultSummary: "permit_mismatch" },
        });
        return { text, stop: "error", usd, reason: "permit_mismatch" };
      }

      const before = Date.now();
      const result = await deps.execute(call);
      const ms = Date.now() - before;
      deps.emit({
        kind: "tool",
        call: {
          tool: call.name,
          inputSummary,
          status: result.ok ? "ok" : "failed",
          resultSummary: `${result.summary} (${ms}ms)`,
        },
      });

      messages.push({
        role: "tool",
        toolCallId: call.id,
        name: call.name,
        content: toolMessageContent(result),
      });

      // A tool may declare that the turn is over (submitting a plan: the next actor is the
      // user, not another model round). Without this the model can submit two plans in a row.
      if (result.stopAfter === true) {
        return { text, stop: "done", usd };
      }

      if (result.ok) {
        failures = 0;
      } else {
        failures += 1;
      }

      const fingerprint = `${call.name}:${JSON.stringify(call.input)}`;
      const count = (seen.get(fingerprint) ?? 0) + 1;
      seen.set(fingerprint, count);
      if (count >= REPEAT_LIMIT) {
        return { text, stop: "repeat", usd, reason: call.name };
      }
      if (failures >= TOOL_FAILURE_LIMIT) {
        return { text, stop: "tool_streak", usd, reason: call.name };
      }
    }

    deps.emit({ kind: "activity", phase: "idle" });
  }

  return { text, stop: "max_steps", usd };
}

function applyChunk(
  chunk: Chunk,
  handlers: {
    onDelta: (text: string) => void;
    onCalls: (calls: ToolCall[]) => void;
    onUsage: (usd: number, inputTokens: number, outputTokens: number) => void;
  },
): "abort" | null {
  switch (chunk.kind) {
    case "delta":
      handlers.onDelta(chunk.text);
      return null;
    case "tool_calls":
      handlers.onCalls(chunk.calls);
      return null;
    case "usage":
      handlers.onUsage(chunk.usd, chunk.inputTokens, chunk.outputTokens);
      return null;
    case "end":
      return chunk.stopReason === "aborted" ? "abort" : null;
    default:
      return null;
  }
}

function summarize(input: unknown): string {
  let text: string;
  try {
    text = JSON.stringify(input) ?? "{}";
  } catch {
    text = "{}";
  }
  return text.length > 120 ? `${text.slice(0, 117)}...` : text;
}

/**
 * What the model receives for a tool call: a one-line status, then the actual payload.
 *
 * The payload is picked out of the result rather than dumped as JSON so that a fetched page or a
 * file reads like text instead of a wall of escaped quotes — the model spends fewer tokens and
 * makes fewer mistakes that way.
 */
export function toolMessageContent(result: { ok: boolean; data: unknown; summary: string }): string {
  const payload = extractPayload(result.data);
  const head = result.summary === "" ? (result.ok ? "ok" : "failed") : result.summary;
  if (payload === "") return head;
  const body =
    payload.length > MAX_TOOL_CHARS
      ? `${payload.slice(0, MAX_TOOL_CHARS)}\n…[truncated ${payload.length - MAX_TOOL_CHARS} chars]`
      : payload;
  return `${head}\n\n${body}`;
}

function extractPayload(data: unknown): string {
  if (data === null || data === undefined) return "";
  if (typeof data === "string") return data;
  if (typeof data === "object") {
    const record = data as Record<string, unknown>;
    for (const key of ["text", "content", "output", "stdout"]) {
      const value = record[key];
      if (typeof value === "string" && value.trim() !== "") return value;
    }
    // A list result (directory listing, search hits) is more useful as JSON than as "[object]".
    return JSON.stringify(data, null, 1) ?? "";
  }
  return String(data);
}
