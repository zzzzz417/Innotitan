# 桌面端 Agent 内核方案

状态：探索中（2026-12-05）

> **2026-12-24 调整：先完全脱离后端。** 为了不等后端排期，内核只保留直连 Anthropic 协议这一条路，登录、令牌刷新、
> 后端档位、Responses 接口、联网搜索都删了；桌面端不登录，社区、公告、个人模板、反馈、计费入口去掉。模型在使用时选，不写在配置里。协议版本升到 3。
> 下文涉及登录、档位和后端接口的部分是之前的设计，留作以后接回时参考；对应代码在 `main` 的 `3a0955a`。
> 渲染接口 `RenderBackend` 改成独立 crate `innotitan-render` 里的 `RenderEngine`，下文的旧名字指的就是它。
> 命令行不带子命令时进入交互界面（TUI，`crates/innotitan-cli/src/tui/`），直接用内核的 `Runtime`，不经过 app-server。
> 现状以 [README.md](../README.md) 为准。

## 1. 目标

InnoCAD 的 Web 端继续保留。桌面端另走一条路：

- **Rust CLI 作为 Agent 内核**：调用模型、执行工具、本地渲染、保存会话，都在内核里完成。
- **Electron 作为桌面壳**：只负责窗口、界面和系统集成，Agent 逻辑全部交给内核。
- 整体结构参照 Codex：一个内核，多个客户端（终端、Electron，以后可能还有 IDE 插件），客户端和内核之间走一套固定的协议。

内核和桌面应用（`apps/desktop`）都放在这个仓库：协议、内核、界面一起改、一起测。桌面端以 Web 端为模板新建，暂不与 Web 端同步。

### CAD 主仓库

| 项目 | 值 |
|---|---|
| 本地路径 | `~/project/innotitan/temp/aisoc-aistudio-cad-V3` |
| 远程 | `codeup.aliyun.com:6704f4584c8542297fbbf818/innotitan/aisoc-aistudio-cad-V3.git` |
| 主分支 | `master` |
| 本文依据的提交 | `31b8897d`（Merge #73，Electron 浏览器登录） |

下文出现的 `apps/...`、`backend/...`、`scripts/...` 路径都是相对主仓库根目录的。

## 2. 现状（来自 CAD 主仓库，2026-12-05）

| 部分 | 现状 |
|---|---|
| Agent 逻辑 | 全部是 TypeScript，在 `apps/ui` 前端里，核心代码约一万行：`hooks/useAiAgent.ts`、`services/aiService.ts`、`utils/aiTurnState.ts`、`utils/aiMessages.ts`、`services/agentRuntime/` 等。用的是 Vercel AI SDK。 |
| 模型接口 | 只有一种：自家后端的 `/api/ai/models/*`，OpenAI Responses 兼容、无状态（`store: false`）。模型密钥只在后端。 |
| 系统提示词 | 由后端代理统一注入（`backend/src/aiProxy/systemPrompt.ts`），在管理后台配置。客户端不需要带提示词。 |
| 档位列表 | `GET /api/ai/tiers`，每次对话前刷新。 |
| Electron | 薄壳：系统浏览器 SSO 登录（PKCE），凭据存系统加密存储，登录后打开线上 Web 工作区。渲染用 Web 的 WASM。 |
| Tauri | 打包版本基本不可用：API 地址取 `window.location.origin`，打包后是 `tauri://localhost`，AI、登录、云同步都连不上。Rust 代码仍能编译，`render.rs`（原生 OpenSCAD 渲染）和 `mcp.rs`（本机 MCP 服务）可作参考。 |

## 3. 整体结构

```
┌────────────── Electron ──────────────┐      ┌──────── 终端 ────────┐
│ 渲染进程：本地打包的 React UI          │      │ innotitan exec "..." │
│   └ WASM OpenSCAD、three.js 截图       │      │ innotitan login      │
│ 主进程：管理唯一的内核进程，转发消息     │      └──────────┬───────────┘
└──────────────────┬───────────────────┘                 │
                   │ JSON-RPC 2.0 over stdio             │ 进程内调用
                   │ （渲染、STEP 反向请求给 Electron）    │
                   ▼                                     ▼
          ┌──────────────── innotitan-core ────────────────┐
          │ Agent 主循环 · 工具 · 会话 · 凭据 · 渲染接口      │
          │ （CLI 用原生 OpenSCAD，桌面端交给 Electron）      │
          └──────────────────────┬─────────────────────────┘
                                 │ HTTPS（Responses SSE、tiers、SSO、云同步）
                                 ▼
                         CAD Fastify 后端
```

