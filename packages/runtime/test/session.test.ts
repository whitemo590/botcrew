import assert from "node:assert/strict";
import test from "node:test";
import { runTurn, toolMessageContent } from "../src/index.ts";
import type { Msg, ModelPort } from "../src/index.ts";

test("previous turns are sent between the system prompt and the current user turn", async () => {
  const seen: Msg[][] = [];
  const model: ModelPort = {
    async *stream(req) {
      seen.push(req.messages);
      yield { kind: "delta", text: "好的" };
      yield { kind: "end", stopReason: "stop" };
    },
  };

  await runTurn({
    prompt: { system: "你是协调者", reference: "", user: "把结论改短" },
    history: [
      { role: "user", content: "写一份简报" },
      { role: "assistant", content: "已完成，产物在 out/brief.md" },
    ],
    signal: new AbortController().signal,
    deps: {
      model,
      tools: [],
      authorize: async () => ({ allowed: true, reasonCode: "allow.test" }),
      execute: async () => ({ ok: true, data: null, summary: "ok" }),
      emit: () => {},
      budget: { limitUsd: 1, spentUsd: 0 },
    },
  });

  assert.equal(seen.length, 1);
  assert.deepEqual(
    seen[0]?.map((message) => message.role),
    ["system", "user", "assistant", "user"],
  );
  const last = seen[0]?.[seen[0].length - 1];
  assert.equal(last?.role, "user");
  assert.ok(last !== undefined && last.role === "user" && last.content.includes("把结论改短"));
});

/**
 * The regression this locks down: the model used to receive only the human-facing summary
 * ("HTTP 200 from …"), never the payload, and then flailed — re-running tools with different
 * arguments until it hit the step limit.
 */
test("the model sees the payload, not just the status line", () => {
  const content = toolMessageContent({
    ok: true,
    summary: "HTTP 200 from nodejs.org, 30KB",
    data: { text: "DatabaseSync is a class that represents a connection to a SQLite database." },
  });
  assert.ok(content.startsWith("HTTP 200 from nodejs.org, 30KB"));
  assert.ok(content.includes("DatabaseSync is a class"));
});

test("a plain string payload is passed through", () => {
  const content = toolMessageContent({ ok: true, summary: "Read 5 bytes", data: "hello" });
  assert.equal(content, "Read 5 bytes\n\nhello");
});

test("structured payloads fall back to JSON rather than [object Object]", () => {
  const content = toolMessageContent({
    ok: true,
    summary: "Listed 2 entries",
    data: { entries: [{ name: "a.md" }, { name: "b.md" }] },
  });
  assert.ok(content.includes('"name": "a.md"'));
});

test("a huge payload is truncated with a visible marker", () => {
  const content = toolMessageContent({ ok: true, summary: "ok", data: "x".repeat(20_000) });
  assert.ok(content.includes("[truncated"));
  assert.ok(content.length < 13_000);
});

test("a failure keeps its status line even when there is no payload", () => {
  const content = toolMessageContent({ ok: false, summary: "path_outside_workspace", data: null });
  assert.equal(content, "path_outside_workspace");
});
