# innotitanCli

InnoCAD 桌面端的 Agent 内核探索：Rust 内核 + CLI，后续由 Electron 作为桌面壳调用。

```
crates/
  innotitan-protocol   内核与客户端之间的协议类型（事件流、JSON-RPC）
  innotitan-core       Agent 内核：模型调用、工具执行、渲染、上下文、会话
  innotitan-cli        命令行入口，二进制名 innotitan
bindings/              由协议类型生成的 TypeScript 类型
```

## 使用

需要本机 OpenSCAD（PATH 里的 `openscad`、`/Applications/OpenSCAD.app`，或用 `OPENSCAD_BIN` / 配置 `openscadPath` 指定）。

```bash
innotitan config                                   # 查看生效的配置和凭据来源
innotitan login                                    # 浏览器登录，令牌写入 auth.json；logout 退出
innotitan tiers                                    # 列出档位
innotitan exec -C ./demo "做一个 20mm 的立方体"
innotitan exec -C ./demo --resume last "改成 30mm"  # 接着这个项目最近的会话
innotitan exec -C ./demo --tier high --json "..."  # 输出协议事件
innotitan exec -C ./demo --tier high --image ref.png "照着图做"  # 附参考图（可重复，最多 4 张，档位要支持看图）
innotitan sessions -C ./demo                       # 列出会话（--all 列全部）；sessions show <ID> 查看内容
innotitan render -C ./demo                         # 只渲染，输出诊断和几何报告
innotitan app-server                               # JSON-RPC 服务，供桌面端调用
```

开发时用 `cargo run -p innotitan-cli -- <命令>`，或 `cargo build` 后用 `target/debug/innotitan`。

### 会话和上下文

每段对话存成 `<配置目录>/sessions/<会话 ID>.jsonl`（只追加，权限 0600），`exec` 结束时会打印会话 ID。
`--resume` 接受完整 ID、唯一前缀或 `last`，恢复时沿用上次的档位。

回放历史时按 Web 端的规则压缩：最近 7 轮完整回放，更早的折叠成一段摘要；不回放思考过程；
历史里改代码的工具调用只保留路径和长度（文件当前内容每轮都会重新给模型）。后端报上下文超长时
再压一次重试。详见 [docs/plan.md](docs/plan.md) 的"P2 进度"。

### 工具

除了文件和渲染工具，内核还提供：

- `get_preview_screenshot`、`get_orthographic_views`、`get_section_view`：用 OpenSCAD 出 PNG，
  尺寸、视角和拼图版式同 Web 端。只在支持看图的档位提供（`innotitan tiers` 里标"看图"）。
- `web_search`：只在支持搜索的档位提供。在独立请求里用模型服务的原生搜索，只发查询，不带项目和对话内容。
- `update_design_state`：结构化设计状态，每轮放进 `<turn_context>`，历史被压缩后关键事实还在。
- `ask_user`：一轮中途向用户提问。`exec` 在终端里直接问（标准输入和标准错误都是终端、
  提示词不是从标准输入读的、没加 `--json` 时）；app-server 见下文。
- `inspect_geometry` 的 `model_mode`：多零件模型（`// @studio {"role":"model_mode"}` 下拉）临时切到
  装配或拆件模式渲染检查，不改文件；拆件模式给出 PASS/FAIL（每件着地、封闭、间距至少 5）。
- 规格驱动建模：`enable_modeling_tools` 入口，调用后下一步才发 8 个工具（`get/set/validate_modeling_spec`、
  `list/get_modeling_template`、`list_model_parts`、`measure_model_parts`、`bind_modeling_measurement`）；
  对话里用过、台账有内容或源码有 `part_id` 标记时一开始就给全。台账存在
  `<配置目录>/modeling/`，按项目和渲染目标分文件（Web 端存在浏览器本地存储）。
- `analyze_reference_images`、`compare_reference_to_render`：本轮有参考图时提供（新附的，或设计状态
  `reference-reconstruction` 还在用的，最多 4 张）。都在独立请求里看图，用 JSON Schema 要结构化输出；
  控制器先强制分析，每次改几何后强制对比。
- `validate_step_export`：可编辑 STEP 重建校验，交给宿主做（复用 Web 端的导出代码），只有 app-server
  客户端声明能做时提供；`exec` 没有。

### app-server

标准输入输出上的 JSON-RPC 2.0，每行一条消息。先 `initialize`，然后 `thread/start {projectRoot}` 或
`thread/resume {threadId}`，再 `turn/start {threadId, text}`：响应里是 `turnId`，随后按顺序推送
`turn/started`、`item/started`、`item/delta`、`item/completed`……直到 `turn/completed`、`turn/failed`
或 `turn/interrupted`，每条通知的参数都带 `threadId`。完整方法表见
[crates/innotitan-protocol/src/rpc.rs](crates/innotitan-protocol/src/rpc.rs)，TS 类型见 `bindings/index.ts`
（`cargo test -p innotitan-protocol` 重新生成）。

