// Electron 主进程：单实例、单窗口，窗口里是 Web 端的界面（apps/ui + 桌面替换层）。启一个内核进程，
// 智能体的每一轮都在内核里跑；一个目录一个项目（见 projects.ts），界面和内核读写同一批文件。
// 界面在沙箱里运行，只能通过 preload 暴露的桥调内核、读写工作区。

import { spawn } from 'node:child_process';
import { accessSync, chmodSync, constants, copyFileSync, createWriteStream, existsSync, readFileSync, renameSync, statSync, writeFileSync, type WriteStream } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  nativeTheme,
  net,
  protocol,
  screen,
  shell,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
} from 'electron';
import type { ModelsListResult, RenderRunParams, RpcError } from '@bindings/index';
import {
  IPC,
  type Envelope,
  type IncomingRequest,
  type RespondMessage,
  type WindowInfo,
} from '../shared/bridge.js';
import { isMainCommand, type Command, type DesktopOs, type MainCommand, type MenuLocale } from '../shared/menu.js';
import { Kernel, RpcFailure } from './kernel.js';
import { installMenu } from './menu.js';
import type { Boot } from './release.js';
import { readUpdateSettings, Updater } from './updater.js';
import {
  loadWindowState,
  MIN_SIZE,
  nextZoom,
  parseColors,
  placeWindow,
  saveWindowState,
  TITLE_BAR_HEIGHT,
  type WindowState,
} from './windowState.js';
import { migrateProjects } from './migrateProjects.js';
import { readFiles } from './projectFiles.js';
import { Projects } from './projects.js';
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

/** 数据目录同内核（`INNOTITAN_HOME`，默认 `~/.innotitan`）；新建的项目在它下面。 */
const DATA_HOME = process.env.INNOTITAN_HOME || join(homedir(), '.innotitan');
const CONVERSATIONS = join(DATA_HOME, 'conversations');

/** 外壳（src/boot）选好的这一版：版本号、内核在哪、更新目录。 */
const boot = (globalThis as unknown as { innotitanBoot: Boot }).innotitanBoot;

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
const kernel = new Kernel({
  binary: process.env.INNOTITAN_BIN || boot.kernel,
  initialize: {
    clientInfo: { name: 'innotitan-desktop', version: boot.version },
    capabilities: { askUser: true, stepExport: false, render: true },
  },
  log: (line) => {
    kernelLog?.write(`${new Date().toISOString()} ${line}\n`);
    if (!app.isPackaged) console.error(`[内核] ${line}`);
  },
});

// ---------------------------------------------------------------------------
// 窗口
// ---------------------------------------------------------------------------

/** 开发自测：`INNOTITAN_DESKTOP_PLATFORM=win32` 等，在这台机器上看别的系统的排版（没有那边的窗口按钮）。 */
const OS = ((!app.isPackaged && process.env.INNOTITAN_DESKTOP_PLATFORM) ||
  (process.platform === 'darwin' || process.platform === 'win32' ? process.platform : 'linux')) as DesktopOs;
/** 只有真的在 Windows / Linux 上才有系统画在页面上的窗口按钮。 */
const HAS_OVERLAY = process.platform !== 'darwin';
const FLUSH_TIMEOUT_MS = 3000;

let windowState: WindowState;
const windowStatePath = () => join(app.getPath('userData'), 'window.json');
/** 页面能不能在关闭前写盘；还在启动、出错时不能，不用等。 */
let canFlush = false;
/** 已经写完盘，可以真的关了。 */
let closeAllowed = false;

/** 弹窗遮罩等临时覆盖的标题栏颜色；不落盘，切主题或关弹窗时清掉。 */
let transientChrome: ReturnType<typeof parseColors> = null;

const titleBarHeight = () => Math.round(TITLE_BAR_HEIGHT * windowState.zoom);
const overlay = () => {
  const colors = transientChrome ?? windowState.colors;
  return {
    color: colors.titleBar,
    symbolColor: colors.symbol,
    height: titleBarHeight() - 1, // 留出标题栏下边那条线。
  };
};
/** 红绿灯在标题栏里上下居中。 */
const trafficLights = () => ({ x: 16, y: Math.round((titleBarHeight() - 14) / 2) });

