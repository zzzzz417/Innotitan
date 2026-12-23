// Electron 主进程：单实例、单窗口，窗口里是 Web 端的界面（apps/ui + 桌面替换层）。启一个内核进程，
// 智能体的每一轮都在内核里跑；项目文件在工作区目录（<数据目录>/projects）里，界面和内核读写同一批文件。
// 界面在沙箱里运行，只能通过 preload 暴露的桥调内核、读写工作区和登录。

import { createWriteStream, existsSync, readFileSync, statSync, writeFileSync, type WriteStream } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  app,
  BrowserWindow,
  ipcMain,
  Menu,
  net,
  protocol,
  shell,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  type MenuItemConstructorOptions,
} from 'electron';
import type { AccountSessionResult, RenderRunParams, RpcError } from '@bindings/index';
import {
  IPC,
  type DesktopAccessSnapshot,
  type Envelope,
  type IncomingRequest,
  type KernelState,
  type RespondMessage,
} from '../shared/bridge.js';
import { Kernel, RpcFailure } from './kernel.js';
import {
  loadWorkspace,
  makeWorkspaceFolder,
  readFiles,
  readWorkspaceFiles,
  removeWorkspaceFile,
  removeWorkspaceFolder,
  renameWorkspaceFile,
  saveWorkspaceMeta,
  writeWorkspaceFile,
} from './projectFiles.js';
import {
  loadConversationImage,
  loadConversations,
  removeConversation,
  saveConversation,
  saveConversationImage,
} from './conversations.js';

const here = dirname(fileURLToPath(import.meta.url));
const RENDERER_DIR = resolve(here, '../renderer');
const PRELOAD = resolve(here, '../preload/preload.cjs');
const APP_ORIGIN = 'app://bundle';
const SERVER_ERROR = -32000;

/** 数据目录同内核（`INNOTITAN_HOME`，默认 `~/.innotitan`）；工作区在它下面。 */
const DATA_HOME = process.env.INNOTITAN_HOME || join(homedir(), '.innotitan');
const WORKSPACE = join(DATA_HOME, 'projects');
const CONVERSATIONS = join(DATA_HOME, 'conversations');

// 开发自测：界面自己的浏览器存储（localStorage、IndexedDB）放到指定目录，不和平时用的混在一起。
if (!app.isPackaged && process.env.INNOTITAN_DESKTOP_USER_DATA) {
  app.setPath('userData', process.env.INNOTITAN_DESKTOP_USER_DATA);
}

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'app',
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, codeCache: true, corsEnabled: true },
  },
]);

let win: BrowserWindow | null = null;
/** 发给界面、还没回的内核请求。 */
const pendingRequests = new Set<string>();

let kernelLog: WriteStream | null = null;
/** 安装包编译时带的默认后端（环境变量 `INNOTITAN_DEFAULT_API_BASE`，见 scripts/build-main.mjs）。 */
declare const __INNOTITAN_DEFAULT_API_BASE__: string;

/**
 * 内核的环境变量：用户没在 settings.json 或环境变量里配后端时，用安装包带的默认后端。
 * 用环境变量传，优先级同用户自己设的 INNOTITAN_API_BASE，所以只在用户没配时才加。
 */
function kernelEnv(): NodeJS.ProcessEnv {
  const fallback = __INNOTITAN_DEFAULT_API_BASE__;
  if (!fallback || process.env.INNOTITAN_API_BASE) return process.env;
  try {
    const settings = JSON.parse(readFileSync(join(DATA_HOME, 'settings.json'), 'utf8')) as { apiBase?: unknown };
    if (typeof settings.apiBase === 'string' && settings.apiBase.trim()) return process.env;
  } catch {
    // 还没有 settings.json（第一次运行）或读不了：用默认后端。
  }
  return { ...process.env, INNOTITAN_API_BASE: fallback };
}

const kernel = new Kernel({
  binary: kernelBinary(),
  env: kernelEnv(),
  initialize: {
    clientInfo: { name: 'innotitan-desktop', version: app.getVersion() },
    capabilities: { askUser: true, stepExport: false, render: true },
  },
  log: (line) => {
    kernelLog?.write(`${new Date().toISOString()} ${line}\n`);
    if (!app.isPackaged) console.error(`[内核] ${line}`);
  },
});

function kernelBinary(): string {
  const exe = process.platform === 'win32' ? 'innotitan.exe' : 'innotitan';
  if (process.env.INNOTITAN_BIN) return process.env.INNOTITAN_BIN;
  if (app.isPackaged) return join(process.resourcesPath, 'bin', exe);
  // 开发时用仓库里编译出来的内核（先 cargo build）。
  return resolve(app.getAppPath(), '../../target/debug', exe);
}

