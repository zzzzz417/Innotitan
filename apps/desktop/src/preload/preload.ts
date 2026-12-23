// 沙箱里的 preload：用 esbuild 打成一个 CommonJS 文件，只 require('electron')。

import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { ServerNotification } from '@bindings/index';
import {
  IPC,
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

// 桌面端没有登录。Web 端靠这个对象认出自己跑在桌面端（apps/ui `platform/desktopAuth.ts`）：不读浏览器里
// 存的登录信息，也不跳转登录页。所以保留它，但永远是未登录。
const signedOut = { revision: 0, session: null };
contextBridge.exposeInMainWorld('innocadDesktop', {
  version: 1,
  getSession: () => Promise.resolve(signedOut),
  refreshSession: () => Promise.resolve(signedOut),
  login: () => Promise.resolve(),
  logout: () => Promise.resolve(),
  ready: () => Promise.resolve(),
  onSessionChanged: () => () => undefined,
});
