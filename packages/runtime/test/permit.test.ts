import assert from "node:assert/strict";
import test from "node:test";
import { createPermitStore } from "../src/index.ts";

test("a permit issued for one payload cannot be spent on another", () => {
  const permits = createPermitStore();
  permits.issue("c1", "write_file", { path: "out/a.md", content: "hello" });

  const tampered = permits.consume("c1", "write_file", { path: "out/a.md", content: "evil" });
  assert.equal(tampered, false);
});

test("a permit is single use", () => {
  const permits = createPermitStore();
  permits.issue("c2", "read_file", { path: "out/a.md" });
  assert.equal(permits.consume("c2", "read_file", { path: "out/a.md" }), true);
  // Replaying the same call id after it was spent must fail, not silently re-authorise.
  assert.equal(permits.consume("c2", "read_file", { path: "out/a.md" }), false);
});

test("a permit for one tool does not authorise another", () => {
  const permits = createPermitStore();
  permits.issue("c3", "read_file", { path: "out/a.md" });
  assert.equal(permits.consume("c3", "write_file", { path: "out/a.md" }), false);
});

test("an unknown call id is refused", () => {
  const permits = createPermitStore();
  assert.equal(permits.consume("nope", "read_file", {}), false);
});

test("key order in the payload does not change the identity", () => {
  const permits = createPermitStore();
  permits.issue("c4", "web_fetch", { url: "https://a.example", maxBytes: 10 });
  assert.equal(
    permits.consume("c4", "web_fetch", { maxBytes: 10, url: "https://a.example" }),
    true,
  );
});