// ---------------------------------------------------------------------------
// 窗口
// ---------------------------------------------------------------------------

function createWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 900,
    minHeight: 600,
    show: false,
    title: 'INNO Studio',
    backgroundColor: '#f7f3ea',
    webPreferences: {
      preload: PRELOAD,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });
  win = window;
  window.once('ready-to-show', () => window.show());
  window.on('closed', () => {
    if (win === window) win = null;
    // 窗口没回的请求作废，内核那边的这一轮不会一直等。
    for (const id of pendingRequests) kernel.respondError(id, SERVER_ERROR, '窗口已关闭');
    pendingRequests.clear();
  });
  const contents = window.webContents;
  contents.on('will-navigate', (event, url) => {
    if (url.startsWith(`${APP_ORIGIN}/`)) return;
    event.preventDefault();
    if (isExternalUrl(url)) void shell.openExternal(url);
  });
  contents.setWindowOpenHandler(({ url }) => {
    if (isExternalUrl(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  void window.loadURL(`${APP_ORIGIN}/index.html`);
  if (SMOKE_SHOT) smokeShot(window);
  return window;
}

/** 开发自测：`INNOTITAN_DESKTOP_SMOKE=图片路径` 时，页面加载后等几秒截图并退出。 */
const SMOKE_SHOT = app.isPackaged ? undefined : process.env.INNOTITAN_DESKTOP_SMOKE;

/** `INNOTITAN_DESKTOP_SMOKE_SCRIPT=脚本路径` 时，等完后在页面里跑这段脚本（返回 Promise），结果写到 `图片路径.txt`。 */
function smokeShot(window: BrowserWindow): void {
  const wait = Number(process.env.INNOTITAN_DESKTOP_SMOKE_WAIT ?? 4000);
  const script = process.env.INNOTITAN_DESKTOP_SMOKE_SCRIPT;
  const logs: string[] = [];
  window.webContents.on('console-message', (details) => {
    logs.push(`[${details.level}] ${details.message}`);
  });
  window.webContents.once('did-finish-load', () => {
    setTimeout(async () => {
      let result = '';
      if (script) {
        try {
          result = String(await window.webContents.executeJavaScript(readFileSync(script, 'utf8'), true));
        } catch (error) {
          result = `脚本出错：${String(error)}`;
        }
      }
      const image = await window.webContents.capturePage();
      writeFileSync(SMOKE_SHOT!, image.toPNG());
      writeFileSync(`${SMOKE_SHOT}.txt`, `${result}\n--- console ---\n${logs.join('\n')}\n`);
      app.quit();
    }, wait);
  });
}

function isExternalUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'https:') return true;
    // 本地联调时 SSO 可能在本机。
    return parsed.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname);
  } catch {
    return false;
  }
}

