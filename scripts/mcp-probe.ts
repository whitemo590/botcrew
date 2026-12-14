import { createMcpClient } from "@botcrew/tools";

/**
 * Probe any stdio MCP server with the same client BotCrew uses:
 *
 *   MCP_COMMAND=npx MCP_ARGS='["-y","@modelcontextprotocol/server-filesystem","."]' npm run mcp:probe
 *
 * This is how you turn "third-party compatibility" from a claim into a row in your own matrix.
 */
const command = process.env["MCP_COMMAND"] ?? "";
if (command === "") {
  console.error("MCP_COMMAND is required (the executable to spawn)");
  process.exit(2);
}
let args: string[];
try {
  const parsed = JSON.parse(process.env["MCP_ARGS"] ?? "[]") as unknown;
  if (!Array.isArray(parsed) || !parsed.every((item) => typeof item === "string")) {
    throw new Error("MCP_ARGS must be a JSON string array");
  }
  args = parsed as string[];
} catch (error) {
  console.error(`invalid MCP_ARGS: ${(error as Error).message}`);
  process.exit(2);
}

const timeoutMs = Number(process.env["MCP_TIMEOUT_MS"] ?? 15_000);
const client = createMcpClient({
  command,
  args,
  cwd: process.env["MCP_CWD"] ?? process.cwd(),
  timeoutMs,
});

try {
  const tools = await client.listTools();
  console.log(
    JSON.stringify(
      {
        ok: true,
        command,
        args,
        tools: tools.map((tool) => ({
          name: tool.name,
          description: tool.description ?? null,
        })),
      },
      null,
      2,
    ),
  );
} catch (error) {
  console.log(
    JSON.stringify(
      { ok: false, command, args, error: (error as Error).message },
      null,
      2,
    ),
  );
  process.exitCode = 1;
} finally {
  client.close();
}