### 仓库结构

| crate | 内容 |
|---|---|
| `innotitan-protocol` | 内核与客户端之间的消息类型。TypeScript 类型由这里自动生成（`ts-rs` 或 `schemars`），给 Electron 用。 |
| `innotitan-render` | 编译渲染引擎的接口，以及 OpenSCAD 和内置引擎两个实现（2026-12-24 从 core 拆出，方便换引擎）。 |
| `innotitan-export` | 把带颜色的网格写成 GLB、3MF、STL、OBJ（2026-12-24 新增；STEP 先不做）。不碰磁盘，不依赖引擎。 |
| `innotitan-sim` | 静力仿真，单个零件或装配体（2026-12-24 新增；热、运动以后再做，流体先不做）。不碰磁盘，不依赖引擎。 |
| `innotitan-scad` | OpenSCAD 语言的 Rust 实现（内置引擎）。没装 OpenSCAD 时自动使用，也可用 `settings.json` 的 `engine` 指定。 |
| `innotitan-core` | Agent 主循环、Responses 客户端、工具、会话存储。 |
| `innotitan-cli` | 命令行入口，二进制名 `innotitan`：`exec`、`login`、`app-server` 等子命令。 |

## 4. 技术选型

**不用 Agent 框架，主循环自己写。** Codex 的 Rust 内核也是这样做的。原因：

- 我们只对接一个接口（自家后端的 Responses 协议）。框架最大的价值是兼容多家模型，这一点我们用不上。
- 真正复杂的行为都是定制的，框架只会碍事：
  - 流卡住后从已完成的步骤恢复；
  - `ask_user` 暂停对话，等用户回答后继续；
  - 按修订版本校验的代码修改；
  - 对话路由 ID 和 epoch 的传递。

计划使用的库：

| 用途 | 库 |
|---|---|
| 异步运行时 | `tokio` |
| HTTP 和 SSE | `reqwest` + SSE 解析（如 `eventsource-stream`） |
| 序列化 | `serde` / `serde_json` |
| 命令行 | `clap` |
| MCP | 官方 `rmcp` |
| 生成 TS 类型 | `ts-rs` 或 `schemars` |

## 5. 协议草案

参照 Codex app-server：JSON-RPC 2.0，按行分隔，走 stdio。下面只是起点，实现时再细化。

**客户端 → 内核（请求）**

| 方法 | 作用 |
|---|---|
| `initialize` | 握手，交换版本和能力 |
| `thread/start`、`thread/resume`、`thread/list` | 新建、恢复、列出对话 |
| `turn/start` | 发送一条用户消息，开始一轮 |
| `turn/interrupt` | 中止当前一轮 |

**内核 → 客户端（通知）**

| 方法 | 作用 |
|---|---|
| `turn/started`、`turn/completed` | 一轮的开始和结束，结束时带用量和耗时 |
| `item/started`、`item/delta`、`item/completed` | 文本、思考、工具调用、文件修改等条目的流式更新 |

**内核 → 客户端（请求，需要客户端回复）**

| 方法 | 作用 |
|---|---|
| `askUser` | 弹出选项卡片，等用户回答 |
| `preview/screenshot` | 请界面截一张 3D 预览图 |
| `approval/request` | 需要用户确认的操作 |

第三类是关键：有些工具只能由界面完成，比如 Three.js 截图、视图标注、测量，内核要能反过来请求客户端。没有界面时（`exec` 模式），这类请求要有明确的降级办法，比如截图改用 OpenSCAD 导出 PNG，或者直接返回"不支持"。

## 6. 需要迁移的工具和行为

### 工具（来自 `apps/ui/src/services/aiService.ts` 等）

| 类别 | 工具 | 由谁执行 |
|---|---|---|
| 项目与文件 | `get_project_context`、`list_folder_contents`、`read_file`、`create_file`、`apply_edit`、`replace_file`、`set_render_target`、`update_project_name` | 内核 |
| 渲染与检查 | `get_diagnostics`、`inspect_geometry`、`get_orthographic_views`、`get_section_view` | 内核（原生 OpenSCAD） |
| STEP | `validate_step_export` | 反向请求客户端（复用 Web 端 OpenCascade 导出） |
| 参考图 | `analyze_reference_images`、`compare_reference_to_render` | 内核发起独立的看图请求 |
| 建模规格 | `enable_modeling_tools`、`get_modeling_spec`、`set_modeling_spec`、`validate_modeling_spec`、`list_modeling_templates`、`get_modeling_template`、`list_model_parts`、`measure_model_parts`、`bind_modeling_measurement`、`set_measurement_unit` | 内核 |
| 依赖界面 | `get_preview_screenshot`、`ask_user` | 反向请求客户端 |
| 联网 | `web_search` | 内核发起一个独立的后端请求 |