function createWindow(): BrowserWindow {
  const place = placeWindow(windowState.bounds, [
    screen.getPrimaryDisplay().workArea,
    ...screen.getAllDisplays().map((display) => display.workArea),
  ]);
  const window = new BrowserWindow({
    ...place,
    minWidth: MIN_SIZE.width,
    minHeight: MIN_SIZE.height,
    show: false,
    title: 'INNO Studio',
    backgroundColor: windowState.colors.background,
    // 系统标题栏和界面的顶栏合成一条：窗口按钮由系统画，空白处可以拖动。
    titleBarStyle: 'hidden',
    ...(HAS_OVERLAY ? { titleBarOverlay: overlay() } : { trafficLightPosition: trafficLights() }),
    webPreferences: {
      preload: PRELOAD,
      additionalArguments: [`--innotitan-os=${OS}`],
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });
  win = window;
  canFlush = false;
  closeAllowed = false;
  if (!HAS_OVERLAY && OS !== 'darwin') window.setWindowButtonVisibility(false);
  window.once('ready-to-show', () => {
    if (windowState.maximized) window.maximize();
    window.show();
  });
  for (const event of ['enter-full-screen', 'leave-full-screen'] as const) {
    window.on(event as 'enter-full-screen', () => send(IPC.windowInfo, windowInfo()));
  }
  window.on('close', (event) => {
    windowState.maximized = window.isMaximized();
    windowState.bounds = window.getNormalBounds();
    saveWindowState(windowStatePath(), windowState);
    if (closeAllowed || !canFlush) return;
    event.preventDefault();
    void flushPage().then(() => {
      closeAllowed = true;
      if (!window.isDestroyed()) window.close();
    });
  });
  window.on('closed', () => {
    if (win === window) win = null;
    // 窗口没回的请求作废，内核那边的这一轮不会一直等。
    for (const id of pendingRequests) kernel.respondError(id, SERVER_ERROR, '窗口已关闭');
    pendingRequests.clear();
  });
  const contents = window.webContents;
  contents.on('page-title-updated', (event) => event.preventDefault());
  contents.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument) canFlush = false;
  });
  contents.on('did-finish-load', () => applyZoom(windowState.zoom));
  // 页面照 Web 端的习惯拦“有没保存的修改”，但 Electron 不会弹确认框，只会关不掉。文件关闭前已经写完盘，放行。
  contents.on('will-prevent-unload', (event) => event.preventDefault());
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

const windowInfo = (): WindowInfo => ({ fullscreen: win?.isFullScreen() ?? false, zoom: windowState.zoom });

/** 让页面把没写完的文件写完；页面卡住了也只等几秒。 */
async function flushPage(): Promise<void> {
  if (!win || win.isDestroyed() || !canFlush) return;
  await new Promise<void>((done) => {
    const finish = () => {
      clearTimeout(timer);
      ipcMain.removeListener(IPC.windowFlushed, finish);
      done();
    };
    const timer = setTimeout(finish, FLUSH_TIMEOUT_MS);
    ipcMain.once(IPC.windowFlushed, finish);
    send(IPC.windowFlush, null);
  });
}

/** 界面缩放：标题栏高度、窗口按钮和最小尺寸一起变，界面不会被挤成手机版。 */
function applyZoom(zoom: number): void {
  if (!win || win.isDestroyed()) return;
  windowState.zoom = zoom;
  win.webContents.setZoomFactor(zoom);
  const area = screen.getDisplayMatching(win.getBounds()).workArea;
  const minWidth = Math.min(Math.ceil(MIN_SIZE.width * zoom), area.width);
  const minHeight = Math.min(Math.ceil(MIN_SIZE.height * zoom), area.height);
  win.setMinimumSize(minWidth, minHeight);
  const [width, height] = win.getSize() as [number, number];
  if (!win.isFullScreen() && (width < minWidth || height < minHeight)) {
    win.setSize(Math.max(width, minWidth), Math.max(height, minHeight));
  }
  applyTitleBar();
  send(IPC.windowInfo, windowInfo());
}

function applyTitleBar(): void {
  if (!win || win.isDestroyed()) return;
  if (HAS_OVERLAY) win.setTitleBarOverlay(overlay());
  else win.setWindowButtonPosition(trafficLights());
}

