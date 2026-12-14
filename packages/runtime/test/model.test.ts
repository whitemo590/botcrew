import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import type { AddressInfo } from "node:net";
import { createModelPort } from "../src/index.ts";

/**
 * The provider path that used to fail a whole step on the first 429. The retry belongs inside
 * the port, so the session and the plan engine never see a transient rate limit.
 */
test("the model port retries a 429 once and then streams normally", async () => {
  let hits = 0;
  const server = createServer((_req, res) => {
    hits += 1;
    if (hits === 1) {
      res.writeHead(429, { "retry-after": "0" });
      res.end("busy");
      return;
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(
      `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "可用" } }] })}\n\n`,
    );
    res.write("data: [DONE]\n\n");
    res.end();
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", () => ok()));
  const address = server.address() as AddressInfo;
  try {
    const port = createModelPort({
      provider: "openai",
      model: "test",
      apiBase: `http://127.0.0.1:${address.port}`,
      apiKey: "test",
      priceInPerMTok: 0,
      priceOutPerMTok: 0,
    });
    const chunks: { kind: string; text?: string }[] = [];
    for await (const chunk of port.stream({
      messages: [{ role: "user", content: "hi" }],
      tools: [],
      signal: new AbortController().signal,
    })) {
      chunks.push(chunk as { kind: string; text?: string });
    }
    assert.equal(hits, 2, "exactly one retry");
    assert.ok(
      chunks.some((chunk) => chunk.kind === "delta" && chunk.text === "可用"),
      "the retry's stream reaches the caller",
    );
  } finally {
    await new Promise<void>((ok) => server.close(() => ok()));
  }
});
