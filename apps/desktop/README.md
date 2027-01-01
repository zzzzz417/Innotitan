# innotitan 桌面端

Electron 壳，界面是整套 Web 端界面（`apps/ui` + 这里 `src/renderer` 的 Web 覆盖层），去掉了登录、云同步、社区等依赖后端的功能；对话交给内核 `innotitan app-server` 跑（协议见 `crates/innotitan-protocol`，TypeScript 类型在 `bindings/`）。

## 运行

```sh
cargo build -p innotitan-cli   # 在仓库根目录，生成 target/debug/innotitan
pnpm install                   # 在仓库根目录（pnpm 工作区：apps/desktop、apps/ui、packages/shared）
pnpm desktop                   # 构建并启动
```

第一次用要在 `~/.innotitan/auth.json` 里填模型服务的密钥（见仓库根目录 README 的“配置”）。没填时启动页会提示，填好后自动进入；菜单“文件 → 打开配置目录”可以直接打开所在目录。进入之后再改密钥或地址，要重启应用。

模型在输入框旁边选，每段对话各记各的；新对话用上次选的，没选过用默认模型（设置 → AI 里可以改回默认）。

内核可执行文件按顺序找：环境变量 `INNOTITAN_BIN`、打包后的 `resources/bin`、仓库的 `target/debug/innotitan`。内核日志在 Electron 的日志目录下的 `kernel.log`。

## 安装包

```sh
cargo build --release -p innotitan-cli   # 仓库根目录
pnpm desktop:dist                        # 输出到 apps/desktop/release/
```

用 electron-builder 打包（配置在 `electron-builder.yml`），本机平台的安装包：macOS 出 `.dmg` 和 `.zip`，Windows 出 NSIS 安装程序，Linux 出 AppImage。release 内核放在安装包的 `resources/bin`；交叉编译的内核用 `INNOTITAN_KERNEL=路径` 指定。

- **签名**：钥匙串里有开发者证书时 electron-builder 会自动用；没有证书要发给别人时，在 electron-builder 后面加 `-c.mac.identity=-` 做临时签名（release.yml 就是这样），不签的话别的 Mac 会报“已损坏”。临时签名的应用第一次打开仍会被拦：到“系统设置 → 隐私与安全性”点“仍要打开”，或运行 `xattr -dr com.apple.quarantine /Applications/Innotitan.app`。要让用户直接双击打开，得有 Apple 开发者证书并公证。
- **GitHub Actions**：推送 `v*` tag 时 `release.yml` 编译 macOS、Windows、Linux（各有 x64 和 ARM64）的安装包，和命令行一起发布；在 Actions 页面手动运行只编译，安装包在 artifacts 里。签名证书在仓库的密钥里配，见 `release.yml` 开头。

## 更新

自己做的更新流程，没用 Electron 的 `autoUpdater`。打开 10 秒后、之后每 6 小时检查一次，有新版就在后台下载，下好后提示“重启并更新”；不点的话，下次打开时自动换上。也可以自己检查：设置 → 关于，或菜单“检查更新…”（Windows / Linux 在“帮助”里，macOS 在应用菜单里）。

默认从 GitHub 的最新 Release 取，在数据目录的 `settings.json` 里改（都可以不写，改完下次检查就生效）：

```json
{ "update": { "auto": true, "url": "https://github.com/zzzzz417/Innotitan/releases/latest/download" } }
```

`auto` 设为 `false` 时只在自己点的时候检查。`url` 可以换成任何放着同样文件的地址（把 Release 里的 `update-*` 和安装包原样放过去），不要登录就能下载。

- **平时**只下载变了的文件（主进程、界面、内核），放进 `<数据目录>/updates/versions/<版本>/`。每次启动由外壳核对签名和每个文件的校验和，再加载。
- **Electron 或外壳变了**才换整个安装包：Windows 静默安装，Linux 替换 AppImage，macOS 给下载链接（没签名的应用不能替换自己）。
- **新版起不来**（连续两次没走到页面和内核都就绪，或主进程一加载就出错）会退回上一版，这个版本不再自动装。过程记在日志目录的 `update.log`。