### 主循环的行为（详见 CAD 仓库 `CLAUDE.md` 第 5、10、11 条）

- [x] Responses SSE 流式解析，包括思考摘要和不透明的 reasoning 回传
- [x] 修改前编译检查，修改后等待重新渲染，把几何结果附在工具结果里
- [x] `apply_edit` 的唯一精确匹配、CRLF/LF 统一、过期修改拒绝
- [x] 每轮先加载项目上下文，把 `<turn_context>` 附在最新用户消息后面（保持提示词前缀可缓存）
- [x] 可重试错误和流卡住检测：从已完成的步骤继续，带退避
- [x] 上下文超长时压缩历史再重试（简化版：早先各轮只留文字）
- [x] 空回复催促最多两次，然后报错
- [x] `ask_user` 暂停与恢复（终端直接问；app-server 反向请求客户端）
- [x] 对话路由 ID、epoch、tier 的传递（保存到磁盘留给 P2 的会话存储）
- [x] 每轮用量和分步耗时
- [x] 401 时串行刷新 token 并重试一次；过期前 60 秒主动刷新，新令牌写回 `auth.json`

### P1 进度（2026-12-05）

已完成：内核主循环、Responses 客户端、`innotitan exec` / `tiers` / `render`，以及这些工具：
`get_project_context`、`list_folder_contents`、`read_file`、`create_file`、`apply_edit`、`replace_file`、
`set_render_target`、`get_diagnostics`、`inspect_geometry`（仅 current 模式）、`set_measurement_unit`。
工具名、参数和说明与 TS 版逐字一致；`inspect_geometry` 的报告文本也逐字一致。

还没做：
- 截图类工具（`get_preview_screenshot`、`get_orthographic_views`、`get_section_view`）：要么反向请求客户端，要么用 OpenSCAD 导出 PNG。
- 建模规格类工具、多零件 `model_mode`、`validate_step_export`、`update_project_name`、`update_design_state`、`web_search`、`ask_user`。
- 思考预算耗尽后的恢复步骤（Web 端的 reasoning recovery）、按轮回放时裁剪旧截图。
- 动态上下文只保留了现有工具适用的部分，和 Web 端不完全相同；评测对比时要考虑这一点。
- 原生渲染已在本机 OpenSCAD 2026.10.11 上验证，并在本地后端上跑通多轮建模。
- 配置和凭据：`settings.json`、`auth.json` 已支持（见 README）。

### P2 进度（2026-12-05）

已完成：
- **渲染抽象**：`RenderBackend` 接口，现在的实现是系统里的 OpenSCAD（`render/native.rs`），换成内置版本或 WASM 只需另写一个实现。
- **上下文管理**（`history.rs`）：历史按轮保存，回放规则移植自 Web 端 `messagesToModelMessages`：最近 7 轮完整回放，更早的折叠成摘要，历史文字不超过 48000 字符、估算 token 不超过 96000−16000；不回放 reasoning；工具结果截到 8000 字符；失败后原样重发的那一轮不回放；后端报上下文超长时强制压缩（只留 3 轮）再重试。
  - **和 Web 端有意不同的一处**：Web 把历史里的 `apply_edit` / `replace_file` / `create_file` 换成一句助手文字 `[Historical tool activity: ...]`。在本地后端实测，模型会模仿这句话"假装"改了文件，而不真的调用工具（第二轮回复里写着改好了，文件没变）。内核改成保留成对的调用和结果，只把参数里的源码换成 `[omitted: N characters]`，同样的两轮对话改后正常调用了 `apply_edit`。Web 端可能也值得这样改。
- **会话存储**（`session.rs`）：`~/.innotitan/sessions/<threadId>.jsonl`，只追加；记录对话头、档位 epoch、每一轮（回放条目 + 展示条目 + 用量 + 状态）、匿名路由令牌。没说过话的对话不落盘。`innotitan exec --resume <ID|前缀|last>`、`innotitan sessions [show]`。恢复时沿用上次的档位和 epoch，换档位开新 epoch（同 Web 端）。
- **一轮的结局**区分完成、失败、中断（新增 `turn/interrupted` 事件），三种都写进历史。
- **`innotitan login` / `logout`**：走后端的桌面登录事务接口（`/api/sso/desktop/sessions` → 轮询 `status` → `complete` → `ack`），PKCE S256，令牌写入 `auth.json`（`tokenSource: desktop`）。用假后端测过全流程；本地 Docker 后端没开 `SSO_DESKTOP_LOGIN_ENABLED`，还没对真 SSO 跑过。
  - Electron 当前用的是另一条路：浏览器回调 `innocad://auth/callback` + `/api/sso/desktop/exchange`，需要注册应用协议，CLI 用不了。后端文档说事务接口"仍用于兼容"，如果以后下线，CLI 登录要跟着改（或改由 Electron 登录后写 `auth.json`）。
