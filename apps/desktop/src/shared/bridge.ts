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

/** 工作区（`<数据目录>/projects`）里界面自己的记录，存在 `.innotitan/desktop.json`。 */
export interface WorkspaceMeta {
  version: 1;
  /** 文件的稳定 ID（同 Web 端 projectStore 的 file.id），对话、缩略图、项目名都按它记。 */
  fileIds: Record<string, string>;
  renderTarget: string | null;
  savedAt: number;
}

export interface WorkspaceSnapshot {
  /** 工作区目录的绝对路径，也是内核对话的 `projectRoot`。 */
  root: string;
  /** 文本文件：相对路径 → 内容。 */
  files: Record<string, string>;
  /** 没有文件的空目录。 */
  folders: string[];
  meta: WorkspaceMeta | null;
}

export interface WorkspaceBridge {
  load(): Promise<WorkspaceSnapshot>;
  /** 读几个文件；不存在或不是文本的为 null。 */
  read(paths: string[]): Promise<Record<string, string | null>>;
  write(path: string, content: string): Promise<void>;
  remove(path: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  mkdir(path: string): Promise<void>;
  rmdir(path: string): Promise<void>;
  saveMeta(meta: WorkspaceMeta): Promise<void>;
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
  /** 界面缩放（1 = 100%）；系统的窗口按钮不跟着缩放，页面留位置时要除掉它。 */
  zoom: number;
}

/** 页面告诉窗口的样子；颜色都是 `#rrggbb`。 */
export interface WindowChrome {
  background: string;
  titleBar: string;
  symbol: string;
  dark: boolean;
  /** 仅临时覆盖标题栏按钮区域颜色（如弹窗遮罩），不持久化也不改窗口底色。 */
  transient?: boolean;
}

export interface WindowBridge {
  os: DesktopOs;
  onInfo(listener: (info: WindowInfo) => void): () => void;
  setChrome(chrome: WindowChrome): void;
  setTitle(title: string): void;
  setLocale(locale: MenuLocale): void;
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
  workspaceRename: 'workspace:rename',
  workspaceMkdir: 'workspace:mkdir',
  workspaceRmdir: 'workspace:rmdir',
  workspaceSaveMeta: 'workspace:saveMeta',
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
