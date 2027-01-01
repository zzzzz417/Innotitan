# innotitanCli

InnoCAD 桌面端：Rust 内核 + CLI，Electron 桌面壳（`apps/desktop`）调用同一个内核。
不依赖 InnoCAD 后端，不用登录：内核直接请求 Anthropic 协议的模型服务，数据都在本地。

```
crates/
  innotitan-protocol   内核与客户端之间的协议类型（事件流、JSON-RPC）
  innotitan-render     编译渲染引擎的接口，以及 OpenSCAD 和内置引擎两个实现
  innotitan-export     把网格写成 GLB、3MF、STL、OBJ
  innotitan-sim        静力仿真：强度、失稳、变形、会不会翻，力可以变，可以算装配体
  innotitan-scad       OpenSCAD 语言的 Rust 实现（内置引擎）
  innotitan-core       Agent 内核：模型调用、工具执行、渲染、上下文、会话
  innotitan-cli        命令行入口，二进制名 innotitan
bindings/              由协议类型生成的 TypeScript 类型
```

## 安装

在 GitHub Release 里下载对应平台的命令行，解压后把 `innotitan` 放进 PATH：

| 系统 | 文件 |
|---|---|
| macOS | `innotitan-cli-<版本>-macos-arm64.tar.gz`（Apple 芯片）、`-macos-x64.tar.gz`（Intel） |
| Linux | `-linux-x64.tar.gz`、`-linux-arm64.tar.gz`（静态链接，不挑发行版） |
| Windows | `-windows-x64.zip`、`-windows-arm64.zip` |

命令行没有签名。macOS 提示无法验证开发者时，运行 `xattr -d com.apple.quarantine innotitan`。
桌面端的安装包（`Innotitan-*`）在同一个 Release 里，平台和命令行一一对应，自带内核，不用另装命令行。

发版：推送 `v` 开头的 tag（如 `v0.3.0`），版本号跟 tag 走，见 `.github/workflows/release.yml`。每个平台测试通过并打好命令行和桌面端才会发布。发版前先在 Actions 页面选 `main` 手动运行一次 Release：只编译不发布，还会留下缓存给 tag 用。

另存了一份全用 Linux 交叉编译的发版流程 `.github/archive/release-linux.yml`（不会运行），它用 `scripts/packaging/build.sh` 编译和打包。

## 使用

