# BotCrew

模仿 PiBot 架构做的多 Bot 协作 demo：策略引擎、计划编排、审批与审计，全部可运行

一个多 Bot 协作的 demo：协调者把一句话拆成带验收项的 DAG，成员 Bot 按依赖执行，每一步都要过同一个策略闸门，所有动作写进审计。

![计划卡与交接卡](docs/ui-plan.png)

---

## 界面

单页三栏，全部手写 CSS，没有 UI 库也没有状态库。
- **Bot 头像**是七只扁平彩色小怪物，每个角色一个形状：协调者=圆角方块（紫）、调研=水滴（青）、撰稿=胶囊（橙）、设计=五瓣花（蓝）、评审=六边形（绿）、构建=猫头（琥珀）、兜底=幽灵（粉）。每只都有两只白色眼睛和斜看的瞳孔，**会自己眨眼** —— 纯 CSS `scaleY` 关键帧作用在 SVG 的眼睛组上，相位由 `name` 的稳定哈希算出，所以同一只 bot 每次渲染节奏一致、不同 bot 不同步；`prefers-reduced-motion` 下不眨。`plain` 模式只留形状色块，给 18px 的群头像堆用。
- **质感**来自三样东西：极细的分隔线（`rgba(17,24,39,.075)` 而不是灰块）、分层阴影（三层叠加、最大扩散 50px）、以及一层几乎看不见的纸纹噪点。卡片顶部有一道渐变发丝线，用来区分「产物」和「聊天」。
- **消息流**：Bot 气泡是白纸卡片，用户气泡是渐变实心；时间戳只在悬停时出现；消息行悬停有淡底色；滚动到顶/底时内容渐隐而不是被硬切。
- **切换流畅**：右侧 Tab 是滑动指示器（`--tab-index` + `translateX`，纯 CSS 过渡）；Tab 内容、会话切换、卡片入场各有独立的短动效（130–340ms，`cubic-bezier(.16,1,.3,1)`）；流式追加只重绘当前气泡；`prefers-reduced-motion` 下全部关闭。

### 设置

模型配置在界面里改，不用碰文件、不用重启。三条设计约束值得记：

- **密钥只写不读。**`settings.update` 收得到 `apiKey`，`settings.get` 只回 `hasApiKey` 与来源（`saved` / `environment`）。存进本机 SQLite，不进日志、不进审计、不回传。想换就覆盖，想删就 `clearApiKey`。
- **优先级是「保存的 > `.env`」。**重启不会把界面里的改动悄悄改回去；`.env` 只是首次运行的默认值。
- **热切换按 run 生效。**每次 run 开始时 `modelSource.current()` 取当前配置；已经在跑的 run 用它开始时的那份。端口按配置签名惰性重建，不重启进程。
- 「测试连接」测的是**已保存的**配置，所以表单有改动时底部会提示「有未保存的改动」——测一个没保存的东西没有意义。

| 位置 | 变化 |
|---|---|
| `packages/protocol/src/settings.ts` | 新增 `SettingsView` / `SettingsPatch` / `ModelTestResult` |
| `apps/server/src/settings.ts` | 存储、优先级合并、端口惰性重建、错误翻译（401/404/429/超时） |
| `apps/web/src/components/SettingsDialog.tsx` | 对话框；`#settings` 可直接打开 |

### 会话与历史

![新建会话](docs/ui-newchat.png)

- **会话存在 SQLite 里**，重启不丢。`conversations` 表带 `kind`（群聊/单聊）、`title`、`members_json`；迁移是 append-only 的（`0002_conversation_members.sql`）。
- **新建**：侧栏「会话」右侧 `+` 打开对话框，可选群聊（标题 + 成员多选）或单聊（选一个 bot）。单聊的消息由那个 bot 回答，群聊仍由协调者回答 —— 这是服务端 `sendMessage` 按会话类型选目标，不是前端装样子。
- **成员**是真实数据：顶栏头像堆按 `members` 渲染，`[]` 的旧数据按「全部 bot」处理。
- **历史分页**：往上翻到距顶 120px 时自动加载更早一页，用 `scrollHeight` 差值回填 `scrollTop`，视觉位置不跳；加载提示是浮动层而不是插入列表的一行（否则差值会多出它的高度）。
- **侧栏预览**只对**当前会话**准确（消息到达时顺手更新），其它会话显示「打开查看」—— 宁可显示占位，也不为每行发一次请求，更不伪造「未读」。要精确的话，让后端在 `conversations.list` 里带上 `lastMessage` 即可，前端只需在 upsert 时写进 `previews`。