- **`innotitan app-server`**：标准输入输出上的 JSON-RPC 2.0，方法 `initialize`、`tiers/list`、`thread/start`、`thread/resume`、`thread/list`、`thread/setTier`、`turn/start`、`turn/interrupt`；一轮中的事件作为通知推送，参数带 `threadId`。不同对话可以并行，同一对话同时只跑一轮。端到端测试：两个进程先后开对话、恢复、换档位继续。
- **协议 TS 类型**：ts-rs 生成到 `bindings/`（`cargo test -p innotitan-protocol`），`index.ts` 里有请求映射 `ClientRequests` 和通知类型 `ServerNotification`。

还没做：
- `app-server` 里的登录（`account/login` 之类）。现在需要先在终端 `innotitan login`，或由 Electron 写 `auth.json`。
- 测量单位（`set_measurement_unit`）没有随会话保存，恢复后回到 mm。
- 会话的删除、重命名、云同步。
- `bindings/` 还没用 TypeScript 编译器检查过（本机没装 tsc）。

### 工具补全进度（2026-12-05）

已完成：
- **截图类**：`get_preview_screenshot`、`get_orthographic_views`、`get_section_view`。Web 端用浏览器里的 three.js 截图，内核用 OpenSCAD 导出 PNG（`RenderBackend::snapshot`）：截图 1200×900，2D 换成俯视 1200×630；三视图按 Web 版式拼成 2 列，每格 600×450，左上角标签；剖面把网格和一个大立方体求交，切面红色，默认视角正对切面（同 `defaultSectionView`）。用真 OpenSCAD 出图目测过视角、颜色和切面（`tests/vision_openscad.rs`）。只在支持看图的档位提供。
  - 工具结果带图片时按 Web 的 `imageToolModelOutput` 发成内容数组（`input_image` + `input_text`）；后端对 Chat 和 Responses 上游都能转发。在真后端上验证过：模型能从三视图说出颜色、孔在哪一面、柱子在哪个角。
  - 回放历史时只保留本轮和最近一个带图的历史轮次的图片，其余换成 `{"image_omitted":true,"width","height"}`（宽高读 PNG 头）。
- **`web_search`**：同 Web 的 `buildAgentWebSearchTools`：独立请求，只带原生搜索工具 `{"type":"web_search",...}` 和检索提示词（`x-cad-system-prompt-mode: client`，`instructions` 字段），结果 `{query, answer, sources, citationInstruction}`，来源去掉用户名、密码、锚点，最多 10 个。只在支持搜索的档位提供。用假后端测过；**本地后端目前没有支持搜索的档位，还没对真搜索跑过**。
  （2026-12-24 起改为直连：独立请求带模型服务自带的 `web_search_20250305`，见 `tools/web_search.rs`；在第三方网关的 GPT 模型上实测能搜。）
- **`update_design_state`**：校验和修补同 `aiDesignState.ts`；每轮把历史里最近一次的状态放进 `<turn_context>`（同 `formatAiDesignStateForPrompt`）。
- **`ask_user`**：校验同 `aiAskUser.ts`；内核只定义 `UserPrompter` 接口，由宿主实现。
  - `exec`：终端里逐题问，输入编号、自己的答案或回车（用推荐项）。在真后端上跑通：模型问 4 题，拿到回答后写进设计状态。
  - `app-server`：`initialize` 声明 `capabilities.askUser` 后，服务端发请求 `item/tool/requestUserInput`（命名参考 Codex），客户端回 `{answers}`。中断时请求作废，晚到的响应忽略。
  - **和 Web 端有意不同的一处**：实测模型有时不设 `recommended`，而把"（推荐）"写进选项文字，用户跳过时就没有推荐项可用。内核在没有任何选项带标志、且恰好一个选项文字以推荐标记结尾时，把它当作推荐项并去掉标记。
- **动态上下文**按 Web 端补上了看图、搜索、提问、设计状态相关的句子，按本轮实际提供的工具取舍。
- 协议：`Item::ToolCall` 加了可选的 `images`；TS 类型新增 `ServerRequests`、`AskQuestion`、`AskAnswer` 等。

