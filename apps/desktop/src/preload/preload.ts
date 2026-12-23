// 沙箱里的 preload：用 esbuild 打成一个 CommonJS 文件，只 require('electron')。

import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { ServerNotification } from '@bindings/index';
import {
  IPC,
  type DesktopAccessSnapshot,
  type DesktopBridge,
  type IncomingRequest,
  type KernelState,
  type RespondMessage,
} from '../shared/bridge';

function subscribe<T>(channel: string, listener: (payload: T) => void): () => void {
  const handler = (_event: IpcRendererEvent, payload: T) => listener(payload);
  ipcRenderer.on(channel, handler);
  return () => {
    ipcRenderer.removeListener(channel, handler);
  };
}

const bridge: DesktopBridge = {
  kernelState: () => ipcRenderer.invoke(IPC.kernelState),
  retryKernel: () => ipcRenderer.invoke(IPC.kernelRetry),
  onKernelState: (listener) => subscribe<KernelState>(IPC.kernelState, listener),
  request: (method, params) => ipcRenderer.invoke(IPC.kernelRequest, method, params),
  onNotification: (listener) => subscribe<ServerNotification>(IPC.kernelNotification, listener),
  onServerRequest: (listener) => subscribe<IncomingRequest>(IPC.kernelServerRequest, listener),
  respond: (id, result) => ipcRenderer.send(IPC.kernelRespond, { id, result } satisfies RespondMessage),
  respondError: (id, error) => ipcRenderer.send(IPC.kernelRespond, { id, error } satisfies RespondMessage),
  workspace: {
    load: () => ipcRenderer.invoke(IPC.workspaceLoad),
    read: (paths) => ipcRenderer.invoke(IPC.workspaceRead, paths),
    write: (path, content) => ipcRenderer.invoke(IPC.workspaceWrite, path, content),
    remove: (path) => ipcRenderer.invoke(IPC.workspaceRemove, path),
    rename: (from, to) => ipcRenderer.invoke(IPC.workspaceRename, from, to),
    mkdir: (path) => ipcRenderer.invoke(IPC.workspaceMkdir, path),
    rmdir: (path) => ipcRenderer.invoke(IPC.workspaceRmdir, path),
    saveMeta: (meta) => ipcRenderer.invoke(IPC.workspaceSaveMeta, meta),
  },
  conversations: {
    load: () => ipcRenderer.invoke(IPC.conversationsLoad),
    save: (record) => ipcRenderer.invoke(IPC.conversationsSave, record),
    remove: (conversationId) => ipcRenderer.invoke(IPC.conversationsRemove, conversationId),
    saveImage: (conversationId, imageId, image) =>
      ipcRenderer.invoke(IPC.conversationsSaveImage, conversationId, imageId, image),
    loadImage: (conversationId, imageId) => ipcRenderer.invoke(IPC.conversationsLoadImage, conversationId, imageId),
  },
  openExternal: (url) => ipcRenderer.invoke(IPC.openExternal, url),
};

contextBridge.exposeInMainWorld('innotitan', bridge);

// Web 端认的桌面登录桥（apps/ui `platform/desktopAuth.ts`）：令牌由内核管，刷新令牌不进界面。
contextBridge.exposeInMainWorld('innocadDesktop', {
  version: 1,
  getSession: (): Promise<DesktopAccessSnapshot> => ipcRenderer.invoke(IPC.authGet),
  refreshSession: (rejectedAccessToken?: string): Promise<DesktopAccessSnapshot> =>
    ipcRenderer.invoke(IPC.authRefresh, rejectedAccessToken),
  login: (): Promise<void> => ipcRenderer.invoke(IPC.authLogin),
  logout: (revokeRemote?: boolean): Promise<void> => ipcRenderer.invoke(IPC.authLogout, revokeRemote),
  ready: (): Promise<void> => Promise.resolve(),
  onSessionChanged: (callback: (snapshot: DesktopAccessSnapshot) => void) =>
    subscribe<DesktopAccessSnapshot>(IPC.authChanged, callback),
});