function send(channel: string, payload: unknown): void {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

// ---------------------------------------------------------------------------
// 内核 ↔ 界面
// ---------------------------------------------------------------------------

kernel.on('state', (state) => {
  if (state.status !== 'ready') {
    // 内核重启后，之前的请求都作废了。
    for (const id of pendingRequests) send(IPC.kernelNotification, { method: '$/cancelRequest', params: { id } });
    pendingRequests.clear();
  } else {
    void refreshAuth();
  }
  send(IPC.kernelState, state);
});

kernel.on('notification', (method, params) => {
  if (method === '$/cancelRequest') pendingRequests.delete((params as { id?: string } | null)?.id ?? '');
  if (method === 'account/updated') void refreshAuth();
  send(IPC.kernelNotification, { method, params });
});

kernel.on('request', (id, method, params) => {
  void routeRequest(id, method, params).catch((error: unknown) => {
    pendingRequests.delete(id);
    kernel.respondError(id, SERVER_ERROR, error instanceof Error ? error.message : String(error));
  });
});

async function routeRequest(id: string, method: string, params: unknown): Promise<void> {
  if (!win || win.isDestroyed()) {
    kernel.respondError(id, SERVER_ERROR, `没有打开的窗口能处理 ${method}`);
    return;
  }
  let files: Record<string, Uint8Array> | undefined;
  if (method === 'render/run' || method === 'render/snapshot') {
    // 界面的项目文件可能还没落盘，主进程从磁盘读内核要的那几个文件，界面再用自己内存里的覆盖。
    const job = params as RenderRunParams;
    files = await readFiles(job.projectRoot, job.files, new Set(Object.keys(job.overrides)));
  }
  pendingRequests.add(id);
  send(IPC.kernelServerRequest, { id, method, params, files } as IncomingRequest);
}

/** 只接受自己窗口里、自己页面发来的 IPC。 */
function trusted(event: IpcMainInvokeEvent | IpcMainEvent): void {
  const url = event.senderFrame?.url ?? '';
  if (!win || event.sender.id !== win.webContents.id || !url.startsWith(`${APP_ORIGIN}/`)) {
    throw new Error('拒绝来自未知页面的请求');
  }
}

function failure(error: unknown): Envelope<never> {
  const rpc: RpcError =
    error instanceof RpcFailure
      ? error.toRpcError()
      : { code: SERVER_ERROR, message: error instanceof Error ? error.message : String(error) };
  return { ok: false, error: rpc };
}

/** 等内核就绪（启动或重启中）；超时报错。 */
/**
 * 等内核 initialize 完。`failFast` 时内核起不来（没配后端、版本不对）马上报它的原因，界面启动时
 * 显示出来，不干等；刷新令牌这类不加，内核崩溃重启的那几秒里照样等着。
 */
function kernelReady({ timeoutMs = 30_000, failFast = false } = {}): Promise<void> {
  const current = kernel.current;
  if (current.status === 'ready') return Promise.resolve();
  if (failFast && current.status === 'failed') return Promise.reject(new Error(current.message));
  return new Promise((resolveReady, reject) => {
    const finish = (error?: Error) => {
      clearTimeout(timer);
      kernel.off('state', listener);
      if (error) reject(error);
      else resolveReady();
    };
    const timer = setTimeout(() => {
      const last = kernel.current;
      finish(new Error(last.status === 'failed' ? `内核没有准备好：${last.message}` : '内核没有准备好'));
    }, timeoutMs);
    const listener = (state: KernelState) => {
      if (state.status === 'ready') finish();
      else if (failFast && state.status === 'failed') finish(new Error(state.message));
    };
    kernel.on('state', listener);
  });
}

// ---------------------------------------------------------------------------
// 登录：Web 端的桌面登录桥（window.innocadDesktop）背后是内核的账号
// ---------------------------------------------------------------------------

let authRevision = 0;
let authToken: string | null | undefined;
let authSnapshot: DesktopAccessSnapshot = { revision: 0, session: null };

async function fetchAuth(rejectedAccessToken?: string, failFast = false): Promise<DesktopAccessSnapshot> {
  await kernelReady({ failFast });
  const result = (await kernel.request(
    'account/session',
    rejectedAccessToken ? { rejectedAccessToken } : {}
  )) as AccountSessionResult;
  const session = result.session
    ? {
        accessToken: result.session.accessToken,
        accessTokenExpireAt: result.session.accessTokenExpireAt,
        user: {
          userId: result.session.user.userId,
          username: result.session.user.username,
          ...(result.session.user.nickname ? { nickname: result.session.user.nickname } : {}),
        },
      }
    : null;
  const token = session?.accessToken ?? null;
  if (token !== authToken) {
    authToken = token;
    authRevision += 1;
    authSnapshot = { revision: authRevision, session };
  }
  return authSnapshot;
}

async function refreshAuth(): Promise<void> {
  const before = authSnapshot.revision;
  const snapshot = await fetchAuth().catch(() => null);
  if (snapshot && snapshot.revision !== before) send(IPC.authChanged, snapshot);
}

/** 正在进行的登录；完成后刷新页面，Web 端的启动流程在登录状态下重新走一遍。 */
let loginId: string | null = null;

kernel.on('notification', (method, params) => {
  if (method !== 'account/login/completed') return;
  const completed = params as { loginId: string; success: boolean };
  if (completed.loginId !== loginId) return;
  loginId = null;
  if (completed.success) {
    // 本机回环回调不会唤起应用，自己把窗口带到前面。
    if (win?.isMinimized()) win.restore();
    win?.show();
    void refreshAuth().then(() => win?.webContents.reload());
  }
});

/** 内核优先自己监听本机回环回调；后端还不支持时用 innocad:// 回调，由 handleProtocolCallback 转给内核。 */
async function startLogin(): Promise<void> {
  await kernelReady();
  const started = (await kernel.request('account/login/start', { mode: 'callback', preferLoopback: true })) as {
    loginId: string;
    browserUrl: string;
  };
  loginId = started.loginId;
  if (!isExternalUrl(started.browserUrl)) throw new Error('登录地址无效');
  await shell.openExternal(started.browserUrl);
}

const LOGIN_PROTOCOL = 'innocad';

function extractCallbackUrl(argv: readonly string[]): string | undefined {
  return argv.find((arg) => arg.startsWith(`${LOGIN_PROTOCOL}://`));
}

function registerProtocolClient(): void {
  if (process.defaultApp && process.argv.length >= 2) {
    app.setAsDefaultProtocolClient(LOGIN_PROTOCOL, process.execPath, [resolve(process.argv[1])]);
  } else {
    app.setAsDefaultProtocolClient(LOGIN_PROTOCOL);
  }
}

/**
 * SSO 直接跳回来的回调都带 `state`。终端 `innotitan login` 轮询登录时，后端页面也会打开
 * `innocad://auth/callback?request_id=…&ticket=…`，那是给终端的，桌面端不管。
 */
function isLoginCallback(url: string): boolean {
  try {
    return new URL(url).searchParams.has('state');
  } catch {
    return false;
  }
}

async function handleProtocolCallback(url: string): Promise<void> {
  if (!url.startsWith(`${LOGIN_PROTOCOL}://`) || !isLoginCallback(url)) return;
  if (win && !win.isDestroyed()) {
    if (win.isMinimized()) win.restore();
    win.focus();
  }
  try {
    await kernelReady();
    await kernel.request('account/login/callback', { url });
  } catch (error) {
    console.error('处理登录回调失败:', error);
  }
}

// ---------------------------------------------------------------------------
// IPC
// ---------------------------------------------------------------------------

function registerIpc(): void {
  const handle = (channel: string, handler: (...args: unknown[]) => unknown) =>
    ipcMain.handle(channel, (event, ...args) => {
      trusted(event);
      return handler(...args);
    });

  handle(IPC.kernelState, () => kernel.current);
  handle(IPC.kernelRetry, () => kernel.retry());
  handle(IPC.kernelRequest, async (method, params): Promise<Envelope<unknown>> => {
    if (typeof method !== 'string' || method === 'initialize' || method === 'account/session' || method.startsWith('$/')) {
      return failure(new RpcFailure(-32601, `不能调用 ${String(method)}`));
    }
    try {
      return { ok: true, result: await kernel.request(method, params ?? {}) };
    } catch (error) {
      return failure(error);
    }
  });
  ipcMain.on(IPC.kernelRespond, (event, message: RespondMessage) => {
    trusted(event);
    if (!pendingRequests.delete(message.id)) return;
    if (message.error !== undefined) kernel.respondError(message.id, SERVER_ERROR, message.error);
    else kernel.respond(message.id, message.result);
  });
  handle(IPC.openExternal, async (url) => {
    if (typeof url !== 'string' || !isExternalUrl(url)) throw new Error('只能打开 http(s) 链接');
    await shell.openExternal(url);
  });

  handle(IPC.authGet, () => fetchAuth(undefined, true));
  handle(IPC.authRefresh, (rejected) => fetchAuth(typeof rejected === 'string' ? rejected : undefined));
  handle(IPC.authLogin, () => startLogin());
  handle(IPC.authLogout, async () => {
    await kernelReady();
    await kernel.request('account/logout', {});
    await refreshAuth();
  });

  handle(IPC.workspaceLoad, () => loadWorkspace(WORKSPACE));
  handle(IPC.workspaceRead, (paths) => readWorkspaceFiles(WORKSPACE, paths));
  handle(IPC.workspaceWrite, (path, content) => writeWorkspaceFile(WORKSPACE, path, content));
  handle(IPC.workspaceRemove, (path) => removeWorkspaceFile(WORKSPACE, path));
  handle(IPC.workspaceRename, (from, to) => renameWorkspaceFile(WORKSPACE, from, to));
  handle(IPC.workspaceMkdir, (path) => makeWorkspaceFolder(WORKSPACE, path));
  handle(IPC.workspaceRmdir, (path) => removeWorkspaceFolder(WORKSPACE, path));
  handle(IPC.workspaceSaveMeta, (meta) => saveWorkspaceMeta(WORKSPACE, meta));

  handle(IPC.conversationsLoad, () => loadConversations(CONVERSATIONS));
  handle(IPC.conversationsSave, (record) => saveConversation(CONVERSATIONS, record));
  handle(IPC.conversationsRemove, (id) => removeConversation(CONVERSATIONS, id));
  handle(IPC.conversationsSaveImage, (id, imageId, image) => saveConversationImage(CONVERSATIONS, id, imageId, image));
  handle(IPC.conversationsLoadImage, (id, imageId) => loadConversationImage(CONVERSATIONS, id, imageId));
}

// ---------------------------------------------------------------------------
// app:// 协议：本地打包的界面，加上 /api 代理到后端
// ---------------------------------------------------------------------------

/** 多线程 OpenSCAD 要 SharedArrayBuffer，页面必须跨源隔离。 */
const ISOLATION_HEADERS = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
  'Cross-Origin-Resource-Policy': 'same-origin',
};