不做：`update_project_name`（桌面端项目在本地，改名没有意义）。

第二批（同日完成）：
- **多零件**：`inspect_geometry` 的 `model_mode`（`multipart.rs`，同 `multipartModeling.ts`）：解析 `// @studio {"role":"model_mode"}` 下拉，临时改值渲染，不写文件；拆件模式按 Web 规则判 PASS/FAIL。动态上下文加了 `MULTIPART_MODELING_GUIDANCE`。
- **规格驱动建模**（`modeling/`、`tools/modeling.rs`，同 `services/modeling/`）：台账契约和校验、用户引文核对（NFKC、ASCII 词边界同 JS）、乐观并发保存、网格证据（焊接、投影视图、圆柱孔识别）、验收报告和 HTML 导出、25 个模板（正文从 TS 原样抽出）、零件解析（tree-sitter-openscad，求值器、变换矩阵、出现位置隔离、稳定 ID 和 datum）、单件量测（轴向长度、径向包络直径）。
  - 按需加载同 Web 端 deferred tools：一开始只给 `enable_modeling_tools`，成功后下一步加 8 个工具；对话里用过、台账有内容或源码有 `part_id` 标记时一开始就给全。动态上下文给入口说明或流程说明。
  - 台账存 `<配置目录>/modeling/<sha256(项目根, 渲染目标)>.json`（Web 端在浏览器本地存储）。
  - 用真 OpenSCAD 跑通过（`tests/modeling_openscad.rs`）：拆件 PASS、列零件、量转子径向直径 30.0001、写台账、绑定、验收 4 项通过。公差 0 时 30.0001 判不符，同 Web 端（相对误差 1e-9）。
  - **和 Web 端有意不同**：求值器处理浮点字面量（Web 端只认 `decimal` 节点，`1.5` 之类会变成未解析）；隔离失败时报错，不静默退回整份源码量测。
- **参考图**（`tools/reference.rs`，同 `aiVisualReference.ts`）：用户附图进 `turn/start.images` 和 `exec --image`，存在轮次记录里；用户消息按 Web 顺序放说明和清单、原文、图；回放时只有本轮和最近一个带图的历史轮保留图，其余换成 `[Earlier reference image omitted …]`。生效参考图同 Web：最近 32 张里本轮新附或设计状态还在用的，取最后 4 张。分析和对比是独立请求（`x-cad-system-prompt-mode: client`，`text.format` 严格 JSON Schema），回复修复同 `structuredOutputRecovery.ts`，最多两次。对比用正交四视图，失败退回预览截图。控制器（`policy.rs`）强制先分析、改几何后对比。档位不支持看图时拒绝带图。**还没在真后端上跑过。**
- **`validate_step_export`**：交给宿主。app-server 客户端声明 `capabilities.stepExport` 后发 `item/tool/validateStepExport`，结果只保留 `validateStepForAi` 的字段。`exec` 不提供。动态上下文加了 `STEP_MODELING_GUIDANCE`（只在提供工具时）。
- Responses 请求加了 `text.format`；`ContentPart` 加了 `input_image`；工具列表和动态上下文顺序对齐 Web 端。

还没做：
- Electron 端实现 `item/tool/validateStepExport`（调 Web 端的 STEP 导出）和模型报告 HTML 导出入口（内核有 `Toolbox::modeling_report_html`，还没有 RPC 方法）。
- Web 端动态上下文里导入加工件（imported machining）的说明：桌面端还没有导入流程，先不加。
- 观察到一次：真后端上模型连续十几次调用 `get_orthographic_views` 不给回答（超时被杀，没有落盘）；同样的提示词重跑两次都一步就答对了，没能复现。如果再出现，先看是不是档位换到了不支持看图的备用模型。

## 7. 桌面端决策（2026-12-05 已定）