function runMain(command: MainCommand): void {
  const width = win ? screen.getDisplayMatching(win.getBounds()).workArea.width : 0;
  switch (command) {
    case 'openProjects':
      return void shell.openPath(projects.dir);
    case 'openConfig':
      return void shell.openPath(DATA_HOME);
    case 'openLogs':
      return void shell.openPath(app.getPath('logs'));
    case 'checkUpdates':
      send(IPC.updateAsk, null);
      return void updater.check(true);
    case 'closeWindow':
      return win?.close();
    case 'quit':
      return app.quit();
    case 'zoomIn':
      return applyZoom(nextZoom(windowState.zoom, 1, width));
    case 'zoomOut':
      return applyZoom(nextZoom(windowState.zoom, -1, width));
    case 'zoomReset':
      return applyZoom(1);
    case 'fullscreen':
      return win?.setFullScreen(!win.isFullScreen());
    case 'reload':
      return void flushPage().then(() => win?.webContents.reload());
    case 'devtools':
      return win?.webContents.toggleDevTools();
    case 'cut':
    case 'copy':
    case 'paste':
    case 'selectAll':
      return win?.webContents[command]();
  }
}

function runCommand(command: Command): void {
  if (isMainCommand(command)) runMain(command);
  else send(IPC.windowCommand, command);
}

const buildMenu = (locale: MenuLocale) => installMenu(OS, locale, 'Innotitan', runCommand);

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
  confirmBoot();
  if (state.status !== 'ready') {
    activeTurns.clear();
    // 内核重启后，之前的请求都作废了。
    for (const id of pendingRequests) send(IPC.kernelNotification, { method: '$/cancelRequest', params: { id } });
    pendingRequests.clear();
  }
  send(IPC.kernelState, state);
});