function withHeaders(response: Response, extra: Record<string, string>): Response {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(extra)) headers.set(key, value);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

/** 界面按同源请求 `/api/...`（Web 端部署时由网关转发），这里转给内核用的后端。 */
async function proxyApi(request: Request, url: URL): Promise<Response> {
  try {
    await kernelReady();
  } catch {
    return new Response('内核没有准备好', { status: 503 });
  }
  if (kernel.current.status !== 'ready') return new Response('内核没有准备好', { status: 503 });
  const target = new URL(url.pathname + url.search, kernel.current.init.apiBase);
  const headers = new Headers(request.headers);
  // 后端按浏览器请求处理来源；来自 app:// 的 Origin、Referer 没有意义。
  headers.delete('origin');
  headers.delete('referer');
  const hasBody = !['GET', 'HEAD'].includes(request.method);
  const response = await net.fetch(target.toString(), {
    method: request.method,
    headers,
    body: hasBody ? request.body : undefined,
    // @ts-expect-error Node 的 fetch 发流式请求体要声明半双工。
    duplex: hasBody ? 'half' : undefined,
    redirect: 'manual',
    bypassCustomProtocolHandlers: true,
  });
  return withHeaders(response, { 'Cross-Origin-Resource-Policy': 'same-origin' });
}