客户端在 `initialize` 里声明 `"capabilities": {"askUser": true}` 后，模型可以调用 `ask_user`：
服务端发请求 `item/tool/requestUserInput {threadId, turnId, itemId, questions}`（ID 形如 `srv-1`），
客户端回 `{"answers": [{"kind": "option", "index": 1} | {"kind": "custom", "text": "…"} | {"kind": "skipped"}]}`，
这一轮接着跑。回错误等于全部跳过；要停下用 `turn/interrupt`。

声明 `"stepExport": true` 后，模型可以调用 `validate_step_export`：服务端发
`item/tool/validateStepExport {threadId, turnId, itemId, projectRoot, target}`，客户端做完 STEP 重建后回
`{valid, stale?, target?, bytes?, meshedRegions?, message}`（同 Web 端 `validateStepForAi`），只有这些字段交给模型。

`turn/start` 可带 `images: [{filename, mediaType, data, width?, height?}]`（base64，最多 4 张）。档位不支持看图时
请求直接报参数错误。图随对话保存，`thread/resume` 返回的轮次里带 `images`。

声明 `"render": true` 后，渲染和截图都交给客户端（桌面端的 OpenSCAD WASM）：服务端发
`render/run {projectRoot, files, overrides, target, view}`，客户端回 `{output, stderr}`（OFF 或 SVG 文本和
OpenSCAD 的标准错误，诊断由内核解析）；`render/snapshot` 多一个 `camera`，回 `{png, stderr}`（PNG 的 base64）。
超时 180 秒；这一轮被中断或超时时，服务端发通知 `$/cancelRequest {id}`。

其他方法：

- `initialize` 可带 `protocolVersion`（现在是 1），和服务端不一致时报 `-32005`，结果里有服务端的 `protocolVersion`。
- 账号：`account/read`；`account/login/start {mode?, preferLoopback?}` 返回 `browserUrl`，客户端用浏览器打开，之后推
  `account/login/progress`、`account/login/completed`，成功时再推 `account/updated`；`account/login/cancel`、
  `account/logout`。凭据和 `innotitan login` 共用 `~/.innotitan/auth.json`，多个进程同时刷新时用文件锁串行。
- 项目文件：`project/files/list`、`project/files/read`（带 `revision`）、`project/files/write`（带
  `expectedRevision` 时对不上报 `-32006`）。模型或客户端改了文件后推 `project/filesChanged`。
- `modeling/report {threadId}`：最近一次规格验收报告的 HTML。
- 同一个项目目录里，渲染目标相同（或有一方没有渲染目标）的对话同时只能跑一个，否则 `turn/start` 报 `-32004`；
  正在跑的一轮可能改到某个文件时，写这个文件也报 `-32004`。

```bash
printf '%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}' \
  '{"jsonrpc":"2.0","id":2,"method":"thread/list","params":{}}' | innotitan app-server
```

### 配置

配置目录默认 `~/.innotitan`，可用 `INNOTITAN_HOME` 改。优先级：命令行参数 > 环境变量 > 配置文件。
第一次运行任何命令时，缺少的 `settings.json`、`auth.json` 会自动写入模板（空值表示未设置），已有的文件不会被改动。

`settings.json`：

```json
{ "apiBase": "https://cad.example.com", "tier": "low", "openscadPath": "/path/to/openscad" }
```

`auth.json`（权限 0600，结构与 Electron 的 `SavedAuth` 一致）：

```json
{
  "origin": "https://cad.example.com",
  "tokenSource": "desktop",
  "session": {
    "accessToken": "...",
    "refreshToken": "...",
    "accessTokenExpireAt": 1764900000000,
    "user": { "userId": "123", "username": "..." }
  }
}
```

#### 直连模型服务

在 `auth.json` 里加 `anthropic` 一节并填上 `apiKey`，内核就直接请求 Anthropic 协议的 `/v1/messages`，不用登录，
也不用配后端地址；删掉密钥就恢复走后端。`innotitan config` 会显示现在走哪条路。

```json
{
  "anthropic": {
    "baseUrl": "https://api.anthropic.com",
    "apiKey": "...",
    "model": "claude-opus-5-6"
  }
}
```

- `baseUrl` 可以换成兼容 Anthropic 协议的网关；网关用 `Authorization: Bearer` 时把 `apiKey` 换成 `authToken`。
- 可选：`maxTokens`（默认 64000）、`effort`（`low` 到 `max`，不写用模型默认）、`thinking`（默认 `true`，
  模型或网关不支持自适应思考时设 `false`）、`images`（默认 `true`，模型不能看图时设 `false`）。
- 只有一个档位 `direct`，没有联网搜索。系统提示词用内置的 `core/system_prompt.md`（取自 CAD 仓库的默认版），
  不含后台改过的内容。

#### 登录令牌

- `tokenSource`：`web`（默认，网页登录的令牌，刷新走 `/api/sso/token/refresh`）或 `desktop`（桌面 SSO 登录，走 `/api/sso/desktop/token/refresh`）。
- 访问令牌过期前 60 秒自动刷新；请求被 401 拒绝时串行刷新一次再重发。刷新后的新令牌写回 `auth.json`。
- `origin` 与当前后端地址不同时不使用这份凭据。
- 也可以不写文件，用环境变量：`INNOTITAN_API_BASE`、`INNOTITAN_ACCESS_TOKEN`、`INNOTITAN_REFRESH_TOKEN`、`INNOTITAN_TOKEN_SOURCE`。这时刷新只在内存里，不落盘。

