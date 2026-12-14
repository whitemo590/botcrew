import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { createMcpClient } from "../src/index.ts";

const FIXTURE = join(import.meta.dirname, "fixtures", "mcp-server.ts");

function start(mode: string, timeoutMs = 5_000) {
  return createMcpClient({
    command: process.execPath,
    args: ["--experimental-strip-types", "--no-warnings", FIXTURE],
    env: { MCP_MODE: mode },
    timeoutMs,
  });
}

async function withClient(
  mode: string,
  run: (client: ReturnType<typeof start>) => Promise<void>,
  timeoutMs = 5_000,
): Promise<void> {
  const client = start(mode, timeoutMs);
  try {
    await run(client);
  } finally {
    client.close();
  }
}

test("mcp matrix: happy path tools/list and tools/call", async () => {
  await withClient("normal", async (client) => {
    const tools = await client.listTools();
    assert.deepEqual(
      tools.map((tool) => tool.name),
      ["echo", "fail"],
    );
    const result = (await client.call("echo", { text: "hi" })) as {
      content: { text: string }[];
    };
    assert.equal(result.content[0]?.text, "hi");
  });
});

test("mcp matrix: ignores non-JSON stdout noise", async () => {
  await withClient("noisy", async (client) => {
    const tools = await client.listTools();
    assert.equal(tools[0]?.name, "echo");
  });
});

test("mcp matrix: accepts CRLF framing", async () => {
  await withClient("crlf", async (client) => {
    const tools = await client.listTools();
    assert.equal(tools.length, 2);
  });
});

test("mcp matrix: accepts an older protocol version", async () => {
  await withClient("old", async (client) => {
    const tools = await client.listTools();
    assert.equal(tools[0]?.description, "Echo");
  });
});

test("mcp matrix: surfaces a tools/list error", async () => {
  await withClient("error", async (client) => {
    await assert.rejects(() => client.listTools(), /boom/);
  });
});

test("mcp matrix: times out a slow response", async () => {
  await withClient(
    "slow",
    async (client) => {
      await assert.rejects(() => client.listTools(), /timed out/);
    },
    150,
  );
});

test("mcp matrix: tolerates a noisy stderr and server notification", async () => {
  await withClient("stderr", async (client) => {
    const tools = await client.listTools();
    assert.equal(tools.length, 2);
  });
  await withClient("notify", async (client) => {
    const tools = await client.listTools();
    assert.equal(tools.length, 2);
  });
});

test("mcp matrix: tools/call error is surfaced", async () => {
  await withClient("normal", async (client) => {
    await assert.rejects(() => client.call("fail", {}), /tool failed/);
  });
});
