# MCP 兼容性矩阵

BotCrew 的 MCP 客户端是**最小 stdio JSON-RPC 客户端**，不是通用 SDK。下面的矩阵来自
`packages/tools/test/mcp.test.ts` 的 fixture（`packages/tools/test/fixtures/mcp-server.ts`），
覆盖协议分帧、版本、错误、超时和噪声；它**不代表**对任意第三方 server 的完整兼容承诺。

## 已覆盖

| 场景 | fixture 模式 | 结果 | 说明 |
|---|---|---|---|
| 标准 `initialize` → `tools/list` → `tools/call` | `normal` | 通过 | 发现 `echo`，调用回显 |
| stdout 混入非 JSON 日志 | `noisy` | 通过 | 非 JSON 行被忽略 |
| CRLF 分帧 | `crlf` | 通过 | 客户端按 `\n` 切分并 trim `\r` |
| 较旧协议版本（2024-10-07） | `old` | 通过 | 客户端不强制版本相等 |
| `tools/list` 返回 JSON-RPC error | `error` | 通过（正确报错） | `mcp_error`，不挂起 |
| 响应超时 | `slow` | 通过（正确超时） | `mcp_timeout`，默认 10s |
| stderr 噪声 | `stderr` | 通过 | stderr 只保留尾部，不阻塞管道 |
| server 主动 notification | `notify` | 通过 | 无 id 的消息忽略 |
| `tools/call` 返回 error | `normal` + `fail` | 通过（正确报错） | 错误文本截断 |

## 不支持 / 未验证

- **传输**：只支持 stdio；没有 Streamable HTTP、SSE、WebSocket transport。
- **认证**：没有 OAuth、mTLS、远端 token 刷新；stdio server 的环境变量由宿主进程继承。
- **协议能力**：只实现 `initialize`、`notifications/initialized`、`tools/list`、`tools/call`；
  不支持 `resources/*`、`prompts/*`、`sampling`、`roots`、progress、cancellation。
- **server 主动请求**：只处理带 id 的响应；server 发起的请求不响应。
- **参数 schema**：原样透传给 server；不校验、不补全、不做 JSON Schema 转换。
- **超时**：单请求固定 10s（可传 `timeoutMs`）；没有流式/idle 超时。
- **大结果**：按行缓冲；没有专门的内存上限，超大单行可能占用内存。
- **进程**：一个 server 一个子进程；删除配置不会立即 kill 已启动的进程（app dispose 时统一释放）。
- **平台**：Windows 通过 `spawn(command,args,{shell:false})`；不含 shell 解释器，路径/引号需由配置方负责。

## 第三方 server 采样

这里只列**公开事实**，不作为兼容性认证：

| Server | 事实 | 当前结论 |
|---|---|---|
| `@modelcontextprotocol/server-filesystem` | npm 最新 2.4.3 要求 Node `>=24`（本仓库 Node 22.23） | 未测；升级 Node 后可用 probe |
| GitHub/Sentry 等官方远端 server | 常用 HTTP/SSE + OAuth | 当前只支持 stdio，**不兼容** |
| 任意标准 stdio server | 标准 `initialize`/`tools/list`/`tools/call` | 应该可用；用 probe 逐项验证 |

用 probe 把任意 server 变成矩阵的一行：

```bash
MCP_COMMAND=npx MCP_ARGS='["-y","@modelcontextprotocol/server-filesystem","."]' npm run mcp:probe
```

`mcp:probe` 与产品使用同一个 `createMcpClient`，成功输出工具名/描述，失败输出错误并以 1 退出。

## 第三方 server 接入建议

1. 先用 `mcp.tools.list` 确认 `initialize` + `tools/list` 成功；
2. 用只读工具 + `readOnlyTools` 白名单；
3. 需要写操作时在 `mcp_call` 里显式 `write:true`，让策略弹审批；
4. 如果 server 需要 HTTP/SSE/OAuth，当前版本不支持，需要扩展 transport 层。