- `innotitan login` 走后端的桌面登录接口（需要后端开启 `SSO_DESKTOP_LOGIN_ENABLED`），写入 `tokenSource: desktop`。
  后端支持本机回环回调时，浏览器登录完直接跳回 `http://127.0.0.1:<端口>/callback`；后端不支持、SSH 登录、
  加了 `--no-browser` 或浏览器打不开时，改为轮询后端，网址可以在任意机器的浏览器里打开。

项目目录没有 `.scad` 文件时会创建带起始代码的 `main.scad`。渲染目标记在 `<项目>/.innotitan/project.json`；
设备 ID 记在 `<配置目录>/device-id`。

OpenSCAD 藏在 `RenderBackend` 接口后面（`core/render/`），现在用系统里的程序，以后可以换成内置版本。

## 代码

| 模块 | 内容 | 对应 CAD 仓库 |
|---|---|---|
| `core/responses.rs`、`sse.rs` | Responses 请求、SSE 流解析、错误分类、流卡住检测 | `aiProviderTransport.ts`、`openAiResponsesCompatibility.ts`、`agentRuntime/` |
| `core/anthropic.rs`、`system_prompt.md` | 直连 Anthropic Messages 协议：请求和流的转换、内置系统提示词 | `defaultSystemPrompt.ts` |
| `core/agent.rs` | 一轮的主循环：上下文注入、工具执行、重试、压缩、空回复催促、预算 | `useAiAgent.ts` |
| `core/history.rs` | 按轮保存的历史和回放压缩 | `aiMessages.ts` 的 `messagesToModelMessages` |
| `core/session.rs` | 会话文件读写、列表、按前缀查找 | — |
| `core/runtime.rs` | 开新对话、恢复对话、每轮落盘（`exec` 和 `app-server` 共用） | — |
| `core/login.rs`、`loopback.rs` | 桌面登录（PKCE）：轮询事务、本机回环回调、应用协议回调 | `backend/src/sso/desktopLoginRoutes.ts` |
| `core/tools/mod.rs` | 文件和建模工具，按档位能力组装工具列表 | `aiService.ts` 的 `buildTools` |
| `core/tools/vision.rs` | 截图、三视图拼图、剖面 | `aiService.ts`、`studioTooling.ts` |
| `core/tools/web_search.rs` | 独立的原生搜索请求、来源整理 | `aiService.ts` 的 `buildAgentWebSearchTools` |
| `core/tools/design_state.rs` | 设计状态的校验、修补和注入 | `aiDesignState.ts` |
| `core/tools/ask_user.rs` | 提问的校验、回答结果；宿主实现 `UserPrompter` | `aiAskUser.ts` |
| `core/tools/multipart.rs` | 多零件约定、装配/拆件模式切换、拆件检查 | `multipartModeling.ts` |
| `core/tools/modeling.rs`、`core/modeling/` | 规格台账、模板、零件解析/隔离/量测、验收报告 | `services/modeling/` |
| `core/tools/reference.rs` | 参考图分析和对比的独立请求、结构化输出修复 | `aiVisualReference.ts`、`structuredOutputRecovery.ts` |
| `core/tools/step.rs` | STEP 校验的定义和结果整理；宿主实现 `StepValidator` | `validateStepForAi` |
| `core/edit.rs` | `apply_edit` 的精确替换 | `resolveExactReplacement` |
| `core/render/` | 渲染接口、缓存和诊断；`native.rs` 调系统 OpenSCAD | `render.rs`、`renderService.ts` |
| `core/mesh.rs` | OFF 网格几何分析 | `utils/meshAnalysis.ts` |
| `core/tiers.rs` | 档位列表和预算 | `aiTierCatalog.ts` |
| `core/config.rs`、`auth.rs` | 配置文件、凭据、令牌刷新 | `authStore.ts`、`apiClient.ts`、`apps/electron/src/auth.ts` |
| `protocol/rpc.rs` | app-server 的 JSON-RPC 消息和方法参数 | — |
| `cli/app_server.rs` | app-server：请求分发、并行对话、通知写出、向客户端提问、账号、项目文件、客户端渲染 | — |
| `cli/ask.rs` | `exec` 在终端里回答 `ask_user` | — |

```bash
cargo test            # 单元测试 + 假后端、假 OpenSCAD 的端到端测试（含 app-server 跨进程恢复），并重新生成 bindings/
# 用本机 OpenSCAD 出截图、三视图、剖面，PNG 写到指定目录供目测：
INNOTITAN_SNAPSHOT_OUT=/tmp/shots cargo test -p innotitan-core --test vision_openscad -- --ignored
# 用本机 OpenSCAD 跑多零件检查和规格工具（台账、零件量测、绑定、验收报告）：
cargo test -p innotitan-core --test modeling_openscad -- --ignored --nocapture
```

方案见 [docs/plan.md](docs/plan.md)。
