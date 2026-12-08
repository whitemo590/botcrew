import test from "node:test";
import assert from "node:assert/strict";
import { applyUnifiedDiff } from "../src/patch.ts";

const ORIGINAL_SINGLE = "alpha\nbeta\ngamma\n";

test("applies a single hunk and keeps surrounding lines", () => {
  const diff = [
    "--- a/demo.txt",
    "+++ b/demo.txt",
    "@@ -1,3 +1,3 @@",
    " alpha",
    "-beta",
    "+BETA",
    " gamma",
    "",
  ].join("\n");

  const result = applyUnifiedDiff(ORIGINAL_SINGLE, diff);
  assert.deepEqual(result, {
    ok: true,
    text: "alpha\nBETA\ngamma\n",
    hunks: 1,
  });
});

test("applies multiple hunks against the original lines without line drift", () => {
  const original = "1\n2\n3\n4\n5\n6\n7\n8\n";
  const diff = [
    "--- a/numbers.txt",
    "+++ b/numbers.txt",
    "@@ -2,2 +2,3 @@",
    " 2",
    "+2.5",
    " 3",
    "@@ -6,2 +7,2 @@",
    " 6",
    "-7",
    "+SEVEN",
    "",
  ].join("\n");

  const result = applyUnifiedDiff(original, diff);
  assert.equal(result.ok, true);
  assert.equal(result.ok ? result.hunks : -1, 2);
  assert.equal(result.ok ? result.text : "", "1\n2\n2.5\n3\n4\n5\n6\nSEVEN\n8\n");
});

test("rejects a mismatched context line and reports the file line", () => {
  const original = "a\nb\nc\n";
  const diff = [
    "--- a/x.txt",
    "+++ b/x.txt",
    "@@ -1,3 +1,3 @@",
    " a",
    "-b",
    "+B",
    " WRONG",
    "",
  ].join("\n");

  const result = applyUnifiedDiff(original, diff);
  assert.deepEqual(result, { ok: false, reason: "context_mismatch", at: 3 });
});

test("creates a missing file from a pure-addition hunk", () => {
  const diff = [
    "--- /dev/null",
    "+++ b/docs/new.md",
    "@@ -0,0 +1,2 @@",
    "+# Title",
    "+body",
    "",
  ].join("\n");

  const result = applyUnifiedDiff("", diff);
  assert.deepEqual(result, {
    ok: true,
    text: "# Title\nbody\n",
    hunks: 1,
  });
});