| 事项 | 决定 | 说明 |
|---|---|---|
| 界面 | 整套搬 Web 端界面（2026-12-06 改） | CAD 仓库 `apps/ui` 原样放在 `apps/ui`，`apps/web` 的覆盖层放在 `apps/desktop/src/renderer`，Vite 插件按 Web 端同样的规则替换模块。只去掉云同步（项目和对话的上传、云端列表），社区、分享、计费、统计照留，`/api` 由主进程代理到后端。本地打包，不加载远程网页。 |
| 项目 | 一个目录一个项目（2026-12-31 改） | 新建的在 `~/.innotitan/projects/<日期-随机串>/`，也能打开别处的文件夹（登记在 `~/.innotitan/projects.json`）。名字、ID、入口在各自的 `.innotitan/project.json`，内核的 `projectRoot` 就是这个目录，项目之间互相看不到。以前所有项目平铺在一个工作区里，第一次启动时自动拆开并留备份。界面的修改防抖写盘，内核改的文件按 `project/filesChanged` 读回。右侧文件列表选预览哪个文件（2027-01-01 加），和主文件分开：对话跟主文件，预览跟正在看的。 |
| 对话记录 | 界面存 `~/.innotitan/conversations/<对话>.json`，内核会话存 `~/.innotitan/sessions/`（2026-12-06 改） | 对话记录是 Web 端的消息格式（图片内联），按项目文件分；每段对话记着对应的内核会话 ID，第一次发消息时 `thread/start`（`renderTarget` 是这个项目的入口文件），重启后 `thread/resume`。删对话时 `thread/delete`。 |
| 渲染 | 桌面端统一用 Electron 渲染；纯 CLI 用内置原生 OpenSCAD | 内核的 `RenderBackend` 只有 `render`（网格和诊断）和 `snapshot`（PNG）两个操作，app-server 增加客户端渲染后端，通过反向请求交给 Electron（同 STEP 校验）；缓存、诊断解析、几何分析、工具逻辑留在内核。客户端在 `initialize` 声明渲染能力，否则用原生 OpenSCAD。桌面安装包不再带原生 OpenSCAD。 |
| 凭据 | 统一存 `~/.innotitan/auth.json`，内核负责登录和刷新（同 Codex） | 终端和桌面端登录一次。Electron 现有的 `DesktopAuth` 和加密存储不再使用，界面调内核的账号方法。刷新令牌要加文件锁，刷新前重读文件（`exec` 可能和桌面端同时运行）。以后可选存系统钥匙串。 |
| 协议 | 保持内核自己的格式，不向 Web 的 `Message` 对齐 | 新界面直接用 `bindings/` 的类型。加协议版本号，`initialize` 时核对。 |
| 进程 | Electron 单实例、单窗口，只启一个内核进程 | 内核崩溃时主进程重启它，下一轮 `thread/resume` 恢复，只丢正在跑的一轮。 |
| 计费、用量 | 后端 | 不变。 |

### 由此要补的内核能力

- **账号**：开始登录（返回浏览器网址）、登录状态通知、退出、当前账号。
- **项目**：按对话列出和读写项目文件（编辑器保存也走内核，统一做版本校验）、文件变更通知。
- **渲染**：`render/run`、`render/snapshot` 反向请求，可取消、有超时；Electron 返回原始错误输出，诊断由内核解析。界面预览直接用渲染结果。
- **并发**：同一项目同时只允许一轮在跑；一轮的任务 panic 时清掉运行标记并发 `turn/failed`。
- **其他**：协议版本号、模型报告导出、档位和设置。

### M2 进度（2026-12-06）

内核部分已完成，`cargo test` 里的 app-server 端到端测试覆盖每一项：

| 能力 | 做法 |
|---|---|
| 崩溃处理 | 一轮的任务单独 spawn，panic 时清运行标记、卸载这个对话（内存状态不可信，`thread/resume` 从会话文件重新加载）、补发 `turn/failed`。 |
| 并发 | 同一项目目录同时只跑一轮，否则 `turn/start` 报 `PROJECT_BUSY`（-32004）。 |
| 协议版本 | `PROTOCOL_VERSION = 1`，`initialize` 核对，不一致报 `PROTOCOL_MISMATCH`（-32005）。 |
| 凭据 | `auth.json.lock` 文件锁（std `File::lock`）；刷新前重读文件，别的进程已刷新就用它的令牌，别处退出登录就跟着失效；文件里换成别的后端时不覆盖。登录、退出写文件也拿锁。 |
| 账号 | `account/read`、`account/login/start`、`account/login/cancel`、`account/logout`，通知 `account/login/progress`、`account/login/completed`、`account/updated`。浏览器由客户端打开。 |
| 项目文件 | `project/files/list`、`read`、`write`；版本号是内容 SHA-256 前 16 位，冲突报 `FILE_CONFLICT`（-32006）。项目里有一轮在跑时拒绝写。工具调用完成、一轮结束、客户端写入后比较文件大小和修改时间，推 `project/filesChanged`；外部编辑器的修改不推（Electron 自己监视目录，或重新 list）。 |
| 客户端渲染 | `capabilities.render` 时用 `ClientRenderer`：`render/run`、`render/snapshot`，超时 180 秒，放弃时发 `$/cancelRequest`。只读的渲染工具（截图、几何检查、零件量测）中断时直接放弃；改文件和规格的工具跑完再停。 |
| 报告导出 | `modeling/report`。 |

