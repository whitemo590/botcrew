import { createInterface } from "node:readline";

/**
 * Minimal MCP stdio server used by `e2e:mcp`. It speaks newline-delimited JSON-RPC and exposes
 * one read-only `echo` tool, which is enough to prove the handshake + tools/list + tools/call
 * path without installing an external server.
 */

const rl = createInterface({ input: process.stdin });
const send = (message: unknown): void => {
  process.stdout.write(`${JSON.stringify(message)}\n`);
};

rl.on("line", (line) => {
  let message: {
    id?: number;
    method?: string;
    params?: unknown;
  };
  try {
    message = JSON.parse(line) as typeof message;
  } catch {
    return;
  }
  if (typeof message.id !== "number") return;
  const { id, method } = message;

  if (method === "initialize") {
    send({
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "botcrew-echo", version: "0.1.0" },
      },
    });
    return;
  }

  if (method === "tools/list") {
    send({
      jsonrpc: "2.0",
      id,
      result: {
        tools: [
          {
            name: "echo",
            description: "Echo the input text.",
            inputSchema: {
              type: "object",
              properties: { text: { type: "string" } },
            },
          },
        ],
      },
    });
    return;
  }

  if (method === "tools/call") {
    const params = (message.params ?? {}) as { arguments?: { text?: unknown } };
    const text = typeof params.arguments?.text === "string" ? params.arguments.text : "";
    send({
      jsonrpc: "2.0",
      id,
      result: { content: [{ type: "text", text }] },
    });
    return;
  }

  send({
    jsonrpc: "2.0",
    id,
    error: { code: -32601, message: "method not found" },
  });
});