> 补充一句实话：上一轮我清理运行时目录时删掉了 `.data/`，那才是「重启就是新的」的直接原因之一 —— 现在会话数据真的持久化，`npm run dev` 反复重启都会看到同一份历史。

### 截图流程

一次性把界面复盘到能截图的流程：

```powershell
$env:DEV_PLAN_INJECT="1"; $env:SEED_DEMO_PLAN="1"
npm run dev
node --experimental-strip-types scripts/say.ts "做一份关于 Node 内置 SQLite 的一页简报"
```

`#new` / `#settings` 直接打开对话框，`#audit` / `#grants` 打开右侧面板的某一页，方便对图。

---

## 快速开始

```powershell
npm install
npm run check          # 类型 + 分层 + 策略矩阵 + 44 个测试，全程不联网
```

**模式一：不配模型也能看引擎怎么跑**（推荐先看这个）

```powershell
$env:DEV_PLAN_INJECT="1"; $env:SEED_DEMO_PLAN="1"
npm run dev            # 服务端 8787 + Vite 5174
```

打开 <http://localhost:5174>，左侧「简报小组」里已经有一张 5 步计划卡。点「开始」你会看到：第一步被派发、失败、**自动重试一次**、再失败后落成一张「需要你接手」的卡。没有模型时失败原因是 `model_unavailable`，但派发、重试、阻塞、审计这几条路径都是真的在跑。

**模式二：接真实模型**

不用改文件：直接打开界面左下角的 **配置模型**，填好接口协议、模型名、API Key，点「保存」，下一次运行立刻生效。要确认密钥和网络都通，点「测试连接」。

![设置](docs/ui-settings.png)

写进 `.env` 也可以（保存过的设置优先于 `.env`，所以不会因为重启而回退）：

```powershell
copy .env.example .env
# 填 MODEL_PROVIDER / MODEL_NAME / API_KEY
npm run dev
```

这时在输入框里说「做一份关于 Node 内置 SQLite 的一页简报」，协调者会用真实的模型调用 `group_plan` 产出计划，成员 Bot 用真实工具写文件、生成 SVG、合成 HTML，产物落在 `workspace/out/`。

> 只支持真实 API，不内置假模型。代价是端到端流程不可重复 —— 所以 8 组确定性测试**完全不碰模型**，只有 `npm run e2e` 需要它。

### 用真实模型跑一遍

任何 OpenAI 兼容的网关都能用。以 DeepSeek 为例（协议选 `openai`，只换 API Base 和模型名）：

```powershell
$env:MODEL_PROVIDER="openai"; $env:MODEL_NAME="deepseek-chat"
$env:API_BASE="https://api.deepseek.com"; $env:API_KEY="<你的 key>"
npm run server            # 终端 A

npm run full-run          # 终端 B
```

`full-run` 做的是：查模型 → `testModel` → 注入 5 步计划 → 开始 → **自动放行所有审批**（记下每条 `reasonCode`）→ 轮询到终态 → 打印每步状态、花费和审计尾部。实测一次：

```
testModel ok=true 653ms — 连接正常
plan 5 steps
APPROVAL ask.first_domain_visit · web_fetch
  → allowed for always (grant written)
research:done draft:done figure:done review:done page:done
plan status: done · spent $0.0226
```

产出在 `workspace/out/`：`research.md`、`brief.md`、`figure.svg`、`review.md`、`brief.html`（自包含单页，SVG 内嵌）。

