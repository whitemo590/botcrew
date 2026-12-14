# Memory 2.0 / Project / 通知

这三个功能解决的是同一个问题：**让 BotCrew 记住上下文、把任务放进持续的工作空间、并在任务完成或卡住时主动告诉用户。**
它们都建立在现有 job / plan / policy 上，没有引入第二套执行引擎。

## Memory 2.0

### 数据

`memory_items` 新增：

| 字段 | 含义 |
|---|---|
| `updated_at` | 最后编辑时间 |
| `expires_at` | 过期时间；`NULL` 永不过期 |
| `scope` | `bot` / `group` / `project`（迁移 0015 重建 CHECK） |

每条记忆还有 `source`（`manual` / `user_confirmed` / 任务提议）和 `last_used_at`。

### 行为

- 只有 `confirmed = true` 且**未过期**的记忆进入 prompt；过期记忆仍可在右栏看到、编辑或删除。
- `resident` 整批注入（40 条 / 4000 字符上限），`reference` 按 query 重叠检索（最多 6 条）。
- 项目记忆只在 job 归属该项目时注入，跨项目不泄漏。
- 记忆来源在 UI 展示，便于判断「它为什么记得」。

### 入口

- 右栏「记忆」：按对话 / Bot / 当前项目切换；新增、编辑文字与过期时间、删除；待确认提议可直接接受/拒绝。
- RPC：`memory.list`、`memory.add`、`memory.update`、`memory.forget`、`memory.resolve`。
- 任务中的 `memory_add` 仍先走策略审批，再生成提议卡，用户确认后才写入。

### 边界

没有自动冲突检测、关系图、自动摘要压缩；矛盾记忆会同时存在，需要手动编辑/删除。

## Project / Space

### 数据

`projects`：`id / name(unique) / description / instructions / archived / created_at / updated_at`。
`jobs.project_id` 可空；一个项目下可以有多个 job。

创建项目时同时创建 `workspace/projects/<projectId>/kb/`，项目知识库就是往这个目录放 `.md`。

### 行为

- 项目指令在每一步的 prompt 中作为「项目约定（必须遵守）」注入，不写进 step.task，因此不破坏知识库检索的 query。
- 项目记忆 + 项目 KB 只在 job 属于该项目时注入。
- 侧栏项目下拉筛选任务；新建任务对话框可指定项目，默认跟随当前筛选。
- 右栏「项目」页显示项目说明、指令、任务列表和知识库路径；项目可以归档。
- 归档项目不能再创建新任务，历史任务仍可读。
- 设置页「项目 / 空间」可创建、编辑指令、归档/恢复。

### 入口

- RPC：`projects.list/create/update`；`jobs.create` 增加 `projectId`；`jobs.list` 支持 `projectId`。
- HTTP：`GET/POST /api/projects`、`PATCH /api/projects/{id}`、`GET /api/jobs?projectId=`。
- SDK：`projects()/createProject()/updateProject()`，`jobsPage({projectId})`。

### 边界

没有项目成员、项目级分享、项目级预算；项目不是执行单元，执行仍由 plan 负责。

## 站内通知

### 数据

`notifications`：`kind`（job.done / job.partial / job.blocked / job.failed / approval.pending）、标题、正文、
会话、job、approval、`read_at`、`dedupe_key`（同一 job/状态只生成一次）。

### 行为

- 审批卡创建时立即生成 `approval.pending` 通知。
- 任务 done/partial/blocked 时生成通知；即使客户端不在线，下次 `notifications.list` 会从任务状态补建（幂等）。
- 顶栏铃铛显示未读数；点击通知标为已读并跳到会话；支持全部已读。
- HTTP：`GET /api/notifications?unread=1`、`POST /api/notifications/{id}/read`、`POST /api/notifications/read-all`。

### 边界

只有站内通知；没有 Web Push、邮件、手机推送。任务 done 的补建发生在读取列表时，不是实时队列。

## 产物编辑

- 文本产物（md/html/svg/json）在预览器点「编辑」，保存后写回同一工作区路径。
- 保存会插入一条新的 `artifacts` 记录（旧记录保留），并把新旧内容写入 `artifact_versions`。
- 旧版本的 `artifacts.read` 返回快照内容，而不是磁盘上的新内容；所以「旧版本」真的可读。
- 编辑会清空新记录的 `accepted_at`，需要重新采纳；二进制产物不可编辑。

## 测试

```powershell
npm run check
npm run e2e:memory-projects
```

`e2e-memory-projects.ts` 覆盖：

1. 创建项目 + 项目 KB；
2. 添加/编辑/过期项目记忆；
3. 创建归属项目的任务，启动 mock 模型；
4. 断言 prompt 包含项目指令、项目记忆、项目 KB，且不包含过期记忆；
5. 删除记忆；
6. 生成/读取/标记任务完成通知；
7. 编辑产物：新记录、旧版本快照可读；
8. 归档项目后拒绝新任务。

迁移：`0013_memory_2.sql`、`0014_projects.sql`、`0015_memory_project_scope.sql`、`0016_notifications.sql`、`0017_artifact_versions.sql`。
