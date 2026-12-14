# BotCrew

**在本机运行的个人 AI 工作台。** 你提出目标，BotCrew 把任务拆成可检查的步骤，分配给不同角色执行。你可以在开始前确认预算和权限，在执行中查看进度，最后预览、修改并采纳交付文件。

[快速开始](#快速开始) · [第一份简报](#第一份简报) · [项目周报](#项目周报) · [开发与测试](#开发与测试) · [HTTP API](docs/api.md)

![BotCrew 工作台，左侧管理任务和会话，中央输入委托或选择模板](docs/workspace.png)

## 快速开始

需要 **Node.js 22.13 或更高版本**、npm 和 Git。建议使用 Node.js 22 的较新补丁版本。

```bash
git clone https://github.com/whitemo590/botcrew.git
cd botcrew
npm ci
npm run build
npm start
```

打开 [本机工作台](http://127.0.0.1:8787)。Windows 用户安装依赖后也可以双击 [Start-BotCrew.cmd](Start-BotCrew.cmd)，脚本会重新构建并启动服务。

- **先体验界面**　打开「今天与每周跟进」，选择「本机试跑与历史草稿」。用内置的两周示例整理周报，无需模型密钥。草稿仅保存在当前浏览器。
- **执行真实任务**　在「设置 → 模型」选择接口协议，填写模型名和 API Key。使用兼容服务时，按服务商要求填写 API Base。保存后点击「测试连接」。

也可以复制 [.env.example](.env.example) 为根目录的 `.env`，填写 `MODEL_PROVIDER`、`MODEL_NAME`、`API_KEY` 等参数。已在界面保存的模型配置优先。请勿将密钥提交到仓库。

## 第一份简报

试试让 BotCrew 调研一个具体的技术选型问题。

> 为一个有 5 万篇中文笔记的本地知识库设计全文检索方案。比较 SQLite FTS5 和独立搜索服务的部署成本、中文分词和增量更新，列出推荐方案与待验证假设。

1. 点击 **从模板新建任务**，选择 **技术调研简报**，把上面的需求填入「技术主题」。
2. 点击 **预览计划**，检查步骤、交付文件和预算。按需选择预授权，再点击 **开始**。
3. 执行期间，点击会话顶部的 **计划** 回到进度卡。展开详情可查看任务依赖和验收条件。遇到受阻步骤时，先查看原因再决定是否重试。
4. 点击步骤中的 `brief.md` 或 `brief.html` 预览结果。需要修改时可以将可编辑的文本保存为新版本，确认内容后点击 **采纳这版**。

![技术调研简报的五步执行计划，展示调研、写稿、核对、配图和 HTML 成页](docs/delivery.png)

两张截图均来自本地模拟模型环境，用于展示操作流程。实际内容质量、耗时和费用取决于模型、输入资料及工具权限。自动验收能检查文件、篇幅和指定引用等条件，重要事实与结论仍需人工复核。

## 项目周报

在 **今天与每周跟进** 中选择项目、关注重点和运行时间。服务需要保持运行，定时任务按服务器时间触发。

- 周报使用项目近期最多 10 条任务记录，与上次采纳的快照比较。未采纳的草稿不会改变比较基准。
- 系统核对引用编号、状态和必须覆盖的任务。首次未通过会自动返工一次，再次失败会暂停并显示原因。
- 本机试跑与定时委托相互独立。具体规则和复现步骤见 [周报验收说明](docs/weekly-acceptance.md)。

## 数据与运行边界

| 位置 | 默认用途 |
| --- | --- |
| `.data/botcrew.db` | SQLite 数据库，保存会话、计划、项目和运行记录 |
| `workspace/out/` | 任务生成的文件 |
| `.env` | 可选的本机启动配置 |

默认服务地址为 `127.0.0.1:8787`。使用外部模型时，任务内容和相关上下文会发送到所配置的服务。请先确认资料可以外发，并在「设置 → 运行」检查权限和预算。按费用控制预算时，需先填写相应模型的输入、输出单价。

<details>
<summary>使用 Docker 在本机运行</summary>

```bash
docker build -t botcrew .
docker run --rm -p 127.0.0.1:8787:8787 -v botcrew-data:/app/.data -v botcrew-workspace:/app/workspace botcrew
```

两个命名卷分别持久化应用数据和工作区。启动后通过工作台配置模型。默认按个人使用设计，请勿直接将实例暴露到公网。

</details>

## 开发与测试

项目采用 npm workspaces。前端使用 React 和 Vite，服务端使用 Node.js 和 SQLite。浏览器通过 WebSocket RPC 与服务端通信，外部脚本可使用 HTTP API 或 TypeScript SDK。

| 命令 | 用途 |
| --- | --- |
| `npm run dev` | 启动开发环境，前端默认位于 [localhost:5174](http://localhost:5174) |
| `npm run check` | 类型检查、模块依赖边界、权限策略矩阵和自动化测试 |
| `npm run build` | 构建 Web 界面，供 `npm start` 提供静态资源 |
| `npm run e2e:plan` | 检查模型生成计划和计划卡展示流程 |
| `npm run e2e:schedules` | 检查定时任务与项目范围 |
| `npm run eval` | 使用本地模拟模型评测模板交付与周报返工 |

### 代码与文档

- [Web 界面](apps/web/src) · [服务端](apps/server/src) · [数据库迁移](apps/server/migrations)
- [任务编排与验收](packages/orchestration/src) · [模型运行时](packages/runtime/src) · [权限策略](packages/policy/src)
- [HTTP API](docs/api.md) · [TypeScript SDK](packages/sdk/README.md) · [项目与记忆](docs/memory-projects.md) · [MCP 兼容性](docs/mcp-compatibility.md)