kernel.on('notification', (method, params) => {
  const turn = (params as { turnId?: string } | null)?.turnId ?? '';
  if (method === 'turn/started') activeTurns.add(turn);
  else if (['turn/completed', 'turn/failed', 'turn/interrupted'].includes(method)) activeTurns.delete(turn);
  if (method === '$/cancelRequest') pendingRequests.delete((params as { id?: string } | null)?.id ?? '');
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

// ---------------------------------------------------------------------------
// 项目
// ---------------------------------------------------------------------------

const projects = new Projects(DATA_HOME, homedir(), {
  async confirmCreate(folder) {
    const { response } = await dialog.showMessageBox(win!, {
      type: 'question',
      message: '这个文件夹里没有模型',
      detail: `要在里面新建一个 main.scad，把它当成新项目吗？\n${folder}`,
      buttons: ['新建', '取消'],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    });
    return response === 0;
  },
  async pickEntry(folder, candidates) {
    const { response } = await dialog.showMessageBox(win!, {
      type: 'question',
      message: '这个文件夹里有好几个模型文件',
      detail: `有 ${candidates.length} 个 .scad，没有 main.scad。请选一个作为项目的入口，其他的照样能被它引用。`,
      buttons: ['选择入口文件…', '取消'],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    });
    if (response !== 0) return null;
    const { canceled, filePaths } = await dialog.showOpenDialog(win!, {
      title: '选择入口文件',
      buttonLabel: '选择',
      defaultPath: join(folder, ...candidates[0]!.split('/')),
      filters: [{ name: 'OpenSCAD', extensions: ['scad'] }],
      properties: ['openFile'],
    });
    return canceled ? null : (filePaths[0] ?? null);
  },
  trash: (path) => shell.trashItem(path),
});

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
    if (typeof method !== 'string' || method === 'initialize' || method.startsWith('$/')) {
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

  const listen = (channel: string, listener: (...args: unknown[]) => void) =>
    ipcMain.on(channel, (event, ...args) => {
      trusted(event);
      listener(...args);
    });
  handle(IPC.windowInfo, windowInfo);
  listen(IPC.windowChrome, (value) => {
    const colors = parseColors(value);
    if (!colors || !win) return;
    if ((value as { transient?: unknown } | null)?.transient === true) {
      transientChrome = colors;
      applyTitleBar();
      return;
    }
    transientChrome = null;
    windowState.colors = colors;
    // 原生菜单、对话框和窗口边框跟着界面主题。
    nativeTheme.themeSource = colors.dark ? 'dark' : 'light';
    win.setBackgroundColor(colors.background);
    applyTitleBar();
  });
  listen(IPC.windowTitle, (title) => win?.setTitle(String(title)));
  listen(IPC.windowLocale, (locale) => buildMenu(locale === 'en' ? 'en' : 'zh-CN'));
  listen(IPC.windowRun, (command) => {
    if (typeof command === 'string' && isMainCommand(command)) runMain(command);
  });
  listen(IPC.windowCanFlush, () => {
    canFlush = true;
  });

  handle(IPC.updateInfo, () => updater.info());
  handle(IPC.updateCheck, () => updater.check(true));
  handle(IPC.updateRestart, (force) => {
    if (activeTurns.size > 0 && force !== true) return false;
    if (updater.ready) {
      installOnQuit = true;
      app.quit();
    }
    return true;
  });
  listen(IPC.updatePageReady, () => {
    pageReady = true;
    confirmBoot();
  });

  handle(IPC.workspaceLoad, async () => {
    await migrateProjects(DATA_HOME, await loadConversations(CONVERSATIONS));
    return projects.load();
  });
  handle(IPC.workspaceRead, (paths) => projects.readFiles(paths));
  handle(IPC.workspaceWrite, (path, content) => projects.write(path, content));
  handle(IPC.workspaceRemove, (path) => projects.remove(path));
  handle(IPC.workspaceMkdir, (path) => projects.makeFolder(path));
  handle(IPC.workspaceRmdir, (path) => projects.removeFolder(path));
  handle(IPC.workspaceChanges, () => projects.changes());
  handle(IPC.workspaceSaveProject, (key, patch) => projects.saveProject(key, patch));
  handle(IPC.workspaceSetActive, (key) => projects.setActive(key));
  handle(IPC.workspaceOpenFolder, async (relocate) => {
    const { canceled, filePaths } = await dialog.showOpenDialog(win!, {
      title: relocate ? '选择项目现在的位置' : '打开文件夹',
      buttonLabel: '打开',
      properties: ['openDirectory', 'createDirectory'],
    });
    return canceled || !filePaths[0] ? null : projects.openFolder(filePaths[0], relocate);
  });
  handle(IPC.workspaceRemoveProject, (key) => projects.removeProject(key));
  handle(IPC.workspaceList, (key) => projects.list(key));
  handle(IPC.workspaceReveal, (key, inner) => shell.showItemInFolder(projects.filePath(key, inner)));

  handle(IPC.conversationsLoad, () => loadConversations(CONVERSATIONS));
  handle(IPC.conversationsSave, (record) => saveConversation(CONVERSATIONS, record));
  handle(IPC.conversationsRemove, (id) => removeConversation(CONVERSATIONS, id));
  handle(IPC.conversationsSaveImage, (id, imageId, image) => saveConversationImage(CONVERSATIONS, id, imageId, image));
  handle(IPC.conversationsLoadImage, (id, imageId) => loadConversationImage(CONVERSATIONS, id, imageId));
}

// ---------------------------------------------------------------------------
// app:// 协议：本地打包的界面，加上界面要的 /api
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

/**
 * 界面（Web 端）按同源请求 `/api/...`。桌面端没有后端，只答模型列表（内核从模型服务取的），
 * 其他一律 404，不往外发。
 */
async function localApi(request: Request, url: URL): Promise<Response> {
  const reply = (status: number, message: string, data: unknown = null) =>
    Response.json({ code: status, message, data }, { status, headers: { 'Cross-Origin-Resource-Policy': 'same-origin' } });
  if (request.method !== 'GET' || url.pathname !== '/api/ai/tiers') return reply(404, '桌面端没有这个功能');
  const state = kernel.current;
  if (state.status !== 'ready') return reply(503, state.status === 'failed' ? state.message : '内核没有准备好');
  let list: ModelsListResult;
  try {
    list = (await kernel.request('models/list', {})) as ModelsListResult;
  } catch (error) {
    return reply(503, error instanceof Error ? error.message : String(error));
  }
  // Web 端按“档位”选模型：一个模型就是一个档位，代码是模型 ID。
  return reply(200, 'ok', {
    revision: 0,
    defaultTierCode: list.defaultModel,
    tiers: list.models.map(({ id, name, supportsImages }) => ({
      code: id,
      label: name,
      description: id,
      responseType: 'openai-responses',
      supportsImages,
      supportsWebSearch: false,
    })),
  });
}

function serveRenderer(): void {
  protocol.handle('app', async (request) => {
    const url = new URL(request.url);
    if (url.host !== 'bundle') return new Response('Not found', { status: 404 });
    if (url.pathname.startsWith('/api/')) return localApi(request, url);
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
// 更新
// ---------------------------------------------------------------------------

const FIRST_CHECK_MS = 10_000;
const CHECK_EVERY_MS = 6 * 3600_000;
/** 打开不到这么久就退出的，还看不出这一版能不能用。 */
const QUICK_QUIT_MS = 15_000;

/** 正在跑的对话轮次。 */
const activeTurns = new Set<string>();
let pageReady = false;
let confirmed = false;
let installOnQuit = false;
let updateLog: WriteStream | null = null;

const updater = new Updater({
  boot,
  home: DATA_HOME,
  electron: process.versions.electron!,
  // Electron 的 fetch 走系统代理。
  fetch: (url, init) => net.fetch(url, init),
  // 没签名的 macOS 应用不能替换自己；Linux 只有 AppImage 是一个能换的文件。
  canInstall: process.platform === 'win32' || (process.platform === 'linux' && canReplaceAppImage()),
  onStatus: (status) => send(IPC.updateStatus, status),
  log: (line) => {
    updateLog?.write(`${new Date().toISOString()} ${line}\n`);
    if (!app.isPackaged) console.error(`[更新] ${line}`);
  },
});

function canReplaceAppImage(): boolean {
  if (!process.env.APPIMAGE) return false;
  try {
    accessSync(dirname(process.env.APPIMAGE), constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/** 页面和内核都起来了，这一版就算能用，以后不会退回去。 */
function confirmBoot(): void {
  if (confirmed || !pageReady || !kernel.answered) return;
  confirmed = true;
  boot.confirm();
  void updater.clean().catch(() => undefined);
}

function scheduleUpdates(): void {
  const check = async () => {
    const { auto } = await readUpdateSettings(DATA_HOME).catch(() => ({ auto: false }));
    if (auto) await updater.check(false);
  };
  setTimeout(() => void check(), Number((!app.isPackaged && process.env.INNOTITAN_DESKTOP_UPDATE_DELAY) || FIRST_CHECK_MS));
  setInterval(() => void check(), CHECK_EVERY_MS);
}

/** 东西都写完盘、内核停了之后：换安装包，或者直接重启（换版本由外壳做）。 */
function installAndRestart(): void {
  const { ready } = updater;
  if (!ready) return;
  const appImage = process.env.APPIMAGE;
  if (ready.kind === 'installer' && process.platform === 'win32') {
    // 静默安装，装完自己打开；装给所有用户的，安装程序会要管理员权限。
    spawn(ready.path, ['/S', '--updated', '--force-run'], { detached: true, stdio: 'ignore' }).unref();
    return;
  }
  if (ready.kind === 'installer' && appImage) {
    // 先复制到旁边再改名：运行中的文件不能直接写，中途断了旧的也还在。
    copyFileSync(ready.path, `${appImage}.new`);
    chmodSync(`${appImage}.new`, 0o755);
    renameSync(`${appImage}.new`, appImage);
  }
  app.relaunch(appImage ? { execPath: appImage } : undefined);
}

// ---------------------------------------------------------------------------
// 应用
// ---------------------------------------------------------------------------

let quitting = false;

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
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
    // 先让界面把文件写完、内核中断在跑的轮次并落盘。
    event.preventDefault();
    quitting = true;
    void flushPage()
      .then(() => {
        closeAllowed = true;
        if (!confirmed && process.uptime() * 1000 < QUICK_QUIT_MS) boot.forgive();
        return kernel.stop();
      })
      .then(() => {
        if (installOnQuit) installAndRestart();
      })
      .catch((error: unknown) => updateLog?.write(`${new Date().toISOString()} 退出时出错：${String(error)}\n`))
      .finally(() => app.quit());
  });

  void app.whenReady().then(() => {
    kernelLog = createWriteStream(join(app.getPath('logs'), 'kernel.log'), { flags: 'a' });
    updateLog = createWriteStream(join(app.getPath('logs'), 'update.log'), { flags: 'a' });
    app.setAboutPanelOptions({ applicationVersion: boot.version });
    windowState = loadWindowState(windowStatePath());
    nativeTheme.themeSource = windowState.colors.dark ? 'dark' : 'light';
    serveRenderer();
    registerIpc();
    buildMenu('zh-CN');
    kernel.start();
    createWindow();
    scheduleUpdates();
  });
}
