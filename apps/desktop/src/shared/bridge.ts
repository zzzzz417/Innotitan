// 主进程、preload 和界面共用的桥接类型。界面跑在沙箱里，只能通过 preload 暴露的
// `window.innotitan` 碰外面（内核、工作区文件和对话记录）。

import type {
  ClientRequests,
  InitializeResult,
  RpcError,
  ServerNotification,
  ServerRequests,
} from '@bindings/index';
import type { Command, DesktopOs, MenuLocale, PageCommand } from './menu';

/** 界面能调的内核方法：除了 `initialize`（主进程在内核启动时做）。 */
export type ClientMethod = Exclude<keyof ClientRequests, 'initialize'>;
export type ClientParams<M extends ClientMethod> = ClientRequests[M]['params'];
export type ClientResult<M extends ClientMethod> = ClientRequests[M]['result'];

export type KernelState =
  | { status: 'starting' }
  | { status: 'ready'; init: InitializeResult }
  /** 内核起不来或 initialize 失败；`retryInMs` 后自动重试，没有时要用户点重试。 */
  | { status: 'failed'; message: string; retryInMs?: number };

export type ServerMethod = keyof ServerRequests;

/** 内核发给界面的请求。`render/*` 时主进程已经把要用的项目文件读好放在 `files` 里。 */
export type IncomingRequest = {
  [M in ServerMethod]: {
    id: string;
    method: M;
    params: ServerRequests[M]['params'];
    files?: Record<string, Uint8Array>;
  };
}[ServerMethod];

/** `invoke` 跨进程时错误的属性会丢，结果统一包一层。 */
export type Envelope<T> = { ok: true; result: T } | { ok: false; error: RpcError };

/** 名字是默认的、模型起的，还是用户自己起的；用户起的不会自动改。 */
export type ProjectNameOrigin = 'default' | 'auto' | 'user';

/** 一个项目 = 一个目录。信息存在 `<目录>/.innotitan/project.json`，跟着目录走。 */
export interface ProjectInfo {
  /** 界面里路径的第一段。默认位置的就是目录名，打开的文件夹是 `ext-…`。 */
  key: string;
  /** 目录的绝对路径，也是内核对话的 `projectRoot`。 */
  root: string;
  /** 稳定 ID（界面里入口文件的 file.id），对话、缩略图、项目名都按它记。 */
  id: string;
  name: string;
  nameSource: ProjectNameOrigin;
  /** 入口文件，相对项目目录。 */
  entry: string;
  /** 从别处打开的文件夹：移除时只从列表里去掉。 */
  external: boolean;
}

/** 列表里有、但打不开的项目。 */
export interface ProjectProblem {
  key: string;
  path: string;
  name: string;
  external: boolean;
  /** `missing`：文件夹不在了；`unreadable`：入口文件读不了。 */
  reason: 'missing' | 'unreadable';
}

export interface WorkspaceSnapshot {
  projects: ProjectInfo[];
  problems: ProjectProblem[];
  /** 上次打开的项目。 */
  active: string | null;
  /** 文本文件：`<项目键>/<相对路径>` → 内容。 */
  files: Record<string, string>;
  /** 没有文件的空目录。 */
  folders: string[];
}

/** 新打开的一个项目。 */
export interface OpenedProject {
  project: ProjectInfo;
  files: Record<string, string>;
  folders: string[];
}

export type ProjectPatch = Partial<Pick<ProjectInfo, 'id' | 'name' | 'nameSource' | 'entry'>>;

