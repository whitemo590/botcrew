import assert from "node:assert/strict";
import test from "node:test";
import { toolMessageContent } from "../src/index.ts";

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