function serveRenderer(): void {
  protocol.handle('app', async (request) => {
    const url = new URL(request.url);
    if (url.host !== 'bundle') return new Response('Not found', { status: 404 });
    if (url.pathname.startsWith('/api/')) return proxyApi(request, url);
    let path = resolve(RENDERER_DIR, `.${decodeURIComponent(url.pathname)}`);
    if (path !== RENDERER_DIR && !path.startsWith(RENDERER_DIR + sep)) {
      return new Response('Not found', { status: 404 });
    }
    const isFile = existsSync(path) && statSync(path).isFile();
    if (!isFile) {
      // 前端路由（/community/... 等）回到 index.html；带扩展名的资源就是不存在。
      if (extname(path)) return new Response('Not found', { status: 404 });
      path = join(RENDERER_DIR, 'index.html');
    }
    const response = await net.fetch(pathToFileURL(path).toString());
    return withHeaders(response, ISOLATION_HEADERS);
  });
}

// ---------------------------------------------------------------------------
// 应用
// ---------------------------------------------------------------------------

function buildMenu(): void {
  const template: MenuItemConstructorOptions[] = [
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' as const }] : []),
    {
      label: '文件',
      submenu: [
        { label: '在访达中显示项目目录', click: () => void shell.openPath(WORKSPACE) },
        { type: 'separator' },
        process.platform === 'darwin' ? { role: 'close' } : { role: 'quit' },
      ],
    },
    { role: 'editMenu' },
    {
      label: '视图',
      submenu: [
        { role: 'reload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    { role: 'windowMenu' },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

let quitting = false;

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('open-url', (event, url) => {
    event.preventDefault();
    void handleProtocolCallback(url);
  });

  app.on('second-instance', (_event, argv) => {
    const callbackUrl = extractCallbackUrl(argv);
    if (callbackUrl && !isLoginCallback(callbackUrl)) return;
    if (callbackUrl) void handleProtocolCallback(callbackUrl);
    if (!win) {
      createWindow();
      return;
    }
    if (win.isMinimized()) win.restore();
    win.focus();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('activate', () => {
    if (!win) createWindow();
  });

  app.on('before-quit', (event) => {
    if (quitting) return;
    // 先让内核中断在跑的轮次并落盘。
    event.preventDefault();
    quitting = true;
    void kernel.stop().finally(() => app.quit());
  });

  void app.whenReady().then(() => {
    registerProtocolClient();
    kernelLog = createWriteStream(join(app.getPath('logs'), 'kernel.log'), { flags: 'a' });
    serveRenderer();
    registerIpc();
    buildMenu();
    kernel.start();
    createWindow();
    const initialCallback = extractCallbackUrl(process.argv);
    if (initialCallback) void handleProtocolCallback(initialCallback);
  });
}
