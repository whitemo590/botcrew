import { createInterface } from "node:readline";

/**
 * Parameterised MCP stdio server for the compatibility matrix. `MCP_MODE` selects one deviation
 * from the happy path: noisy stdout, CRLF framing, old protocol version, tool-list error, slow
 * response, noisy stderr, or a server-initiated notification.
 */

const mode = process.env["MCP_MODE"] ?? "normal";
const eol = mode === "crlf" ? "\r\n" : "\n";

if (mode === "stderr") {
  process.stderr.write("x".repeat(100_000));
}
if (mode === "noisy") {
  process.stdout.write(`starting fixture in ${mode} mode${eol}`);
}

const send = (message: unknown): void => {
  process.stdout.write(`${JSON.stringify(message)}${eol}`);
};

const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  let message: { id?: number; method?: string; params?: unknown };
  try {
    message = JSON.parse(line) as typeof message;
  } catch {
    return;
  }
  if (typeof message.id !== "number") return;

  if (message.method === "initialize") {
    send({
      jsonrpc: "2.0",
      id: message.id,
      result: {
        protocolVersion: mode === "old" ? "2024-10-07" : "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "fixture", version: mode },
      },
    });
    return;
  }

  if (mode === "notify") {
    send({ jsonrpc: "2.0", method: "notifications/message", params: { level: "info" } });
  }

  if (mode === "slow") {
    setTimeout(() => {
      send({
        jsonrpc: "2.0",
        id: message.id,
        result: { tools: [{ name: "echo", description: "Slow echo" }] },
      });
    }, 600);
    return;
  }

  if (message.method === "tools/list") {
    if (mode === "error") {
      send({ jsonrpc: "2.0", id: message.id, error: { code: -32000, message: "boom" } });
      return;
    }
    send({
      jsonrpc: "2.0",
      id: message.id,
      result: {
        tools: [
          { name: "echo", description: "Echo", inputSchema: { type: "object" } },
          { name: "fail", description: "Always fails" },
        ],
      },
    });
    return;
  }

  if (message.method === "tools/call") {
    const params = (message.params ?? {}) as { name?: string; arguments?: { text?: string } };
    if (params.name === "fail") {
      send({ jsonrpc: "2.0", id: message.id, error: { code: -32000, message: "tool failed" } });
      return;
    }
    send({
      jsonrpc: "2.0",
      id: message.id,
      result: { content: [{ type: "text", text: params.arguments?.text ?? "" }] },
    });
    return;
  }

  send({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "unknown" } });
});