`npm run e2e` 则相反：它刻意不接模型，只验证「没有模型时引擎仍然正确执行、重试、落卡」。两条互补，不要互相替代。

**这轮真机测试抓到两个 bug**，都已修并补了回归测试：

1. **工具结果没进上下文。**会话只把给人看的摘要（`HTTP 200 from …`）发回模型，正文丢了；模型于是反复换 URL、跑命令、写探针文件来试探，最后撞上步数上限。现在 `toolMessageContent()` 会带上载荷（限 12k 字符），并有 5 个单测锁定。
2. **计划花费永远是 0。**每次 run 都新建 `{limitUsd, spentUsd}` 字面量，累计值算完就扔，`plan.spentUsd` 从未写回，预算因此形同虚设。现在每步结束在 `finally` 里回写，UI 里能看到 `$0.0061 → $0.0226` 这样涨。

---

## 部署

三个平台的差别其实只有一条：**要不要绑卡**。

| 平台 | 绑卡 | 免费额度 | 闲置休眠 |
|---|---|---|---|
| **Zeabur** | 不要 | 见其免费计划（个人用途够） | 会休眠 |
| **Hugging Face Spaces** | 不要 | 2 vCPU / 16 GB · CPU basic | 约 48 小时 |
| Render | **要**（2026 年起需卡验证） | 512 MB | 15 分钟 |

> 以上取自各家 2026-12 的公开文档；Koyeb 这类需要 `$29` 预授权压测的，别踩。

### Zeabur（无需绑卡，最省事）

1. Zeabur → New Project → Deploy from GitHub → 选这个仓库
2. 它按 `package.json` 认成 Node 服务，依次跑 `npm install`、`npm run build`（就是 `vite build`）、`npm start`
3. 加环境变量：`PUBLIC_DEMO=1`、`PERMISSION_PROFILE=strict`、`API_KEY=<限额 key>`
4. 生成域名，访问

### Hugging Face Spaces（无需绑卡，免费额度更大）

HF 用 **Docker SDK**，要求两件额外的事，所以没有默认启用：

- README 顶部要有 YAML front matter（`sdk: docker`、`app_port: 7860`）
- 应用必须监听 `app_port`（本项目的 `PORT` 是环境变量，设成 `7860` 即可）

仓库里的 `Dockerfile` 和 `PORT` 支持已经就绪，但 front matter 会污染 GitHub 首页的 README，所以更适合推到一个独立的 Space 仓库。要走这条路的话告诉我，我把 Space 版本准备好。

### Render（需要绑卡）

仓库里有现成的 [`render.yaml`](render.yaml)，原生 Node 运行时（不是 Docker），构建与启动命令就是本地验证过的那两条：

```
build: npm ci && npx vite build --config apps/web/vite.config.ts
start: node --experimental-strip-types --no-warnings apps/server/src/main.ts
```

### 前端怎么找到服务端

页面和 RPC 由同一个服务端托管时，前端按 `window.location` 推导地址（`https` → `wss:`），所以隧道、自定义域名、PaaS 分配的任何域名都能直接工作。只有前后端分域部署时，才需要在**构建期**用 `VITE_WS_URL` 覆盖。

> 这里曾经硬编码成 `ws://localhost:8787/rpc`：本机看一切正常，一旦挂到公网，每个访客的浏览器都去连**他自己电脑**的 localhost，页面永远停在「正在连接」。已改成按页面 origin 推导，并用 CDP 的 `Network.webSocketCreated` 验证过实际拨号地址。

### 公开实例的默认安全值

两个开关管两件事，**故意不合并**：

| 变量 | 默认 | 管什么 |
|---|---|---|
| `PUBLIC_DEMO=1` | 关 | **安全**：禁用所有子进程（忽略 `ALLOWED_PROGRAMS`）。公网 = 任何人都能点「允许」，不禁用等于把你的 shell 交给陌生人 |
| `LOCK_SETTINGS=1` | 跟随 `PUBLIC_DEMO` | **所有权**：`settings.update` 返回 `settings.locked`，访客不能把模型改到他自己的网关、也不能把 key 写进你的库 |

