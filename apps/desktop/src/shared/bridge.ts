// 主进程、preload 和界面共用的桥接类型。界面跑在沙箱里，只能通过 preload 暴露的两个对象碰外面：
// `window.innotitan`（内核和工作区文件）和 `window.innocadDesktop`（Web 端已有的桌面登录桥）。

import type {
  ClientRequests,
  InitializeResult,
  RpcError,
  ServerNotification,
  ServerRequests,
  UserInfo,
} from '@bindings/index';

/** 界面能调的内核方法：除了 `initialize`（主进程在内核启动时做）和账号令牌（走登录桥）。 */
export type ClientMethod = Exclude<keyof ClientRequests, 'initialize' | 'account/session'>;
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

export interface DesktopBridge {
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

/** 同 apps/ui `platform/desktopAuth.ts` 的 `DesktopAccessSnapshot`。 */
export interface DesktopAccessSnapshot {
  revision: number;
  session: { accessToken: string; accessTokenExpireAt: number; user: DesktopUser } | null;
}

export type DesktopUser = Omit<UserInfo, 'nickname'> & { nickname?: string };

export const IPC = {
  kernelState: 'kernel:state',
  kernelRetry: 'kernel:retry',
  kernelRequest: 'kernel:request',
  kernelNotification: 'kernel:notification',
  kernelServerRequest: 'kernel:serverRequest',
  kernelRespond: 'kernel:respond',
  openExternal: 'app:openExternal',
  authGet: 'auth:get',
  authRefresh: 'auth:refresh',
  authLogin: 'auth:login',
  authLogout: 'auth:logout',
  authChanged: 'auth:changed',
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
