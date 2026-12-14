import type { GrantCategory } from "@botcrew/protocol";

/**
 * A model port, not a model SDK. Two adapters cover nearly everything in practice:
 * the OpenAI chat-completions shape (which most gateways clone) and Anthropic's messages API.
 * Everything above this line works in terms of `Msg` and `Chunk` and never sees a provider.
 */

export type Msg =
  | { role: "system"; content: string }
  | { role: "user"; content: string }
  | { role: "assistant"; content: string; toolCalls?: ToolCall[] }
  | { role: "tool"; toolCallId: string; name: string; content: string };

export interface ToolCall {
  id: string;
  name: string;
  input: unknown;
}

export interface ToolSchema {
  name: string;
  description: string;
  /** JSON Schema object. */
  parameters: unknown;
}

export type Chunk =
  | { kind: "delta"; text: string }
  | { kind: "tool_calls"; calls: ToolCall[] }
  | { kind: "usage"; usd: number; inputTokens: number; outputTokens: number }
  | { kind: "end"; stopReason: string };

export interface ModelPort {
  stream(req: {
    messages: Msg[];
    tools: ToolSchema[];
    signal: AbortSignal;
  }): AsyncIterable<Chunk>;
}

export interface ModelConfig {
  provider: string;
  model: string;
  apiBase: string;
  apiKey: string;
  priceInPerMTok: number;
  priceOutPerMTok: number;
}

export function modelConfigFromEnv(env: NodeJS.ProcessEnv): ModelConfig | null {
  const provider = (env.MODEL_PROVIDER ?? "openai").toLowerCase();
  const apiKey = env.API_KEY ?? env.OPENAI_API_KEY ?? env.ANTHROPIC_API_KEY ?? "";
  const model = env.MODEL_NAME ?? "";
  if (apiKey === "" || model === "") return null;
  const defaultBase =
    provider === "anthropic" ? "https://api.anthropic.com" : "https://api.openai.com";
  return {
    provider,
    model,
    apiBase: (env.API_BASE ?? defaultBase).replace(/\/+$/, ""),
    apiKey,
    priceInPerMTok: Number(env.MODEL_PRICE_IN ?? 0),
    priceOutPerMTok: Number(env.MODEL_PRICE_OUT ?? 0),
  };
}

function usdFor(config: ModelConfig, inTok: number, outTok: number): number {
  return (inTok / 1e6) * config.priceInPerMTok + (outTok / 1e6) * config.priceOutPerMTok;
}

const RETRY_STATUS = new Set([429, 500, 502, 503, 504]);
const MAX_ATTEMPTS = 3;
const FETCH_TIMEOUT_MS = Number(process.env["MODEL_TIMEOUT_MS"] ?? 120_000);

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });

/**
 * Retry the *initial* request on the statuses a provider actually uses for "try again".
 * The stream itself is not replayed: a half-written answer is not something we can resume.
 */
async function fetchWithRetry(
  url: string,
  init: { method: string; headers: Record<string, string>; body: string },
  signal: AbortSignal,
): Promise<Response> {
  let last: Response | null = null;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    if (signal.aborted) throw new Error("model.aborted");
    const controller = new AbortController();
    const onAbort = (): void => controller.abort();
    signal.addEventListener("abort", onAbort, { once: true });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, FETCH_TIMEOUT_MS);
    timer.unref?.();
    try {
      const response = await fetch(url, { ...init, signal: controller.signal });
      if (
        response.ok ||
        !RETRY_STATUS.has(response.status) ||
        attempt === MAX_ATTEMPTS - 1
      ) {
        return response;
      }
      last = response;
      const retryAfter = Number(response.headers.get("retry-after") ?? "0");
      const wait =
        retryAfter > 0
          ? Math.min(retryAfter * 1000, 10_000)
          : 400 * 2 ** attempt + Math.random() * 200;
      await sleep(wait);
    } catch (error) {
      if (timedOut) throw new Error("model.timeout");
      if (signal.aborted) throw new Error("model.aborted");
      if (attempt === MAX_ATTEMPTS - 1) throw error;
      await sleep(400 * 2 ** attempt);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
    }
  }
  // Unreachable in practice: the loop returns on the last attempt.
  if (last !== null) return last;
  throw new Error("model.retry_exhausted");
}

export function createModelPort(config: ModelConfig): ModelPort {
  return {
    stream(req) {
      return config.provider === "anthropic" ? anthropicStream(config, req) : openaiStream(config, req);
    },
  };
}

/* ------------------------------------------------------------------ openai */

