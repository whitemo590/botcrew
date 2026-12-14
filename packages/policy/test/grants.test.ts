import assert from "node:assert/strict";
import test from "node:test";
import {
  hostCovered,
  isInside,
  makeMcpScope,
  makeProgramScope,
  programName,
  scopeCovers,
} from "../src/index.ts";

test("path containment compares segments, not string prefixes", () => {
  assert.equal(isInside("/ws", "/ws/out/a.md"), true);
  assert.equal(isInside("/ws", "/ws"), true);
  // The classic bypass: a sibling directory whose name merely starts with the workspace name.
  assert.equal(isInside("/ws", "/ws-evil/secret.txt"), false);
  assert.equal(isInside("/ws", "/etc/passwd"), false);
  assert.equal(isInside("/ws/", "/ws/out"), true);
});

test("a domain grant covers subdomains only at a dot boundary", () => {
  assert.equal(hostCovered("example.com", "example.com"), true);
  assert.equal(hostCovered("example.com", "docs.example.com"), true);
  assert.equal(hostCovered("example.com", "evilexample.com"), false);
  assert.equal(hostCovered("example.com", "example.com.evil.net"), false);
});

test("program names normalise extensions and paths", () => {
  assert.equal(programName("C:\\Program Files\\nodejs\\node.exe"), "node");
  assert.equal(programName("/usr/bin/git"), "git");
  assert.equal(programName("NPM"), "npm");
});

test("folder grant covers a resolved path inside it", () => {
  const scope = { kind: "folder" as const, path: "/tmp" };
  assert.equal(scopeCovers(scope, "file_write", { resolvedPath: "/tmp/x.md" }, []), true);
  assert.equal(scopeCovers(scope, "file_write", { resolvedPath: "/tmp2/x.md" }, []), false);
});

test("programs grant requires both the program and the cwd", () => {
  const scope = makeProgramScope("/ws", ["node"]);
  assert.equal(scopeCovers(scope, "command", { argv0: "node", cwd: "/ws" }, []), true);
  assert.equal(scopeCovers(scope, "command", { argv0: "node", cwd: "/etc" }, []), false);
  assert.equal(scopeCovers(scope, "command", { argv0: "ruby", cwd: "/ws" }, []), false);
});

test("a read-only mcp grant never authorises a write", () => {
  const scope = makeMcpScope("mcp_0000000000000001", false);
  assert.equal(
    scopeCovers(scope, "mcp_tool", { serverId: "mcp_0000000000000001", write: false }, []),
    true,
  );
  assert.equal(
    scopeCovers(scope, "mcp_tool", { serverId: "mcp_0000000000000001", write: true }, []),
    false,
  );
});

test("a grant for one server does not leak to another", () => {
  const scope = makeMcpScope("mcp_0000000000000001", true);
  assert.equal(
    scopeCovers(scope, "mcp_tool", { serverId: "mcp_0000000000000002", write: true }, []),
    false,
  );
});

test("a category grant covers exactly one action kind", () => {
  const scope = { kind: "category" as const, category: "web_fetch" as const };
  assert.equal(scopeCovers(scope, "web_fetch", { host: "example.com" }, []), true);
  assert.equal(scopeCovers(scope, "command", { argv0: "node", cwd: "/ws" }, []), false);
  assert.equal(scopeCovers(scope, "file_write", { resolvedPath: "/ws/x" }, []), false);
});
