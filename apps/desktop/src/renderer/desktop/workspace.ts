// 工作区和磁盘同步。Web 端的项目文件存在浏览器里并同步到云端；桌面端把同一棵文件树原样存在
// `<数据目录>/projects` 目录里，内核的对话就在这个目录上工作：
//
// - 启动时整个目录读进来（`loadWorkspaceSnapshot`），界面照 Web 端的恢复流程放进 projectStore。
// - 界面里的修改（编辑器、导入、重命名、删除）防抖后写回磁盘（`scheduleWorkspaceFlush`）。
// - 内核改了文件（模型的编辑）推 `project/filesChanged`，读回来更新 projectStore。
//
// `disk` 记着磁盘上现在是什么，两个方向都先对它比较，读回来的内容不会再写一遍。

import { getProjectState, getProjectStore } from '@ui/stores/projectStore';
import { requestRender } from '@ui/stores/renderRequestStore';
import type { WorkspaceMeta, WorkspaceSnapshot } from '../../shared/bridge';
import { desktopBridge, onNotification } from './kernel';

const FLUSH_DELAY_MS = 300;

let snapshot: WorkspaceSnapshot | null = null;
const disk = new Map<string, string>();
let diskFolders = new Set<string>();
/** 上次同步时 projectStore 里的文件：只删这些里后来没有了的，启动前的空状态不会删掉磁盘上的文件。 */
let syncedPaths = new Set<string>();
let syncedMeta = '';
let started = false;
let timer: ReturnType<typeof setTimeout> | null = null;
let running: Promise<void> | null = null;
let again = false;
let lastError: string | null = null;
const listeners = new Set<() => void>();

/** 启动时读一次磁盘；界面渲染前调用，之后 `workspaceSnapshot()` 同步可用。 */
export async function loadWorkspaceSnapshot(): Promise<WorkspaceSnapshot> {
  snapshot = await desktopBridge().workspace.load();
  disk.clear();
  for (const [path, content] of Object.entries(snapshot.files)) disk.set(path, content);
  diskFolders = new Set(snapshot.folders);
  syncedMeta = snapshot.meta ? metaKey(snapshot.meta.fileIds, snapshot.meta.renderTarget) : '';
  return snapshot;
}

export function workspaceSnapshot(): WorkspaceSnapshot | null {
  return snapshot;
}

/** 工作区目录，也是内核对话的 `projectRoot`。 */
export function workspaceRoot(): string {
  if (!snapshot) throw new Error('工作区还没加载');
  return snapshot.root;
}

/** 界面恢复完工作区后开始写盘（之前 projectStore 里只是启动时的临时内容）。 */
export function startWorkspaceSync(): void {
  if (started) return;
  started = true;
  syncedPaths = new Set(Object.keys(getProjectState().files).filter((path) => disk.has(path)));
  getProjectStore().subscribe((state, previous) => {
    if (state.contentVersion !== previous.contentVersion || state.renderTargetPath !== previous.renderTargetPath) {
      scheduleWorkspaceFlush();
    }
  });
  scheduleWorkspaceFlush();
}

export function scheduleWorkspaceFlush(delay = FLUSH_DELAY_MS): void {
  if (!started) return;
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    void flushWorkspace();
  }, delay);
}

function metaKey(fileIds: Record<string, string>, renderTarget: string | null): string {
  return JSON.stringify([Object.entries(fileIds).sort(), renderTarget]);
}

/** 把 projectStore 的当前内容写到磁盘；开始对话前调用，内核读到的是最新的文件。 */
export async function flushWorkspace(): Promise<void> {
  if (!started) return;
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  if (running) {
    again = true;
    await running;
    if (!again) return;
  }
  again = false;
  running = writeOnce().finally(() => {
    running = null;
  });
  await running;
  if (again) await flushWorkspace();
}

async function writeOnce(): Promise<void> {
  const workspace = desktopBridge().workspace;
  const state = getProjectState();
  try {
    for (const [path, file] of Object.entries(state.files)) {
      if (disk.get(path) === file.content) continue;
      await workspace.write(path, file.content);
      disk.set(path, file.content);
    }
    for (const path of syncedPaths) {
      if (state.files[path] || !disk.has(path)) continue;
      await workspace.remove(path);
      disk.delete(path);
    }
    const folders = new Set(state.emptyFolders);
    for (const folder of folders) {
      if (!diskFolders.has(folder)) await workspace.mkdir(folder);
    }
    for (const folder of diskFolders) {
      const stillUsed = folders.has(folder) || Object.keys(state.files).some((p) => p.startsWith(`${folder}/`));
      if (!stillUsed) await workspace.rmdir(folder);
    }
    diskFolders = folders;
    syncedPaths = new Set(Object.keys(state.files));
    const fileIds = Object.fromEntries(Object.entries(state.files).map(([path, file]) => [path, file.id]));
    const key = metaKey(fileIds, state.renderTargetPath);
    if (key !== syncedMeta) {
      const meta: WorkspaceMeta = { version: 1, fileIds, renderTarget: state.renderTargetPath, savedAt: Date.now() };
      await workspace.saveMeta(meta);
      syncedMeta = key;
    }
    setError(null);
  } catch (error) {
    setError(error instanceof Error ? error.message : String(error));
    throw error;
  }
}

function setError(error: string | null): void {
  if (error === lastError) return;
  lastError = error;
  for (const listener of listeners) listener();
}

export function workspaceError(): string | null {
  return lastError;
}

export function onWorkspaceStatus(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * 内核改了磁盘上的文件：读回来放进 projectStore（不会再写回去），并刷新预览。
 * Web 端由它自己的编辑工具请求预览，桌面端工具在内核里跑，得在这里请求。
 */
export async function applyDiskChanges(changed: readonly string[], removed: readonly string[]): Promise<void> {
  const contents = changed.length ? await desktopBridge().workspace.read([...changed]) : {};
  const store = getProjectStore().getState();
  const before = getProjectState().contentVersion;
  for (const path of changed) {
    const text = contents[path];
    if (text === null || text === undefined) continue; // 二进制或太大的文件只留在磁盘上。
    disk.set(path, text);
    syncedPaths.add(path);
    const current = getProjectState().files[path];
    if (current) {
      if (current.content !== text) store.updateFileContent(path, text);
      store.markFileSaved(path, text);
    } else {
      store.addFile(path, text);
      store.markFileSaved(path, text);
    }
  }
  for (const path of removed) {
    disk.delete(path);
    syncedPaths.delete(path);
    if (getProjectState().files[path]) store.removeFile(path);
  }
  const { contentVersion, renderTargetPath } = getProjectState();
  if (contentVersion !== before && renderTargetPath) requestRender('ai_edit', { immediate: true, renderTargetPath });
}

/** 订阅内核的文件变化。 */
export function installDiskWatcher(): () => void {
  return onNotification('project/filesChanged', (params) => {
    void applyDiskChanges(params.changed, params.removed).catch((error) => {
      console.error('[workspace] 读回内核改过的文件失败：', error);
    });
  });
}
