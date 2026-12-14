import { useEffect, useState } from "react";
import {
  addMcpServer,
  loadMcpServers,
  loadMcpTools,
  removeMcpServer,
  useStore,
} from "../store.ts";

/**
 * MCP servers are operator-level configuration: each one is a process the app may spawn.
 * Adding is disabled when settings are locked (public demo); discovery only happens on demand.
 */
export function McpSettings({ locked }: { locked: boolean }) {
  const servers = useStore((state) => state.mcpServers);
  const tools = useStore((state) => state.mcpTools);
  const loading = useStore((state) => state.mcpLoading);
  const [name, setName] = useState("");
  const [command, setCommand] = useState("");
  const [args, setArgs] = useState("[]");
  const [readOnly, setReadOnly] = useState("");
  const [expanded, setExpanded] = useState<string | null>(null);

  useEffect(() => {
    void loadMcpServers();
  }, []);

  return (
    <section className="settings-group">
      <h3>MCP 服务器</h3>
      <p className="field-hint">
        每个 server 是一个可被模型调用的本地进程；添加/删除只在设置未锁定时可用。
      </p>

      <ul className="mcp-list">
        {servers.map((server) => {
          const open = expanded === server.id;
          return (
            <li key={server.id} className="mcp-item">
              <div className="mcp-row">
                <span className="mcp-main">
                  <span className="mcp-name">{server.name}</span>
                  <span className="mcp-meta">
                    {server.command} {server.args.join(" ")}
                  </span>
                </span>
                <button
                  type="button"
                  className="btn btn-small"
                  onClick={() => {
                    if (open) {
                      setExpanded(null);
                      return;
                    }
                    setExpanded(server.id);
                    void loadMcpTools(server.id);
                  }}
                >
                  {open ? "收起" : "工具"}
                </button>
                <button
                  type="button"
                  className="btn btn-small btn-danger"
                  disabled={locked}
                  onClick={() => {
                    void removeMcpServer(server.id);
                  }}
                >
                  删除
                </button>
              </div>
              {open ? (
                <div className="mcp-tools">
                  {tools[server.id] === undefined ? (
                    <span className="muted small">{loading ? "正在连接…" : "还没有工具列表"}</span>
                  ) : tools[server.id]!.length === 0 ? (
                    <span className="muted small">没有发现工具</span>
                  ) : (
                    tools[server.id]!.map((tool) => (
                      <div key={tool.name} className="mcp-tool">
                        <code>{tool.name}</code>
                        {tool.description !== undefined ? <span>{tool.description}</span> : null}
                      </div>
                    ))
                  )}
                </div>
              ) : null}
            </li>
          );
        })}
        {servers.length === 0 ? <li className="muted small">还没有 MCP server。</li> : null}
      </ul>

      <div className="mcp-add">
        <div className="field-row">
          <div className="field">
            <label htmlFor="mcp-name">名字</label>
            <input
              id="mcp-name"
              value={name}
              maxLength={40}
              placeholder="例如：filesystem"
              onChange={(event) => setName(event.target.value)}
              disabled={locked}
            />
          </div>
          <div className="field">
            <label htmlFor="mcp-command">命令</label>
            <input
              id="mcp-command"
              value={command}
              maxLength={200}
              placeholder="例如：npx"
              onChange={(event) => setCommand(event.target.value)}
              disabled={locked}
            />
          </div>
        </div>
        <div className="field">
          <label htmlFor="mcp-args">参数（JSON 数组）</label>
          <input
            id="mcp-args"
            value={args}
            placeholder='["-y", "@modelcontextprotocol/server-filesystem", "."]'
            onChange={(event) => setArgs(event.target.value)}
            disabled={locked}
          />
        </div>
        <div className="field">
          <label htmlFor="mcp-readonly">只读工具（逗号分隔，可选）</label>
          <input
            id="mcp-readonly"
            value={readOnly}
            placeholder="read_file,list_directory"
            onChange={(event) => setReadOnly(event.target.value)}
            disabled={locked}
          />
        </div>
        <button
          type="button"
          className="btn btn-primary"
          disabled={locked || name.trim() === "" || command.trim() === ""}
          onClick={() => {
            let parsedArgs: string[];
            try {
              const value = JSON.parse(args) as unknown;
              if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) {
                return;
              }
              parsedArgs = value as string[];
            } catch {
              return;
            }
            void addMcpServer({
              name: name.trim(),
              command: command.trim(),
              args: parsedArgs,
              readOnlyTools: readOnly
                .split(",")
                .map((item) => item.trim())
                .filter((item) => item !== ""),
            }).then((ok) => {
              if (ok) {
                setName("");
                setCommand("");
                setArgs("[]");
                setReadOnly("");
              }
            });
          }}
        >
          添加 MCP server
        </button>
      </div>
    </section>
  );
}
