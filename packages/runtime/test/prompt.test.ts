import assert from "node:assert/strict";
import test from "node:test";
import { buildPrompt } from "../src/prompt.ts";

test("give the worker exact acceptance values without putting them in system instructions", () => {
  const prompt = buildPrompt({
    bot: { id: "bot_test", name: "Test", role: "writer", model: "", norms: "", createdAt: 0, archived: false },
    task: "计算失败率",
    toolCatalog: "",
    stepContext: {
      id: "calc", title: "核算",
      deliverables: [{ id: "notes", path: "out/calc.md", kind: "md" }],
      acceptance: [
        { id: "pct", check: "text_contains", target: "notes", value: "12%" },
        { id: "len", check: "min_words", target: "notes", value: 27 },
      ],
    },
  });
  assert.match(prompt.reference, /"value":"12%"/);
  assert.match(prompt.reference, /"value":27/);
  assert.doesNotMatch(prompt.system, /12%/);
});