再配合 `PERMISSION_PROFILE=strict`（读也询问）和 `BUDGET_USD=0.2`（单会话硬上限）。**仍然建议线上用单独申请的限额 key**，审批卡是给访客自己点的，预算只是兜底。

拆开的理由很实际：**你自己**要在隧道上填 key，需要 `LOCK_SETTINGS=0`，但不需要把 shell 一起交出去。

```sh
# 配置阶段：能改设置，仍然不能执行命令
docker run -d --name botcrew -p 8787:8787 -v botcrew-data:/app/.data \
  -e PUBLIC_DEMO=1 -e LOCK_SETTINGS=0 botcrew

# 配完锁回去（卷里的配置还在）
docker rm -f botcrew && docker run -d --name botcrew -p 8787:8787 -v botcrew-data:/app/.data \
  -e PUBLIC_DEMO=1 botcrew
```

锁定时设置页**顶部**会说明原因、保存按钮置灰 —— 不再显示「策略引擎拒绝了这次操作」这种看了也不知道怎么办的提示。

**平台限制（如实说）**：免费实例会休眠，且磁盘是临时的 —— SQLite 存在实例里，重启/重新部署后会话历史会清空。本地跑 `npm run dev` 时历史是持久的；这条限制来自托管平台，不是代码。

### Docker（已实测通过）

```sh
docker build -t botcrew .
docker run -d --name botcrew -p 8787:8787 \
  -e PUBLIC_DEMO=1 -e PERMISSION_PROFILE=strict \
  -e DEV_PLAN_INJECT=1 -e SEED_DEMO_PLAN=1 \
  botcrew
# → http://localhost:8787
```

![容器里跑起来的界面](docs/ui-docker.png)

实测记录（这台机器，2026-12-09）：

| 项 | 结果 |
|---|---|
| 镜像 | 243 MB，构建 42 秒 |
| 启动 | migrations 自动执行、`/health` 返回 `{"ok":true}`、首页是真页面 |
| 业务链路 | WebSocket RPC 通、6 个 bot、种子群聊带 6 个成员 |
| 公开模式 | `settings.update` 被拒（`settings.locked`） |
| 计划注入 | `dev.injectPlan` 出 5 步 → 启动 → 无模型时按预期 blocked |
| 容器重启 | `docker restart` 后会话与消息仍在（`docker rm` 才丢） |

想持久化数据，挂两个卷：

```sh
docker run -d --name botcrew -p 8787:8787 \
  -v botcrew-data:/app/.data -v botcrew-workspace:/app/workspace \
  -e PUBLIC_DEMO=1 botcrew
```

**两个踩过的坑，写在这里省得你再踩：**

1. **Node 必须 ≥ 22.13。** `node:sqlite` 在 22.12 需要 `--experimental-sqlite`，否则容器启动即 `ERR_UNKNOWN_BUILTIN_MODULE`。所以 Dockerfile 用 `node:22-slim`（当前解析到 22.23.5），`.nvmrc` 与 `render.yaml` 的 `NODE_VERSION` 也统一到了 22.23.5，`engines` 收紧为 `>=22.13`。
2. **构建阶段要拷根 `tsconfig.json`。** `apps/web/tsconfig.json` 里 `extends: "../../tsconfig.json"`，漏了它 `vite build` 会报 `failed to resolve "extends"` —— 本地构建永远发现不了，因为根文件本来就在那儿。

**Docker Hub 连不通时**（国内常见，`registry-1.docker.io` 超时），从镜像源拉再打回标准 tag，Dockerfile 不用改：

```sh
docker pull docker.m.daocloud.io/library/node:22-slim
docker tag  docker.m.daocloud.io/library/node:22-slim node:22-slim
docker build -t botcrew .
```

实测可用的源：`docker.m.daocloud.io`、`docker.1ms.run`、`dockerproxy.net`。

## 结构