发版前要配一次签名密钥，没配时发版不带热更新，应用里显示“没有配置更新公钥”：

1. `pnpm --filter innotitan-desktop update:keygen <仓库外的私钥文件>`，提交改动的 `update-keys.json`。
2. 把私钥文件的内容存进 GitHub 仓库的密钥 `UPDATE_SIGNING_KEY`，再离线备份一份。私钥丢了或泄露了，装着旧安装包的用户都要手动重装。

`src/boot`（外壳）跟着安装包走，热更新换不掉它。改了它、清单格式或它交给主进程的东西，把 `src/main/release.ts` 的 `SHELL` 加一；Electron 升级不用管，会自动认出来。带这套外壳之前的旧版要手动装一次。

## 数据

都在数据目录（`INNOTITAN_HOME`，默认 `~/.innotitan`），和命令行共用：

- `auth.json`：模型服务的地址和密钥，内核读。
- `projects/`：新建的项目，一个目录一个项目，目录名是 `<日期>-<随机串>`，改名不改目录。
- `projects.json`：用“打开文件夹”打开的项目在哪里，以及上次看的是哪个。
- `backups/`：旧版所有项目平铺在 `projects/` 里，第一次启动新版时拆成一个目录一个项目，原来的整个留在这里。确认没问题后可以删。
- `conversations/`：对话记录，一段对话一个文件（Web 端的消息格式），记着对应的内核会话。
- `sessions/`：内核会话。

界面自己的设置、草稿等还在 Electron 的浏览器存储里。

### 项目

项目信息在 `<项目>/.innotitan/project.json`，跟着目录走，内核也写这个文件：

- `id`：对话、缩略图按它记。复制出来的目录 ID 重复，后一个会换新的。
- `name`、`nameSource`：`default` 是默认名，第一轮聊完用模型起的名字换掉（`auto`）；用户改的、在对话里让模型改的是 `user`，不再自动改。
- `renderTarget`：主文件（入口）。项目里其他 `.scad` 是零件，不单独算项目。

“文件 → 打开文件夹”把别处的目录当项目打开，用文件夹的名字。里面有好几个 `.scad` 又没有 `main.scad` 时让用户选入口，没有 `.scad` 时先问要不要新建；用户主目录、磁盘根目录、数据目录不能打开，超过 5000 个文件的也不能。从列表移除只去掉登记，不动文件；默认位置的项目删除时整个目录进系统回收站。

### 主文件和正在看的文件

最右侧的文件列表（“视图 → 显示或隐藏文件列表”）选预览哪个文件，和主文件是两回事：

- 点一个 `.scad` 只换预览，导出、检查、参数跟着它；对话、项目名、侧栏选中的项目不变。只定义了模块的文件提示没有可显示的模型。图片、网格只列名字。每次打开项目从主文件看起。
- 参数面板把正在看的文件和它 `include` 的 `params.scad`（或 `<名称>-params.scad`）里的参数一起列出来，改了写回各自的文件。
- 右键“设为主文件”，或者模型调 `set_render_target`：`renderTarget` 换过去，项目 ID 也跟着挪到新的主文件上，对话不断；预览跳到新的主文件。
- 发消息时把主文件和正在看的文件（不是主文件时）一起告诉内核；模型仍然从主文件做起，改了别的文件预览不跳，列表里标一个点，下一轮开始时清掉。
- 有好几个 `.scad` 时自动打开，用户开关过就记住。窗口窄于 1180 时盖在预览上面，每次从收着开始。

## 结构

- `src/boot`：外壳，应用的入口。选一版载荷（下载的或安装包自带的）加载。
- `src/main`：主进程。`release.ts` 是清单验签和版本目录，`updater.ts` 是检查和下载。`kernel.ts` 管内核子进程（JSON-RPC、重启）；`main.ts` 管窗口、`app://` 协议（跨源隔离头、`/api` 只在本地答模型列表，其他 404）；`projects.ts` 管项目（目录、登记、打开文件夹），`migrateProjects.ts` 把旧版平铺的项目拆开，`projectFiles.ts`、`conversations.ts` 替界面读写文件和对话。
  - `windowState.ts`：窗口位置大小、界面缩放、标题栏颜色，记在 Electron 用户数据目录的 `window.json`。
  - 顶栏就是系统标题栏：macOS 留出红绿灯的位置，Windows / Linux 右边是系统画的窗口按钮，颜色跟主题。样式在 `src/renderer/desktop.css`。