还没做：设置读写（`settings.json` 的档位、OpenSCAD 路径）。M2 的完成标准"脚本模拟一次完整桌面会话"由端到端测试代替，M3 的 Electron 端到端测试已实测。

### M3 进度（2026-12-06）

第一版自己写的界面已换成整套 Web 端界面（见第 7 节）。`pnpm test:e2e` 用假后端实测两次启动：进工作区发一句话 → 内核写项目目录里的 `main.scad` → 界面里的 OpenSCAD WASM 渲染、three.js 截图回给模型 → 回答显示，对话存进 `conversations/`；重开应用，对话恢复，再问一句还是同一个内核会话，模型看得到上一轮。

| 部分 | 做法 |
|---|---|
| 主进程 | 起一个 `innotitan app-server`，崩溃按退避重启。`app://bundle` 加载界面，带跨源隔离头（多线程 OpenSCAD 要用），`/api/*` 用 `net.fetch` 代理到内核的后端地址。替沙箱里的界面读写工作区和对话文件。 |
| 登录 | preload 暴露 Web 端认的桌面登录桥 `window.innocadDesktop`，令牌来自内核 `account/session`（只给访问令牌，刷新令牌不出内核；被拒的令牌交回来时内核刷新）。只有令牌的 `auth.json` 由内核向 `/api/sso/userinfo` 补用户信息。 |
| 对话 | Web 端的 `useAiAgent` 不改，替换它的 `startAiStream`：`desktop/agentStream.ts` 把内核一轮的 `item/*`、`turn/*` 通知翻成 AI SDK 的流事件，工具卡片、提问卡片（`item/tool/requestUserInput`）、用量都照用 Web 端的。模型、工具、重试都在内核；界面这边的重试和空回复追问不再发给内核。改文件的工具结果换成 Web 端的 `{status, message, verification}`，界面的完成检查认得。 |
| 渲染 | 内核的 `render/run`、`render/snapshot` 用 Web 端的 OpenSCAD worker（多线程、带字体）和离屏 three.js。 |

内核为此补的：每段对话自己的渲染目标（`thread/start` 的 `renderTarget`，记在会话文件里）、`thread/delete`、`account/session`、没登录时也能 `initialize`（档位在开对话时再取）。

还没做：内核看得到整个工作区（Web 端的模型只看当前项目文件），同一个入口文件同时只能跑一轮；Web 端每轮附带的界面上下文（单位、选中的零件等）没有传给内核；侧栏的“历史版本”是云端功能，桌面端为空；STEP 导出校验、签名和公证（electron-builder 已配好，证书放进仓库密钥就会用）。

### 登录方案（2026-12-23）

终端和桌面端都由内核登录，令牌写 `~/.innotitan/auth.json`。优先用本机回环回调（RFC 8252，同 Codex、Claude Code），
后端没声明支持时终端轮询登录事务、桌面端用 `innocad://` 回调，所以后端没改之前行为不变。

内核这边已完成。要启用还需要（不在本仓库）：

1. **SSO**：给桌面客户端登记 `http://127.0.0.1/callback`，比对时只忽略端口，协议、主机、路径要一致；不通过时直接报错，不能跳转。
   做不到就登记两三个固定端口。授权码要和完整的 `redirect_uri`、`code_challenge` 绑在一起，兑换时核对。
2. **CAD 后端**：`POST /api/sso/desktop/sessions` 的响应加 `loopbackCallbackUris`，如 `["http://127.0.0.1/callback"]`（不写端口表示任意端口，
   写了就依次试）；`/exchange` 按同样的规则接受回环 `redirectUri`，并原样转给 SSO。**SSO 先上线，后端再加这个字段**，否则登录会停在 SSO 的报错页。

### 直连模型服务（2026-12-23）

为了先推进功能，内核可以不经过后端，直接请求 Anthropic Messages 协议（配置见 README）。登录代码保留，没配密钥时行为不变。

- **转换只在 `anthropic.rs`**：主循环、工具、会话文件仍用原来的条目格式。
- **一轮内请求只追加**：新模型的思考块和系统提示词、工具列表、前文绑在一起，改了就拒绝。所以直连时工具一开始给全（规格工具不延后加载），
  历史在一轮开头算一次。中途压缩历史仍会被拒，这时去掉思考块重发。
- **控制器不用 `tool_choice` 指定工具**（新模型不支持），改成在对话末尾追加 `<turn_controller>` 提示；模型可能不照做，参考图流程的约束因此比走后端时弱。