```
packages/
  protocol/       [cross]  zod 表即契约 + 同构 peer + 错误码 + 领域 schema
  policy/         [cross]  纯函数策略引擎 + 19 个 reasonCode + grant 匹配
  memory/         [L2]     两层记忆 + 知识库检索
  tools/          [L2]     12 个工具（文件/补丁/命令/抓取/SVG/MCP/记忆/技能）
  runtime/        [L3]     run 生命周期 + 模型端口 + 许可票 + prompt 分层
  orchestration/  [L4]     计划校验 + 确认门 + 引擎 + outbox + 验收
apps/
  server/         [L5]     RPC dispatcher + SQLite + 审批 + 审计 + 调度
  web/            [L5]     React 单页（无状态库、无 UI 库）
scripts/
  boundaries.ts            分层与禁令检查（进 npm run check）
  policy-matrix/           3 权限档 × 26 例 = 78 行黄金测试
  run-tests.ts             测试总入口（显式 import，不用 glob）
  demo.ts                  端到端冒烟：起服务、注入计划、跑到终态
```

依赖只能向下：`L5 → L4 → L3 → L2 → L1`，`cross` 只依赖 `cross` 与 `L1`。这条规矩由 `scripts/boundaries.ts` 在 `npm run check` 里强制，越界即失败。`node:child_process` 只允许出现在 `tools` 与 `server`。

---

## 八条经验，和它们落在哪个文件

| # | 经验 | 代码位置 | 为什么重要 |
|---|---|---|---|
| 1 | **架构规则是可执行的检查**，不是文档 | `scripts/boundaries.ts` | 200 行正则，让分层第一次有了「违反即红灯」的反馈 |
| 2 | **策略是纯函数**，只回答「能不能」 | `packages/policy/src/evaluate.ts` | 不弹窗不落库，才能被 78 行矩阵逐字节比对 |
| 3 | **拒绝必须能自证** | `scripts/policy-matrix/matrix.ts` | deny 的判定链里必须有同码 step，杜绝「碰巧拒绝」 |
| 4 | **授权是结构化 scope，不是「记住这个弹窗」** | `packages/protocol/src/domain.ts` `GrantScopeSchema` | 四档范围（一次/本轮/Bot/项目）靠存放位置表达 |
| 5 | **许可票绑定参数** | `packages/runtime/src/permit.ts` | 授权通过的是 A，执行必须逐字节等于 A，10 行堵住参数调包 |
| 6 | **计划是数据结构**，派发/验收/预算归程序 | `packages/orchestration/src/validate.ts` `engine.ts` | 12 条校验 + 自动验收项，模型绕不过去 |
| 7 | **消息走事务性 outbox** | `packages/orchestration/src/engine.ts` `pump()` | 状态变更与事件同事务，崩溃后按 seq 续上，重派发是幂等的 |
| 8 | **prompt 前缀必须稳定** | `packages/runtime/src/prompt.ts` | 记忆/知识库走引用消息，`assertStablePrefix` 在开发模式直接抛错 |

---

## 验证到什么程度

`npm run check` 的实际覆盖：

| 检查 | 内容 | 结果 |
|---|---|---|
| 类型 | `tsc` 全仓，`strict` + `erasableSyntaxOnly` + `noUncheckedIndexedAccess` | 0 报错 |
| 分层 | 8 个包、依赖方向、`node:child_process`/`node:fs` 权限、跨包相对路径 | 0 违规 |
| 策略矩阵 | 3 权限档 × 26 例 = 78 行，逐字节比对 + deny 自证 + 词表校验 | 通过 |
| 单元/集成测试 | peer 契约、grant 边界、许可票、补丁、12 条计划校验、引擎调度/重试/恢复/确认门、记忆分层、工具结果序列化 | 49/49 |
| 端到端（无模型） | `scripts/demo.ts`：起真实服务 → 注入计划 → 跑到终态 → 查审计 | 通过 |
| 端到端（真实模型） | `scripts/full-run.ts`：注入计划 → 自动放行审批 → 5 步跑完 | 通过（$0.0226） |
| 容器化 | `docker build` → `run` → `/health` → WebSocket RPC → `restart` 后数据仍在 | 通过（243 MB / 42s） |