- `src/shared/menu.ts`：菜单和快捷键只定义这一份。macOS 建成系统菜单栏；Windows / Linux 由 `WebMenuBar.desktop.tsx` 画在标题栏里。命令在 `main.ts`（窗口、缩放、打开目录）和 `desktop/commands.ts`（页面里的操作）里做。
- `src/preload`：暴露 `window.innotitan`（内核、工作区、对话，见 `src/shared/bridge.ts`）和 Web 端用来认桌面端的 `window.innocadDesktop`（永远是未登录）。
- `src/renderer`：Web 端覆盖层（`*.web.ts(x)`，来自 CAD 仓库 `apps/web`）和桌面版替换（`*.desktop.ts(x)`）。替换规则在 `vite.config.ts`。
  - `desktop/workspace.ts`：项目文件和磁盘双向同步。所有项目的文件在界面的一棵树上，路径是 `<项目键>/<相对路径>`；`desktop/projectPaths.ts` 管入口，`desktop/projectNames.ts` 管名字。要按项目算的地方（对话、侧栏）用 `mainOf` 从正在看的文件找到主文件。
  - `desktop/ProjectFilesPanel.tsx`、`filesPanel.ts`：右侧文件列表和它的状态。
  - `desktop/paramsFile.ts`：参数面板用的源码，把正在看的文件和共用参数文件接成一份，改完再拆开写回。
  - `projectEntries`、`newScadEntryPath`、`projectDeletion`、`emptyProjectCleanup` 的 `.desktop` 版：一个目录一个项目的列表、新建和删除。
  - `desktop/agentStream.ts`：把内核一轮的通知翻成 `useAiAgent` 读的 AI SDK 流。
  - `desktop/renderHost.ts`：内核的 `render/run`、`render/snapshot` 用渲染引擎和离屏 three.js 做。引擎接口在 `renderEngine.ts`，现在的实现是 `openscadEngine.ts`（Web 端的 OpenSCAD worker）。
  - `platform.desktop.ts`：“保存”是立即写盘，“另存一份”只写出副本，项目里的文件不改名。
  - `apps/ui` 里写死、又没有组件可换的小地方，在 `vite.config.ts` 的 `uiPatches` 里构建时改；原文变了会构建失败。
  - `aiConversationService.desktop.ts`、`useAiAgent.desktop.ts`、`localAutoSave.desktop.ts`、`useAutoSave.desktop.ts`：替换 Web 端对应模块，去掉云同步。
  - `LoginButton`、`AnnouncementCenter`、`communityAvailability`、`WelcomeTemplateBrowser` 的 `.desktop` 版：去掉依赖后端的入口。`ModelSelector`、`AiSettings` 的 `.desktop` 版：从模型列表里选，不是后台的档位。`apps/ui` 本身不改，方便以后同步 Web 端。

## 检查

```sh
pnpm type-check
pnpm test       # 主进程单元测试（假内核）
pnpm test:e2e   # 假模型服务 + 真内核 + 真 Electron：两次启动，没填密钥的提示、建模、对话保存和恢复；再起一次走提问、编译失败、停止、模型报错、内核崩溃；分部件建模；窗口和菜单；项目管理；文件列表；热更新
```

开发自测：`INNOTITAN_DESKTOP_SMOKE=图片路径`（可加 `_SCRIPT`、`_WAIT`）启动后截图退出；`INNOTITAN_DESKTOP_USER_DATA=目录` 把界面的浏览器存储放到别处；`INNOTITAN_DESKTOP_PLATFORM=win32`（或 `linux`、`darwin`）在本机看别的系统的排版（不含那边系统画的窗口按钮）。