先在 `~/.innotitan/auth.json` 里填模型服务的密钥，见下文[配置](#配置)。

不用另外装 OpenSCAD：本机有就用它（PATH 里的 `openscad`、`/Applications/OpenSCAD.app`，或用 `OPENSCAD_BIN` / 配置
`openscadPath` 指定），没有就用内置的 Rust 引擎。`innotitan config` 会显示现在用的是哪个。

在项目目录里直接运行 `innotitan`，进入交互界面（见下文[交互界面](#交互界面)）。脚本里用 `exec`：

```bash
innotitan                                          # 交互界面；-C 指定项目，-m 选模型，--resume 接着上次的会话
innotitan config                                   # 查看生效的配置
innotitan models                                   # 列出能选的模型
innotitan exec -C ./demo "做一个 20mm 的立方体"
innotitan exec -C ./demo --resume last "改成 30mm"  # 接着这个项目最近的会话
innotitan exec -C ./demo -m claude-sonnet-5-6 "..." # 换个模型
innotitan exec -C ./demo --json "..."              # 输出协议事件
innotitan exec -C ./demo --image ref.png "照着图做"  # 附参考图（可重复，最多 4 张，模型要能看图）
innotitan sessions -C ./demo                       # 列出会话（--all 列全部）；sessions show <ID> 查看内容
innotitan render -C ./demo                         # 只渲染，输出诊断和几何报告
innotitan export -C ./demo -o demo.glb             # 导出；按扩展名认格式：glb、3mf、stl、obj
innotitan sim -C ./demo                            # 静力仿真，按 main.sim.json 算强度和变形
innotitan materials                                # 列出仿真能用的材料
innotitan app-server                               # JSON-RPC 服务，供桌面端调用
```

开发时用 `cargo run -p innotitan-cli -- <命令>`，或 `cargo build` 后用 `target/debug/innotitan`。

### 交互界面

占满整个终端：上面是对话记录，用滚轮、PgUp / PgDn 或 Shift+↑↓ 翻看，输入框固定在底部；退出后终端原来的内容还在。
滚轮被界面接管，要选中文字复制时按住 Option（iTerm2）、Fn（macOS 自带终端）或 Shift（多数其他终端）再拖动。改代码时显示增删的行，模型提问时用方向键或数字选，
← 回上一题修改；一次问几道题时，提交前会先列出回答供核对。

- **命令**：`/model` 换模型，`/new` 新对话，`/resume` 接着以前的会话，
  `/title` 重新起标题（`/title 新标题` 自己改；第一轮时模型会自动起一个，起不出来就用第一句话的开头），`/image` 附参考图（也可以把图片拖进来），
  `/params` 调模型的尺寸、选项和开关（同桌面端的参数面板，`/params width=80` 直接改；
  多文件模型连 `params.scad` 里的一起列；编译通过才写进文件，写完截图并打开），`/paramsWithoutShot` 同上但不截图，
  `/render` 看诊断和尺寸，`/shot [文件] [front | 方位角 仰角]` 截图并打开（`/shot parts/lid.scad front` 只拍一个零件），
  `/export glb`（或 `3mf`、`stl`、`obj`）导出到项目目录，`/sim` 静力仿真并打开彩图
  （这四个在后台跑，AI 干活时也能用），
  `/target` 换渲染目标，`/help`，`/quit`。
- **粘贴**：Ctrl+V（Windows 用 Alt+V）粘贴剪贴板里的图片，也可以是在访达里复制的图片文件，在光标处显示成 `[image#1]`，
  可以在文字里指着它说，删掉它图就不发。Cmd+V 由终端处理，剪贴板里只有图片时有的终端不会告诉程序，那时用 Ctrl+V；超过 8 行或 800 字的文字
  折叠成 `[粘贴 #1，120 行]`，发送时换回全文。远程登录时读到的是远程机器的剪贴板，图片请用 `/image`。
- **按键**：Enter 发送，一轮进行中时排队；Ctrl+J 或 Shift+Enter 换行；Esc 中断；↑↓ 翻历史；`@` 补全文件名；
  Ctrl+C 清空输入或中断，连按两次退出。

没用 `-C`、当前目录又没有 `.scad` 时，会先问要不要在这里新建。

### 会话和上下文

每段对话存成 `<配置目录>/sessions/<会话 ID>.jsonl`（只追加，权限 0600），`exec` 结束时会打印会话 ID。
`--resume` 接受完整 ID、唯一前缀或 `last`，不带 `-m` 时接着用上次的模型。

回放历史时按 Web 端的规则压缩：最近 7 轮完整回放，更早的折叠成一段摘要；不回放思考过程；
历史里改代码的工具调用只保留路径和长度（文件当前内容每轮都会重新给模型）。模型服务报上下文超长时
再压一次重试。详见 [docs/plan.md](docs/plan.md) 的"P2 进度"。

### 工具

除了文件和渲染工具，内核还提供：

- `get_preview_screenshot`、`get_orthographic_views`、`get_section_view`：3D 由内置的软件渲染器出 PNG（不需要窗口和显卡），2D 由 OpenSCAD 导出，
  尺寸、视角和拼图版式同 Web 端。`auth.json` 里 `images` 设为 `false` 时不提供。
- `update_design_state`：结构化设计状态，每轮放进 `<turn_context>`，历史被压缩后关键事实还在。
- `outline_assembly`：总体方案，由部件组成的新模型的第一步。先定几个大件（机箱、主板、电源、显卡）的规格、外形和位置，
  以及用户怎么用它（插显示器、按开机、换硬盘，从哪一侧来）。内核把大件画成方块返回四个视角，并指出哪些重叠、伸出外壳、挡住使用。
  方案存在 `.innotitan/assembly-outlines.json`。没有方案不能定分部件的计划；简单的几个零件不用走这一步。
- `plan_parts` / `build_part`：多零件的新模型一件一件做。`plan_parts` 先定共用参数，和每个零件的外形、特征、和谁怎么连、
  打印姿态、装配位置，内核把表达式算成数字，名字拼错或有零件悬空就拒绝；`build_part` 一次写一件，内核单独渲染它，
  查是不是一个封闭的实体、尺寸和计划对不对、和已经做好的零件有没有重叠或没挨上，并返回四个角度的近照。
  装配和拆件两个分支由内核按计划生成。新项目不能用 `replace_file` 一次写完多零件模型；零件没做完或没过检查，收尾验收不放行。
  零件多的模型再分部件（`groups`，按安装顺序列，第一个是基座）：一次只做一个部件，最后一件做完时整体查一遍并出图，没过不能开始下一个。
  部件和总体方案里的大件一一对应，再往下拆到真正生产或采购的零件；每个零件要写真实材料的颜色，玻璃用 `opacity` 透明。
  部件做完后，实际外形和方案差得多会提醒。
  零件可以用 `clear` 声明装好后必须空着的地方（风道、插头、螺丝刀），被挡住会报出来。方案里的每个使用动作都要有零件用 `clear` 的 `use` 认领：
  空间要从接口表面开始，一直通到用户来的那一侧外面，中途不能被挡；缺了或堵了，收尾验收不放行。
  螺丝、螺母、垫圈、六角铜柱用 `hardware` 声明规格（M2–M8），内核按标准尺寸生成，并附带配套的开孔模块；它们只出现在装配里，拆件模式不打印。
  没有计划的旧多零件模型要整体重做时，同样先定计划；具体的小改直接编辑。
  除基座外，每个部件都要在 `mounts` 里写清怎么装到前面的部件上：至少一处定位（插接、卡槽、导轨、贴合）和一处固定
  （螺丝、卡扣、压配、胶粘，或本来就能取下），并用 `insert` 给出装入方向；缺了就退回。例如显卡的金手指插进主板的 PCIe 插槽，挡板用螺丝锁在机箱上。
- `install_group`：所有部件做好后，按计划的顺序一个一个装进总装。每装一个就和已经装好的比干涉、接触和 `clear`，
  并核对每处接口：插得够不够深、螺丝有没有同时咬住两边、沿装入方向退出来会不会撞。有干涉时提示按型号、尺寸、位置、安装顺序的次序找原因，在源头改。返回当前装配图和每处接口剖开的特写；没装好不能装下一个。同一个部件查三次还不过先放行，收尾验收会再拦。
- 逐件建模的文件：一个零件一个文件。`params.scad` 放共用参数，`parts/<零件>.scad` 各放一个零件（单独打开就能看到它），分部件时是 `parts/<部件>/<零件>.scad`，
  `parts/hardware.scad` 是标准件，主文件 `main.scad` 只有内核生成的装配和拆件。入口不叫 `main.scad` 时加上它的名字，如 `stand-params.scad`、`stand-parts/`。
  位置上已经有别的文件时不会直接盖掉，计划里去掉的零件文件留在原处。以前的单文件模型照原样改，用户要求时才拆开（`split_files`）；单件模型还是一个文件。
- 逐件建模的其他约定：步数和工具次数按零件数和部件数放宽。计划存在项目的 `.innotitan/part-plans.json`，以后的对话接着用。
- `set_acceptance`：模型动手前声明外形尺寸、件数、是否落在 Z=0。改过模型的一轮收尾时，内核渲染一遍做验收：
  能编译、封闭、件数对（没声明按 1 件）、落地、尺寸相符，多零件模型看拆件模式是否合格；这一轮写过建模规格的，
  里面没通过的需求也算。没过就退回给模型修，最多两次，还不行就要求它如实告诉用户，客户端会看到一条失败的 `final_check`。
  这一轮之前就有的问题不拦，2D 图形不检查。新做的较复杂模型没有声明也会退回。壁厚小于 1.2 mm 只在编辑结果里提醒（抽样）。
- `review_details`：独立审稿，能看图、又没有参考图时提供。另发一个请求，只带用户的要求、设计状态、四视图和放大的局部，
  挑出最多 6 处粗糙、颜色不对或者用不上的地方。重写过文件的一轮、模型又比较复杂时，内核保证收尾前审过；要改的改完再审，一轮最多三次。逐件做的模型，每个零件也单独拍给它看。
- `ask_user`：一轮中途向用户提问。`exec` 在终端里直接问（标准输入和标准错误都是终端、
  提示词不是从标准输入读的、没加 `--json` 时）；app-server 见下文。
- 三个看图工具和 `inspect_geometry` 的 `file_path`：只看一个文件（如 `parts/lid.scad`），不换渲染目标，也不动用户的预览。
- `inspect_geometry` 的 `model_mode`：多零件模型（`// @studio {"role":"model_mode"}` 下拉）临时切到
  装配或拆件模式渲染检查，不改文件；拆件模式给出 PASS/FAIL（每件着地、封闭、间距至少 5）。
- 规格驱动建模：`enable_modeling_tools` 入口，调用后下一步才发 8 个工具（`get/set/validate_modeling_spec`、
  `list/get_modeling_template`、`list_model_parts`、`measure_model_parts`、`bind_modeling_measurement`）；
  对话里用过、台账有内容或源码有 `part_id` 标记时一开始就给全。台账存在
  `<配置目录>/modeling/`，按项目和渲染目标分文件（Web 端存在浏览器本地存储）。
- `analyze_reference_images`、`compare_reference_to_render`：本轮有参考图时提供（新附的，或设计状态
  `reference-reconstruction` 还在用的，最多 4 张）。都在独立请求里看图，用 JSON Schema 要结构化输出；
  控制器先强制分析，每次改几何后强制对比。
- `simulate`、`list_materials`：静力仿真和材料库，见 [docs/simulation.md](docs/simulation.md)。
- `validate_step_export`：可编辑 STEP 重建校验，交给宿主做（复用 Web 端的导出代码），只有 app-server
  客户端声明能做时提供；`exec` 没有。

### app-server

标准输入输出上的 JSON-RPC 2.0，每行一条消息。先 `initialize`，然后 `thread/start {projectRoot}` 或
`thread/resume {threadId}`，再 `turn/start {threadId, text}`：响应里是 `turnId`，随后按顺序推送
`turn/started`、`item/started`、`item/delta`、`item/completed`……直到 `turn/completed`、`turn/failed`
或 `turn/interrupted`，每条通知的参数都带 `threadId`。模型给新对话起好标题时另有 `thread/titleChanged {title}`。完整方法表见
[crates/innotitan-protocol/src/rpc.rs](crates/innotitan-protocol/src/rpc.rs)，TS 类型见 `bindings/index.ts`
（`cargo test -p innotitan-protocol` 重新生成）。

客户端在 `initialize` 里声明 `"capabilities": {"askUser": true}` 后，模型可以调用 `ask_user`：
服务端发请求 `item/tool/requestUserInput {threadId, turnId, itemId, questions}`（ID 形如 `srv-1`），
客户端回 `{"answers": [{"kind": "option", "index": 1} | {"kind": "custom", "text": "…"} | {"kind": "skipped"}]}`，
这一轮接着跑。回错误等于全部跳过；要停下用 `turn/interrupt`。

声明 `"stepExport": true` 后，模型可以调用 `validate_step_export`：服务端发
`item/tool/validateStepExport {threadId, turnId, itemId, projectRoot, target}`，客户端做完 STEP 重建后回
`{valid, stale?, target?, bytes?, meshedRegions?, message}`（同 Web 端 `validateStepForAi`），只有这些字段交给模型。

`turn/start` 可带 `images: [{filename, mediaType, data, width?, height?}]`（base64，最多 4 张）。模型不能看图（`images: false`）时
请求直接报参数错误。图随对话保存，`thread/resume` 返回的轮次里带 `images`。

声明 `"render": true` 后，渲染和截图都交给客户端（桌面端的 OpenSCAD WASM）：服务端发
`render/run {projectRoot, files, overrides, target, view}`，客户端回 `{output, stderr}`（OFF 或 SVG 文本和
OpenSCAD 的标准错误，诊断由内核解析）；`render/snapshot` 多一个 `camera`，回 `{png, stderr}`（PNG 的 base64）。
超时 180 秒；这一轮被中断或超时时，服务端发通知 `$/cancelRequest {id}`。

其他方法：

- `initialize` 可带 `protocolVersion`（现在是 3），和服务端不一致时报 `-32005`，结果里有服务端的 `protocolVersion`。
- `initialize` 时读配置，没填模型服务的密钥就报错，错误信息里写着该改哪个文件；填好后再发一次 `initialize` 即可，不用重启。
- 模型：`models/list` 返回 `{models, defaultModel}`；`turn/start` 带 `model` 就从这一轮起换模型，之后不带也一直用它，重启后也是。
- 主文件：`turn/start` 带 `renderTarget` 就从这一轮起换渲染目标（文件要已经存在，不改项目默认值）；`viewingFile` 是用户这时在看的文件，
  和渲染目标不同时告诉模型，只对这一轮有效。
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

配置目录默认 `~/.innotitan`，可用 `INNOTITAN_HOME` 改。
第一次运行任何命令时，缺少的 `settings.json`、`auth.json` 会自动写入模板（空值表示未设置），已有的文件不会被改动。

`auth.json`（权限 0600）里填模型服务，内核用它请求 Anthropic 协议的 `/v1/messages`：

```json
{
  "anthropic": {
    "baseUrl": "https://api.anthropic.com",
    "apiKey": "..."
  }
}
```

- `baseUrl` 可以换成兼容 Anthropic 协议的网关；网关用 `Authorization: Bearer` 时把 `apiKey` 换成 `authToken`。
- 模型不写在这里，用的时候选：命令行 `-m`，桌面端在输入框旁边选。没选就用默认的 `claude-opus-5-6`，
  服务里没有它时用列表的第一个。列表从模型服务的 `/v1/models` 取，取不到时用内置的几个；
  命令行可以直接写列表里没有的模型 ID。
- 可选：`maxTokens`（默认 64000）、`effort`（`low` 到 `max`；不写时从零做模型的一轮用 `high`，其余用模型默认）、`thinking` 和 `images`
  （要不要自适应思考、能不能看图；不写时按模型列表里的能力，对所有模型生效）。
- 联网搜索用模型服务自带的（`web_search_20250305`），不用另外的密钥；服务要支持才搜得到，搜索词会发给它。
  不想联网就写 `"webSearch": false`。
- 系统提示词用内置的 `core/system_prompt.md`（由 CAD 仓库的默认版改写），不含后台改过的内容。
- 旧版文件里的 `origin`、`tokenSource`、`session` 和 `anthropic.model` 不再使用，留着也不影响。

`settings.json` 都可以不写：

```json
{ "engine": "auto", "openscadPath": "/path/to/openscad" }
```

`engine`：`auto`（默认，有 OpenSCAD 就用，没有用内置的）、`openscad`、`builtin`（总是用内置的）。
桌面端的更新来源和自动检查也在这里设（`update`，见 [apps/desktop/README.md](apps/desktop/README.md#更新)）。

指定了 `openscadPath` 或 `OPENSCAD_BIN` 却找不到文件时会报错，不会悄悄换成内置引擎。

项目目录没有 `.scad` 文件时会创建带起始代码的 `main.scad`。项目名和渲染目标记在 `<项目>/.innotitan/project.json`，桌面端用的是同一份；对话里可以直接让 AI 改项目名。
截图存在 `<项目>/.innotitan/screenshots/`，如 `0003-front.png`，只拍一个零件的带零件名（`0004-lid-front.png`）：AI 自己截的（单张、三视图、剖面）和 `/shot` 截的都在这里，
内容一样的不重复存，不进 git，也不会自动清理。

### 导出

`innotitan export -o 文件` 会替换已有的同名文件；`/export` 用入口文件的名字，重名就加序号。编译不过、2D 图形或空模型不导出。

| 格式 | 颜色 | 说明 |
| --- | --- | --- |
| GLB | 有，含透明 | 网页、Blender、AR 等。换算成米、Y 朝上；夹角小于 29° 的相邻面平滑过渡，其余保留棱边 |
| 3MF | 有 | 3D 打印。毫米，整个模型是一个封闭对象，颜色标在三角形上；有的切片软件会忽略这种颜色 |
| STL | 无 | 二进制，毫米 |
| OBJ | 有 | 毫米，Z 朝上；有颜色时旁边另有一个 `.mtl` |

写文件的代码在 `crates/innotitan-export`，只管“网格 → 文件内容”，与用哪个引擎无关。不支持 STEP。
桌面端界面里的导出是另一套（`apps/ui`），还没有 GLB。

### 仿真

在对话里说清楚放什么、多重、用什么材料，AI 会写 `main.sim.json` 并计算；改了模型后用 `/sim` 或 `innotitan sim` 重算。
结果有结论、应力和变形彩图、彩色 GLB，存在 `<项目>/.innotitan/sim/`。写法、材料和局限见 [docs/simulation.md](docs/simulation.md)。

### 渲染引擎

内核通过 `RenderEngine` 接口（`crates/innotitan-render`）编译和截图：给源码，拿回网格（OFF）或 SVG 和结构化的诊断；
给网格或源码，拿回 PNG。命令行参数、错误文字解析这些 OpenSCAD 特有的东西都在 `openscad/` 里。网格截图有内置的纯 CPU 实现
（`raster.rs`），新引擎不用自己做；`innotitan render --png out.png` 可以直接出图：
`--view front` 选固定视角，`--azimuth 30 --elevation 20` 指定任意视角，另有 `--projection`、`--size 宽x高`。

#### 内置引擎

`crates/innotitan-scad` 用 Rust 实现 OpenSCAD 语言，布尔运算用 [manifold-rust](https://github.com/larsbrubaker/manifold-rust) 和
Clipper2。目标是结果和诊断文字都与 OpenSCAD 2026.10.11 一致，`tests/cases/` 里的用例逐个对过。

编译用多核，算过的零件留在内存里（最多约 450 MB）：交互界面、`exec` 和 `app-server` 里改一处代码再编译，只重算受影响的部分。

和 OpenSCAD 不同的地方：

- **还不支持**：导入 DXF / SVG / 3MF 等（只支持 STL、OFF）、`dxf_dim`、PNG 高度图、`textmetrics`、实验功能（`roof` 等）。用到时报错或警告。
- **`text()`**：只有内置的 Liberation Sans 常规和粗体，没有中文字形，遇到会警告。
- **不带 MCAD**，`include <MCAD/…>` 要自己把文件放进项目。
- 不同颜色的面完全重合时，零星小块留下的颜色可能不同；2D 截图的配色和边距也不同。
- 代码出错（如 `assert` 失败）时不输出模型；OpenSCAD 会输出出错之前的部分。

#### 换引擎

- **命令行**：实现 `RenderEngine`，再改 `core/render.rs` 的 `Renderer::system`。
- **桌面端里内核发起的渲染**：实现 `renderEngine.ts` 的接口，再改 `renderHost.ts` 里的 `engine`
  （都在 `apps/desktop/src/renderer/desktop/`）。协议里 `stderr` 仍是 OpenSCAD 的格式。

界面自己的预览和导出走 `apps/ui` 的 `IRenderService`，不经过这两处。

## 代码

| 模块 | 内容 | 对应 CAD 仓库 |
|---|---|---|
| `core/model.rs`、`sse.rs` | 模型请求、SSE 流解析、错误分类、流卡住检测 | `aiProviderTransport.ts`、`openAiResponsesCompatibility.ts`、`agentRuntime/` |
| `core/anthropic.rs`、`system_prompt.md` | Anthropic Messages 协议：请求和流的转换、内置系统提示词 | `defaultSystemPrompt.ts` |
| `core/agent.rs` | 一轮的主循环：上下文注入、工具执行、重试、压缩、空回复催促、预算 | `useAiAgent.ts` |
| `core/history.rs` | 按轮保存的历史和回放压缩 | `aiMessages.ts` 的 `messagesToModelMessages` |
| `core/session.rs` | 会话文件读写、列表、按前缀查找 | — |
| `core/runtime.rs` | 开新对话、恢复对话、每轮落盘（`exec` 和 `app-server` 共用） | — |
| `core/tools/mod.rs` | 文件和建模工具，按模型能力组装工具列表 | `aiService.ts` 的 `buildTools` |
| `core/tools/vision.rs` | 截图、三视图拼图、剖面 | `aiService.ts`、`studioTooling.ts` |
| `core/tools/design_state.rs` | 设计状态的校验、修补和注入 | `aiDesignState.ts` |
| `core/tools/ask_user.rs` | 提问的校验、回答结果；宿主实现 `UserPrompter` | `aiAskUser.ts` |
| `core/tools/outline.rs` | 总体方案：大件、使用动作、方块预览 | 无（Web 端没有） |
| `core/tools/part_plan.rs` | 零件计划、逐件检查、生成装配 | 无（Web 端没有） |
| `core/tools/multipart.rs` | 多零件约定、装配/拆件模式切换、拆件检查 | `multipartModeling.ts` |
| `core/tools/modeling.rs`、`core/modeling/` | 规格台账、模板、零件解析/隔离/量测、验收报告 | `services/modeling/` |
| `core/tools/reference.rs` | 参考图分析和对比的独立请求、结构化输出修复 | `aiVisualReference.ts`、`structuredOutputRecovery.ts` |
| `core/tools/step.rs` | STEP 校验的定义和结果整理；宿主实现 `StepValidator` | `validateStepForAi` |
| `core/edit.rs` | `apply_edit` 的精确替换 | `resolveExactReplacement` |
| `render/lib.rs` | 渲染引擎接口和公共类型 | — |
| `render/raster.rs`、`render/off.rs` | 内置的网格截图：打光、描边、半透明、剖切；OFF 解析 | `offscreenRenderer.ts` |
| `render/openscad/` | OpenSCAD 引擎：调系统程序、解析错误输出、截图场景 | `render.rs`、`renderService.ts` |
| `render/builtin.rs` | 把 `innotitan-scad` 接成渲染引擎：项目文件、超时、取消 | — |
| `scad/` | 内置引擎：`lexer.rs`、`parser.rs` 语法，`eval.rs` 求值，`functions.rs`、`modules.rs` 内置函数和模块，`geom.rs` 几何，`cache.rs` 跨编译的缓存 | — |
| `core/render.rs` | 选用引擎、结果缓存、2D 回退、剖切计算 | `renderService.ts` |
| `cli/tui/` | 交互界面：`app.rs` 状态和按键，`screen.rs` 终端输出，其余是排版、输入框和命令 | — |
| `core/mesh.rs` | OFF 网格几何分析 | `utils/meshAnalysis.ts` |
| `core/models.rs` | 模型列表、默认模型 | `aiTierCatalog.ts` |
| `core/limits.rs` | 一轮的步数和工具预算 | `aiToolBudget.ts` |
| `core/config.rs`、`auth.rs` | 配置文件、模型服务的密钥 | — |
| `protocol/rpc.rs` | app-server 的 JSON-RPC 消息和方法参数 | — |
| `cli/app_server.rs` | app-server：请求分发、并行对话、通知写出、向客户端提问、项目文件、客户端渲染 | — |
| `cli/ask.rs` | `exec` 在终端里回答 `ask_user` | — |

```bash
cargo test            # 单元测试 + 假模型服务、假 OpenSCAD 的端到端测试（含 app-server 跨进程恢复），并重新生成 bindings/
# 用本机 OpenSCAD 出截图、三视图、剖面，PNG 写到指定目录供目测：
INNOTITAN_SNAPSHOT_OUT=/tmp/shots cargo test -p innotitan-core --test vision_openscad -- --ignored
# 内置引擎和本机 OpenSCAD 现场对比；加 SCAD_RECORD=1 重新记录参照结果：
cargo test -p innotitan-scad --test openscad -- --ignored
# 用本机 OpenSCAD 跑多零件检查和规格工具（台账、零件量测、绑定、验收报告）：
cargo test -p innotitan-core --test modeling_openscad -- --ignored --nocapture
```

方案见 [docs/plan.md](docs/plan.md)。