还没做：桌面端跳过登录并隐藏依赖后端的功能；用真的模型服务跑通（目前只用假服务测过）。直连的效果不代表线上，接回后端后要重新评测。

## 8. 分阶段计划

| 阶段 | 内容 | 完成标准 |
|---|---|---|
| P0 | 仓库骨架 | 已完成 |
| P1 | Responses 客户端 + 文件工具 + 原生渲染 + `innotitan exec` | 终端里能完成一次完整建模（读文件、改代码、渲染、检查几何），并用 CAD 仓库的 `pnpm ai:eval` 任务跟 TS 版对比结果 |
| P2 | `innotitan login` + 会话存储 + `app-server` 子命令 + 协议 TS 类型 | 能用一个简单脚本通过 stdio 驱动完整的一轮对话。已完成，见上文"P2 进度" |
| M1 | 内核可用：公网登录跑通、CI 三平台编译、修掉引用不存在入口的提示词、`ai:eval` 与 TS 版对比 | 评测指标与 Web 端相当 |
| M2 | 桌面协议：账号、项目和文件变更、客户端渲染、并发和崩溃处理、协议版本号、报告导出 | 用脚本驱动 app-server 模拟一次完整的桌面会话 |
| M3 | `apps/desktop`：Electron 主进程管理内核，本地界面（从 Web 模板搬模块），Electron 渲染和 STEP 导出 | 桌面端走内核完成一次建模 |
| M4 | 打包发布：内核随应用分发、macOS 签名公证、Windows/Linux 实机测试、自动更新 | 干净机器上安装即用 |
| M5 | 补齐：完成度评估、MCP 和扩展工具、导入加工件、凭据存钥匙串、本机回环登录 | 与 Web 端功能对齐 |

## 9. 风险与待定问题

1. **两套 Agent 实现会越走越远。** Web 继续用 TS 版，桌面用 Rust 版，同一个行为改两遍。需要一套共享的评测任务（`ai:eval`）来盯住差异。长期可选的路：Web 也改用内核（编成 WASM 或挪到后端运行），或者接受两套并存。
2. **工具定义有两份。** 工具名称、参数和说明现在写在 TS 里，Rust 再写一份就有两份来源。要定一个唯一来源，比如用 JSON Schema 文件，两边共用。
3. **OpenSCAD 二进制的分发。** 桌面端改用 Electron 渲染，不再需要带原生 OpenSCAD；纯 CLI 有本机 OpenSCAD 就用，没有就用内置的 Rust 引擎，不要求用户安装；还不支持的功能见 README 的“内置引擎”。同一项目在 CLI 和桌面端可能因 OpenSCAD 版本不同而结果略有差异，评测两种模式都要跑。
6. **桌面端渲染性能。** 内核渲染很频繁（每次编辑的编译检查、拆件检查、零件量测、规格验收、四视图），WASM 比原生慢，Electron 要用 Worker 池并行渲染。剖面图需要 WASM 支持导入内存里的网格，或改由 three.js 切。
4. **后端要识别桌面内核这个客户端**：请求头、运行环境标记、统计口径都要对齐。CAD 前端现在用 `cadRequestContext` 区分 web 和 desktop。
5. **和 CAD 主仓库的关系**：已定桌面应用放在本仓库，以 Web 端为模板、暂不同步。Web 修的问题需要手动移植，长期是否共享组件包再议。

## 10. 参考代码（CAD 主仓库）

路径相对 `~/project/innotitan/temp/aisoc-aistudio-cad-V3`。

| 路径 | 用途 |
|---|---|
| `apps/ui/src/services/aiService.ts` | 工具定义和执行 |
| `apps/ui/src/hooks/useAiAgent.ts` | 对话主循环、状态管理 |
| `apps/ui/src/services/agentRuntime/` | 重试、流卡住检测、修改队列 |
| `apps/ui/src/utils/aiTurnState.ts`、`aiMessages.ts` | 一轮内的状态和消息格式 |
| `apps/ui/src/services/aiProviderTransport.ts` | 请求后端的方式 |
| `apps/ui/src-tauri/src/cmd/render.rs` | 原生 OpenSCAD 渲染 |
| `apps/ui/src-tauri/src/mcp.rs` | 本机 MCP 服务 |
| `apps/electron/src/auth.ts`、`vault.ts` | 桌面 SSO 和凭据存储 |
| `backend/src/aiProxy/` | 模型代理、系统提示词注入 |
| `scripts/ai-eval/` | AI 评测任务 |
