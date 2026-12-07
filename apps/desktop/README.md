# innotitan 桌面端

Electron 壳，界面是整套 Web 端界面（`apps/ui` + 这里 `src/renderer` 的 Web 覆盖层），去掉了云同步；对话交给内核 `innotitan app-server` 跑（协议见 `crates/innotitan-protocol`，TypeScript 类型在 `bindings/`）。

## 运行

```sh
cargo build -p innotitan-cli   # 在仓库根目录，生成 target/debug/innotitan
pnpm install                   # 在仓库根目录（pnpm 工作区：apps/desktop、apps/ui、packages/shared）
pnpm desktop                   # 构建并启动
```

内核可执行文件按顺序找：环境变量 `INNOTITAN_BIN`、打包后的 `resources/bin`、仓库的 `target/debug/innotitan`。内核日志在 Electron 的日志目录下的 `kernel.log`。

## 数据

都在数据目录（`INNOTITAN_HOME`，默认 `~/.innotitan`），和命令行共用：

- `auth.json`：登录凭据，内核管。
- `projects/`：工作区。Web 端的项目文件树原样存在这里，一个入口 `.scad` 就是一个项目；`projects/.innotitan/desktop.json` 记文件 ID 和渲染目标。
- `conversations/`：对话记录，一段对话一个文件（Web 端的消息格式），记着对应的内核会话。
- `sessions/`：内核会话。

界面自己的设置、草稿等还在 Electron 的浏览器存储里。

## 结构

- `src/main`：主进程。`kernel.ts` 管内核子进程（JSON-RPC、重启）；`main.ts` 管窗口、`app://` 协议（跨源隔离头、`/api` 代理到后端）、登录桥；`projectFiles.ts`、`conversations.ts` 替界面读写工作区和对话。
- `src/preload`：暴露 `window.innotitan`（内核、工作区、对话，见 `src/shared/bridge.ts`）和 Web 端认的登录桥 `window.innocadDesktop`。
- `src/renderer`：Web 端覆盖层（`*.web.ts(x)`，来自 CAD 仓库 `apps/web`）和桌面版替换（`*.desktop.ts(x)`）。替换规则在 `vite.config.ts`。
  - `desktop/workspace.ts`：工作区和磁盘双向同步。
  - `desktop/agentStream.ts`：把内核一轮的通知翻成 `useAiAgent` 读的 AI SDK 流。
  - `desktop/renderHost.ts`：内核的 `render/run`、`render/snapshot` 用 Web 端的 OpenSCAD worker 和离屏 three.js 做。
  - `aiConversationService.desktop.ts`、`useAiAgent.desktop.ts`、`localAutoSave.desktop.ts`、`useAutoSave.desktop.ts`：替换 Web 端对应模块，去掉云同步。

## 检查

```sh
pnpm type-check
pnpm test       # 主进程单元测试（假内核）
pnpm test:e2e   # 假后端 + 真内核 + 真 Electron：两次启动，建模、对话保存和恢复
```

开发自测：`INNOTITAN_DESKTOP_SMOKE=图片路径`（可加 `_SCRIPT`、`_WAIT`）启动后截图退出；`INNOTITAN_DESKTOP_USER_DATA=目录` 把界面的浏览器存储放到别处。