/** 路径都是 `<项目键>/<相对路径>`。 */
export interface WorkspaceBridge {
  load(): Promise<WorkspaceSnapshot>;
  /** 读几个文件；不存在或不是文本的为 null。 */
  read(paths: string[]): Promise<Record<string, string | null>>;
  write(path: string, content: string): Promise<void>;
  remove(path: string): Promise<void>;
  mkdir(path: string): Promise<void>;
  /** 只删空目录。 */
  rmdir(path: string): Promise<void>;
  /** 上次读写之后，在应用外面改过、加过、删掉的文件。 */
  changes(): Promise<{ changed: string[]; removed: string[] }>;
  /** 改项目信息；返回完整的信息。 */
  saveProject(key: string, patch: ProjectPatch): Promise<ProjectInfo>;
  setActive(key: string): Promise<void>;
  /** 让用户选一个文件夹打开；已经打开着的只返回键，取消返回 null。`relocate` 是找不到的项目换到新位置。 */
  openFolder(relocate?: string): Promise<{ key: string; opened: OpenedProject | null } | null>;
  /** 默认位置的移到回收站；打开的文件夹只从列表里去掉。 */
  removeProject(key: string): Promise<void>;
  /** 项目目录里的全部文件（相对路径），包括界面不加载的图片、大网格。 */
  list(key: string): Promise<string[]>;
  /** 在系统的文件管理器里显示；不给 `inner` 就是主文件。 */
  reveal(key: string, inner?: string): Promise<void>;
}

/**
 * 一段对话（`<数据目录>/conversations/<id>.json`）。消息同 Web 端的 `messagesJson`；工具结果里的截图
 * 单独存在 `<id>.images/`，消息里只留 `image_asset_id`（同 Web 端存进 IndexedDB 的做法）。
 */
export interface ConversationRecord {
  version: 1;
  conversationId: string;
  title: string;
  messagesJson: string;
  /** 用户附带图片的记录（同 Web 端 AttachmentStore）。 */
  attachmentsJson?: string;
  /** 对话所属的项目文件 ID（projectStore 的 file.id）。 */
  projectFileId: string | null;
  /** 内核里对应的会话；第一次发消息时创建。 */
  threadId?: string;
  /** 内核起的标题；有了就不再用第一句话的开头。 */
  kernelTitle?: string;
  createTime: string;
  updateTime: string;
}

export interface ConversationBridge {
  load(): Promise<ConversationRecord[]>;
  save(record: ConversationRecord): Promise<void>;
  remove(conversationId: string): Promise<void>;
  /** 存一张工具结果里的截图；同一个 ID 再存就覆盖。 */
  saveImage(conversationId: string, imageId: string, image: ConversationImage): Promise<void>;
  /** 读截图；没有就是 null。 */
  loadImage(conversationId: string, imageId: string): Promise<ConversationImage | null>;
}

export interface ConversationImage {
  mimeType: string;
  bytes: Uint8Array;
}

export interface WindowInfo {
  fullscreen: boolean;
  maximized: boolean;
  /** 界面缩放（1 = 100%）；macOS 红绿灯不跟着缩放，页面留位置时要除掉它。 */
  zoom: number;
}

/** 页面告诉窗口的样子；颜色都是 `#rrggbb`。 */
export interface WindowChrome {
  background: string;
  titleBar: string;
  symbol: string;
  dark: boolean;
}

export interface WindowBridge {
  os: DesktopOs;
  onInfo(listener: (info: WindowInfo) => void): () => void;
  setChrome(chrome: WindowChrome): void;
  setTitle(title: string): void;
  setLocale(locale: MenuLocale): void;
  minimize(): void;
  toggleMaximize(): void;
  close(): void;
  /** 页面里的菜单选了主进程做的命令。 */
  run(command: Command): void;
  /** 系统菜单或快捷键选了页面做的命令。 */
  onCommand(listener: (command: PageCommand) => void): () => void;
  /** 关窗口、重新载入之前主进程会等它把没写完的东西写完。 */
  onBeforeClose(flush: () => Promise<void>): void;
}