**没有验证到的部分（如实说明）**：

- **MCP** 的客户端（`packages/tools/src/mcp.ts`）做过真实 stdio 冒烟，但服务端的进程托管与审批联动没有端到端跑过。
- **真实托管平台**（Zeabur / HF / Render）的部署没跑过 —— 需要账号；容器镜像本身是实测过的，配置见上面「部署」一节。

---

## 与 PiBot 的对应关系

| 本 demo | PiBot 对应 | 保留程度 |
|---|---|---|
| `protocol` 表即契约 + 同构 peer | `packages/protocol-base/src/core/peer.ts` | 完整（去掉 stream 模式） |
| `policy` 四段流水线 + 矩阵 | `packages/policy/src/core/*` + `tools/dev/policy-matrix` | 完整（13 → 5 种 grant） |
| 计划 DAG + 事务 outbox | `packages/protocol-base/src/groups/dynamic-plan.ts` + `orchestration/*` | 完整（去掉预算树与跨群） |
| 许可票 + 工具双门 | `packages/agent/src/extensions/pibot-tools.ts` | 完整 |
| `scripts/boundaries.ts` | `tools/dev/domain-boundaries.ts` | 保留 5 条核心规则（原 10 条） |
| 审计只存事实 | `packages/storage/src/permissions/audit.ts` | 完整 |
| prompt 分层 | `packages/agent/src/extensions/prompt-context.ts` | 完整 |
| **不做** | 沙箱宿主进程、E2EE/relay、电脑操作、IM 通道、Electron、238 个迁移 | — |

---

## 与最初设计的偏离

1. **计划存 JSON，不拆 `plan_steps` 表**。引擎每次都要整份计划，拆表只增加 join 和一致性负担。
2. **审批卡丢弃「本轮授权」和「一直允许」的 grant 由运行中的 run 回写**，而不是在 `approvals.resolve` 里就建好 —— 保证同一张卡只被消费一次。当前实现里 `resolveApproval` 返回的 `grantId` 恒为 `null`，`always` 分支的 grant 在 `authorize()` 里创建。
3. **前端加了一个 `node:crypto` 浏览器垫片**（`apps/web/src/shims/node-crypto.ts`）。协议包在模块顶层 `import { randomUUID }`，浏览器构建会失败；UI 从不生成 id，垫片只是让符号存在。
4. **并发是「按依赖并行、每个 run 内部串行」**，没有做跨 Bot 的全局调度器 —— demo 的规模不需要。

---

## 已知限制

- **Windows 没有系统级命令隔离。** `run_command` 只做了白名单程序 + 数组参数 + cwd 锁 + 超时 + 输出截断，UI 的权限页明确写了这一句。`SANDBOX=docker` 是个未接线的开关。
- **命令白名单挡不住程序自身的破坏力。** 例如 `node -e "..."` 仍然是 `node`。真正的防线是策略层的程序白名单与危险命令拒绝，工具层只能拒绝越界的 cwd。这是刻意暴露的边界，不是疏忽。
- **单进程服务端。** `brain` 没有像 PiBot 那样跑在独立进程里，所以一个 CPU 密集的工具调用会卡住 RPC。
- **`node:sqlite` 仍是实验特性**，只在 `apps/server/src/db.ts` 一个文件里封装，换 `better-sqlite3` 只需要改这里。
- **预算按计划生效**，没有做跨计划的总额度与实时计费校准。

---

## 常用命令

```powershell
npm run dev        # 服务端 8787 + Vite 5174
npm run check      # 类型 + 分层 + 矩阵 + 测试（不联网）
npm run e2e        # 端到端冒烟（起服务、注入计划、跑到终态）
npm run build      # 构建前端到 apps/web/dist，服务端会直接托管它
npm run matrix     # 只跑策略矩阵
npm run boundaries # 只跑分层检查
```

`npm run server` 单独起服务端（已构建前端时，直接访问 <http://localhost:8787>）。