async function* openaiStream(
  config: ModelConfig,
  req: { messages: Msg[]; tools: ToolSchema[]; signal: AbortSignal },
): AsyncIterable<Chunk> {
  const body = {
    model: config.model,
    stream: true,
    stream_options: { include_usage: true },
    messages: req.messages.map(toOpenAiMessage),
    tools: req.tools.map((t) => ({
      type: "function",
      function: { name: t.name, description: t.description, parameters: t.parameters },
    })),
    tool_choice: "auto",
  };

  const res = await fetchWithRetry(
    `${config.apiBase}/chat/completions`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify(body),
    },
    req.signal,
  );

  if (!res.ok || res.body === null) {
    throw new Error(`model.http_${res.status}`);
  }

  const pending = new Map<number, { id: string; name: string; args: string }>();
  let inTok = 0;
  let outTok = 0;
  let stopReason = "stop";

  for await (const event of sseEvents(res.body)) {
    if (event === "[DONE]") break;
    let parsed: OpenAiChunk;
    try {
      parsed = JSON.parse(event) as OpenAiChunk;
    } catch {
      continue;
    }
    if (parsed.usage) {
      inTok = parsed.usage.prompt_tokens ?? inTok;
      outTok = parsed.usage.completion_tokens ?? outTok;
    }
    const choice = parsed.choices?.[0];
    if (!choice) continue;
    if (choice.finish_reason) stopReason = choice.finish_reason;
    const delta = choice.delta;
    if (!delta) continue;
    if (typeof delta.content === "string" && delta.content !== "") {
      yield { kind: "delta", text: delta.content };
    }
    for (const tc of delta.tool_calls ?? []) {
      const slot = pending.get(tc.index) ?? { id: "", name: "", args: "" };
      if (tc.id) slot.id = tc.id;
      if (tc.function?.name) slot.name += tc.function.name;
      if (tc.function?.arguments) slot.args += tc.function.arguments;
      pending.set(tc.index, slot);
    }
  }

  if (pending.size > 0) {
    const calls: ToolCall[] = [];
    for (const [, slot] of [...pending.entries()].sort((a, b) => a[0] - b[0])) {
      if (slot.name === "") continue;
      calls.push({
        id: slot.id === "" ? `call_${calls.length}` : slot.id,
        name: slot.name,
        input: safeJson(slot.args),
      });
    }
    if (calls.length > 0) yield { kind: "tool_calls", calls };
  }

  yield {
    kind: "usage",
    usd: usdFor(config, inTok, outTok),
    inputTokens: inTok,
    outputTokens: outTok,
  };
  yield { kind: "end", stopReason };
}

interface OpenAiChunk {
  choices?: {
    finish_reason?: string | null;
    delta?: {
      content?: string | null;
      tool_calls?: {
        index: number;
        id?: string;
        function?: { name?: string; arguments?: string };
      }[];
    };
  }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

type OpenAiMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string; tool_calls?: unknown[] }
  | { role: "tool"; tool_call_id: string; content: string };

function toOpenAiMessage(m: Msg): OpenAiMessage {
  if (m.role === "tool") {
    return { role: "tool", tool_call_id: m.toolCallId, content: m.content };
  }
  if (m.role === "assistant" && m.toolCalls && m.toolCalls.length > 0) {
    return {
      role: "assistant",
      content: m.content,
      tool_calls: m.toolCalls.map((c) => ({
        id: c.id,
        type: "function",
        function: { name: c.name, arguments: JSON.stringify(c.input ?? {}) },
      })),
    };
  }
  return { role: m.role, content: m.content };
}

/* --------------------------------------------------------------- anthropic */