export type UpdateStatus =
  | { phase: 'idle' | 'checking' | 'latest' }
  | { phase: 'downloading'; version: string; percent: number; bytes: number }
  /** 下好了，重启后换上。 */
  | { phase: 'ready'; version: string }
  /** 这一版要用户自己下载安装包。 */
  | { phase: 'manual'; version: string; url: string }
  | { phase: 'error' | 'disabled'; message: string };

export interface UpdateInfo {
  /** 正在跑的版本。 */
  version: string;
  auto: boolean;
  /** 从哪里取更新；配置写错时为空。 */
  url: string;
  status: UpdateStatus;
}

export interface UpdateBridge {
  info(): Promise<UpdateInfo>;
  /** 用户点了检查；有新版会接着下载，进展从 `onStatus` 来。 */
  check(): Promise<void>;
  /** 重启并换上新版。有对话在跑时返回 false，`force` 时照样重启。 */
  restart(force: boolean): Promise<boolean>;
  onStatus(listener: (status: UpdateStatus) => void): () => void;
  /** 从菜单点了“检查更新”。 */
  onAsk(listener: () => void): () => void;
  /** 页面起来了，这一版的界面能用。 */
  pageReady(): void;
}

export interface DesktopBridge {
  window: WindowBridge;
  updates: UpdateBridge;
  kernelState(): Promise<KernelState>;
  retryKernel(): Promise<void>;
  onKernelState(listener: (state: KernelState) => void): () => void;
  request<M extends ClientMethod>(method: M, params: ClientParams<M>): Promise<Envelope<ClientResult<M>>>;
  onNotification(listener: (notification: ServerNotification) => void): () => void;
  onServerRequest(listener: (request: IncomingRequest) => void): () => void;
  respond(id: string, result: unknown): void;
  respondError(id: string, message: string): void;
  workspace: WorkspaceBridge;
  conversations: ConversationBridge;
  /** 用系统浏览器打开 http(s) 链接。 */
  openExternal(url: string): Promise<void>;
}

export const IPC = {
  kernelState: 'kernel:state',
  kernelRetry: 'kernel:retry',
  kernelRequest: 'kernel:request',
  kernelNotification: 'kernel:notification',
  kernelServerRequest: 'kernel:serverRequest',
  kernelRespond: 'kernel:respond',
  openExternal: 'app:openExternal',
  windowInfo: 'window:info',
  windowChrome: 'window:chrome',
  windowTitle: 'window:title',
  windowLocale: 'window:locale',
  windowMinimize: 'window:minimize',
  windowToggleMaximize: 'window:toggleMaximize',
  windowClose: 'window:close',
  windowRun: 'window:run',
  windowCommand: 'window:command',
  windowCanFlush: 'window:canFlush',
  windowFlush: 'window:flush',
  windowFlushed: 'window:flushed',
  updateInfo: 'update:info',
  updateCheck: 'update:check',
  updateRestart: 'update:restart',
  updateStatus: 'update:status',
  updateAsk: 'update:ask',
  updatePageReady: 'update:pageReady',
  workspaceLoad: 'workspace:load',
  workspaceRead: 'workspace:read',
  workspaceWrite: 'workspace:write',
  workspaceRemove: 'workspace:remove',
  workspaceMkdir: 'workspace:mkdir',
  workspaceRmdir: 'workspace:rmdir',
  workspaceChanges: 'workspace:changes',
  workspaceSaveProject: 'workspace:saveProject',
  workspaceSetActive: 'workspace:setActive',
  workspaceOpenFolder: 'workspace:openFolder',
  workspaceRemoveProject: 'workspace:removeProject',
  workspaceList: 'workspace:list',
  workspaceReveal: 'workspace:reveal',
  conversationsLoad: 'conversations:load',
  conversationsSave: 'conversations:save',
  conversationsRemove: 'conversations:remove',
  conversationsSaveImage: 'conversations:saveImage',
  conversationsLoadImage: 'conversations:loadImage',
} as const;

export interface RespondMessage {
  id: string;
  result?: unknown;
  error?: string;
}
