// 沙箱里的 preload：用 esbuild 打成一个 CommonJS 文件，只 require('electron')。

import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { ServerNotification } from '@bindings/index';
import {
  IPC,
  type DesktopBridge,
  type IncomingRequest,
  type KernelState,
  type RespondMessage,
  type UpdateStatus,
  type WindowInfo,
} from '../shared/bridge';
import type { DesktopOs, PageCommand } from '../shared/menu';

function subscribe<T>(channel: string, listener: (payload: T) => void): () => void {
  const handler = (_event: IpcRendererEvent, payload: T) => listener(payload);
  ipcRenderer.on(channel, handler);
  return () => {
    ipcRenderer.removeListener(channel, handler);
  };
}

const OS_ARGUMENT = '--innotitan-os=';
const os = process.argv.find((arg) => arg.startsWith(OS_ARGUMENT))?.slice(OS_ARGUMENT.length) as DesktopOs;

const bridge: DesktopBridge = {
  window: {
    os,
    onInfo: (listener) => {
      const stop = subscribe<WindowInfo>(IPC.windowInfo, listener);
      void ipcRenderer.invoke(IPC.windowInfo).then(listener);
      return stop;
    },
    setChrome: (chrome) => ipcRenderer.send(IPC.windowChrome, chrome),
    setTitle: (title) => ipcRenderer.send(IPC.windowTitle, title),
    setLocale: (locale) => ipcRenderer.send(IPC.windowLocale, locale),
    minimize: () => ipcRenderer.send(IPC.windowMinimize),
    toggleMaximize: () => ipcRenderer.send(IPC.windowToggleMaximize),
    close: () => ipcRenderer.send(IPC.windowClose),
    run: (command) => ipcRenderer.send(IPC.windowRun, command),
    onCommand: (listener) => subscribe<PageCommand>(IPC.windowCommand, listener),
    onBeforeClose: (flush) => {
      ipcRenderer.on(IPC.windowFlush, () => {
        void flush()
          .catch(() => undefined)
          .then(() => ipcRenderer.send(IPC.windowFlushed));
      });
      ipcRenderer.send(IPC.windowCanFlush);
    },
  },
  updates: {
    info: () => ipcRenderer.invoke(IPC.updateInfo),
    check: () => ipcRenderer.invoke(IPC.updateCheck),
    restart: (force) => ipcRenderer.invoke(IPC.updateRestart, force),
    onStatus: (listener) => subscribe<UpdateStatus>(IPC.updateStatus, listener),
    onAsk: (listener) => subscribe<null>(IPC.updateAsk, () => listener()),
    pageReady: () => ipcRenderer.send(IPC.updatePageReady),
  },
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
    mkdir: (path) => ipcRenderer.invoke(IPC.workspaceMkdir, path),
    rmdir: (path) => ipcRenderer.invoke(IPC.workspaceRmdir, path),
    changes: () => ipcRenderer.invoke(IPC.workspaceChanges),
    saveProject: (key, patch) => ipcRenderer.invoke(IPC.workspaceSaveProject, key, patch),
    setActive: (key) => ipcRenderer.invoke(IPC.workspaceSetActive, key),
    openFolder: (relocate) => ipcRenderer.invoke(IPC.workspaceOpenFolder, relocate),
    removeProject: (key) => ipcRenderer.invoke(IPC.workspaceRemoveProject, key),
    list: (key) => ipcRenderer.invoke(IPC.workspaceList, key),
    reveal: (key, inner) => ipcRenderer.invoke(IPC.workspaceReveal, key, inner),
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