async function* anthropicStream(
  config: ModelConfig,
  req: { messages: Msg[]; tools: ToolSchema[]; signal: AbortSignal },
): AsyncIterable<Chunk> {
  const system = req.messages
    .filter((m): m is Extract<Msg, { role: "system" }> => m.role === "system")
    .map((m) => m.content)
    .join("\n\n");

  const body = {
    model: config.model,
    max_tokens: Number(process.env.MAX_OUTPUT_TOKENS ?? 2048),
    stream: true,
    ...(system === "" ? {} : { system }),
    messages: toAnthropicMessages(req.messages),
    tools: req.tools.map((t) => ({
      name: t.name,
      description: t.description,
      input_schema: t.parameters,
    })),
  };

  const res = await fetchWithRetry(
    `${config.apiBase}/v1/messages`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": config.apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify(body),
    },
    req.signal,
  );

  if (!res.ok || res.body === null) {
    throw new Error(`model.http_${res.status}`);
  }

  let inTok = 0;
  let outTok = 0;
  let stopReason = "end_turn";
  const blocks = new Map<number, { id: string; name: string; json: string }>();

  for await (const raw of sseEvents(res.body)) {
    if (raw === "[DONE]") break;
    let evt: AnthropicEvent;
    try {
      evt = JSON.parse(raw) as AnthropicEvent;
    } catch {
      continue;
    }
    if (evt.type === "message_start" && evt.message?.usage) {
      inTok = evt.message.usage.input_tokens ?? 0;
    }
    if (evt.type === "content_block_start" && evt.content_block?.type === "tool_use") {
      blocks.set(evt.index ?? 0, {
        id: evt.content_block.id ?? "",
        name: evt.content_block.name ?? "",
        json: "",
      });
    }
    if (evt.type === "content_block_delta") {
      const d = evt.delta;
      if (d?.type === "text_delta" && typeof d.text === "string") {
        yield { kind: "delta", text: d.text };
      }
      if (d?.type === "input_json_delta" && typeof d.partial_json === "string") {
        const slot = blocks.get(evt.index ?? 0);
        if (slot) slot.json += d.partial_json;
      }
    }
    if (evt.type === "message_delta") {
      if (evt.usage?.output_tokens !== undefined) outTok = evt.usage.output_tokens;
      if (evt.delta?.stop_reason) stopReason = evt.delta.stop_reason;
    }
  }

  if (blocks.size > 0) {
    const calls: ToolCall[] = [];
    for (const [, slot] of [...blocks.entries()].sort((a, b) => a[0] - b[0])) {
      if (slot.name === "") continue;
      calls.push({ id: slot.id, name: slot.name, input: safeJson(slot.json) });
    }
    if (calls.length > 0) yield { kind: "tool_calls", calls };
  }

  yield {
    kind: "usage",
    usd: usdFor(config, inTok, outTok),
    inputTokens: inTok,
    outputTokens: outTok,
  };
  yield { kind: "end", stopReason };
}

interface AnthropicEvent {
  type?: string;
  index?: number;
  content_block?: { type?: string; id?: string; name?: string };
  delta?: { type?: string; text?: string; partial_json?: string; stop_reason?: string };
  message?: { usage?: { input_tokens?: number } };
  usage?: { output_tokens?: number };
}

type AnthropicBlock =
  | { type: "text"; text: string }
  | { type: "tool_use"; id: string; name: string; input: unknown }
  | { type: "tool_result"; tool_use_id: string; content: string };

type AnthropicMessage = { role: "user" | "assistant"; content: AnthropicBlock[] };

/** Consecutive tool results must be merged into one user turn, or the API rejects the transcript. */
function toAnthropicMessages(messages: Msg[]): AnthropicMessage[] {
  const out: AnthropicMessage[] = [];
  for (const m of messages) {
    if (m.role === "system") continue;
    if (m.role === "user") {
      out.push({ role: "user", content: [{ type: "text", text: m.content }] });
      continue;
    }
    if (m.role === "assistant") {
      const blocks: AnthropicBlock[] = [];
      if (m.content !== "") blocks.push({ type: "text", text: m.content });
      for (const c of m.toolCalls ?? []) {
        blocks.push({ type: "tool_use", id: c.id, name: c.name, input: c.input ?? {} });
      }
      if (blocks.length > 0) out.push({ role: "assistant", content: blocks });
      continue;
    }
    const block: AnthropicBlock = {
      type: "tool_result",
      tool_use_id: m.toolCallId,
      content: m.content,
    };
    const last = out[out.length - 1];
    if (last && last.role === "user" && last.content.every((b) => b.type === "tool_result")) {
      last.content.push(block);
    } else {
      out.push({ role: "user", content: [block] });
    }
  }
  return out;
}

/* ----------------------------------------------------------------- helpers */

function safeJson(text: string): unknown {
  if (text.trim() === "") return {};
  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
}

/** Minimal SSE reader: yields the payload of each `data:` line, in order. */
async function* sseEvents(body: ReadableStream<Uint8Array>): AsyncIterable<string> {
  const decoder = new TextDecoder();
  const reader = body.getReader();
  let buffer = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let idx = buffer.indexOf("\n");
      while (idx >= 0) {
        const line = buffer.slice(0, idx).trimEnd();
        buffer = buffer.slice(idx + 1);
        if (line.startsWith("data:")) yield line.slice(5).trim();
        idx = buffer.indexOf("\n");
      }
    }
    const tail = buffer.trim();
    if (tail.startsWith("data:")) yield tail.slice(5).trim();
  } finally {
    reader.releaseLock();
  }
}

export type { GrantCategory };
